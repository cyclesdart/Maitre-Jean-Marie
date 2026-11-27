import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-sale-creation-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'sale-creation.db');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-sale-creation-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';
process.env.HERMES_ENABLED = 'true';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { runHermesTool } from '../server/hermes/tools';

let server: http.Server;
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

const api = (caseId: string, what: 'conditions' | 'milestones') => `${baseUrl}/api/v1/facilitation/cases/${caseId}/${what}`;
const post = (url: string, token: string | null, body: unknown) =>
  fetch(url, { method: 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function addDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

type Tracking = {
  conditions: Array<{ id: string; kind: string; status: string; dueDate: string; state: string; daysOverdue: number }>;
  milestones: Array<{ id: string; kind: string; dueDate: string; state: string; doneAt: string | null }>;
};

async function fingerprintTables(): Promise<Record<string, number>> {
  const db = getDb();
  const names = await db.queryAll<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`);
  const out: Record<string, number> = {};
  for (const { name } of names) out[name] = Number((await db.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`))!.n);
  return out;
}

test('accès : sans jeton 401, utilisateur non facilitateur 403, dossier non-vente 409, inconnu 404', async () => {
  const body = { kind: 'PRET', dueDate: '2099-01-01' };
  for (const what of ['conditions', 'milestones'] as const) {
    assert.equal((await post(api(VENTE, what), null, body)).status, 401, what);
    assert.equal((await post(api(VENTE, what), await loginAs(OTHER_USER), body)).status, 403, what);
    const fac = await loginAs(FAC);
    assert.equal((await post(api('case-gp-001', what), fac, body)).status, 409, what);
    assert.equal((await post(api('nope', what), fac, body)).status, 404, what);
  }
});

test('condition : créée en PENDING, états en retard / proche / dans les délais calculés par le serveur', async () => {
  const fac = await loginAs(FAC);
  const past = await post(api(VENTE, 'conditions'), fac, { kind: 'PRET', dueDate: '2020-03-15' });
  assert.equal(past.status, 201);
  const after = (await past.json()) as Tracking;
  const pret = after.conditions.find((c) => c.kind === 'PRET')!;
  assert.equal(pret.status, 'PENDING');
  assert.equal(pret.state, 'OVERDUE');
  assert.ok(pret.daysOverdue > 2000, 'retard calculé côté serveur');

  const soon = (await (await post(api(VENTE, 'conditions'), fac, { kind: 'URBANISME', dueDate: addDays(3) })).json()) as Tracking;
  assert.equal(soon.conditions.find((c) => c.kind === 'URBANISME')!.state, 'DUE_SOON');
  const later = (await (await post(api(VENTE, 'conditions'), fac, { kind: 'PURGE_PREEMPTION', dueDate: '2099-06-30' })).json()) as Tracking;
  assert.equal(later.conditions.find((c) => c.kind === 'PURGE_PREEMPTION')!.state, 'ON_TRACK');

  // Même type, autre échéance : autorisé (plusieurs conditions « autre » ou prêts successifs).
  assert.equal((await post(api(VENTE, 'conditions'), fac, { kind: 'PRET', dueDate: '2099-01-01' })).status, 201);
});

test('condition : validations (type hors liste, date invalide ou hors bornes, champs absents) et double envoi refusé', async () => {
  const fac = await loginAs(FAC);
  const bad: Array<[unknown, RegExp]> = [
    [{ kind: 'LIBRE', dueDate: '2099-01-01' }, /kind doit être dans/],
    [{ kind: 'PRET', dueDate: '2026-02-30' }, /dueDate doit être/],
    [{ kind: 'PRET', dueDate: '15/03/2026' }, /dueDate doit être/],
    [{ kind: 'PRET', dueDate: '1999-12-31' }, /dueDate doit être/],
    [{ kind: 'PRET', dueDate: '2101-01-01' }, /dueDate doit être/],
    [{ kind: 'PRET' }, /dueDate doit être/],
    [{ dueDate: '2099-01-01' }, /kind doit être dans/],
    [{}, /kind doit être dans/],
  ];
  for (const [payload, pattern] of bad) {
    const res = await post(api(VENTE, 'conditions'), fac, payload);
    assert.equal(res.status, 400, JSON.stringify(payload));
    assert.match(((await res.json()) as { error: string }).error, pattern);
  }
  const first = await post(api(VENTE, 'conditions'), fac, { kind: 'AUTRE', dueDate: '2098-05-05' });
  assert.equal(first.status, 201);
  const dup = await post(api(VENTE, 'conditions'), fac, { kind: 'AUTRE', dueDate: '2098-05-05' });
  assert.equal(dup.status, 409);
  assert.match(((await dup.json()) as { error: string }).error, /déjà en cours/);
});

