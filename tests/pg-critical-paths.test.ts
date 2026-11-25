import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-pg-critical-'));

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-pg-critical-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import {
  assertDestructiveTestEnvironmentSafe,
  loadTestDatabaseGuardContext,
  provisionEphemeralTestDatabaseMarker,
  verifyPgServerTestTargetIdentity,
  type TestDatabaseGuardContext,
} from '../server/config';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting, type DbAdapter } from '../server/db';
import { MAX_CASE_REFERENCE_ATTEMPTS, setCaseReferenceSuffixGeneratorForTesting } from '../server/repository';
import { clearRateLimitBucketsForTests, LOGIN_LOCKOUT_MS, MAX_FAILED_LOGIN_ATTEMPTS } from '../server/security';

// These scenarios drop every application table, so they only ever run against a confirmed
// disposable PostgreSQL (TEST_DATABASE_EPHEMERAL=true + instance confirmation provisioned by
// npm run test:pg:provision), never against the shared Supabase lrp-test project.
const guardContext = loadTestDatabaseGuardContext();
const testPgUrl = guardContext.testDatabaseUrl;
// Skipped only when no PostgreSQL target is configured at all (npm run test:pg refuses that case
// upfront). A configured target outside the ephemeral mode fails instead of being skipped.
const skipReason = !testPgUrl
  ? 'TEST_DATABASE_URL non configuré : validation PostgreSQL réelle non exécutée (aucun faux succès).'
  : false;

// Drops application tables only; the instance confirmation (lrp_environment_guard) is preserved.
const RESET_APPLICATION_TABLES_SQL = `DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'lrp_environment_guard' LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', r.tablename);
  END LOOP;
END $$;`;

let server: http.Server | undefined;
let baseUrl = '';
let pgDb: DbAdapter | undefined;

