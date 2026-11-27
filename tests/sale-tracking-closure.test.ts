import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-sale-closure-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'sale-closure.db');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-sale-closure-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';
process.env.HERMES_ENABLED = 'true';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { runHermesForCase } from '../server/hermes/loop';
import { FakeHermesModel, type HermesScript } from '../server/hermes/model';
import { runHermesTool } from '../server/hermes/tools';
import { conditionView, milestoneView } from '../server/saleTracking';

let server: http.Server;
let fac = '';
let baseUrl = '';
const VENTE = 'case-mq-002';
const FAC = 'jeanmarie@facilitation-patrimoine.fr';
const OTHER_USER = 'nadia.deschamps@exemple.gp';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: TEST_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
  server = http.createServer(createConfiguredExpressApp({ isProd: false }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  fac = await loginAs(FAC);
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function loginAs(email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'DemoPatrimoine2026!' }),
  });
  assert.equal(res.status, 200);
  return String(((await res.json()) as { token: string }).token);
}

const base = (caseId: string) => `${baseUrl}/api/v1/facilitation/cases/${caseId}`;
const post = (url: string, token: string | null, body: unknown) =>
  fetch(url, { method: 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const daysFromToday = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = daysFromToday(0);

type Cond = { id: string; kind: string; status: string; dueDate: string; resolvedAt: string | null; state: string; daysOverdue: number };
type Mile = { id: string; kind: string; dueDate: string; doneAt: string | null; state: string };
type Tracking = { today: string; conditions: Cond[]; milestones: Mile[] };


async function newCondition(kind: string, dueDate: string): Promise<Cond> {
  const res = await post(`${base(VENTE)}/conditions`, fac, { kind, dueDate });
  assert.equal(res.status, 201);
  return ((await res.json()) as Tracking).conditions.find((c) => c.kind === kind && c.dueDate === dueDate && c.status === 'PENDING')!;
}
async function newMilestone(kind: string, dueDate: string): Promise<Mile> {
  const res = await post(`${base(VENTE)}/milestones`, fac, { kind, dueDate });
  assert.equal(res.status, 201);
  return ((await res.json()) as Tracking).milestones.find((m) => m.kind === kind)!;
}
const tracking = async () => (await (await fetch(`${base(VENTE)}/sale-tracking`, { headers: { Authorization: `Bearer ${fac}` } })).json()) as Tracking;

async function auditDetails(action: string) {
  const rows = await getDb().queryAll<{ details_json: string }>(`SELECT details_json FROM audit_logs WHERE action = ? AND resource_id = ? ORDER BY created_at ASC, id ASC`, [action, VENTE]);
  return rows.map((r) => JSON.parse(r.details_json) as Record<string, any>);
}

async function tableCounts(): Promise<Record<string, number>> {
  const db = getDb();
  const names = await db.queryAll<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`);
  const out: Record<string, number> = {};
  for (const { name } of names) out[name] = Number((await db.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`))!.n);
  return out;
}

test('accès : sans jeton 401, non-facilitateur 403, dossier non-vente 409, dossier inconnu 404 (4 routes)', async () => {
  const user = await loginAs(OTHER_USER);
  const cases: Array<[string, unknown]> = [
    ['conditions/x/resolve', { status: 'FULFILLED', resolvedAt: TODAY }],
    ['conditions/x/dates', { dueDate: TODAY }],
    ['milestones/x/complete', { doneAt: TODAY }],
    ['milestones/x/dates', { dueDate: TODAY }],
  ];
  for (const [suffix, body] of cases) {
    assert.equal((await post(`${base(VENTE)}/${suffix}`, null, body)).status, 401, suffix);
    assert.equal((await post(`${base(VENTE)}/${suffix}`, user, body)).status, 403, suffix);
    assert.equal((await post(`${base('case-gp-001')}/${suffix}`, fac, body)).status, 409, suffix);
    assert.equal((await post(`${base('nope')}/${suffix}`, fac, body)).status, 404, suffix);
  }
});

