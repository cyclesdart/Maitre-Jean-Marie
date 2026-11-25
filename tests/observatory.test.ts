import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-observatory-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'observatory.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-observatory-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';
process.env.OBSERVATORY_MIN_GROUP_SIZE = '5';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { clearRateLimitBucketsForTests } from '../server/security';

let server: http.Server;
let baseUrl = '';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: TEST_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);

  // The 3 seeded cases (case-gp-001/Guadeloupe, case-mq-002/Martinique, case-fr-003/France
  // métropolitaine) are each alone in their territory/type — exactly the small-effective-size
  // scenario LOT 7 must protect. To also exercise a group that legitimately SURVIVES the
  // threshold, insert 5 additional Guadeloupe/indivision cases.
  const db = getDb();
  const now = new Date().toISOString();
  for (let i = 0; i < 5; i += 1) {
    await db.execute(
      `INSERT INTO cases (
         id, reference, owner_user_id, title, case_type, territory, commune,
         has_real_estate, has_deceased_owner, heir_count, workflow_stage,
         completeness_score, missing_count, exception_count, human_validated_count,
         is_blocked, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'indivision', 'Guadeloupe', 'Baie-Mahault', 1, 0, 1, 'COLLECTE', 40, 0, 0, 0, 0, ?, ?)`,
      [`case-obs-${i}`, `OBS-2026-${i}`, 'user-nadia', `Dossier observatoire test ${i}`, now, now]
    );
  }

  const app = createConfiguredExpressApp({ isProd: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function apiRaw(method: string, route: string, token?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${baseUrl}${route}`, { method, headers });
}

async function apiJson(method: string, route: string, token?: string): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await apiRaw(method, route, token);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function loginAs(email: string, password = 'DemoPatrimoine2026!'): Promise<string> {
  const r = await fetch(`${baseUrl}/api/v1/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = (await r.json()) as Record<string, unknown>;
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(data)}`);
  return String(data.token);
}

type Group = { territory?: string; caseType?: string; commune?: string; status?: string; count: number };

// -----------------------------------------------------------------------------
// 1. Public endpoint: unchanged access level (D8 not resolved), confidentiality applied
// -----------------------------------------------------------------------------

test('1a. The public endpoint stays unauthenticated (D8 is not resolved by this mission)', async () => {
  const res = await apiJson('GET', '/api/v1/analytics/observatoire');
  assert.equal(res.status, 200);
});

test('1b. Small-effective-size groups (the 3 original seeded territories/types, each count=1) are redacted, never exposed', async () => {
  const res = await apiJson('GET', '/api/v1/analytics/observatoire');
  const byTerritory = res.data.byTerritory as Group[];
  const byCaseType = res.data.byCaseType as Group[];
  assert.equal(byTerritory.some((g) => g.territory === 'Martinique'), false, 'a lone-dossier territory must be redacted');
  assert.equal(byTerritory.some((g) => g.territory === 'France métropolitaine'), false);
  assert.equal(byCaseType.some((g) => g.caseType === 'vente'), false, 'a lone-dossier case type must be redacted');
  assert.equal(byCaseType.some((g) => g.caseType === 'transmission'), false);
  assert.match(String(res.data.confidentialityNotice), /masqué/i, 'the response must say explicitly that something was redacted');
});

test('1c. A group that genuinely meets the threshold (5 Guadeloupe/indivision dossiers) is shown with its exact count', async () => {
  const res = await apiJson('GET', '/api/v1/analytics/observatoire');
  const byTerritory = res.data.byTerritory as Group[];
  const guadeloupe = byTerritory.find((g) => g.territory === 'Guadeloupe');
  assert.ok(guadeloupe, 'Guadeloupe has 6 dossiers (1 seeded + 5 inserted) and must be visible');
  assert.equal(guadeloupe!.count, 6);
});

test('1d. The response never claims to be exhaustive while redaction occurred, and never reveals which groups or their sizes', async () => {
  const res = await apiJson('GET', '/api/v1/analytics/observatoire');
  const notice = String(res.data.confidentialityNotice);
  assert.match(notice, /\d+ groupe/i);
  // the redacted groups' labels (Martinique, vente, etc.) must never appear inside the notice text itself
  assert.doesNotMatch(notice, /Martinique|vente|transmission/i);
});

// -----------------------------------------------------------------------------
// 2. Authorization on the new detailed/export capabilities
// -----------------------------------------------------------------------------

test('2. The detailed and export endpoints require facilitator/admin — 401, 403, 200', async () => {
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/detailed')).status, 401);
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv')).status, 401);

  const userToken = await loginAs('nadia.deschamps@exemple.gp'); // role = 'user'
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/detailed', userToken)).status, 403);
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv', userToken)).status, 403);

  const proToken = await loginAs('office.caraibes@notaires.exemple.fr'); // role = 'professional'
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/detailed', proToken)).status, 403);

  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/detailed', facilitatorToken)).status, 200);

  const adminToken = await loginAs('ops@m432hz.io');
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/detailed', adminToken)).status, 200);
  assert.equal((await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv', adminToken)).status, 200);
});

// -----------------------------------------------------------------------------
// 3. Filters: correctness, server-side validation, and continued confidentiality under filtering
// -----------------------------------------------------------------------------

test('3a. Filtering by territory=Guadeloupe narrows results correctly and deterministically', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson('GET', '/api/v1/analytics/observatoire/detailed?territory=Guadeloupe', adminToken);
  assert.equal(res.status, 200);
  assert.equal(res.data.totalCases, 6);
  const byTerritory = res.data.byTerritory as Group[];
  assert.ok(byTerritory.every((g) => g.territory === 'Guadeloupe'));

  // Repeating the exact same request must return the exact same result (determinism).
  const res2 = await apiJson('GET', '/api/v1/analytics/observatoire/detailed?territory=Guadeloupe', adminToken);
  assert.deepEqual(res2.data.byTerritory, res.data.byTerritory);
  assert.equal(res2.data.totalCases, res.data.totalCases);
});

test('3b. Filtering down to a single small territory still redacts that group instead of revealing its exact size', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson('GET', '/api/v1/analytics/observatoire/detailed?territory=Martinique', adminToken);
  assert.equal(res.status, 200);
  assert.equal(res.data.totalCases, 1, 'the underlying total is still computed correctly...');
  const byTerritory = res.data.byTerritory as Group[];
  assert.equal(byTerritory.length, 0, '...but the Martinique GROUP itself is still redacted even when filtered down to just it');
  assert.match(String(res.data.confidentialityNotice), /masqué/i);
});

test('3c. Invalid filter values are rejected server-side with 400, including an injection attempt via the territory parameter', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const badTerritory = await apiJson(
    'GET',
    `/api/v1/analytics/observatoire/detailed?territory=${encodeURIComponent("Guadeloupe' OR '1'='1")}`,
    adminToken
  );
  assert.equal(badTerritory.status, 400);

  const badCaseType = await apiJson('GET', '/api/v1/analytics/observatoire/detailed?caseType=not_a_real_type', adminToken);
  assert.equal(badCaseType.status, 400);

  const badDate = await apiJson('GET', '/api/v1/analytics/observatoire/detailed?dateFrom=not-a-date', adminToken);
  assert.equal(badDate.status, 400);
});

test('3d. Date range filtering excludes dossiers outside the window', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const farFuture = await apiJson('GET', '/api/v1/analytics/observatoire/detailed?dateFrom=2099-01-01', adminToken);
  assert.equal(farFuture.status, 200);
  assert.equal(farFuture.data.totalCases, 0);
});

// -----------------------------------------------------------------------------
// 4. New breakdowns (commune, transmission status) are available on the detailed view
// -----------------------------------------------------------------------------

test('4. The detailed view exposes commune and transmission-status breakdowns, threshold-protected like the rest', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson('GET', '/api/v1/analytics/observatoire/detailed', adminToken);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data.byCommune));
  assert.ok(Array.isArray(res.data.byTransmissionStatus));
  // Only 1 transmission exists in the seed data (trans-001) — below the threshold, so it must be
  // redacted exactly like any other small group.
  assert.equal((res.data.byTransmissionStatus as Group[]).length, 0);
});

// -----------------------------------------------------------------------------
// 5. Export: same protections as the detailed view, audited
// -----------------------------------------------------------------------------

test('5a. The CSV export reflects the exact same redaction as the detailed JSON view — never more data', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv', adminToken);
  assert.equal(res.status, 200);
  assert.match(String(res.headers.get('content-type')), /text\/csv/);
  const csv = await res.text();
  assert.match(csv, /territoire,"Guadeloupe",6/);
  assert.doesNotMatch(csv, /Martinique/, 'a redacted group must never leak into the export either');
});

test('5b. Every export is audit-logged with its filters', async () => {
  clearRateLimitBucketsForTests();
  const adminToken = await loginAs('ops@m432hz.io');
  await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv?territory=Guadeloupe', adminToken);
  const row = await getDb().queryOne<{ details_json: string }>(
    "SELECT details_json FROM audit_logs WHERE action = 'OBSERVATORY_EXPORT' ORDER BY created_at DESC LIMIT 1"
  );
  assert.ok(row);
  const details = JSON.parse(row!.details_json) as { filters: Record<string, unknown> };
  assert.equal(details.filters.territory, 'Guadeloupe');
});

// -----------------------------------------------------------------------------
// 6. No modification of source data; rate limiting present
// -----------------------------------------------------------------------------

test('6a. Reading the observatoire (public, detailed, or export) never mutates any source table', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const db = getDb();
  const before = await db.queryAll<Record<string, unknown>>('SELECT * FROM cases ORDER BY id');

  await apiJson('GET', '/api/v1/analytics/observatoire');
  await apiJson('GET', '/api/v1/analytics/observatoire/detailed', adminToken);
  await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv', adminToken);

  const after = await db.queryAll<Record<string, unknown>>('SELECT * FROM cases ORDER BY id');
  assert.deepEqual(after, before);
});

test('6b. The detailed and export endpoints are rate-limited', async () => {
  clearRateLimitBucketsForTests();
  const adminToken = await loginAs('ops@m432hz.io');
  const results: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    results.push((await apiRaw('GET', '/api/v1/analytics/observatoire/export.csv', adminToken)).status);
  }
  assert.ok(results.includes(429), 'expected the export endpoint to eventually rate-limit repeated requests');
});
