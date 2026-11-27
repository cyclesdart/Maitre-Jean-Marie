import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-sale-corrections-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'sale-corrections.db');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-sale-corrections-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';
process.env.HERMES_ENABLED = 'true';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { runHermesForCase } from '../server/hermes/loop';
import { FakeHermesModel, type HermesScript } from '../server/hermes/model';
import { runHermesTool } from '../server/hermes/tools';

let server: http.Server;
let baseUrl = '';
let fac = '';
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
const call = (method: 'POST' | 'DELETE', url: string, token: string | null, body?: unknown) =>
  fetch(url, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const post = (url: string, token: string | null, body?: unknown) => call('POST', url, token, body ?? {});
const del = (url: string, token: string | null) => call('DELETE', url, token);

const TODAY = new Date().toISOString().slice(0, 10);

type Cond = { id: string; kind: string; status: string; dueDate: string; resolvedAt: string | null; state: string };
type Mile = { id: string; kind: string; dueDate: string; doneAt: string | null; state: string };
type Diag = { id: string; kind: string; status: string; state: string; issuedAt: string | null; validUntil: string | null };
type Tracking = { conditions: Cond[]; milestones: Mile[]; diagnostics: Diag[] };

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

async function audit(action: string) {
  const rows = await getDb().queryAll<{ details_json: string }>(`SELECT details_json FROM audit_logs WHERE action = ? AND resource_id = ? ORDER BY created_at ASC, id ASC`, [action, VENTE]);
  return rows.map((r) => JSON.parse(r.details_json) as Record<string, any>);
}

async function counts(): Promise<Record<string, number>> {
  const db = getDb();
  const names = await db.queryAll<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`);
  const out: Record<string, number> = {};
  for (const { name } of names) out[name] = Number((await db.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`))!.n);
  return out;
}

test('accès : sans jeton 401, non-facilitateur 403, dossier non-vente 409, inconnu 404 (routes de correction)', async () => {
  const user = await loginAs(OTHER_USER);
  const routes: Array<['POST' | 'DELETE', string]> = [
    ['POST', 'conditions/x/reopen'],
    ['POST', 'milestones/x/reopen'],
    ['DELETE', 'conditions/x'],
    ['DELETE', 'milestones/x'],
  ];
  for (const [method, suffix] of routes) {
    assert.equal((await call(method, `${base(VENTE)}/${suffix}`, null)).status, 401, suffix);
    assert.equal((await call(method, `${base(VENTE)}/${suffix}`, user)).status, 403, suffix);
    assert.equal((await call(method, `${base('case-gp-001')}/${suffix}`, fac)).status, 409, suffix);
    assert.equal((await call(method, `${base('nope')}/${suffix}`, fac)).status, 404, suffix);
    assert.equal((await call(method, `${base(VENTE)}/${suffix}`, fac)).status, 404, `${suffix} : identifiant inconnu`);
  }
});

test('rouvrir une condition : levée ou échouée, retour à « en cours », date effacée, état recalculé, tracé', async () => {
  const c = await newCondition('PRET', '2019-03-15');
  assert.equal(c.state, 'OVERDUE');
  await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: '2019-03-10' });
  assert.equal((await tracking()).conditions.find((x) => x.id === c.id)!.state, 'CLOSED');

  const res = await post(`${base(VENTE)}/conditions/${c.id}/reopen`, fac);
  assert.equal(res.status, 200);
  const reopened = ((await res.json()) as Tracking).conditions.find((x) => x.id === c.id)!;
  assert.equal(reopened.status, 'PENDING');
  assert.equal(reopened.resolvedAt, null);
  assert.equal(reopened.state, 'OVERDUE', 'l’échéance dépassée est de nouveau un retard, calculé par le serveur');

  const again = await post(`${base(VENTE)}/conditions/${c.id}/reopen`, fac);
  assert.equal(again.status, 409);
  assert.match(((await again.json()) as { error: string }).error, /déjà en cours/);

  const [log] = (await audit('SALE_CONDITION_REOPENED')).filter((d) => d.conditionId === c.id);
  assert.deepEqual({ kind: log.kind, previousStatus: log.previousStatus, previousResolvedAt: log.previousResolvedAt }, { kind: 'PRET', previousStatus: 'FULFILLED', previousResolvedAt: '2019-03-10' });

  const failed = await newCondition('URBANISME', '2019-04-01');
  await post(`${base(VENTE)}/conditions/${failed.id}/resolve`, fac, { status: 'FAILED', resolvedAt: TODAY });
  assert.equal(((await (await post(`${base(VENTE)}/conditions/${failed.id}/reopen`, fac)).json()) as Tracking).conditions.find((x) => x.id === failed.id)!.status, 'PENDING');
});