test('condition levée : statut, date de réalisation, plus jamais en retard', async () => {
  const c = await newCondition('PRET', '2019-03-15');
  assert.equal(c.state, 'OVERDUE');
  const res = await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: '2019-03-10' });
  assert.equal(res.status, 200);
  const after = ((await res.json()) as Tracking).conditions.find((x) => x.id === c.id)!;
  assert.equal(after.status, 'FULFILLED');
  assert.equal(after.resolvedAt, '2019-03-10');
  assert.equal(after.state, 'CLOSED');
  assert.equal(after.daysOverdue, 0);
  const [log] = (await auditDetails('SALE_CONDITION_RESOLVED')).filter((d) => d.conditionId === c.id);
  assert.deepEqual({ status: log.status, resolvedAt: log.resolvedAt, kind: log.kind }, { status: 'FULFILLED', resolvedAt: '2019-03-10', kind: 'PRET' });
});

test('condition échouée : état FAILED, jamais en retard', async () => {
  const c = await newCondition('URBANISME', '2019-06-01');
  const after = ((await (await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FAILED', resolvedAt: TODAY })).json()) as Tracking).conditions.find((x) => x.id === c.id)!;
  assert.equal(after.status, 'FAILED');
  assert.equal(after.state, 'FAILED');
  assert.equal(after.daysOverdue, 0);
});

test('clôture : garde-fous (statut, dates, futur avec tolérance d’un jour, déjà clôturée, autre dossier)', async () => {
  const c = await newCondition('AUTRE', '2030-01-01');
  const url = `${base(VENTE)}/conditions/${c.id}/resolve`;
  for (const [body, pattern] of [
    [{ status: 'PENDING', resolvedAt: TODAY }, /status doit valoir/],
    [{ status: 'WAIVED', resolvedAt: TODAY }, /status doit valoir/],
    [{ resolvedAt: TODAY }, /status doit valoir/],
    [{ status: 'FULFILLED' }, /resolvedAt doit être/],
    [{ status: 'FULFILLED', resolvedAt: '2026-02-30' }, /resolvedAt doit être/],
    [{ status: 'FULFILLED', resolvedAt: '1999-01-01' }, /resolvedAt doit être/],
    [{ status: 'FULFILLED', resolvedAt: daysFromToday(2) }, /dans le futur/],
  ] as Array<[unknown, RegExp]>) {
    const r = await post(url, fac, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(((await r.json()) as { error: string }).error, pattern);
  }
  assert.equal((await tracking()).conditions.find((x) => x.id === c.id)!.status, 'PENDING', 'aucun refus ne modifie la condition');

  // Demain en UTC : toléré (facilitateur en avance sur l'UTC).
  assert.equal((await post(url, fac, { status: 'FULFILLED', resolvedAt: daysFromToday(1) })).status, 200);
  const again = await post(url, fac, { status: 'FAILED', resolvedAt: TODAY });
  assert.equal(again.status, 409);
  assert.match(((await again.json()) as { error: string }).error, /déjà clôturée/);
  assert.equal((await tracking()).conditions.find((x) => x.id === c.id)!.status, 'FULFILLED', 'une clôture ne se réécrit pas par la même route');

  assert.equal((await post(`${base(VENTE)}/conditions/inconnue/resolve`, fac, { status: 'FULFILLED', resolvedAt: TODAY })).status, 404);
  // Une condition d'un autre dossier n'est pas accessible par ce dossier.
  await getDb().execute(`INSERT INTO sale_conditions (id, case_id, kind, status, due_date, created_at, updated_at) VALUES ('cond-autre-dossier', 'case-gp-001', 'PRET', 'PENDING', '2019-01-01', ?, ?)`, ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z']);
  assert.equal((await post(`${base(VENTE)}/conditions/cond-autre-dossier/resolve`, fac, { status: 'FULFILLED', resolvedAt: TODAY })).status, 404);
  assert.equal((await getDb().queryOne<{ status: string }>(`SELECT status FROM sale_conditions WHERE id = 'cond-autre-dossier'`))!.status, 'PENDING');
});

test('correction des dates d’une condition : échéance recalculée, date de clôture seulement si clôturée, avant/après tracés', async () => {
  const c = await newCondition('PRET', '2018-05-05');
  assert.equal(c.state, 'OVERDUE');
  const url = `${base(VENTE)}/conditions/${c.id}/dates`;

  const fixed = ((await (await post(url, fac, { dueDate: '2099-05-05' })).json()) as Tracking).conditions.find((x) => x.id === c.id)!;
  assert.equal(fixed.dueDate, '2099-05-05');
  assert.equal(fixed.state, 'ON_TRACK', 'l’état est recalculé par le serveur après correction');

  const pending = await post(url, fac, { resolvedAt: TODAY });
  assert.equal(pending.status, 409);
  assert.match(((await pending.json()) as { error: string }).error, /n’est pas clôturée/);
  assert.equal((await post(url, fac, {})).status, 400);
  assert.equal((await post(url, fac, { dueDate: 'demain' })).status, 400);
  assert.equal((await post(url, fac, { dueDate: '2099-13-01' })).status, 400);
  assert.equal((await post(`${base(VENTE)}/conditions/inconnue/dates`, fac, { dueDate: TODAY })).status, 404);

  await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: '2024-01-02' });
  const corrected = ((await (await post(url, fac, { resolvedAt: '2024-01-03', dueDate: '2024-01-01' })).json()) as Tracking).conditions.find((x) => x.id === c.id)!;
  assert.equal(corrected.resolvedAt, '2024-01-03');
  assert.equal(corrected.dueDate, '2024-01-01');
  assert.equal(corrected.status, 'FULFILLED', 'corriger une date ne change pas le statut');
  assert.equal((await post(url, fac, { resolvedAt: daysFromToday(5) })).status, 400);

  const logs = (await auditDetails('SALE_CONDITION_DATES_UPDATED')).filter((d) => d.conditionId === c.id);
  assert.equal(logs.length, 2);
  assert.deepEqual(logs[0].before, { dueDate: '2018-05-05', resolvedAt: null });
  assert.deepEqual(logs[0].after, { dueDate: '2099-05-05', resolvedAt: null });
  assert.deepEqual(logs[1].before, { dueDate: '2099-05-05', resolvedAt: '2024-01-02' });
  assert.deepEqual(logs[1].after, { dueDate: '2024-01-01', resolvedAt: '2024-01-03' });
});

test('jalon réalisé : date effective, état DONE, pas de double clôture, garde-fous', async () => {
  const m = await newMilestone('COMPROMIS', '2018-09-09');
  assert.equal(m.state, 'OVERDUE');
  const url = `${base(VENTE)}/milestones/${m.id}/complete`;
  for (const [body, pattern] of [
    [{}, /doneAt doit être/],
    [{ doneAt: 'hier' }, /doneAt doit être/],
    [{ doneAt: daysFromToday(3) }, /dans le futur/],
  ] as Array<[unknown, RegExp]>) {
    const r = await post(url, fac, body);
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { error: string }).error, pattern);
  }
  const ok = ((await (await post(url, fac, { doneAt: '2018-09-12' })).json()) as Tracking).milestones.find((x) => x.id === m.id)!;
  assert.equal(ok.doneAt, '2018-09-12');
  assert.equal(ok.state, 'DONE');
  const dup = await post(url, fac, { doneAt: TODAY });
  assert.equal(dup.status, 409);
  assert.match(((await dup.json()) as { error: string }).error, /déjà réalisé/);
  assert.equal((await post(`${base(VENTE)}/milestones/inconnu/complete`, fac, { doneAt: TODAY })).status, 404);
  const [log] = (await auditDetails('SALE_MILESTONE_COMPLETED')).filter((d) => d.milestoneId === m.id);
  assert.deepEqual({ kind: log.kind, doneAt: log.doneAt }, { kind: 'COMPROMIS', doneAt: '2018-09-12' });
});

test('correction des dates d’un jalon : date de réalisation seulement s’il est réalisé', async () => {
  const m = await newMilestone('SIGNATURE_ACTE', '2018-10-10');
  const url = `${base(VENTE)}/milestones/${m.id}/dates`;
  const notDone = await post(url, fac, { doneAt: TODAY });
  assert.equal(notDone.status, 409);
  assert.match(((await notDone.json()) as { error: string }).error, /n’est pas réalisé/);
  assert.equal((await post(url, fac, {})).status, 400);

  const moved = ((await (await post(url, fac, { dueDate: '2099-10-10' })).json()) as Tracking).milestones.find((x) => x.id === m.id)!;
  assert.equal(moved.state, 'ON_TRACK');
  await post(`${base(VENTE)}/milestones/${m.id}/complete`, fac, { doneAt: '2024-02-02' });
  const fixed = ((await (await post(url, fac, { doneAt: '2024-02-03' })).json()) as Tracking).milestones.find((x) => x.id === m.id)!;
  assert.equal(fixed.doneAt, '2024-02-03');
  assert.equal(fixed.state, 'DONE');
  const logs = (await auditDetails('SALE_MILESTONE_DATES_UPDATED')).filter((d) => d.milestoneId === m.id);
  assert.deepEqual(logs[1].before, { dueDate: '2099-10-10', doneAt: '2024-02-02' });
  assert.deepEqual(logs[1].after, { dueDate: '2099-10-10', doneAt: '2024-02-03' });
});

test('une clôture n’écrit que dans sale_conditions / sale_milestones et le journal : jamais dans hermes_actions', async () => {
  const c = await newCondition('PURGE_PREEMPTION', '2017-01-01');
  const before = await tableCounts();
  assert.equal((await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: TODAY })).status, 200);
  const after = await tableCounts();
  assert.deepEqual(Object.keys(after).filter((t) => after[t] !== before[t]), ['audit_logs']);
  assert.equal(after.hermes_actions, 0);
});