test.before(async () => {
  if (skipReason) return;
  if (guardContext.mode !== 'ephemeral') {
    throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL=true requis : ces tests destructifs refusent toute base partagée.');
  }
  assertDestructiveTestEnvironmentSafe(guardContext);
  pgDb = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  await verifyPgServerTestTargetIdentity(pgDb, guardContext);
  await pgDb.execRaw(RESET_APPLICATION_TABLES_SQL);
  await initDatabaseSchema(pgDb);
  await seedDatabaseIfEmpty(pgDb);
  setDbAdapterForTesting(pgDb);

  const app = createConfiguredExpressApp({ isProd: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});

test.after(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (pgDb) await pgDb.close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

type ApiResult = { status: number; data: Record<string, unknown> };

async function apiJson(method: string, route: string, body?: unknown, token?: string): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function loginAs(email: string, password = 'DemoPatrimoine2026!'): Promise<string> {
  const res = await apiJson('POST', '/api/v1/users/login', { email, password });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
  return String(res.data.token);
}

async function createTransmissionAt(facilitatorToken: string, label: string, steps: string[]): Promise<string> {
  const res = await apiJson(
    'POST',
    '/api/v1/transmissions',
    { caseId: 'case-fr-003', recipientName: `Office Notarial — ${label}`, recipientType: 'Notaire' },
    facilitatorToken
  );
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const transmissions = (res.data.case as { transmissions: { id: string; createdAt: string }[] }).transmissions;
  const transId = [...transmissions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0].id;
  for (const status of steps) {
    const r = await apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status }, facilitatorToken);
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  return transId;
}

/** Holds the handler's initial read of `transId` until both requests have performed it. */
async function withForcedInterleaving<T>(transId: string, run: () => Promise<T>): Promise<{ result: T; reads: number }> {
  const realDb = getDb();
  let reads = 0;
  let release!: () => void;
  const bothRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  const gated = new Proxy(realDb, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'queryOne') {
        return async (sql: string, params?: unknown[]) => {
          const row = await target.queryOne(sql, params);
          if (sql === 'SELECT * FROM transmissions WHERE id = ?' && params?.[0] === transId) {
            reads += 1;
            if (reads >= 2) release();
            await Promise.race([bothRead, new Promise((r) => setTimeout(r, 3000))]);
          }
          return row;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as DbAdapter;
  setDbAdapterForTesting(gated);
  try {
    return { result: await run(), reads };
  } finally {
    setDbAdapterForTesting(realDb);
  }
}

const salePayload = (ref: string) => ({
  status: 'VENTE RÉALISÉE',
  saleProofType: 'ATTESTATION_NOTARIALE',
  saleProofReference: ref,
  saleProofDocumentId: 'doc-302',
});

async function assertCoherentOutcome(transId: string, winner: string): Promise<void> {
  const db = getDb();
  const row = await db.queryOne<{ status: string; sale_validation_state: string | null }>(
    'SELECT status, sale_validation_state FROM transmissions WHERE id = ?',
    [transId]
  );
  assert.equal(row?.status, winner, 'persisted status must equal the transition reported as applied');
  if (winner !== 'VENTE RÉALISÉE') {
    assert.notEqual(row?.sale_validation_state, 'VALIDATED', 'a losing sale validation must leave no trace');
  }
  const applied = await db.queryAll<{ to_status: string }>(
    "SELECT to_status FROM transmission_status_history WHERE transmission_id = ? AND outcome = 'APPLIED' AND from_status = 'ÉVOLUTION DU DOSSIER'",
    [transId]
  );
  assert.deepEqual(applied.map((a) => a.to_status), [winner], 'history must contain exactly the applied transition');
  const audits = await db.queryAll<{ id: string }>(
    "SELECT id FROM audit_logs WHERE resource_type = 'transmission' AND resource_id = ? AND action IN ('SALE_VALIDATED', 'TRANSMISSION_STATUS_UPDATED') AND details_json LIKE '%\"from\":\"ÉVOLUTION DU DOSSIER\"%'",
    [transId]
  );
  assert.equal(audits.length, 1, 'exactly one audit entry for the applied transition');
  const saleValidated = await db.queryAll<{ id: string }>(
    "SELECT id FROM sale_proof_history WHERE transmission_id = ? AND stage = 'VALIDATED'",
    [transId]
  );
  assert.equal(saleValidated.length, winner === 'VENTE RÉALISÉE' ? 1 : 0);
  const notifs = await db.queryAll<{ id: string }>(
    "SELECT id FROM notifications WHERE reference_id = ? AND (event_type = 'SALE_VALIDATED' OR (event_type = 'TRANSMISSION_STATUS_UPDATED' AND title LIKE '%DEMANDE COMPLÉMENTAIRE%'))",
    [transId]
  );
  assert.equal(notifs.length, 1, 'only the applied transition may notify the owner');
}

// -----------------------------------------------------------------------------
// LOT 3 — concurrent transmission transitions on real PostgreSQL
// -----------------------------------------------------------------------------

test('PG-LOT3.1 forced interleaving of two exclusive transitions: one 200, one 409, coherent state', { skip: skipReason }, async () => {
  clearRateLimitBucketsForTests();
  const fac = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const transId = await createTransmissionAt(fac, 'PG1', ['EN TRAITEMENT', 'ÉVOLUTION DU DOSSIER']);
  const { result, reads } = await withForcedInterleaving(transId, () =>
    Promise.all([
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, salePayload('NOT-69006-2026-PG01'), fac),
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: 'DEMANDE COMPLÉMENTAIRE' }, fac),
    ])
  );
  const [sale, dc] = result;
  assert.ok(reads >= 2, 'both requests must read the stale status');
  assert.deepEqual([sale.status, dc.status].sort(), [200, 409], `got ${sale.status}/${dc.status}`);
  assert.match(String((sale.status === 409 ? sale : dc).data.error), /modifié entre-temps/);
  await assertCoherentOutcome(transId, sale.status === 200 ? 'VENTE RÉALISÉE' : 'DEMANDE COMPLÉMENTAIRE');
});

test('PG-LOT3.2 forced interleaving of two identical transitions: both 200 (no-op), no duplicated side effect', { skip: skipReason }, async () => {
  clearRateLimitBucketsForTests();
  const fac = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const transId = await createTransmissionAt(fac, 'PG2', ['EN TRAITEMENT', 'ÉVOLUTION DU DOSSIER']);
  const { result, reads } = await withForcedInterleaving(transId, () =>
    Promise.all([
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, salePayload('NOT-69006-2026-PG02'), fac),
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, salePayload('NOT-69006-2026-PG02'), fac),
    ])
  );
  assert.ok(reads >= 2);
  assert.deepEqual(result.map((r) => r.status), [200, 200], 'the conflict branch must answer the same no-op as a sequential replay');
  await assertCoherentOutcome(transId, 'VENTE RÉALISÉE');
});