test('jalon : créé avec son état calculé, un seul par type, validations', async () => {
  const fac = await loginAs(FAC);
  const created = await post(api(VENTE, 'milestones'), fac, { kind: 'COMPROMIS', dueDate: '2021-01-10' });
  assert.equal(created.status, 201);
  const m = ((await created.json()) as Tracking).milestones.find((x) => x.kind === 'COMPROMIS')!;
  assert.equal(m.state, 'OVERDUE');
  assert.equal(m.doneAt, null);

  const dup = await post(api(VENTE, 'milestones'), fac, { kind: 'COMPROMIS', dueDate: '2099-01-01' });
  assert.equal(dup.status, 409);
  assert.match(((await dup.json()) as { error: string }).error, /déjà enregistré/);

  assert.equal((await post(api(VENTE, 'milestones'), fac, { kind: 'SIGNATURE_ACTE', dueDate: '2099-12-31' })).status, 201);
  assert.equal((await post(api(VENTE, 'milestones'), fac, { kind: 'LIBRE', dueDate: '2099-12-31' })).status, 400);
  assert.equal((await post(api(VENTE, 'milestones'), fac, { kind: 'SIGNATURE_ACTE', dueDate: 'demain' })).status, 400);
});

test('journal d’audit : une ligne par création, avec type et échéance', async () => {
  const cond = await getDb().queryAll<{ details_json: string }>(`SELECT details_json FROM audit_logs WHERE action = 'SALE_CONDITION_CREATED' AND resource_id = ?`, [VENTE]);
  const mile = await getDb().queryAll<{ details_json: string }>(`SELECT details_json FROM audit_logs WHERE action = 'SALE_MILESTONE_CREATED' AND resource_id = ?`, [VENTE]);
  assert.equal(cond.length, 5, '5 conditions créées avec succès (les refus 400 et 409 n’écrivent rien)');
  assert.equal(mile.length, 2);
  assert.deepEqual(Object.keys(JSON.parse(cond[0].details_json) as object).sort(), ['conditionId', 'dueDate', 'kind']);
});

test('une création n’écrit que dans sale_conditions / sale_milestones (et le journal) : jamais dans hermes_actions', async () => {
  const fac = await loginAs(FAC);
  const before = await fingerprintTables();
  assert.equal((await post(api(VENTE, 'conditions'), fac, { kind: 'URBANISME', dueDate: '2097-02-02' })).status, 201);
  const after = await fingerprintTables();
  const changed = Object.keys(after).filter((t) => after[t] !== before[t]).sort();
  assert.deepEqual(changed, ['audit_logs', 'sale_conditions']);
  assert.equal(after.hermes_actions, 0);
});

test('bout en bout : une condition créée depuis l’interface est lue par les outils Hermes avec son retard', async () => {
  const r = await runHermesTool({ caseId: VENTE, modelName: 'test-model' }, { name: 'get_sale_conditions', input: {} });
  const { conditions } = JSON.parse(r.output) as { conditions: Array<{ kind: string; state: string; daysOverdue: number }> };
  const overduePret = conditions.find((c) => c.kind === 'PRET' && c.state === 'OVERDUE');
  assert.ok(overduePret && overduePret.daysOverdue > 2000);
  const miles = JSON.parse((await runHermesTool({ caseId: VENTE, modelName: 'test-model' }, { name: 'get_sale_milestones', input: {} })).output) as { milestones: Array<{ kind: string; state: string }> };
  assert.equal(miles.milestones.find((m) => m.kind === 'COMPROMIS')!.state, 'OVERDUE');
});