test('rouvrir une condition d’un autre dossier : introuvable, et rien n’est modifié', async () => {
  await getDb().execute(`INSERT INTO sale_conditions (id, case_id, kind, status, due_date, resolved_at, created_at, updated_at) VALUES ('cond-ailleurs', 'case-gp-001', 'PRET', 'FULFILLED', '2019-01-01', '2019-01-02', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
  assert.equal((await post(`${base(VENTE)}/conditions/cond-ailleurs/reopen`, fac)).status, 404);
  assert.equal((await del(`${base(VENTE)}/conditions/cond-ailleurs`, fac)).status, 404);
  assert.deepEqual(await getDb().queryOne(`SELECT status, resolved_at FROM sale_conditions WHERE id = 'cond-ailleurs'`), { status: 'FULFILLED', resolved_at: '2019-01-02' });
});

test('rouvrir un jalon : retour à « non réalisé », date effacée, état recalculé, tracé', async () => {
  const m = await newMilestone('COMPROMIS', '2018-09-09');
  await post(`${base(VENTE)}/milestones/${m.id}/complete`, fac, { doneAt: '2018-09-12' });
  assert.equal((await tracking()).milestones.find((x) => x.id === m.id)!.state, 'DONE');

  const res = await post(`${base(VENTE)}/milestones/${m.id}/reopen`, fac);
  assert.equal(res.status, 200);
  const reopened = ((await res.json()) as Tracking).milestones.find((x) => x.id === m.id)!;
  assert.equal(reopened.doneAt, null);
  assert.equal(reopened.state, 'OVERDUE');

  const again = await post(`${base(VENTE)}/milestones/${m.id}/reopen`, fac);
  assert.equal(again.status, 409);
  assert.match(((await again.json()) as { error: string }).error, /n’est pas réalisé/);
  const [log] = (await audit('SALE_MILESTONE_REOPENED')).filter((d) => d.milestoneId === m.id);
  assert.deepEqual({ kind: log.kind, previousDoneAt: log.previousDoneAt }, { kind: 'COMPROMIS', previousDoneAt: '2018-09-12' });
});

test('supprimer une condition : disparaît du suivi, valeurs conservées au journal, pas de double suppression', async () => {
  const open = await newCondition('AUTRE', '2030-01-01');
  const closed = await newCondition('PURGE_PREEMPTION', '2030-02-02');
  await post(`${base(VENTE)}/conditions/${closed.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: '2030-01-15'.replace('2030', '2024') });

  for (const c of [open, closed]) {
    const res = await del(`${base(VENTE)}/conditions/${c.id}`, fac);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as Tracking).conditions.some((x) => x.id === c.id), false);
    assert.equal((await del(`${base(VENTE)}/conditions/${c.id}`, fac)).status, 404);
  }
  const logs = await audit('SALE_CONDITION_DELETED');
  const byId = Object.fromEntries(logs.map((d) => [d.conditionId, d]));
  assert.deepEqual({ kind: byId[open.id].kind, status: byId[open.id].status, dueDate: byId[open.id].dueDate, resolvedAt: byId[open.id].resolvedAt }, { kind: 'AUTRE', status: 'PENDING', dueDate: '2030-01-01', resolvedAt: null });
  assert.deepEqual({ kind: byId[closed.id].kind, status: byId[closed.id].status, resolvedAt: byId[closed.id].resolvedAt }, { kind: 'PURGE_PREEMPTION', status: 'FULFILLED', resolvedAt: '2024-01-15' });
});

