import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-skills-immobilier');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
  await seedSaleTracking();
});

import { HERMES_FORBIDDEN_TOOL_NAMES } from '../server/hermes/policy';
import { FakeHermesModel, type HermesScript } from '../server/hermes/model';
import { runHermesForCase } from '../server/hermes/loop';
import { listHermesTools, runHermesTool } from '../server/hermes/tools';
import { buildMessages } from '../server/hermes/llm/promptAdapter';
import { daysBetween, diagnosticState, dueState, DUE_SOON_DAYS, isIsoDate, todayIso } from '../server/saleTracking';

const VENTE = 'case-mq-002'; // type vente, bien prop-2
const IMMO_READ = ['get_diagnostics_status', 'get_sale_conditions', 'get_sale_milestones'];
const IMMO_PROPOSE = ['propose_diagnostic_missing', 'propose_condition_overdue'];
const IMMO_ALL = [...IMMO_READ, ...IMMO_PROPOSE];
const SUCCESSION_ONLY = ['get_requirement_details', 'get_case_timeline', 'propose_blocker_flag'];

const call = (caseId: string, name: string, input: Record<string, unknown> = {}) => runHermesTool({ caseId, modelName: 'test-model' }, { name, input });

function addDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}
const PAST = '2000-01-01';
const FUTURE = '2099-12-31';
const NOW = '2026-11-18T10:00:00.000Z';