test('PG-LOT3.3 natural parallel requests on the PG pool: never two winners, always coherent', { skip: skipReason }, async () => {
  const fac = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const loserCodes: number[] = [];
  for (let round = 0; round < 6; round += 1) {
    clearRateLimitBucketsForTests();
    const transId = await createTransmissionAt(fac, `PG3-${round}`, ['EN TRAITEMENT', 'ÉVOLUTION DU DOSSIER']);
    const [sale, dc] = await Promise.all([
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, salePayload(`NOT-69006-2026-PG3${round}`), fac),
      apiJson('PATCH', `/api/v1/transmissions/${transId}/status`, { status: 'DEMANDE COMPLÉMENTAIRE' }, fac),
    ]);
    assert.equal([sale, dc].filter((r) => r.status === 200).length, 1, `round ${round}: got ${sale.status}/${dc.status}`);
    const loser = sale.status === 200 ? dc : sale;
    assert.ok([409, 422].includes(loser.status), `round ${round}: loser status ${loser.status}`);
    loserCodes.push(loser.status);
    await assertCoherentOutcome(transId, sale.status === 200 ? 'VENTE RÉALISÉE' : 'DEMANDE COMPLÉMENTAIRE');
  }
  console.log(`PG-LOT3.3 loser status codes: ${loserCodes.join(',')}`);
});

// -----------------------------------------------------------------------------
// Authentication lockout on real PostgreSQL
// -----------------------------------------------------------------------------