test('supprimer un jalon : la suppression libère le type (un seul jalon par type), valeurs au journal', async () => {
  const m = await newMilestone('SIGNATURE_ACTE', '2031-05-05');
  assert.equal((await post(`${base(VENTE)}/milestones`, fac, { kind: 'SIGNATURE_ACTE', dueDate: '2031-06-06' })).status, 409, 'déjà enregistré');
  const res = await del(`${base(VENTE)}/milestones/${m.id}`, fac);
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as Tracking).milestones.some((x) => x.id === m.id), false);
  assert.equal((await del(`${base(VENTE)}/milestones/${m.id}`, fac)).status, 404);
  assert.equal((await post(`${base(VENTE)}/milestones`, fac, { kind: 'SIGNATURE_ACTE', dueDate: '2031-06-06' })).status, 201, 'le type est de nouveau disponible');
  const [log] = (await audit('SALE_MILESTONE_DELETED')).filter((d) => d.milestoneId === m.id);
  assert.deepEqual({ kind: log.kind, dueDate: log.dueDate, doneAt: log.doneAt }, { kind: 'SIGNATURE_ACTE', dueDate: '2031-05-05', doneAt: null });
});

test('diagnostic remis à « manquant » : statut et dates effacés, état recalculé, statut précédent tracé', async () => {
  const init = (await (await post(`${base(VENTE)}/sale-tracking/init`, fac)).json()) as Tracking & { created: number };
  const [dpe, plomb] = init.diagnostics;
  const status = (id: string) => `${base(VENTE)}/diagnostics/${id}/status`;

  const received = ((await (await post(status(dpe.id), fac, { status: 'RECEIVED', issuedAt: '2026-01-01', validUntil: '2099-12-31' })).json()) as Tracking).diagnostics.find((d) => d.id === dpe.id)!;
  assert.equal(received.state, 'OK');
  const reset = await post(status(dpe.id), fac, { status: 'MISSING' });
  assert.equal(reset.status, 200);
  const after = ((await reset.json()) as Tracking).diagnostics.find((d) => d.id === dpe.id)!;
  assert.deepEqual({ status: after.status, state: after.state, issuedAt: after.issuedAt, validUntil: after.validUntil }, { status: 'MISSING', state: 'MISSING', issuedAt: null, validUntil: null });

  await post(status(plomb.id), fac, { status: 'REJECTED' });
  assert.equal(((await (await post(status(plomb.id), fac, { status: 'MISSING' })).json()) as Tracking).diagnostics.find((d) => d.id === plomb.id)!.status, 'MISSING');

  assert.equal((await post(status(dpe.id), fac, { status: 'LIBRE' })).status, 400);
  assert.equal((await post(status('inconnu'), fac, { status: 'MISSING' })).status, 404);
  const logs = (await audit('DIAGNOSTIC_STATUS_UPDATED')).filter((d) => d.diagnosticId === dpe.id);
  assert.deepEqual(logs.map((d) => [d.previousStatus, d.status]), [['MISSING', 'RECEIVED'], ['RECEIVED', 'MISSING']]);
});

test('ces routes n’écrivent que dans les tables de suivi et le journal : jamais dans hermes_actions', async () => {
  const c = await newCondition('URBANISME', '2040-04-04');
  const before = await counts();
  assert.equal((await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: TODAY })).status, 200);
  assert.equal((await post(`${base(VENTE)}/conditions/${c.id}/reopen`, fac)).status, 200);
  assert.equal((await del(`${base(VENTE)}/conditions/${c.id}`, fac)).status, 200);
  const after = await counts();
  // La suppression retire une ligne de sale_conditions ; le journal gagne une ligne par action ; rien d'autre ne bouge.
  assert.deepEqual(Object.keys(after).filter((t) => after[t] !== before[t]).sort(), ['audit_logs', 'sale_conditions']);
  assert.equal(after.sale_conditions, before.sale_conditions - 1);
  assert.equal(after.audit_logs, before.audit_logs + 3);
  assert.equal(after.hermes_actions, before.hermes_actions);
});

// --- Lien avec Hermes ---