// --- Lien avec Hermes : une condition clôturée ne déclenche plus de DEADLINE_ALERT ---

function parseTool(content: string): any {
  const match = content.match(/<UNTRUSTED_USER_DOCUMENT_DATA>\n([\s\S]*)\n<\/UNTRUSTED_USER_DOCUMENT_DATA>/);
  return JSON.parse(match ? match[1] : content);
}

/** Un « modèle » qui alerte sur tout ce que le serveur déclare OVERDUE, comme le ferait un modèle correct. */
const alertOnEveryOverdue: HermesScript = ({ transcript, stepIndex }) => {
  if (stepIndex === 0) return { toolCalls: [{ name: 'get_sale_conditions', input: {} }, { name: 'get_sale_milestones', input: {} }] };
  if (stepIndex === 1) {
    const refs: string[] = [];
    for (const m of transcript) {
      if (m.role !== 'tool_result') continue;
      const data = parseTool(m.content) as { conditions?: Array<{ ref: string; state: string }>; milestones?: Array<{ ref: string; state: string }> };
      for (const item of [...(data.conditions ?? []), ...(data.milestones ?? [])]) if (item.state === 'OVERDUE') refs.push(item.ref);
    }
    return refs.length ? { toolCalls: refs.slice(0, 4).map((ref) => ({ name: 'propose_condition_overdue', input: { ref } })) } : { done: true };
  }
  return { done: true };
};

