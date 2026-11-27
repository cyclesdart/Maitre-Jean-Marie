import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-sale-tracking-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'sale.db');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-sale-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

let server: http.Server;
let baseUrl = '';
const VENTE = 'case-mq-002';
const FAC = 'jeanmarie@facilitation-patrimoine.fr';
const OWNER_OTHER_CASE = 'nadia.deschamps@exemple.gp'; // propriétaire de gp-001, pas de mq-002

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

const url = (caseId: string, suffix = '') => `${baseUrl}/api/v1/facilitation/cases/${caseId}/sale-tracking${suffix}`;
const post = (u: string, token: string, body?: unknown) =>
  fetch(u, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

type Tracking = { today: string; diagnostics: Array<{ id: string; kind: string; status: string; state: string; validUntil: string | null }>; conditions: unknown[]; milestones: unknown[] };

test('accès : sans jeton 401, propriétaire non facilitateur 403, dossier non-vente 409, inconnu 404', async () => {
  assert.equal((await fetch(url(VENTE))).status, 401);
  const user = await loginAs(OWNER_OTHER_CASE);
  assert.equal((await fetch(url(VENTE), { headers: { Authorization: `Bearer ${user}` } })).status, 403);
  const fac = await loginAs(FAC);
  assert.equal((await fetch(url('case-gp-001'), { headers: { Authorization: `Bearer ${fac}` } })).status, 409);
  assert.equal((await fetch(url('nope'), { headers: { Authorization: `Bearer ${fac}` } })).status, 404);
});

test('init : crée les 7 diagnostics standard du bien, idempotent', async () => {
  const fac = await loginAs(FAC);
  const first = (await (await post(url(VENTE, '/init'), fac)).json()) as Tracking & { created: number };
  assert.equal(first.created, 7);
  assert.equal(first.diagnostics.length, 7);
  assert.ok(first.diagnostics.every((d) => d.status === 'MISSING' && d.state === 'MISSING'));
  const second = (await (await post(url(VENTE, '/init'), fac)).json()) as Tracking & { created: number };
  assert.equal(second.created, 0);
  assert.equal(second.diagnostics.length, 7);
});

test('marquer reçu / refusé : états recalculés côté serveur, validations de saisie, journal d’audit', async () => {
  const fac = await loginAs(FAC);
  const { diagnostics } = (await (await fetch(url(VENTE), { headers: { Authorization: `Bearer ${fac}` } })).json()) as Tracking;
  const [dpe, amiante, plomb] = diagnostics;
  const status = (id: string) => `${baseUrl}/api/v1/facilitation/cases/${VENTE}/diagnostics/${id}/status`;

  const ok = (await (await post(status(dpe.id), fac, { status: 'RECEIVED', validUntil: '2099-12-31' })).json()) as Tracking;
  assert.equal(ok.diagnostics.find((d) => d.id === dpe.id)!.state, 'OK');
  const expired = (await (await post(status(plomb.id), fac, { status: 'RECEIVED', validUntil: '2000-01-01' })).json()) as Tracking;
  assert.equal(expired.diagnostics.find((d) => d.id === plomb.id)!.state, 'EXPIRED', 'l’expiration est calculée par le serveur');
  const rejected = (await (await post(status(amiante.id), fac, { status: 'REJECTED', validUntil: '2099-12-31' })).json()) as Tracking;
  const rej = rejected.diagnostics.find((d) => d.id === amiante.id)!;
  assert.equal(rej.state, 'REJECTED');
  assert.equal(rej.validUntil, null, 'une date n’est pas conservée pour un diagnostic refusé');

  assert.equal((await post(status(dpe.id), fac, { status: 'MISSING' })).status, 400);
  assert.equal((await post(status(dpe.id), fac, { status: 'RECEIVED', validUntil: '31/12/2099' })).status, 400);
  assert.equal((await post(status(dpe.id), fac, { status: 'RECEIVED', issuedAt: '2026-05-01', validUntil: '2026-01-01' })).status, 400);
  assert.equal((await post(status('inconnu'), fac, { status: 'RECEIVED' })).status, 404);

  const audit = await getDb().queryAll<{ action: string }>(`SELECT action FROM audit_logs WHERE resource_id = ? AND action IN ('DIAGNOSTIC_STATUS_UPDATED', 'SALE_TRACKING_INITIALIZED')`, [VENTE]);
  assert.equal(audit.filter((a) => a.action === 'DIAGNOSTIC_STATUS_UPDATED').length, 3);
  assert.ok(audit.some((a) => a.action === 'SALE_TRACKING_INITIALIZED'));
});

test('un propriétaire non facilitateur ne peut pas modifier un diagnostic', async () => {
  const user = await loginAs(OWNER_OTHER_CASE);
  const { diagnostics } = (await (await fetch(url(VENTE), { headers: { Authorization: `Bearer ${await loginAs(FAC)}` } })).json()) as Tracking;
  const res = await post(`${baseUrl}/api/v1/facilitation/cases/${VENTE}/diagnostics/${diagnostics[0].id}/status`, user, { status: 'RECEIVED' });
  assert.equal(res.status, 403);
});

test('ces routes n’écrivent jamais dans hermes_actions', async () => {
  const n = await getDb().queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM hermes_actions');
  assert.equal(n!.n, 0);
});