async function fingerprint(): Promise<Record<string, string>> {
  const db = getDb();
  const tables = await db.queryAll<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'audit_logs' ORDER BY name`);
  const out: Record<string, string> = {};
  for (const { name } of tables) {
    const rows = await db.queryAll<Record<string, unknown>>(`SELECT * FROM "${name}"`);
    out[name] = crypto.createHash('sha256').update(JSON.stringify(rows.map((r) => JSON.stringify(r)).sort())).digest('hex');
  }
  return out;
}
const changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys(b).filter((t) => a[t] !== b[t]).sort();

async function addDiag(id: string, kind: string, status: string, validUntil: string | null = null) {
  await getDb().execute(
    `INSERT INTO property_diagnostics (id, case_id, property_id, kind, status, issued_at, valid_until, created_at, updated_at) VALUES (?, ?, 'prop-2', ?, ?, NULL, ?, ?, ?)`,
    [id, VENTE, kind, status, validUntil, NOW, NOW]
  );
}
async function addCondition(id: string, kind: string, status: string, due: string) {
  await getDb().execute(`INSERT INTO sale_conditions (id, case_id, kind, status, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, VENTE, kind, status, due, NOW, NOW]);
}
async function addMilestone(id: string, kind: string, due: string, doneAt: string | null) {
  await getDb().execute(`INSERT INTO sale_milestones (id, case_id, kind, due_date, done_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, VENTE, kind, due, doneAt, NOW, NOW]);
}

async function seedSaleTracking() {
  await addDiag('dg-dpe', 'DPE', 'RECEIVED', FUTURE); // OK
  await addDiag('dg-ami', 'AMIANTE', 'MISSING'); // MISSING
  await addDiag('dg-plo', 'PLOMB', 'RECEIVED', PAST); // EXPIRED
  await addDiag('dg-gaz', 'GAZ', 'REJECTED'); // REJECTED
  await addCondition('cd-pret', 'PRET', 'PENDING', PAST); // OVERDUE
  await addCondition('cd-urb', 'URBANISME', 'PENDING', FUTURE); // ON_TRACK
  await addCondition('cd-pre', 'PURGE_PREEMPTION', 'FULFILLED', PAST); // CLOSED
  await addCondition('cd-soon', 'AUTRE', 'PENDING', addDays(3)); // DUE_SOON
  await addMilestone('ms-comp', 'COMPROMIS', PAST, '2000-01-02'); // DONE
  await addMilestone('ms-sign', 'SIGNATURE_ACTE', PAST, null); // OVERDUE
}

// --- Domaine : tout est calculé côté serveur ---

test('états calculés : diagnostics, échéances (bornes), dates', () => {
  const today = '2026-11-18';
  assert.equal(diagnosticState('MISSING', null, today), 'MISSING');
  assert.equal(diagnosticState('REJECTED', null, today), 'REJECTED');
  assert.equal(diagnosticState('RECEIVED', null, today), 'OK');
  assert.equal(diagnosticState('RECEIVED', '2026-11-18', today), 'OK', 'valide le jour même');
  assert.equal(diagnosticState('RECEIVED', '2026-11-17', today), 'EXPIRED');

  assert.equal(dueState('2026-11-17', today).state, 'OVERDUE');
  assert.equal(dueState('2026-11-17', today).daysOverdue, 1);
  assert.equal(dueState('2026-11-18', today).state, 'DUE_SOON', 'échéance aujourd’hui : pas un retard');
  assert.equal(dueState(`2026-11-${18 + DUE_SOON_DAYS}`, today).state, 'DUE_SOON');
  assert.equal(dueState(`2026-11-${18 + DUE_SOON_DAYS + 1}`, today).state, 'ON_TRACK');

  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 2, 'année bissextile');
  assert.equal(todayIso(new Date('2026-11-18T23:59:59Z')), '2026-11-18');
  assert.equal(isIsoDate('2026-11-18'), true);
  for (const bad of ['2026-13-01', '2026-02-30', '18/11/2026', '', null, 20261118]) assert.equal(isIsoDate(bad), false, String(bad));
});

// --- Registre : filtre caseType ---

test('filtre caseType : les 5 outils immobilier seulement pour vente, jamais pour succession/indivision, et inversement', () => {
  const names = (t?: Parameters<typeof listHermesTools>[0]) => listHermesTools(t).map((x) => x.name);
  for (const n of IMMO_ALL) assert.ok(names('vente').includes(n), `vente : ${n}`);
  for (const n of SUCCESSION_ONLY) assert.ok(!names('vente').includes(n), `vente ne doit pas avoir ${n}`);
  for (const type of ['succession', 'indivision', 'transmission', 'patrimoine'] as const) {
    for (const n of IMMO_ALL) assert.ok(!names(type).includes(n), `${type} ne doit pas avoir ${n}`);
  }
  for (const type of ['succession', 'indivision'] as const) for (const n of SUCCESSION_ONLY) assert.ok(names(type).includes(n));
  assert.equal(new Set(names('vente')).size, names('vente').length);
  for (const t of listHermesTools('vente')) {
    assert.equal((HERMES_FORBIDDEN_TOOL_NAMES as readonly string[]).includes(t.name), false);
    if (t.kind === 'propose') assert.doesNotMatch(t.name, /status|transmi|sale|proof|validate|delete/i);
    else assert.match(t.name, /^(get|list)_/);
  }
});

test('un outil immobilier est refusé sur un dossier succession/indivision, un outil succession sur une vente', async () => {
  for (const n of IMMO_ALL) await assert.rejects(() => call('case-gp-001', n, {}), /Outil inconnu/, n);
  for (const n of SUCCESSION_ONLY) await assert.rejects(() => call(VENTE, n, n === 'propose_blocker_flag' ? { reason: 'MISSING_IDENTITY' } : {}), /Outil inconnu/, n);
});

test('prompt : le bloc immobilier est ajouté pour vente seulement', () => {
  const sys = (t?: Parameters<typeof buildMessages>[1]) => buildMessages([], t)[0].content;
  assert.match(sys('vente'), /Domaine : vente immobilière/);
  assert.match(sys('vente'), /propose_condition_overdue/);
  assert.doesNotMatch(sys('succession'), /Domaine : vente/);
  assert.doesNotMatch(sys('vente'), /Domaine : succession/);
});

// --- Outils de lecture ---

test('outils de lecture : aucune table ne change, refs Bn/Cn/Mn, états calculés par le serveur, aucun libellé de bien', async () => {
  for (const name of IMMO_READ) {
    const before = await fingerprint();
    const r = await call(VENTE, name);
    assert.deepEqual(changed(before, await fingerprint()), [], name);
    assert.doesNotMatch(r.output, /Terrain agricole|Section D|Morne|Marc-Antoine|@/, name);
  }
  const diag = JSON.parse((await call(VENTE, 'get_diagnostics_status')).output) as {
    properties: Array<{ ref: string; diagnostics: Array<{ kind: string; state: string }> }>;
    summary: Record<string, number>;
  };
  assert.equal(diag.properties[0].ref, 'B1');
  const byKind = Object.fromEntries(diag.properties[0].diagnostics.map((d) => [d.kind, d.state]));
  assert.deepEqual(byKind, { DPE: 'OK', AMIANTE: 'MISSING', PLOMB: 'EXPIRED', GAZ: 'REJECTED' });
  assert.deepEqual(diag.summary, { ok: 1, missing: 1, rejected: 1, expired: 1 });

  const conds = JSON.parse((await call(VENTE, 'get_sale_conditions')).output) as { conditions: Array<{ ref: string; kind: string; state: string; daysOverdue: number }> };
  const cState = Object.fromEntries(conds.conditions.map((c) => [c.kind, c.state]));
  assert.deepEqual(cState, { PRET: 'OVERDUE', PURGE_PREEMPTION: 'CLOSED', AUTRE: 'DUE_SOON', URBANISME: 'ON_TRACK' });
  assert.ok(conds.conditions.find((c) => c.kind === 'PRET')!.daysOverdue > 9000, 'retard calculé côté serveur');
  assert.match(conds.conditions[0].ref, /^C\d+$/);

  const miles = JSON.parse((await call(VENTE, 'get_sale_milestones')).output) as { milestones: Array<{ ref: string; kind: string; state: string }> };
  assert.deepEqual(Object.fromEntries(miles.milestones.map((m) => [m.kind, m.state])), { COMPROMIS: 'DONE', SIGNATURE_ACTE: 'OVERDUE' });
  assert.match(miles.milestones[0].ref, /^M\d+$/);
});

// --- propose_diagnostic_missing ---

test('propose_diagnostic_missing : accepté quand le motif est l’état réel, refusé sinon', async () => {
  for (const [kind, reason] of [['AMIANTE', 'MISSING'], ['PLOMB', 'EXPIRED'], ['GAZ', 'REJECTED']] as const) {
    const r = JSON.parse((await call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind, reason })).output) as { created: boolean };
    assert.equal(r.created, true, `${kind}/${reason}`);
  }
  await assert.rejects(() => call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'DPE', reason: 'MISSING' }), /MISSING refusé pour DPE : l’état réel est OK \(aucune alerte justifiée\)/);
  await assert.rejects(() => call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'AMIANTE', reason: 'EXPIRED' }), /EXPIRED refusé pour AMIANTE : l’état réel est MISSING/);
  await assert.rejects(() => call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'ERP', reason: 'MISSING' }), /Aucun suivi du diagnostic ERP/);
  await assert.rejects(() => call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B9', kind: 'DPE', reason: 'MISSING' }), /propertyRef inconnue/);
  await assert.rejects(() => call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'libre', reason: 'MISSING' }), /kind doit être dans/);
  await assert.rejects(() => call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'DPE', reason: 'libre' }), /reason doit être dans/);
});

test('propose_diagnostic_missing : seule hermes_actions change, doublon ouvert ignoré, payload sans texte libre', async () => {
  await addDiag('dg-ele', 'ELECTRICITE', 'MISSING');
  const before = await fingerprint();
  const first = JSON.parse((await call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'ELECTRICITE', reason: 'MISSING' })).output) as { id: string; created: boolean };
  assert.equal(first.created, true);
  assert.deepEqual(changed(before, await fingerprint()), ['hermes_actions']);
  const row = await getDb().queryOne<{ action_type: string; status: string; payload_json: string }>('SELECT action_type, status, payload_json FROM hermes_actions WHERE id = ?', [first.id]);
  assert.equal(row!.action_type, 'DIAGNOSTIC_ALERT');
  assert.equal(row!.status, 'PROPOSED');
  assert.deepEqual(JSON.parse(row!.payload_json), { diagnosticId: 'dg-ele', propertyId: 'prop-2', kind: 'ELECTRICITE', reason: 'MISSING' });
  const dup = JSON.parse((await call(VENTE, 'propose_diagnostic_missing', { propertyRef: 'B1', kind: 'ELECTRICITE', reason: 'MISSING' })).output) as { created: boolean; reason?: string };
  assert.equal(dup.created, false);
  assert.equal(dup.reason, 'OPEN_PROPOSAL_EXISTS');
});

// --- propose_condition_overdue ---

async function refOf(kind: string, tool: 'get_sale_conditions' | 'get_sale_milestones'): Promise<string> {
  const out = JSON.parse((await call(VENTE, tool)).output) as Record<string, Array<{ ref: string; kind: string }>>;
  return Object.values(out).flat().find((x) => typeof x === 'object' && (x as { kind?: string }).kind === kind)!.ref;
}

test('propose_condition_overdue : accepté seulement pour OVERDUE, recalculé côté serveur', async () => {
  const prêt = await refOf('PRET', 'get_sale_conditions');
  const signature = await refOf('SIGNATURE_ACTE', 'get_sale_milestones');
  assert.equal((JSON.parse((await call(VENTE, 'propose_condition_overdue', { ref: prêt })).output) as { created: boolean }).created, true);
  assert.equal((JSON.parse((await call(VENTE, 'propose_condition_overdue', { ref: signature })).output) as { created: boolean }).created, true);

  const refused: Array<[string, RegExp]> = [
    [await refOf('URBANISME', 'get_sale_conditions'), /l’état réel est ON_TRACK, pas OVERDUE/],
    [await refOf('PURGE_PREEMPTION', 'get_sale_conditions'), /l’état réel est CLOSED/],
    [await refOf('AUTRE', 'get_sale_conditions'), /l’état réel est DUE_SOON/],
    [await refOf('COMPROMIS', 'get_sale_milestones'), /l’état réel est DONE/],
  ];
  for (const [ref, pattern] of refused) await assert.rejects(() => call(VENTE, 'propose_condition_overdue', { ref }), pattern, ref);
  await assert.rejects(() => call(VENTE, 'propose_condition_overdue', { ref: 'C99' }), /ref inconnue/);
  await assert.rejects(() => call(VENTE, 'propose_condition_overdue', { ref: 'D1' }), /ref inconnue/);
  await assert.rejects(() => call(VENTE, 'propose_condition_overdue', {}), /ref inconnue/);
});

test('propose_condition_overdue : seule hermes_actions change et le payload ne contient aucun texte libre', async () => {
  const rows = await getDb().queryAll<{ action_type: string; payload_json: string }>(`SELECT action_type, payload_json FROM hermes_actions WHERE case_id = ? AND action_type = 'DEADLINE_ALERT'`, [VENTE]);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    const p = JSON.parse(r.payload_json) as Record<string, unknown>;
    assert.deepEqual(Object.keys(p).sort(), ['itemId', 'itemType', 'kind']);
    assert.ok(p.itemType === 'CONDITION' || p.itemType === 'MILESTONE');
  }
  // Une échéance qui passe en retard : la proposition ne change rien d'autre que hermes_actions.
  await addCondition('cd-late2', 'AUTRE', 'PENDING', PAST);
  const ref = (JSON.parse((await call(VENTE, 'get_sale_conditions')).output) as { conditions: Array<{ ref: string; kind: string; state: string; daysOverdue: number }> }).conditions
    .filter((c) => c.kind === 'AUTRE' && c.state === 'OVERDUE')[0].ref;
  const before = await fingerprint();
  await call(VENTE, 'propose_condition_overdue', { ref });
  assert.deepEqual(changed(before, await fingerprint()), ['hermes_actions']);
});

// --- Boucle : un refus revient au modèle ---

test('boucle : un motif faux est refusé, le modèle reçoit l’état réel et peut se corriger', async () => {
  let seen = false;
  const script: HermesScript = ({ transcript, stepIndex }) => {
    if (stepIndex === 0) return { toolCalls: [{ name: 'propose_diagnostic_missing', input: { propertyRef: 'B1', kind: 'DPE', reason: 'MISSING' } }] };
    if (stepIndex === 1) {
      seen = transcript.some((m) => m.role === 'tool_result' && /l’état réel est OK/.test(m.content));
      return { done: true };
    }
    return { done: true };
  };
  const r = await runHermesForCase({ caseId: VENTE, model: new FakeHermesModel(script) });
  assert.equal(seen, true);
  assert.equal(r.status, 'completed');
});