async function registerUser(email: string, password: string, fullName: string): Promise<void> {
  const reg = await apiJson('POST', '/api/v1/users/register', {
    email,
    password,
    fullName,
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
}

async function lockState(email: string): Promise<{ count: number; lockedUntil: Date | null }> {
  const row = await getDb().queryOne<{ failed_login_count: number; locked_until: string | Date | null }>(
    'SELECT failed_login_count, locked_until FROM users WHERE email = ?',
    [email]
  );
  return { count: Number(row?.failed_login_count), lockedUntil: row?.locked_until ? new Date(row.locked_until) : null };
}

test('PG-AUTH.1 five concurrent failures: atomic count = 5, exactly one lock, 15-minute TIMESTAMPTZ lock', { skip: skipReason }, async () => {
  clearRateLimitBucketsForTests();
  const email = 'pg.lockout@exemple.gp';
  const goodPwd = 'Patrimoine!2026#Parallele';
  await registerUser(email, goodPwd, 'Pg Lockout');

  const before = Date.now();
  const attempts = await Promise.all(
    Array.from({ length: MAX_FAILED_LOGIN_ATTEMPTS }, () =>
      apiJson('POST', '/api/v1/users/login', { email, password: 'WrongPassword!999' })
    )
  );
  const state = await lockState(email);
  assert.equal(state.count, MAX_FAILED_LOGIN_ATTEMPTS, 'no concurrent increment may be lost');
  assert.equal(attempts.filter((a) => a.status === 429).length, 1, 'exactly one attempt observes the lock being set');
  assert.equal(attempts.filter((a) => a.status === 401).length, MAX_FAILED_LOGIN_ATTEMPTS - 1);
  assert.ok(state.lockedUntil, 'locked_until must be set');
  const lockMs = state.lockedUntil!.getTime() - before;
  assert.ok(Math.abs(lockMs - LOGIN_LOCKOUT_MS) < 60_000, `lock must last ~15 min, got ${Math.round(lockMs / 1000)}s`);

  assert.equal((await apiJson('POST', '/api/v1/users/login', { email, password: goodPwd })).status, 429, 'correct password refused while locked');
  assert.equal((await apiJson('POST', '/api/v1/users/login', { email, password: 'WrongPassword!999' })).status, 429);
  assert.equal((await lockState(email)).count, MAX_FAILED_LOGIN_ATTEMPTS, 'attempts during the lock are refused before any increment');
});

test('PG-AUTH.2 after the lock expires, a successful login resets the counter; the sequential 5-attempt rule still holds', { skip: skipReason }, async () => {
  clearRateLimitBucketsForTests();
  const email = 'pg.lockout@exemple.gp';
  const goodPwd = 'Patrimoine!2026#Parallele';
  await getDb().execute('UPDATE users SET locked_until = ? WHERE email = ?', [new Date(Date.now() - 1000).toISOString(), email]);

  const ok = await apiJson('POST', '/api/v1/users/login', { email, password: goodPwd });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const reset = await lockState(email);
  assert.equal(reset.count, 0);
  assert.equal(reset.lockedUntil, null);

  for (let i = 1; i < MAX_FAILED_LOGIN_ATTEMPTS; i += 1) {
    assert.equal((await apiJson('POST', '/api/v1/users/login', { email, password: 'WrongPassword!999' })).status, 401);
  }
  assert.equal((await lockState(email)).lockedUntil, null, 'no lock before the 5th failure');
  assert.equal((await apiJson('POST', '/api/v1/users/login', { email, password: 'WrongPassword!999' })).status, 429);
  assert.equal((await lockState(email)).count, MAX_FAILED_LOGIN_ATTEMPTS);
});

// -----------------------------------------------------------------------------
// Guard refusals on the real instance never modify it
// -----------------------------------------------------------------------------

test('PG-GUARD.1 refusals against the real ephemeral instance leave every table and the confirmation untouched', { skip: skipReason }, async () => {
  const db = getDb();
  const snapshot = async () => ({
    tables: (
      await db.queryAll<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")
    ).map((r) => r.tablename),
    marker: await db.queryAll<Record<string, unknown>>(
      'SELECT env_name, project_ref, instance_kind, instance_token_sha256, system_identifier FROM public.lrp_environment_guard'
    ),
    users: Number((await db.queryOne<{ cnt: number | string }>('SELECT COUNT(*) AS cnt FROM users'))?.cnt ?? -1),
  });
  const before = await snapshot();
  assert.equal(before.marker.length, 1, 'the instance must carry exactly one confirmation');

  const variant = (overrides: Partial<TestDatabaseGuardContext>) => loadTestDatabaseGuardContext({}, { ...guardContext, ...overrides });
  const wrongToken = variant({ ephemeralInstanceToken: crypto.randomBytes(32).toString('hex') });
  const supabaseMode = variant({ mode: 'supabase' });
  const otherDatabase = variant({ testDatabaseUrl: testPgUrl!.replace(/\/(lrp_ephemeral_[a-z0-9_]+)$/, '/$1_other') });

  await assert.rejects(() => verifyPgServerTestTargetIdentity(db, wrongToken), /ne correspond pas à la confirmation/);
  await assert.rejects(() => verifyPgServerTestTargetIdentity(db, supabaseMode), /identité projet attendue/);
  await assert.rejects(() => verifyPgServerTestTargetIdentity(db, otherDatabase), /ne confirme pas la base éphémère/);
  await assert.rejects(() => provisionEphemeralTestDatabaseMarker(db, wrongToken), /ne correspond pas à la confirmation/);
  assert.deepEqual(await provisionEphemeralTestDatabaseMarker(db, guardContext), { created: false });

  assert.deepEqual(await snapshot(), before, 'no refusal (nor an idempotent re-provisioning) may alter the instance');
});

test('PG-GUARD.2 the marker constraints are enforced by PostgreSQL itself (singleton, no mixed modes), checked in rolled-back transactions', { skip: skipReason }, async () => {
  const db = getDb();
  const before = await db.queryAll<Record<string, unknown>>('SELECT * FROM public.lrp_environment_guard');
  const violations: Array<[string, string, unknown[], string]> = [
    ['second marker row', "INSERT INTO public.lrp_environment_guard (env_name, instance_kind, project_ref) VALUES ('test', 'supabase', ?)", ['afugxnknltuphtmhpdwn'], '23505'],
    ['non-singleton row', "INSERT INTO public.lrp_environment_guard (singleton, env_name, instance_kind, project_ref) VALUES (FALSE, 'test', 'supabase', ?)", ['afugxnknltuphtmhpdwn'], '23514'],
    ['ephemeral marker with a Supabase project', 'UPDATE public.lrp_environment_guard SET project_ref = ?', ['afugxnknltuphtmhpdwn'], '23514'],
    ['Supabase kind keeping the ephemeral token', "UPDATE public.lrp_environment_guard SET instance_kind = 'supabase'", [], '23514'],
    ['ephemeral marker without token hash', 'UPDATE public.lrp_environment_guard SET instance_token_sha256 = NULL', [], '23514'],
    ['ephemeral marker without system identifier', 'UPDATE public.lrp_environment_guard SET system_identifier = NULL', [], '23514'],
    ['Supabase marker without project reference', "UPDATE public.lrp_environment_guard SET instance_kind = 'supabase', instance_token_sha256 = NULL, system_identifier = NULL", [], '23514'],
    ['unknown environment', "UPDATE public.lrp_environment_guard SET env_name = 'dev'", [], '23514'],
    ['clear-text token instead of SHA-256', "UPDATE public.lrp_environment_guard SET instance_token_sha256 = 'not-a-sha256'", [], '23514'],
  ];
  for (const [label, sql, params, code] of violations) {
    const outcome = await db
      .transaction(async (tx) => {
        await tx.execute(sql, params);
        throw new Error('UNEXPECTED_SUCCESS');
      })
      .catch((err: { code?: string; message?: string }) => err);
    assert.equal((outcome as { code?: string }).code, code, `${label}: ${String((outcome as Error).message)}`);
  }
  assert.deepEqual(await db.queryAll('SELECT * FROM public.lrp_environment_guard'), before, 'every attempt was rolled back');
  const rls = await db.queryOne<{ rowsecurity: boolean }>("SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'lrp_environment_guard'");
  assert.equal(rls?.rowsecurity, true, 'RLS is enabled on the marker');
});

test('PG-PRIV.1 the destructive suite runs as a non-superuser role that owns the test database', { skip: skipReason }, async () => {
  const row = await getDb().queryOne<{ rolsuper: boolean; owns: boolean }>(
    `SELECT r.rolsuper, (d.datdba = r.oid) AS owns
       FROM pg_roles r, pg_database d
      WHERE r.rolname = current_user AND d.datname = current_database()`
  );
  assert.equal(row?.rolsuper, false, 'least privilege: never a superuser');
  assert.equal(row?.owns, true);
});

test('PG-REF.1 a case reference collision on PostgreSQL (23505) is retried; exhausted attempts write nothing', { skip: skipReason }, async () => {
  clearRateLimitBucketsForTests();
  const db = getDb();
  const owner = await loginAs('nadia.deschamps@exemple.gp');
  const create = (label: string) =>
    apiJson('POST', '/api/v1/cases', { title: `PG ref ${label}`, caseType: 'indivision', territory: 'Guadeloupe', commune: 'Les Abymes' }, owner);
  const caseCount = async () => Number((await db.queryOne<{ cnt: number | string }>('SELECT COUNT(*) AS cnt FROM cases'))?.cnt ?? 0);
  const auditCount = async () =>
    Number((await db.queryOne<{ cnt: number | string }>("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'CASE_CREATED'"))?.cnt ?? 0);

  try {
    setCaseReferenceSuffixGeneratorForTesting(() => 'PGPGPG');
    assert.equal((await create('owner')).status, 201);
    const casesBefore = await caseCount();
    const auditsBefore = await auditCount();

    const suffixes = ['PGPGPG', 'PGPGPG', 'PGRTRY'];
    setCaseReferenceSuffixGeneratorForTesting(() => suffixes.shift() ?? 'PGZZZZ');
    const retried = await create('retry');
    assert.equal(retried.status, 201, JSON.stringify(retried.data));
    assert.match(String((retried.data.case as { reference: string }).reference), /-PGRTRY$/);
    assert.equal(await caseCount(), casesBefore + 1);
    assert.equal(await auditCount(), auditsBefore + 1);

    let calls = 0;
    setCaseReferenceSuffixGeneratorForTesting(() => {
      calls += 1;
      return 'PGPGPG';
    });
    const exhausted = await create('exhausted');
    assert.equal(exhausted.status, 500);
    assert.equal(calls, MAX_CASE_REFERENCE_ATTEMPTS);
    assert.equal(await caseCount(), casesBefore + 1, '0 write after exhausted attempts');
    assert.equal(await auditCount(), auditsBefore + 1);
  } finally {
    setCaseReferenceSuffixGeneratorForTesting(null);
  }
});