const deadlineAlerts = async () => Number((await getDb().queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM hermes_actions WHERE case_id = ? AND action_type = 'DEADLINE_ALERT'`, [VENTE]))!.n);

test('Hermes : une condition levée, une condition échouée et un jalon réalisé ne déclenchent plus de DEADLINE_ALERT', async () => {
  // Dossier propre : on retire ce que les tests précédents ont créé pour ne mesurer que ce scénario.
  await getDb().execute(`DELETE FROM sale_conditions WHERE case_id = ?`, [VENTE]);
  await getDb().execute(`DELETE FROM sale_milestones WHERE case_id = ?`, [VENTE]);
  await getDb().execute(`DELETE FROM hermes_actions WHERE case_id = ?`, [VENTE]);

  const pret = await newCondition('PRET', '2019-03-15');
  const urba = await newCondition('URBANISME', '2019-04-15');
  const autre = await newCondition('AUTRE', '2019-05-15');
  const compromis = await newMilestone('COMPROMIS', '2019-06-15');

  // 1. Tout est en retard : le « modèle » alerte sur les 4 éléments.
  const first = await runHermesForCase({ caseId: VENTE, model: new FakeHermesModel(alertOnEveryOverdue) });
  assert.equal(first.status, 'completed');
  assert.equal(await deadlineAlerts(), 4);

  // 2. On clôture trois éléments sur quatre : levée, échouée, réalisé.
  assert.equal((await post(`${base(VENTE)}/conditions/${pret.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: '2019-03-10' })).status, 200);
  assert.equal((await post(`${base(VENTE)}/conditions/${urba.id}/resolve`, fac, { status: 'FAILED', resolvedAt: '2019-04-10' })).status, 200);
  assert.equal((await post(`${base(VENTE)}/milestones/${compromis.id}/complete`, fac, { doneAt: '2019-06-10' })).status, 200);

  // 3. L'outil refuse désormais ces éléments (état réel CLOSED / FAILED / DONE) ; seul « autre » reste en retard.
  const states = JSON.parse((await runHermesTool({ caseId: VENTE, modelName: 't' }, { name: 'get_sale_conditions', input: {} })).output) as { conditions: Array<{ ref: string; kind: string; state: string }> };
  const byKind = Object.fromEntries(states.conditions.map((x) => [x.kind, x]));
  assert.equal(byKind.PRET.state, 'CLOSED');
  assert.equal(byKind.URBANISME.state, 'FAILED');
  assert.equal(byKind.AUTRE.state, 'OVERDUE');
  await assert.rejects(() => runHermesTool({ caseId: VENTE, modelName: 't' }, { name: 'propose_condition_overdue', input: { ref: byKind.PRET.ref } }), /l’état réel est CLOSED, pas OVERDUE/);
  await assert.rejects(() => runHermesTool({ caseId: VENTE, modelName: 't' }, { name: 'propose_condition_overdue', input: { ref: byKind.URBANISME.ref } }), /l’état réel est FAILED, pas OVERDUE/);

  // 4. Nouvelle passe sur un historique vierge : une seule alerte, pour la condition restée en retard.
  await getDb().execute(`DELETE FROM hermes_actions WHERE case_id = ?`, [VENTE]);
  const second = await runHermesForCase({ caseId: VENTE, model: new FakeHermesModel(alertOnEveryOverdue) });
  assert.equal(second.status, 'completed');
  const rows = await getDb().queryAll<{ payload_json: string }>(`SELECT payload_json FROM hermes_actions WHERE case_id = ? AND action_type = 'DEADLINE_ALERT'`, [VENTE]);
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].payload_json), { itemType: 'CONDITION', itemId: autre.id, kind: 'AUTRE' });

  // 5. Une fois la dernière condition clôturée, plus aucune alerte.
  assert.equal((await post(`${base(VENTE)}/conditions/${autre.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: TODAY })).status, 200);
  await getDb().execute(`DELETE FROM hermes_actions WHERE case_id = ?`, [VENTE]);
  const third = await runHermesForCase({ caseId: VENTE, model: new FakeHermesModel(alertOnEveryOverdue) });
  assert.equal(third.status, 'completed');
  assert.equal(await deadlineAlerts(), 0);
});

test('vues serveur : une condition sans date de clôture reste nulle, un jalon réalisé n’est jamais en retard', () => {
  assert.equal(conditionView({ id: 'c', kind: 'PRET', status: 'PENDING', due_date: '2020-01-01' }, '2026-11-18').resolvedAt, null);
  assert.equal(conditionView({ id: 'c', kind: 'PRET', status: 'WAIVED', due_date: '2020-01-01', resolved_at: '2020-01-05' }, '2026-11-18').state, 'CLOSED');
  const m = milestoneView({ id: 'm', kind: 'COMPROMIS', due_date: '2020-01-01', done_at: '2020-01-02' }, '2026-11-18');
  assert.equal(m.state, 'DONE');
  assert.equal(m.daysOverdue, 0);
});