function parseTool(content: string): any {
  const match = content.match(/<UNTRUSTED_USER_DOCUMENT_DATA>\n([\s\S]*)\n<\/UNTRUSTED_USER_DOCUMENT_DATA>/);
  return JSON.parse(match ? match[1] : content);
}

/** Alerte sur tout ce que le serveur déclare OVERDUE, comme le ferait un modèle correct. */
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
const alertsFor = async () => (await getDb().queryAll<{ payload_json: string }>(`SELECT payload_json FROM hermes_actions WHERE case_id = ? AND action_type = 'DEADLINE_ALERT'`, [VENTE])).map((r) => JSON.parse(r.payload_json) as { itemId: string });
const hermesPass = () => runHermesForCase({ caseId: VENTE, model: new FakeHermesModel(alertOnEveryOverdue) });
const clearAlerts = () => getDb().execute(`DELETE FROM hermes_actions WHERE case_id = ?`, [VENTE]);

test('Hermes : rouvrir une condition en retard rétablit l’alerte ; supprimer une condition en retard la fait disparaître', async () => {
  await getDb().execute(`DELETE FROM sale_conditions WHERE case_id = ?`, [VENTE]);
  await getDb().execute(`DELETE FROM sale_milestones WHERE case_id = ?`, [VENTE]);
  await clearAlerts();

  const c = await newCondition('PRET', '2019-03-15');
  const m = await newMilestone('COMPROMIS', '2019-06-15');
  // Clôturés par erreur : aucune alerte.
  await post(`${base(VENTE)}/conditions/${c.id}/resolve`, fac, { status: 'FULFILLED', resolvedAt: '2019-03-10' });
  await post(`${base(VENTE)}/milestones/${m.id}/complete`, fac, { doneAt: '2019-06-10' });
  assert.equal((await hermesPass()).status, 'completed');
  assert.deepEqual(await alertsFor(), []);

  // Rouverts : les deux éléments sont de nouveau en retard, Hermes alerte.
  await post(`${base(VENTE)}/conditions/${c.id}/reopen`, fac);
  await post(`${base(VENTE)}/milestones/${m.id}/reopen`, fac);
  assert.equal((await hermesPass()).status, 'completed');
  assert.deepEqual((await alertsFor()).map((a) => a.itemId).sort(), [c.id, m.id].sort());

  // Saisis par erreur puis supprimés : plus d'alerte, et l'ancienne référence est refusée.
  const refBefore = (JSON.parse((await runHermesTool({ caseId: VENTE, modelName: 't' }, { name: 'get_sale_conditions', input: {} })).output) as { conditions: Array<{ ref: string }> }).conditions[0].ref;
  assert.equal((await del(`${base(VENTE)}/conditions/${c.id}`, fac)).status, 200);
  assert.equal((await del(`${base(VENTE)}/milestones/${m.id}`, fac)).status, 200);
  await clearAlerts();
  assert.equal((await hermesPass()).status, 'completed');
  assert.deepEqual(await alertsFor(), []);
  await assert.rejects(() => runHermesTool({ caseId: VENTE, modelName: 't' }, { name: 'propose_condition_overdue', input: { ref: refBefore } }), /ref inconnue/);
});

test('Hermes : un diagnostic remis à « manquant » peut être signalé, un diagnostic reçu ne le peut pas', async () => {
  await getDb().execute(`DELETE FROM property_diagnostics WHERE case_id = ?`, [VENTE]);
  const init = (await (await post(`${base(VENTE)}/sale-tracking/init`, fac)).json()) as Tracking;
  const dpe = init.diagnostics.find((d) => d.kind === 'DPE')!;
  const status = `${base(VENTE)}/diagnostics/${dpe.id}/status`;
  const propose = () => runHermesTool({ caseId: VENTE, modelName: 't' }, { name: 'propose_diagnostic_missing', input: { propertyRef: 'B1', kind: 'DPE', reason: 'MISSING' } });

  await post(status, fac, { status: 'RECEIVED', validUntil: '2099-12-31' });
  await assert.rejects(propose, /l’état réel est OK/);
  await post(status, fac, { status: 'MISSING' });
  const r = JSON.parse((await propose()).output) as { created: boolean };
  assert.equal(r.created, true);
});
