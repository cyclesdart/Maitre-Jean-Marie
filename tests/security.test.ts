import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const SEC_TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-sec-test-'));
const SEC_SQLITE_PATH = path.join(SEC_TEST_ROOT, 'security.db');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = SEC_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = path.join(SEC_TEST_ROOT, 'encrypted');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-sec-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import {
  ALLOWED_POSTGRES_URL_PARAMS,
  assertDestructiveTestEnvironmentSafe,
  assertSafeMigrationTarget,
  assertSafeTestDatabaseTarget,
  AUTHORIZED_TEST_SUPABASE_REF,
  extractPostgresTargetIdentity,
  getTrustProxyConfig,
  initializeSupabaseTestEnvironmentGuard,
  isDemoOrSeedBlockedEnv,
  isStrictSecurityEnv,
  KNOWN_PRODUCTION_SUPABASE_REF,
  KNOWN_STAGING_SUPABASE_REF,
  BUILTIN_PROTECTED_SUPABASE_REFS,
  loadTestDatabaseGuardContext,
  provisionEphemeralTestDatabaseMarker,
  type TestDatabaseGuardContext,
  verifyPgServerTestTargetIdentity,
} from '../server/config';
import { authorizeCaseAccess } from '../server/authz';
import { listCasesForActor } from '../server/repository';
import { createConfiguredExpressApp, assertStartupSeedAllowed } from '../server';
import { buildPgPoolConfig, createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { clearRateLimitBucketsForTests, hashPassword, writeAuditLog } from '../server/security';
import {
  assertSourceFreeOfDemoAccountsForStrictEnv,
  TABLE_COPY_ORDER,
} from '../scripts/migrate-sqlite-to-pg';

function makeMinimalPdf(textContent: string): Buffer {
  const safe = textContent.replace(/[()\\]/g, ' ');
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n%%EOF\n`,
    'utf8'
  );
}

async function startTestClamdServer(mode: 'clean' | 'eicar' = 'clean'): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let readingStream = false;
    let expectedChunkLen: number | null = null;
    const fileChunks: Buffer[] = [];

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      if (!readingStream) {
        const nulIdx = buffer.indexOf(0);
        if (nulIdx === -1) return;
        const cmd = buffer.subarray(0, nulIdx).toString('utf8');
        buffer = buffer.subarray(nulIdx + 1);
        if (cmd === 'zPING') {
          socket.end('PONG\0');
          return;
        }
        if (cmd === 'zINSTREAM') {
          readingStream = true;
        } else {
          socket.end('UNKNOWN COMMAND\0');
          return;
        }
      }

      while (readingStream) {
        if (expectedChunkLen === null) {
          if (buffer.length < 4) return;
          expectedChunkLen = buffer.readUInt32BE(0);
          buffer = buffer.subarray(4);
          if (expectedChunkLen === 0) {
            const payload = Buffer.concat(fileChunks).toString('latin1');
            if (mode === 'eicar' || payload.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
              socket.end('stream: Eicar-Test-Signature FOUND\0');
            } else {
              socket.end('stream: OK\0');
            }
            return;
          }
        }
        if (buffer.length < expectedChunkLen) return;
        fileChunks.push(buffer.subarray(0, expectedChunkLen));
        buffer = buffer.subarray(expectedChunkLen);
        expectedChunkLen = null;
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let server: http.Server;
let baseUrl = '';
let clamdPort = 0;
let closeClamd: (() => Promise<void>) | null = null;

test.before(async () => {
  const clamd = await startTestClamdServer('clean');
  clamdPort = clamd.port;
  closeClamd = clamd.close;
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(clamdPort);

  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: SEC_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);

  const app = createConfiguredExpressApp({ isProd: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (closeClamd) {
    await closeClamd();
  }
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(SEC_TEST_ROOT, { recursive: true, force: true });
});

async function apiJson(
  method: string,
  route: string,
  body?: unknown,
  token?: string,
  targetBase = baseUrl
): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${targetBase}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data, headers: res.headers };
}

async function apiUpload(
  caseId: string,
  fileName: string,
  fileBuf: Buffer,
  token: string,
  requirementId?: string
): Promise<{ status: number; data: Record<string, unknown> }> {
  const form = new FormData();
  form.append('caseId', caseId);
  if (requirementId) form.append('requirementId', requirementId);
  form.append('file', new Blob([new Uint8Array(fileBuf)], { type: 'application/pdf' }), fileName);

  const res = await fetch(`${baseUrl}/api/v1/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function loginAs(email: string, password = 'DemoPatrimoine2026!'): Promise<string> {
  const res = await apiJson('POST', '/api/v1/users/login', { email, password });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
  return String(res.data.token);
}

// --- Destructive-test guard helpers: explicit, hermetic contexts and recording fake servers ---
const EPHEMERAL_URL = 'postgresql://lrp_ci@127.0.0.1:5432/lrp_ephemeral_ci';
const EPHEMERAL_TOKEN = crypto.randomBytes(32).toString('hex');
const FAKE_SYSTEM_IDENTIFIER = '7400000000000000001';
const sha256 = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

function guardCtx(testDatabaseUrl?: string, overrides: Partial<TestDatabaseGuardContext> = {}): TestDatabaseGuardContext {
  return loadTestDatabaseGuardContext({}, { nodeEnv: 'test', testDatabaseUrl, ...overrides });
}

function ephemeralCtx(url = EPHEMERAL_URL, overrides: Partial<TestDatabaseGuardContext> = {}): TestDatabaseGuardContext {
  return guardCtx(url, { mode: 'ephemeral', ephemeralInstanceToken: EPHEMERAL_TOKEN, ...overrides });
}

function markerRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    env_name: 'test',
    instance_kind: 'ephemeral',
    project_ref: null,
    instance_token_sha256: sha256(EPHEMERAL_TOKEN),
    system_identifier: FAKE_SYSTEM_IDENTIFIER,
    ...overrides,
  };
}

function supabaseMarkerRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    env_name: 'test',
    instance_kind: 'supabase',
    project_ref: AUTHORIZED_TEST_SUPABASE_REF,
    instance_token_sha256: null,
    system_identifier: null,
    ...overrides,
  };
}

const EXPECTED_GUARD_COLUMNS = ['env_name', 'instance_kind', 'instance_token_sha256', 'project_ref', 'provisioned_at', 'singleton', 'system_identifier'];
const EXPECTED_GUARD_CONSTRAINTS = [
  'lrp_environment_guard_env_name_check',
  'lrp_environment_guard_instance_kind_check',
  'lrp_environment_guard_kind_coherence',
  'lrp_environment_guard_pkey',
  'lrp_environment_guard_singleton_check',
];

interface FakePgOptions {
  dbName?: string;
  dbUser?: string;
  appName?: string | null;
  systemIdentifier?: string | null;
  marker?: 'absent' | Array<Record<string, unknown>>;
  markerUnreadable?: boolean;
  legacyStructure?: boolean;
  userTableCount?: number;
}

/**
 * In-memory stand-in for a PostgreSQL server. It records every statement, applies a transaction's
 * writes only when it commits (like MVCC for other sessions), and serializes transactions that take
 * the advisory lock, so concurrent provisioning can be exercised deterministically.
 */
function fakePg(opts: FakePgOptions = {}) {
  const statements: string[] = [];
  let committedMarker: 'absent' | Array<Record<string, unknown>> = opts.marker ?? 'absent';
  let lockChain: Promise<void> = Promise.resolve();

  const makeReader = (view: () => 'absent' | Array<Record<string, unknown>>, onLock?: () => Promise<void>) => ({
    async queryOne<T>(sql: string): Promise<T | null> {
      statements.push(sql);
      if (sql.includes('current_database()')) {
        return {
          db_name: opts.dbName ?? 'lrp_ephemeral_ci',
          db_user: opts.dbUser ?? 'lrp_ci',
          app_name: opts.appName ?? null,
          pg_version: 'PostgreSQL 18',
        } as T;
      }
      if (sql.includes('pg_control_system()')) {
        if (opts.systemIdentifier === null) throw new Error('permission denied for function pg_control_system');
        return { system_identifier: opts.systemIdentifier ?? FAKE_SYSTEM_IDENTIFIER } as T;
      }
      if (sql.includes('pg_advisory_xact_lock')) {
        if (onLock) await onLock();
        return {} as T;
      }
      if (sql.includes("table_name = 'lrp_environment_guard'")) return { present: view() !== 'absent' } as T;
      if (sql.includes('COUNT(*)')) return { cnt: opts.userTableCount ?? 0 } as T;
      throw new Error(`unexpected query in fake server: ${sql}`);
    },
    async queryAll<T>(sql: string): Promise<T[]> {
      statements.push(sql);
      if (sql.includes('information_schema.columns')) {
        const columns = opts.legacyStructure ? EXPECTED_GUARD_COLUMNS.filter((c) => c !== 'singleton') : EXPECTED_GUARD_COLUMNS;
        return columns.map((column_name) => ({ column_name })) as T[];
      }
      if (sql.includes('pg_constraint')) {
        return (opts.legacyStructure ? [] : EXPECTED_GUARD_CONSTRAINTS).map((conname) => ({ conname })) as T[];
      }
      if (opts.markerUnreadable) throw new Error('column "instance_kind" does not exist');
      const rows = view();
      return (rows === 'absent' ? [] : rows.slice(0, 2)) as T[];
    },
  });

  const reader = makeReader(() => committedMarker);
  const db = {
    dialect: 'postgres',
    queryOne: reader.queryOne,
    queryAll: reader.queryAll,
    async transaction<T>(
      fn: (tx: {
        dialect: string;
        queryOne: typeof reader.queryOne;
        queryAll: typeof reader.queryAll;
        execute(sql: string, params?: unknown[]): Promise<unknown>;
      }) => Promise<T>
    ): Promise<T> {
      let pending: 'absent' | Array<Record<string, unknown>> | undefined;
      let releaseLock: (() => void) | undefined;
      const onLock = async () => {
        const previous = lockChain;
        lockChain = new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        await previous;
      };
      const txReader = makeReader(() => pending ?? committedMarker, onLock);
      const tx = {
        dialect: 'postgres',
        queryOne: txReader.queryOne,
        queryAll: txReader.queryAll,
        async execute(sql: string, params: unknown[] = []) {
          statements.push(sql);
          if (sql.includes('CREATE TABLE public.lrp_environment_guard')) pending = [];
          if (sql.includes('INSERT INTO public.lrp_environment_guard')) {
            const row = sql.includes("'supabase'")
              ? supabaseMarkerRow({ project_ref: params[0] })
              : markerRow({ instance_token_sha256: params[0], system_identifier: params[1] });
            pending = [...(pending === undefined || pending === 'absent' ? [] : pending), row];
          }
          return { rowCount: 1 };
        },
      };
      try {
        const result = await fn(tx);
        if (pending !== undefined) committedMarker = pending;
        return result;
      } finally {
        releaseLock?.();
      }
    },
  };
  return { db, statements };
}

const onlyReads = (statements: string[]) => statements.every((sql) => /^\s*SELECT\b/i.test(sql));
const writesOf = (statements: string[]) => statements.filter((sql) => !/^\s*SELECT\b/i.test(sql));

test('SEC-S1.1 & S1.2: Destructive DB guards reject staging, production, missing refs, unidentifiable URLs & verify PG server identity', async () => {
  const validTestUrl = `postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:PassTest123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres`;
  const stagingPoolerUrl = `postgresql://postgres.${KNOWN_STAGING_SUPABASE_REF}:PassStg123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres`;
  const stagingDirectUrl = `postgresql://postgres:PassStg123@db.${KNOWN_STAGING_SUPABASE_REF}.supabase.co:5432/postgres`;
  const stagingTxPoolerUrl = `postgresql://postgres.${KNOWN_STAGING_SUPABASE_REF}:PassStg123@aws-0-eu-west-3.pooler.supabase.com:6543/postgres?pgbouncer=true`;
  const unknownRefUrl = 'postgresql://postgres.otherprojectref123:Pass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres';
  const unidentifiableUrl = 'postgresql://postgres:Pass123@custom-alias.internal:5432/postgres';

  for (const dangerousUrl of [stagingPoolerUrl, stagingDirectUrl, stagingTxPoolerUrl]) {
    assert.throws(
      () =>
        assertDestructiveTestEnvironmentSafe(guardCtx(dangerousUrl, {
          nodeEnv: 'test',
          expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
          protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
        })),
      /ISOLATION TESTS VIOLÉE/
    );
  }

  assert.throws(
    () =>
      assertDestructiveTestEnvironmentSafe(guardCtx(validTestUrl, {
        nodeEnv: 'test',
        expectedTestSupabaseRef: '',
        protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
      })),
    /EXPECTED_TEST_SUPABASE_REF est obligatoire/
  );
  assert.throws(
    () =>
      assertDestructiveTestEnvironmentSafe(guardCtx(validTestUrl, {
        nodeEnv: 'test',
        expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
        protectedSupabaseRefs: '',
      })),
    /PROTECTED_SUPABASE_REFS est obligatoire/
  );

  assert.throws(
    () =>
      assertDestructiveTestEnvironmentSafe(guardCtx(unknownRefUrl, {
        nodeEnv: 'test',
        expectedTestSupabaseRef: 'otherprojectref123',
        protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
      })),
    /ne correspond pas au projet de test autorisé/
  );
  assert.throws(
    () =>
      assertDestructiveTestEnvironmentSafe(guardCtx(unidentifiableUrl, {
        nodeEnv: 'test',
        expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
        protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
      })),
    /aucun project ref Supabase/
  );

  assert.throws(
    () =>
      assertDestructiveTestEnvironmentSafe(guardCtx(validTestUrl, {
        nodeEnv: 'development',
        expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
        protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
      })),
    /NODE_ENV=test est obligatoire/
  );
  assert.throws(
    () =>
      assertDestructiveTestEnvironmentSafe(guardCtx(validTestUrl, {
        nodeEnv: 'test',
        appEnv: 'production',
        expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
        protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
      })),
    /strictement interdits/
  );

  // La base builtin est la production : aucun rollback, même avec l'ancienne autorisation de rollback staging.
  for (const appEnv of ['staging', 'development', 'production']) {
    assert.throws(
      () =>
        assertSafeMigrationTarget({
          action: 'down',
          connectionString: stagingPoolerUrl,
          nodeEnv: appEnv === 'development' ? 'development' : 'production',
          appEnv,
          allowStagingRollback: true,
        }),
      /PRODUCTION|strictement interdit sur la base de production/,
      `down sur la production en APP_ENV=${appEnv}`
    );
  }
  assert.throws(
    () =>
      assertSafeMigrationTarget({
        action: 'down',
        connectionString: unknownRefUrl,
        nodeEnv: 'production',
        appEnv: 'production',
        allowStagingRollback: true,
      }),
    /strictement interdit sur la base de production/
  );
  assert.throws(
    () =>
      assertSafeMigrationTarget({
        action: 'up',
        connectionString: stagingPoolerUrl,
        nodeEnv: 'test',
      }),
    /projet Supabase protégé/
  );

  const previousStagingRef = process.env.STAGING_SUPABASE_REF;
  const previousProductionRef = process.env.PRODUCTION_SUPABASE_REF;
  try {
    process.env.STAGING_SUPABASE_REF = 'stagingprojectref12345';
    process.env.PRODUCTION_SUPABASE_REF = 'productionprojectref123';

    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: validTestUrl, nodeEnv: 'production', appEnv: 'staging' }),
      /cible staging refusée/
    );
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: stagingPoolerUrl, nodeEnv: 'production', appEnv: 'production' }),
      /cible production refusée/
    );
    // A syntactically extracted but non-authorized Supabase ref must be rejected as
    // a production target mismatch; an actually unidentifiable host must fail identity parsing.
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: unknownRefUrl, nodeEnv: 'production', appEnv: 'production' }),
      /cible production refusée/
    );
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: unidentifiableUrl, nodeEnv: 'production', appEnv: 'production' }),
      /impossible d’identifier le projet Supabase/
    );
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', nodeEnv: 'production', appEnv: 'staging' }),
      /URL PostgreSQL explicite est obligatoire/
    );
    // Plus de staging sur la base builtin (production) : seul un projet staging distinct, désigné par STAGING_SUPABASE_REF, passe.
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: stagingPoolerUrl, nodeEnv: 'production', appEnv: 'staging' }),
      /PRODUCTION/
    );
    assert.doesNotThrow(() =>
      assertSafeMigrationTarget({
        action: 'up',
        connectionString: 'postgresql://postgres.stagingprojectref12345:PassStg123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
        nodeEnv: 'production',
        appEnv: 'staging',
      })
    );
    assert.throws(
      () =>
        assertSafeMigrationTarget({
          action: 'down',
          connectionString: 'postgresql://postgres.stagingprojectref12345:PassStg123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
          nodeEnv: 'production',
          appEnv: 'staging',
          allowStagingRollback: false,
        }),
      /migrate:down bloqué sur staging/
    );
    assert.doesNotThrow(() =>
      assertSafeMigrationTarget({
        action: 'up',
        connectionString: 'postgresql://postgres.productionprojectref123:PassProd123@aws-0-eu-west-1.pooler.supabase.com:5432/postgres',
        nodeEnv: 'production',
        appEnv: 'production',
      })
    );
  } finally {
    if (previousStagingRef === undefined) delete process.env.STAGING_SUPABASE_REF;
    else process.env.STAGING_SUPABASE_REF = previousStagingRef;
    if (previousProductionRef === undefined) delete process.env.PRODUCTION_SUPABASE_REF;
    else process.env.PRODUCTION_SUPABASE_REF = previousProductionRef;
  }

  assert.doesNotThrow(() =>
    assertDestructiveTestEnvironmentSafe(guardCtx(validTestUrl, {
      nodeEnv: 'test',
      expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
      protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
    }))
  );

  const supabaseCtx = guardCtx(validTestUrl, {
    expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
    protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
  });
  const okServer = fakePg({
    dbName: 'postgres',
    dbUser: `postgres.${AUTHORIZED_TEST_SUPABASE_REF}`,
    marker: [supabaseMarkerRow()],
  });
  const verified = await verifyPgServerTestTargetIdentity(okServer.db, supabaseCtx);
  assert.equal(verified.projectRef, AUTHORIZED_TEST_SUPABASE_REF);

  const suspiciousServer = fakePg({ dbName: 'postgres', dbUser: `postgres.${KNOWN_STAGING_SUPABASE_REF}`, appName: 'staging' });
  await assert.rejects(
    () => verifyPgServerTestTargetIdentity(suspiciousServer.db, supabaseCtx),
    /métadonnées serveur PostgreSQL suspectes/
  );
});

test('SEC-S1.3: la base builtin est la PRODUCTION (lrp-production) : seule APP_ENV=production la vise, aucun rollback, aucun staging sur cette base', () => {
  const prodUrl = `postgresql://postgres.${KNOWN_PRODUCTION_SUPABASE_REF}:PassProd123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres`;
  assert.equal(KNOWN_STAGING_SUPABASE_REF, KNOWN_PRODUCTION_SUPABASE_REF, 'alias déprécié : même valeur');
  assert.ok((BUILTIN_PROTECTED_SUPABASE_REFS as readonly string[]).includes(KNOWN_PRODUCTION_SUPABASE_REF));

  const previousStagingRef = process.env.STAGING_SUPABASE_REF;
  const previousProductionRef = process.env.PRODUCTION_SUPABASE_REF;
  try {
    delete process.env.STAGING_SUPABASE_REF;
    process.env.PRODUCTION_SUPABASE_REF = KNOWN_PRODUCTION_SUPABASE_REF;

    // Production réelle : autorisée en up et en status.
    for (const action of ['up', 'status'] as const) {
      assert.doesNotThrow(() => assertSafeMigrationTarget({ action, connectionString: prodUrl, nodeEnv: 'production', appEnv: 'production' }));
    }
    // Tout autre environnement est refusé, y compris un .env local (development) et staging.
    for (const [nodeEnv, appEnv] of [['development', 'development'], ['production', 'staging'], ['development', undefined]] as const) {
      assert.throws(
        () => assertSafeMigrationTarget({ action: 'up', connectionString: prodUrl, nodeEnv, appEnv }),
        /PRODUCTION ; APP_ENV=production est obligatoire/,
        `up sur la production en ${nodeEnv}/${appEnv}`
      );
    }
    // Aucun rollback, quelle que soit la configuration.
    for (const appEnv of ['production', 'development']) {
      assert.throws(
        () => assertSafeMigrationTarget({ action: 'down', connectionString: prodUrl, nodeEnv: 'production', appEnv, allowStagingRollback: true }),
        /PRODUCTION|strictement interdit/
      );
    }
    // STAGING_SUPABASE_REF ne peut pas désigner la production (ni être absent).
    process.env.STAGING_SUPABASE_REF = KNOWN_PRODUCTION_SUPABASE_REF;
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: prodUrl, nodeEnv: 'production', appEnv: 'staging' }),
      /PRODUCTION/
    );
    delete process.env.STAGING_SUPABASE_REF;
    assert.throws(
      () =>
        assertSafeMigrationTarget({
          action: 'up',
          connectionString: 'postgresql://postgres.otherstagingref1234:Pass@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
          nodeEnv: 'production',
          appEnv: 'staging',
        }),
      /aucun projet staging n’est configuré/
    );
    // Production sans référence configurée : refus (fail-closed, aucune valeur par défaut).
    delete process.env.PRODUCTION_SUPABASE_REF;
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: prodUrl, nodeEnv: 'production', appEnv: 'production' }),
      /PRODUCTION_SUPABASE_REF doit être configurée/
    );
    // Le projet de test n'est jamais une référence de production valide.
    process.env.PRODUCTION_SUPABASE_REF = AUTHORIZED_TEST_SUPABASE_REF;
    assert.throws(
      () => assertSafeMigrationTarget({ action: 'up', connectionString: prodUrl, nodeEnv: 'production', appEnv: 'production' }),
      /PRODUCTION_SUPABASE_REF doit être configurée/
    );
  } finally {
    if (previousStagingRef === undefined) delete process.env.STAGING_SUPABASE_REF;
    else process.env.STAGING_SUPABASE_REF = previousStagingRef;
    if (previousProductionRef === undefined) delete process.env.PRODUCTION_SUPABASE_REF;
    else process.env.PRODUCTION_SUPABASE_REF = previousProductionRef;
  }
});

test('SEC-S1.U: strict PostgreSQL URL parsing — allowed parameters only, no fragment, unambiguous path and host, no password leak', () => {
  const pw = 'S3cr3t-P4ss';
  const pooler = extractPostgresTargetIdentity(
    `postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:${pw}@aws-0-eu-west-3.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require`
  );
  assert.equal(pooler.supabaseProjectRef, AUTHORIZED_TEST_SUPABASE_REF);
  assert.equal(pooler.databaseIdentity, `supabase:${AUTHORIZED_TEST_SUPABASE_REF}/postgres`);
  assert.ok(!pooler.connectionIdentity.includes(pw), 'the connection identity never contains the password');

  for (const param of ALLOWED_POSTGRES_URL_PARAMS) {
    assert.doesNotThrow(() => extractPostgresTargetIdentity(`postgresql://u:${pw}@db.example.org:5432/app?${param}=x`), param);
  }
  assert.equal(extractPostgresTargetIdentity('postgresql://u@[::1]:5432/db').hostname, '::1');
  assert.equal(extractPostgresTargetIdentity('postgresql://u@[0:0:0:0:0:0:0:1]:5432/db').hostname, '::1');
  assert.equal(extractPostgresTargetIdentity('postgres://u@LOCALHOST/db').hostname, 'localhost');
  assert.equal(extractPostgresTargetIdentity('postgresql://u@localhost/lrp%5Fephemeral%5Fx').database, 'lrp_ephemeral_x');

  const rejected = [
    `mysql://u:${pw}@localhost/db`,
    `http://u:${pw}@localhost/db`,
    `postgresql://u:${pw}@localhost/db#frag`,
    `postgresql://u:${pw}@localhost/db#`,
    `postgresql://u:${pw}@localhost`,
    `postgresql://u:${pw}@localhost/`,
    `postgresql://u:${pw}@localhost//db`,
    `postgresql://u:${pw}@localhost/db/extra`,
    `postgresql://u:${pw}@localhost/a%2Fb`,
    `postgresql://u:${pw}@localhost/a%0Ab`,
    `postgresql://u:${pw}@localhost/a\u0001b`,
    `postgresql://u:${pw}@local host/db`,
    `postgresql://u:${pw}@localhost/${'x'.repeat(64)}`,
    `postgresql://u:${pw}@localhost/db%ZZ`,
    `postgresql://u:${pw}@localhost/db?host=remote.example.org`,
    `postgresql://u:${pw}@localhost/db?port=6543`,
    `postgresql://u:${pw}@localhost/db?user=admin`,
    `postgresql://u:${pw}@localhost/db?dbname=other`,
    `postgresql://u:${pw}@localhost/db?sslpassword=x`,
    `postgresql://u:${pw}@localhost/db?sslmode=require&sslmode=disable`,
    `postgresql://u:${pw}@127.1/db`,
    `postgresql://u:${pw}@2130706433/db`,
    `postgresql://u:${pw}@0x7f000001/db`,
    `postgresql://u:${pw}@[::zz]/db`,
  ];
  for (const url of rejected) {
    let message = '';
    assert.throws(
      () => extractPostgresTargetIdentity(url),
      (err: Error) => {
        message = err.message;
        return /URL PostgreSQL invalide/.test(err.message);
      },
      url
    );
    assert.ok(!message.includes(pw), `error message must never contain the password (${url})`);
  }

  // Anti-collision on the logical database identity: a different user or port does not hide it.
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: 'postgresql://tester:a@db.example.org:5432/app',
        prodDatabaseUrl: 'postgresql://owner:b@db.example.org:6432/app',
      }),
    /même base que DATABASE_URL/
  );
  // An unparseable protected URL makes the comparison impossible: refused.
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: 'postgresql://t@db.example.org/app_test',
        migrationDatabaseUrl: 'postgresql://o@db.example.org/app?host=x',
      }),
    /non analysable/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(guardCtx(`postgresql://u:${pw}@localhost/db?host=evil.example.org`)),
    (err: Error) => /malformée/.test(err.message) && !err.message.includes(pw)
  );
});

test('SEC-S1.E: ephemeral mode needs loopback, a dedicated name AND a confirmed instance; every refusal is read-only', async () => {
  // E1: without the opt-in, a local database stays on the strict Supabase path.
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(guardCtx(EPHEMERAL_URL)),
    /EXPECTED_TEST_SUPABASE_REF est obligatoire|PROTECTED_SUPABASE_REFS est obligatoire/
  );
  assert.throws(() => loadTestDatabaseGuardContext({ TEST_DATABASE_EPHEMERAL: 'yes' }), /doit valoir/);
  assert.doesNotThrow(() => assertDestructiveTestEnvironmentSafe(ephemeralCtx()));
  assert.doesNotThrow(() => assertDestructiveTestEnvironmentSafe(ephemeralCtx('postgresql://lrp_ci@[::1]:55432/lrp_ephemeral_local')));

  // E2: remote, Supabase or non-loopback hosts; a ?host= override can no longer bypass the check.
  for (const url of [
    'postgresql://lrp_ci:x@db.example.org:5432/lrp_ephemeral_ci',
    `postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:x@aws-0-eu-west-3.pooler.supabase.com:5432/lrp_ephemeral_ci`,
    'postgresql://lrp_ci@127.0.0.2:5432/lrp_ephemeral_ci',
  ]) {
    assert.throws(() => assertDestructiveTestEnvironmentSafe(ephemeralCtx(url)), /hôte loopback/, url);
  }
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx(`${EPHEMERAL_URL}?host=db.example.org`)),
    /malformée/
  );

  // E3: loopback with a non-conforming database name.
  for (const url of [
    'postgresql://lrp_ci@localhost:5432/postgres',
    'postgresql://lrp_ci@localhost:5432/lrp_ephemeral_',
    'postgresql://lrp_ci@localhost:5432/LRP_EPHEMERAL_CI',
  ]) {
    assert.throws(() => assertDestructiveTestEnvironmentSafe(ephemeralCtx(url)), /lrp_ephemeral_/, url);
  }

  // E5 and the explicit confirmation token.
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx(EPHEMERAL_URL, { expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF })),
    /incompatible avec EXPECTED_TEST_SUPABASE_REF/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx(EPHEMERAL_URL, { ephemeralInstanceToken: undefined })),
    /TEST_DATABASE_EPHEMERAL_TOKEN/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx(EPHEMERAL_URL, { ephemeralInstanceToken: 'short' })),
    /TEST_DATABASE_EPHEMERAL_TOKEN/
  );

  // The destination must be fully determined by the URL (node-postgres falls back to PGPORT).
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx('postgresql://lrp_ci@localhost/lrp_ephemeral_ci')),
    /port explicitement/
  );
  const portlessSupabaseUrl = `postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:x@aws-0-eu-west-3.pooler.supabase.com/postgres`;
  const supabaseOpts = { expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF, protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF };
  assert.doesNotThrow(() => assertDestructiveTestEnvironmentSafe(guardCtx(portlessSupabaseUrl, supabaseOpts)));
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(guardCtx(portlessSupabaseUrl, { ...supabaseOpts, ambientPgPort: '6543' })),
    /port explicitement/
  );
  assert.equal(loadTestDatabaseGuardContext({ PGPORT: '6543' }).ambientPgPort, '6543');

  // E13: staging/production guards are unchanged in ephemeral mode.
  for (const overrides of [{ appEnv: 'staging' }, { appEnv: 'production' }, { stagingStrict: true }, { nodeEnv: 'production' }]) {
    assert.throws(() => assertDestructiveTestEnvironmentSafe(ephemeralCtx(EPHEMERAL_URL, overrides)), /strictement interdits/);
  }
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx(EPHEMERAL_URL, { nodeEnv: 'development' })),
    /NODE_ENV=test est obligatoire/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx('postgresql://lrp_ci@localhost:5432/lrp_ephemeral_staging')),
    /staging/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(ephemeralCtx(EPHEMERAL_URL, { prodDatabaseUrl: EPHEMERAL_URL })),
    /même base que DATABASE_URL/
  );

  // D: the frozen context decides the mode; changing process.env afterwards has no effect.
  const supabaseModeCtx = guardCtx(EPHEMERAL_URL);
  assert.ok(Object.isFrozen(supabaseModeCtx));
  const prevFlag = process.env.TEST_DATABASE_EPHEMERAL;
  const prevToken = process.env.TEST_DATABASE_EPHEMERAL_TOKEN;
  process.env.TEST_DATABASE_EPHEMERAL = 'true';
  process.env.TEST_DATABASE_EPHEMERAL_TOKEN = EPHEMERAL_TOKEN;
  try {
    assert.throws(
      () => assertDestructiveTestEnvironmentSafe(supabaseModeCtx),
      /EXPECTED_TEST_SUPABASE_REF est obligatoire|PROTECTED_SUPABASE_REFS est obligatoire/
    );
    await assert.rejects(
      () => verifyPgServerTestTargetIdentity(fakePg({ marker: [markerRow()] }).db, supabaseModeCtx),
      /identité projet attendue/
    );
  } finally {
    if (prevFlag === undefined) delete process.env.TEST_DATABASE_EPHEMERAL;
    else process.env.TEST_DATABASE_EPHEMERAL = prevFlag;
    if (prevToken === undefined) delete process.env.TEST_DATABASE_EPHEMERAL_TOKEN;
    else process.env.TEST_DATABASE_EPHEMERAL_TOKEN = prevToken;
  }

  // Server side: a consistent confirmation is accepted with read-only statements.
  const confirmed = fakePg({ marker: [markerRow()] });
  assert.equal((await verifyPgServerTestTargetIdentity(confirmed.db, ephemeralCtx())).mode, 'ephemeral');
  assert.ok(onlyReads(confirmed.statements));

  const refusals: Array<[string, FakePgOptions, RegExp]> = [
    ['E4/E6 server behind localhost without confirmation (marker absent)', { marker: 'absent' }, /lrp_environment_guard absente/],
    ['E4 confirmation copied from another instance', { marker: [markerRow({ system_identifier: '7000000000000000002' })] }, /autre instance/],
    ['E4 wrong instance token', { marker: [markerRow({ instance_token_sha256: sha256('x'.repeat(64)) })] }, /ne correspond pas à la confirmation/],
    ['instance identity unreadable', { marker: [markerRow()], systemIdentifier: null }, /pg_control_system/],
    ['E7 empty marker', { marker: [] }, /vide/],
    ['E8 marker with several rows', { marker: [markerRow(), markerRow()] }, /plusieurs lignes/],
    ['E9 marker declares staging', { marker: [markerRow({ env_name: 'staging' })] }, /« staging »/],
    ['E9 marker declares production', { marker: [markerRow({ env_name: 'production' })] }, /« production »/],
    ['marker of the Supabase kind on an ephemeral target', { marker: [supabaseMarkerRow()] }, /mode attendu « ephemeral »/],
    ['marker bound to a Supabase project', { marker: [markerRow({ project_ref: AUTHORIZED_TEST_SUPABASE_REF })] }, /aucun projet Supabase/],
    ['marker table with an unexpected structure', { marker: [markerRow()], legacyStructure: true }, /format inattendu/],
    ['marker rows unreadable', { marker: [markerRow()], markerUnreadable: true }, /illisible/],
    ['E10 server database differs from the URL', { dbName: 'lrp_ephemeral_other', marker: [markerRow()] }, /ne confirme pas la base éphémère/],
    ['suspicious server metadata', { dbUser: 'production_admin', marker: [markerRow()] }, /métadonnées serveur/],
  ];
  for (const [label, server, pattern] of refusals) {
    const fake = fakePg(server);
    await assert.rejects(() => verifyPgServerTestTargetIdentity(fake.db, ephemeralCtx()), pattern, label);
    assert.ok(onlyReads(fake.statements), `${label}: only SELECT statements may be issued`);
  }

  // E14 / provisioning: refused without the opt-in, on a non-empty database, or over an existing
  // marker; a refusal never issues a write.
  const provisioningRefusals: Array<[string, FakePgOptions, RegExp, TestDatabaseGuardContext]> = [
    ['supabase mode', {}, /exige TEST_DATABASE_EPHEMERAL=true/, guardCtx(EPHEMERAL_URL)],
    ['remote host', {}, /hôte loopback/, ephemeralCtx('postgresql://lrp_ci@db.example.org:5432/lrp_ephemeral_ci')],
    ['non-empty database', { userTableCount: 3 }, /base vide fraîchement créée/, ephemeralCtx()],
    ['existing marker of another token', { marker: [markerRow({ instance_token_sha256: sha256('y'.repeat(64)) })] }, /ne correspond pas/, ephemeralCtx()],
    ['existing empty marker', { marker: [] }, /vide/, ephemeralCtx()],
    ['server database differs from the URL', { dbName: 'lrp_ephemeral_other' }, /ne confirme pas la base éphémère/, ephemeralCtx()],
  ];
  for (const [label, server, pattern, ctx] of provisioningRefusals) {
    const fake = fakePg(server);
    await assert.rejects(() => provisionEphemeralTestDatabaseMarker(fake.db, ctx), pattern, label);
    assert.ok(onlyReads(fake.statements), `${label}: provisioning refusal must not write`);
  }
  const alreadyConfirmed = fakePg({ marker: [markerRow()] });
  assert.deepEqual(await provisionEphemeralTestDatabaseMarker(alreadyConfirmed.db, ephemeralCtx()), { created: false });
  assert.ok(onlyReads(alreadyConfirmed.statements), 're-provisioning a confirmed instance is a read-only no-op');
});

const LRP_TEST_URL = `postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:PassTest123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres`;
const lrpTestCtx = (overrides: Partial<TestDatabaseGuardContext> = {}) =>
  guardCtx(LRP_TEST_URL, {
    expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF,
    protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
    ...overrides,
  });
const lrpTestServer = (opts: FakePgOptions = {}) =>
  fakePg({ dbName: 'postgres', dbUser: `postgres.${AUTHORIZED_TEST_SUPABASE_REF}`, ...opts });

test('SEC-S1.M: Supabase lrp-test mode — project reference, mandatory single coherent marker, staging/production conflicts, 0 write', async () => {
  const ctx = lrpTestCtx();
  assert.doesNotThrow(() => assertDestructiveTestEnvironmentSafe(ctx));

  const accepted = lrpTestServer({ marker: [supabaseMarkerRow()] });
  assert.equal((await verifyPgServerTestTargetIdentity(accepted.db, ctx)).mode, 'supabase');
  assert.ok(onlyReads(accepted.statements));

  const refused: Array<[string, FakePgOptions, RegExp]> = [
    ['absent marker', { marker: 'absent' }, /absente.*obligatoire/],
    ['empty marker', { marker: [] }, /vide/],
    ['several rows', { marker: [supabaseMarkerRow(), supabaseMarkerRow()] }, /plusieurs lignes/],
    ['wrong environment (staging)', { marker: [supabaseMarkerRow({ env_name: 'staging' })] }, /« staging »/],
    ['wrong environment (production)', { marker: [supabaseMarkerRow({ env_name: 'production' })] }, /« production »/],
    ['marker for another project', { marker: [supabaseMarkerRow({ project_ref: 'otherprojectref12345' })] }, /ne désigne pas le projet attendu/],
    ['marker for the staging project', { marker: [supabaseMarkerRow({ project_ref: KNOWN_STAGING_SUPABASE_REF })] }, /ne désigne pas le projet attendu/],
    ['marker without project reference', { marker: [supabaseMarkerRow({ project_ref: null })] }, /ne désigne pas le projet attendu/],
    ['ephemeral marker on lrp-test', { marker: [markerRow()] }, /mode attendu « supabase »/],
    ['unexpected structure', { marker: [supabaseMarkerRow()], legacyStructure: true }, /format inattendu/],
    ['suspicious server metadata', { marker: [supabaseMarkerRow()], appName: 'staging' }, /métadonnées serveur/],
  ];
  for (const [label, server, pattern] of refused) {
    const fake = lrpTestServer(server);
    await assert.rejects(() => verifyPgServerTestTargetIdentity(fake.db, ctx), pattern, label);
    assert.ok(onlyReads(fake.statements), `${label}: 0 write`);
  }

  // Wrong / foreign project references and staging / production conflicts are refused before connecting.
  const urlFor = (ref: string) => `postgresql://postgres.${ref}:x@aws-0-eu-west-3.pooler.supabase.com:5432/postgres`;
  const preConnectRefusals: Array<[string, TestDatabaseGuardContext, RegExp]> = [
    ['wrong project reference', guardCtx(urlFor('otherprojectref12345'), { expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF, protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF }), /au lieu de/],
    ['staging project as target', guardCtx(urlFor(KNOWN_STAGING_SUPABASE_REF), { expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF, protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF }), /ISOLATION TESTS VIOLÉE/],
    ['lrp-test declared as production', lrpTestCtx({ productionSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF }), /projet Supabase protégé/],
    ['lrp-test listed as protected', lrpTestCtx({ protectedSupabaseRefs: `${KNOWN_STAGING_SUPABASE_REF},${AUTHORIZED_TEST_SUPABASE_REF}` }), /projet Supabase protégé/],
    ['same database as DATABASE_URL', lrpTestCtx({ prodDatabaseUrl: LRP_TEST_URL }), /même base que DATABASE_URL/],
    ['same project as MIGRATION_DATABASE_URL', lrpTestCtx({ migrationDatabaseUrl: LRP_TEST_URL.replace(':5432/', ':6543/') }), /MIGRATION_DATABASE_URL/],
    ['same project as STAGING_DATABASE_URL', lrpTestCtx({ stagingDatabaseUrl: urlFor(AUTHORIZED_TEST_SUPABASE_REF) }), /STAGING_DATABASE_URL/],
    ['missing EXPECTED_TEST_SUPABASE_REF', lrpTestCtx({ expectedTestSupabaseRef: '' }), /EXPECTED_TEST_SUPABASE_REF est obligatoire/],
    ['missing staging protection', lrpTestCtx({ protectedSupabaseRefs: '' }), /PROTECTED_SUPABASE_REFS est obligatoire/],
    ['APP_ENV=staging', lrpTestCtx({ appEnv: 'staging' }), /strictement interdits/],
    ['APP_ENV=production', lrpTestCtx({ appEnv: 'production' }), /strictement interdits/],
  ];
  for (const [label, ctxVariant, pattern] of preConnectRefusals) {
    assert.throws(() => assertDestructiveTestEnvironmentSafe(ctxVariant), pattern, label);
  }
  await assert.rejects(
    () => verifyPgServerTestTargetIdentity(lrpTestServer({ marker: [supabaseMarkerRow()] }).db, guardCtx(urlFor('otherprojectref12345'), { expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF })),
    /identité projet attendue/
  );
});

test('SEC-S1.I: lrp-test marker initialisation — typed confirmation, strict guard, idempotent, never overwrites, 0 write on refusal', async () => {
  const confirm = AUTHORIZED_TEST_SUPABASE_REF;
  const refusals: Array<[string, FakePgOptions, TestDatabaseGuardContext, string | undefined, RegExp]> = [
    ['no typed confirmation', {}, lrpTestCtx(), undefined, /LRP_TEST_GUARD_INIT_CONFIRM/],
    ['wrong typed confirmation', {}, lrpTestCtx(), KNOWN_STAGING_SUPABASE_REF, /LRP_TEST_GUARD_INIT_CONFIRM/],
    ['ephemeral mode', {}, ephemeralCtx(), confirm, /interdite en mode éphémère/],
    ['missing EXPECTED_TEST_SUPABASE_REF', {}, lrpTestCtx({ expectedTestSupabaseRef: '' }), confirm, /EXPECTED_TEST_SUPABASE_REF/],
    ['missing staging protection', {}, lrpTestCtx({ protectedSupabaseRefs: '' }), confirm, /PROTECTED_SUPABASE_REFS/],
    ['staging project URL', {}, guardCtx(LRP_TEST_URL.replace(AUTHORIZED_TEST_SUPABASE_REF, KNOWN_STAGING_SUPABASE_REF), { expectedTestSupabaseRef: AUTHORIZED_TEST_SUPABASE_REF, protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF }), confirm, /ISOLATION TESTS VIOLÉE/],
    ['collision with DATABASE_URL', {}, lrpTestCtx({ prodDatabaseUrl: LRP_TEST_URL }), confirm, /DATABASE_URL/],
    ['APP_ENV=production', {}, lrpTestCtx({ appEnv: 'production' }), confirm, /strictement interdits/],
    ['NODE_ENV=development', {}, lrpTestCtx({ nodeEnv: 'development' }), confirm, /NODE_ENV=test est obligatoire/],
    ['suspicious server metadata', { appName: 'production' }, lrpTestCtx(), confirm, /métadonnées serveur/],
    ['existing empty marker', { marker: [] }, lrpTestCtx(), confirm, /vide/],
    ['existing ambiguous marker', { marker: [supabaseMarkerRow(), supabaseMarkerRow()] }, lrpTestCtx(), confirm, /plusieurs lignes/],
    ['existing foreign marker', { marker: [supabaseMarkerRow({ project_ref: KNOWN_STAGING_SUPABASE_REF })] }, lrpTestCtx(), confirm, /ne désigne pas le projet attendu/],
    ['existing ephemeral marker', { marker: [markerRow()] }, lrpTestCtx(), confirm, /mode attendu « supabase »/],
    ['existing table with another structure', { marker: [supabaseMarkerRow()], legacyStructure: true }, lrpTestCtx(), confirm, /format inattendu/],
  ];
  for (const [label, server, ctx, typed, pattern] of refusals) {
    const fake = lrpTestServer(server);
    await assert.rejects(() => initializeSupabaseTestEnvironmentGuard(fake.db, ctx, typed), pattern, label);
    assert.deepEqual(writesOf(fake.statements), [], `${label}: 0 write`);
  }

  const fresh = lrpTestServer({ marker: 'absent' });
  assert.deepEqual(await initializeSupabaseTestEnvironmentGuard(fresh.db, lrpTestCtx(), confirm), { created: true });
  const writes = writesOf(fresh.statements);
  assert.deepEqual(
    writes.map((sql) => sql.trim().split(/\s+/).slice(0, 2).join(' ')),
    ['CREATE TABLE', 'REVOKE ALL', 'DO $$', 'ALTER TABLE', 'INSERT INTO'],
    'creation writes exactly the marker DDL and one row, nothing else'
  );
  assert.ok(writes.every((sql) => !/\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i.test(sql)));
  assert.equal((await verifyPgServerTestTargetIdentity(fresh.db, lrpTestCtx())).projectRef, AUTHORIZED_TEST_SUPABASE_REF);

  const before = fresh.statements.length;
  assert.deepEqual(await initializeSupabaseTestEnvironmentGuard(fresh.db, lrpTestCtx(), confirm), { created: false });
  assert.deepEqual(writesOf(fresh.statements.slice(before)), [], 're-running the initialisation is a read-only no-op');
});

test('SEC-S1.C: concurrent and repeated ephemeral confirmations are serialized — one marker, loser refused, 0 extra write', async () => {
  for (const sameToken of [false, true]) {
    const server = fakePg({ marker: 'absent' });
    const otherToken = sameToken ? EPHEMERAL_TOKEN : crypto.randomBytes(32).toString('hex');
    const results = await Promise.allSettled([
      provisionEphemeralTestDatabaseMarker(server.db, ephemeralCtx()),
      provisionEphemeralTestDatabaseMarker(server.db, ephemeralCtx(EPHEMERAL_URL, { ephemeralInstanceToken: otherToken })),
    ]);
    const creates = writesOf(server.statements).filter((sql) => sql.includes('CREATE TABLE'));
    assert.equal(creates.length, 1, 'exactly one marker table creation');
    assert.equal(writesOf(server.statements).filter((sql) => sql.includes('INSERT INTO')).length, 1, 'exactly one marker row');
    const fulfilled = results.filter((r) => r.status === 'fulfilled') as Array<PromiseFulfilledResult<{ created: boolean }>>;
    if (sameToken) {
      assert.deepEqual(fulfilled.map((r) => r.value.created).sort(), [false, true], 'same token: one creation, one no-op');
    } else {
      assert.equal(fulfilled.length, 1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      assert.match(String(rejected.reason?.message), /ne correspond pas à la confirmation/);
    }
  }

  // A second confirmation of an already confirmed instance: same token is a no-op, any other refused; 0 write.
  const confirmed = fakePg({ marker: [markerRow()] });
  assert.deepEqual(await provisionEphemeralTestDatabaseMarker(confirmed.db, ephemeralCtx()), { created: false });
  await assert.rejects(
    () => provisionEphemeralTestDatabaseMarker(confirmed.db, ephemeralCtx(EPHEMERAL_URL, { ephemeralInstanceToken: 'z'.repeat(64) })),
    /ne correspond pas à la confirmation/
  );
  assert.deepEqual(writesOf(confirmed.statements), []);
});

test('SEC-S1.D: the checked identity is the destination node-postgres really connects to, even with hostile PG* variables', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ConnectionParameters = createRequire(path.join(process.cwd(), 'package.json'))('pg/lib/connection-parameters') as new (config: unknown) => {
    host: string;
    port: number | string;
    user: string;
    database: string;
  };
  const saved = Object.fromEntries(['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { PGHOST: 'evil.example.org', PGPORT: '6543', PGDATABASE: 'evil_db', PGUSER: 'evil_user' });
  try {
    const hostile = loadTestDatabaseGuardContext(process.env);
    assert.equal(hostile.ambientPgPort, '6543');
    assert.equal(hostile.ambientPgUser, 'evil_user');
    const accepted = [
      'postgresql://lrp_ci:pw@localhost:55432/lrp_ephemeral_ci',
      'postgresql://lrp_ci:pw@127.0.0.1:5432/lrp_ephemeral_ci',
      'postgresql://lrp_ci:pw@[0:0:0:0:0:0:0:1]:5432/lrp_ephemeral_ci',
      'postgres://LRP_CI:pw@LOCALHOST:5432/lrp%5Fephemeral%5Fci',
      'postgresql://us%40er:p%40ss@localhost:5432/lrp_ephemeral_ci',
      `postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:pw@aws-0-eu-west-3.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require`,
      `postgresql://postgres:pw@db.${AUTHORIZED_TEST_SUPABASE_REF}.supabase.co:5432/postgres?application_name=x&connect_timeout=5`,
    ];
    for (const url of accepted) {
      const id = extractPostgresTargetIdentity(url);
      const effective = new ConnectionParameters(buildPgPoolConfig(url, { env: { NODE_ENV: 'test' } }).poolConfig);
      assert.deepEqual(
        { host: String(effective.host).replace(/^\[|\]$/g, '').toLowerCase(), port: String(effective.port), user: effective.user, database: effective.database },
        { host: id.hostname, port: id.port, user: id.username, database: id.database },
        url.replace(/:[^:@/]+@/, ':***@')
      );
    }
    // Wherever node-postgres would fall back to PGPORT / PGUSER, the guard refuses before connecting.
    for (const [url, mode] of [
      ['postgresql://lrp_ci@localhost/lrp_ephemeral_ci', 'ephemeral'],
      ['postgresql://localhost:5432/lrp_ephemeral_ci', 'ephemeral'],
      [`postgresql://postgres.${AUTHORIZED_TEST_SUPABASE_REF}:x@aws-0-eu-west-3.pooler.supabase.com/postgres`, 'supabase'],
      [`postgresql://db.${AUTHORIZED_TEST_SUPABASE_REF}.supabase.co:5432/postgres`, 'supabase'],
    ] as const) {
      const ctx = loadTestDatabaseGuardContext(process.env, {
        nodeEnv: 'test',
        testDatabaseUrl: url,
        mode,
        ephemeralInstanceToken: EPHEMERAL_TOKEN,
        expectedTestSupabaseRef: mode === 'supabase' ? AUTHORIZED_TEST_SUPABASE_REF : '',
        protectedSupabaseRefs: KNOWN_STAGING_SUPABASE_REF,
        prodDatabaseUrl: undefined,
        migrationDatabaseUrl: undefined,
        stagingDatabaseUrl: undefined,
        stagingMigrationDatabaseUrl: undefined,
      });
      assert.throws(() => assertDestructiveTestEnvironmentSafe(ctx), /explicitement/, url);
    }
    // Hidden destination overrides in the query string are refused.
    for (const param of ['host=evil.example.org', 'port=6543', 'dbname=other', 'user=admin']) {
      assert.throws(() => assertDestructiveTestEnvironmentSafe(ephemeralCtx(`${EPHEMERAL_URL}?${param}`)), /malformée/, param);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('SEC-S2.1: Strict IDOR isolation between User A and User B across cases, docs, messages, sale declaration & RAG', async () => {
  clearRateLimitBucketsForTests();

  const nadiaToken = await loginAs('nadia.deschamps@exemple.gp'); // owner of case-gp-001
  const marcToken = await loginAs('marc.bellony@exemple.mq'); // owner of case-mq-002
  const sophieToken = await loginAs('sophie.laurent@exemple.fr'); // owner of case-fr-003 / trans-001

  // List cases returns strictly own cases
  const nadiaList = await apiJson('GET', '/api/v1/cases', undefined, nadiaToken);
  assert.equal(nadiaList.status, 200);
  const nadiaCaseIds = (nadiaList.data.cases as { id: string }[]).map((c) => c.id);
  assert.deepEqual(nadiaCaseIds, ['case-gp-001']);

  // Marc cannot read, upload to, message, or inspect Nadia's dossier
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, marcToken)).status, 403);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001/transmission-readiness', undefined, marcToken)).status, 403);
  assert.equal((await apiJson('GET', '/api/v1/requirements/case-gp-001', undefined, marcToken)).status, 403);
  assert.equal((await apiJson('GET', '/api/v1/documents/doc-101/preview', undefined, marcToken)).status, 403);
  assert.equal(
    (await apiUpload('case-gp-001', 'intrusion.pdf', makeMinimalPdf('Intrusion IDOR'), marcToken, 'req-106')).status,
    403
  );
  assert.equal(
    (await apiJson('POST', '/api/v1/facilitation/messages', { caseId: 'case-gp-001', body: 'IDOR test' }, marcToken)).status,
    403
  );

  // Marc cannot post sale-declaration on Sophie's transmission trans-001
  assert.equal(
    (
      await apiJson(
        'POST',
        '/api/v1/transmissions/trans-001/sale-declaration',
        { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-69006-2026-0001' },
        marcToken
      )
    ).status,
    403
  );

  // RAG chatbot passed unauthorized caseId must NOT attach DOSSIER source
  const ragRes = await apiJson(
    'POST',
    '/api/v1/chat/ask',
    { question: 'Quel est le statut du dossier Deschamps ?', caseId: 'case-gp-001' },
    marcToken
  );
  assert.equal(ragRes.status, 200);
  const sources = (ragRes.data.sources || []) as { sourceType: string }[];
  assert.equal(sources.some((s) => s.sourceType === 'DOSSIER'), false);

  // Owner Nadia & Sophie can access their own resources
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, nadiaToken)).status, 200);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-fr-003', undefined, sophieToken)).status, 200);
});

test('SEC-S2.2: Professional least-privilege & explicit case assignment grant/revocation lifecycle', async () => {
  clearRateLimitBucketsForTests();

  const adminToken = await loginAs('ops@m432hz.io');
  const proToken = await loginAs('office.caraibes@notaires.exemple.fr'); // userId = pro-notaire, org-notaire-1

  // Unassigned professional sees ZERO cases and gets 403 everywhere
  const emptyList = await apiJson('GET', '/api/v1/cases', undefined, proToken);
  assert.equal(emptyList.status, 200);
  assert.deepEqual(emptyList.data.cases, []);

  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, proToken)).status, 403);
  assert.equal((await apiJson('GET', '/api/v1/documents/doc-101/preview', undefined, proToken)).status, 403);
  assert.equal(
    (await apiJson('POST', '/api/v1/facilitation/messages', { caseId: 'case-gp-001', body: 'Bonjour notaire' }, proToken)).status,
    403
  );

  // Admin explicitly assigns case-gp-001 to pro-notaire
  const grantRes = await apiJson(
    'POST',
    '/api/v1/admin/case-assignments',
    { caseId: 'case-gp-001', assigneeUserId: 'pro-notaire', actorRole: 'professional', scopeStatus: 'ACTIVE' },
    adminToken
  );
  assert.equal(grantRes.status, 201);

  // Now professional sees ONLY case-gp-001, can read & message, but remains blocked on upload/validate/transmit/sale/admin
  const assignedList = await apiJson('GET', '/api/v1/cases', undefined, proToken);
  assert.deepEqual(
    (assignedList.data.cases as { id: string }[]).map((c) => c.id),
    ['case-gp-001']
  );
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, proToken)).status, 200);
  assert.equal((await apiJson('GET', '/api/v1/documents/doc-101/preview', undefined, proToken)).status, 200);
  assert.equal(
    (await apiJson('POST', '/api/v1/facilitation/messages', { caseId: 'case-gp-001', body: 'Message office notarial' }, proToken)).status,
    201
  );

  // Forbidden actions for professional even on assigned dossier
  assert.equal(
    (await apiUpload('case-gp-001', 'pro-upload.pdf', makeMinimalPdf('Denied pro upload'), proToken, 'req-106')).status,
    403
  );
  assert.equal(
    (await apiJson('POST', '/api/v1/facilitation/validate-document', { documentId: 'doc-105', decision: 'HUMAN_VALIDATED' }, proToken))
      .status,
    403
  );
  assert.equal(
    (
      await apiJson(
        'POST',
        '/api/v1/transmissions',
        { caseId: 'case-gp-001', recipientName: 'Autre', recipientType: 'Notaire' },
        proToken
      )
    ).status,
    403
  );
  assert.equal(
    (
      await apiJson(
        'POST',
        '/api/v1/admin/case-assignments',
        { caseId: 'case-mq-002', assigneeUserId: 'pro-notaire', actorRole: 'professional' },
        proToken
      )
    ).status,
    403
  );

  // Other unassigned dossier remains inaccessible
  assert.equal((await apiJson('GET', '/api/v1/cases/case-mq-002', undefined, proToken)).status, 403);

  // Revocation removes access immediately
  const revokeRes = await apiJson(
    'POST',
    '/api/v1/admin/case-assignments',
    { caseId: 'case-gp-001', assigneeUserId: 'pro-notaire', actorRole: 'professional', scopeStatus: 'REVOKED' },
    adminToken
  );
  assert.equal(revokeRes.status, 201);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, proToken)).status, 403);
  assert.deepEqual((await apiJson('GET', '/api/v1/cases', undefined, proToken)).data.cases, []);

  // Organization-level assignment works via professional_accounts.organization_id ('org-notaire-1')
  const grantOrg = await apiJson(
    'POST',
    '/api/v1/admin/case-assignments',
    { caseId: 'case-mq-002', organizationId: 'org-notaire-1', actorRole: 'professional', scopeStatus: 'ACTIVE' },
    adminToken
  );
  assert.equal(grantOrg.status, 201);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-mq-002', undefined, proToken)).status, 200);
  await apiJson(
    'POST',
    '/api/v1/admin/case-assignments',
    { caseId: 'case-mq-002', organizationId: 'org-notaire-1', actorRole: 'professional', scopeStatus: 'REVOKED' },
    adminToken
  );
});

test('SEC-S2.3: Restricted/inactive facilitators & unknown roles are strictly enforced', async () => {
  clearRateLimitBucketsForTests();

  const db = getDb();
  const adminToken = await loginAs('ops@m432hz.io');
  const now = new Date().toISOString();
  const pwdHash = await hashPassword('FacSecTest#2026!');

  // Create inactive facilitator & restricted_scope facilitator
  await db.execute(
    'INSERT INTO users (id, email, password_hash, full_name, role, territory, token_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
    ['fac-inactive', 'fac.inactive@test.local', pwdHash, 'Facilitateur Inactif', 'facilitator', 'Guadeloupe', now, now]
  );
  await db.execute(
    'INSERT INTO facilitators (id, user_id, display_name, title, organization, active, restricted_scope) VALUES (?, ?, ?, ?, ?, 0, 0)',
    ['fac-row-inact', 'fac-inactive', 'Facilitateur Inactif', 'Junior', 'Cabinet', ]
  );

  await db.execute(
    'INSERT INTO users (id, email, password_hash, full_name, role, territory, token_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
    ['fac-restricted', 'fac.restricted@test.local', pwdHash, 'Facilitateur Restreint', 'facilitator', 'Martinique', now, now]
  );
  await db.execute(
    'INSERT INTO facilitators (id, user_id, display_name, title, organization, active, restricted_scope) VALUES (?, ?, ?, ?, ?, 1, 1)',
    ['fac-row-restr', 'fac-restricted', 'Facilitateur Restreint', 'Junior', 'Cabinet']
  );

  // Schema CHECK constraint rejects unknown roles at DB layer
  await assert.rejects(
    () =>
      db.execute(
        'INSERT INTO users (id, email, password_hash, full_name, role, territory, token_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
        ['user-unknown-role', 'unknown.role@test.local', pwdHash, 'Rôle Inconnu', 'superfake', 'Guadeloupe', now, now]
      ),
    /CHECK constraint failed/
  );

  const inactiveToken = await loginAs('fac.inactive@test.local', 'FacSecTest#2026!');
  const restrictedToken = await loginAs('fac.restricted@test.local', 'FacSecTest#2026!');

  // Inactive facilitator has ZERO access
  assert.deepEqual((await apiJson('GET', '/api/v1/cases', undefined, inactiveToken)).data.cases, []);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, inactiveToken)).status, 403);
  assert.equal((await apiJson('GET', '/api/v1/analysis/exceptions', undefined, inactiveToken)).status, 403);

  // Restricted facilitator without assignment sees ZERO cases and filtered exceptions
  assert.deepEqual((await apiJson('GET', '/api/v1/cases', undefined, restrictedToken)).data.cases, []);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-mq-002', undefined, restrictedToken)).status, 403);
  assert.deepEqual((await apiJson('GET', '/api/v1/analysis/exceptions', undefined, restrictedToken)).data.exceptions, []);
  assert.equal(
    (
      await apiJson(
        'POST',
        '/api/v1/admin/case-assignments',
        { caseId: 'case-mq-002', assigneeUserId: 'fac-restricted', actorRole: 'facilitator' },
        restrictedToken
      )
    ).status,
    403
  );

  // Grant restricted facilitator access specifically to case-mq-002
  const grantFac = await apiJson(
    'POST',
    '/api/v1/admin/case-assignments',
    { caseId: 'case-mq-002', assigneeUserId: 'fac-restricted', actorRole: 'facilitator', scopeStatus: 'ACTIVE' },
    adminToken
  );
  assert.equal(grantFac.status, 201);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-mq-002', undefined, restrictedToken)).status, 200);
  assert.equal((await apiJson('GET', '/api/v1/cases/case-gp-001', undefined, restrictedToken)).status, 403);

  const scopedExceptions = await apiJson('GET', '/api/v1/analysis/exceptions', undefined, restrictedToken);
  assert.equal(scopedExceptions.status, 200);
  assert.ok((scopedExceptions.data.exceptions as { case_id: string }[]).every((e) => e.case_id === 'case-mq-002'));

  // Runtime defense-in-depth: authorizeCaseAccess and listCasesForActor strictly reject unknown role ('superfake')
  assert.deepEqual(await listCasesForActor({ id: 'user-nadia', role: 'superfake' }), []);
  const unknownAuthz = await authorizeCaseAccess({
    actor: { id: 'user-nadia', role: 'superfake' as unknown as 'user' },
    caseId: 'case-gp-001',
    ownerUserId: 'user-nadia',
    action: 'read',
  });
  assert.equal(unknownAuthz.allowed, false);
  assert.equal(unknownAuthz.status, 403);
});

test('SEC-S2.4: Disabling a user revokes active JWT, blocks login/demo-session, audits event & enable restores access', async () => {
  clearRateLimitBucketsForTests();

  const adminToken = await loginAs('ops@m432hz.io');
  const regRes = await apiJson('POST', '/api/v1/users/register', {
    email: 'disable.target@test.local',
    password: 'DisableTarget#2026!',
    fullName: 'Cible Désactivation',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(regRes.status, 201);
  const targetId = String(regRes.data.id);
  const activeToken = String(regRes.data.token);

  assert.equal((await apiJson('GET', '/api/v1/cases', undefined, activeToken)).status, 200);

  // Admin cannot disable itself
  assert.equal((await apiJson('POST', '/api/v1/admin/users/admin-m432hz/disable', {}, adminToken)).status, 400);

  // Admin disables target user
  const disableRes = await apiJson(
    'POST',
    `/api/v1/admin/users/${targetId}/disable`,
    { reason: 'Incident sécurité simulé' },
    adminToken
  );
  assert.equal(disableRes.status, 200);

  // Active token is immediately invalid (disabled_at + incremented token_version)
  assert.equal((await apiJson('GET', '/api/v1/cases', undefined, activeToken)).status, 401);

  // Login blocked (403)
  const blockedLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'disable.target@test.local',
    password: 'DisableTarget#2026!',
  });
  assert.equal(blockedLogin.status, 403);

  // Even if ENABLE_DEMO_AUTH='true' in non-prod, demo-session rejects disabled user
  const prevDemo = process.env.ENABLE_DEMO_AUTH;
  process.env.ENABLE_DEMO_AUTH = 'true';
  try {
    const blockedDemo = await apiJson('POST', '/api/v1/users/demo-session', { userId: targetId });
    assert.equal(blockedDemo.status, 403);
  } finally {
    process.env.ENABLE_DEMO_AUTH = prevDemo;
  }

  // Audit logs record USER_DISABLED & USER_LOGIN_DISABLED_BLOCKED
  const audits = await getDb().queryAll<{ action: string }>(
    'SELECT action FROM audit_logs WHERE resource_id = ? ORDER BY created_at ASC',
    [targetId]
  );
  assert.ok(audits.some((a) => a.action === 'USER_DISABLED'));
  assert.ok(audits.some((a) => a.action === 'USER_LOGIN_DISABLED_BLOCKED'));

  // Re-enable user restores login
  assert.equal((await apiJson('POST', `/api/v1/admin/users/${targetId}/enable`, {}, adminToken)).status, 200);
  const restoredToken = await loginAs('disable.target@test.local', 'DisableTarget#2026!');
  assert.equal((await apiJson('GET', '/api/v1/cases', undefined, restoredToken)).status, 200);
});

test('SEC-S2-BIS: Cross-case requirement/document/validation/sale-proof attacks blocked at API and DB trigger levels', async () => {
  clearRateLimitBucketsForTests();

  const nadiaToken = await loginAs('nadia.deschamps@exemple.gp');

  // 1. API: Nadia uploads to her own case-gp-001 while passing requirementId req-203 from Marc's case-mq-002
  const crossReqUpload = await apiUpload(
    'case-gp-001',
    'cross_case_req.pdf',
    makeMinimalPdf('Tentative liaison inter-dossiers'),
    nadiaToken,
    'req-203'
  );
  assert.equal(crossReqUpload.status, 400);

  const crossAudit = await getDb().queryOne<{ action: string }>(
    "SELECT action FROM audit_logs WHERE action = 'CROSS_CASE_REQUIREMENT_BLOCKED' AND resource_id = 'req-203'"
  );
  assert.ok(crossAudit);

  // 2. API: Uploading directly onto an already HUMAN_VALIDATED requirement (req-101) is blocked (409)
  const overwriteValidated = await apiUpload(
    'case-gp-001',
    'overwrite_validated.pdf',
    makeMinimalPdf('Tentative écrasement pièce validée'),
    nadiaToken,
    'req-101'
  );
  assert.equal(overwriteValidated.status, 409);

  // 3. Direct DB trigger/constraint assertions for all 5 cross-case vectors
  const db = getDb();
  const now = new Date().toISOString();

  await assert.rejects(
    () =>
      db.execute(
        `INSERT INTO documents (id, case_id, requirement_id, file_name, storage_path, storage_backend, mime_type, size_bytes, version, antivirus_status, validation_state, uploaded_at)
         VALUES ('doc-bad-req', 'case-gp-001', 'req-203', 'bad.pdf', 'bad', 'seed', 'application/pdf', 100, 1, 'CLEAN', 'AI_PROPOSED', ?)`,
        [now]
      ),
    /CROSS_CASE_REQUIREMENT_VIOLATION/
  );

  await assert.rejects(
    () => db.execute("UPDATE document_requirements SET linked_document_id = 'doc-101' WHERE id = 'req-203'"),
    /CROSS_CASE_LINKED_DOCUMENT_VIOLATION/
  );

  await assert.rejects(
    () =>
      db.execute(
        `INSERT INTO validations (id, case_id, document_id, actor_type, actor_name, decision, created_at)
         VALUES ('val-bad', 'case-mq-002', 'doc-101', 'MAITRE_JEAN_MARIE', 'JM', 'HUMAN_VALIDATED', ?)`,
        [now]
      ),
    /CROSS_CASE_VALIDATION_VIOLATION/
  );

  await assert.rejects(
    () =>
      db.execute(
        `INSERT INTO transmissions (id, case_id, recipient_name, recipient_type, status, sale_proof_document_id, package_summary, package_json, created_at, updated_at)
         VALUES ('trans-bad', 'case-mq-002', 'Notaire', 'Notaire', 'TRANSMIS', 'doc-101', 'bad', '{}', ?, ?)`,
        [now, now]
      ),
    /CROSS_CASE_SALE_PROOF_VIOLATION/
  );

  await assert.rejects(
    () =>
      db.execute(
        `INSERT INTO sale_proof_history (id, transmission_id, stage, actor_user_id, actor_name, proof_document_id, created_at)
         VALUES ('sph-bad', 'trans-001', 'JUSTIFIED', 'user-sophie', 'Sophie', 'doc-101', ?)`,
        [now]
      ),
    /CROSS_CASE_SALE_HISTORY_VIOLATION/
  );
});

test('SEC-S3: Supabase PG migrations enforce least-privilege REVOKE, RLS on all 45 tables & SECURITY INVOKER functions', async () => {
  const mig003Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/003_lot_s2_isolation_integrity.up.sql'), 'utf8');
  const mig004Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/004_lot_s3_supabase_rls.up.sql'), 'utf8');
  const mig005Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/005_lot_s4_s5_rate_quota.up.sql'), 'utf8');
  const mig006Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/006_lot_storage_outbox.up.sql'), 'utf8');
  const mig007Pg = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/pg/007_lot_s3_fix_public_schema_usage.up.sql'),
    'utf8'
  );
  const mig008Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/008_lot5_notifications.up.sql'), 'utf8');
  const mig009Pg = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/pg/009_lot3_transmission_status_history.up.sql'),
    'utf8'
  );
  const mig010Pg = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/pg/010_lot4_document_cross_references.up.sql'),
    'utf8'
  );
  const mig011Pg = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/pg/011_lot6_media_editorial_workflow.up.sql'),
    'utf8'
  );
  const mig012Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/012_hermes_actions.up.sql'), 'utf8');
  const mig015Pg = fs.readFileSync(path.resolve(process.cwd(), 'migrations/pg/015_immobilier_sale_tracking.up.sql'), 'utf8');

  assert.match(mig004Pg, /REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC/i);
  assert.match(mig004Pg, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC/i);
  assert.match(mig004Pg, /REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC/i);
  assert.match(mig004Pg, /ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC/i);
  assert.match(mig004Pg, /ARRAY\['anon', 'authenticated'\]/);

  // Migration 007 closes the residual PUBLIC USAGE grant on schema public that
  // object-level REVOKEs in 004 did not remove (see migration 007's own comment).
  assert.match(mig007Pg, /REVOKE ALL ON SCHEMA public FROM PUBLIC;/i);

  // All 44 application tables + schema_migrations = 45 tables must enable ROW LEVEL SECURITY across 004 + 005 + 006 + 008 + 009 + 010 + 011 + 012 + 015
  const rlsCombined = `${mig004Pg}\n${mig005Pg}\n${mig006Pg}\n${mig008Pg}\n${mig009Pg}\n${mig010Pg}\n${mig011Pg}\n${mig012Pg}\n${mig015Pg}`;
  const expectedTables = ['schema_migrations', ...TABLE_COPY_ORDER];
  assert.equal(expectedTables.length, 45);
  for (const table of expectedTables) {
    assert.match(
      rlsCombined,
      new RegExp(`ALTER\\s+TABLE\\s+public\\.${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'),
      `RLS manquant sur public.${table}`
    );
  }

  // Trigger functions must use SECURITY INVOKER + fixed search_path and NEVER SECURITY DEFINER
  assert.match(mig003Pg, /SECURITY INVOKER/i);
  assert.match(mig003Pg, /SET search_path = pg_catalog, public/i);
  assert.equal(
    /SECURITY\s+DEFINER/i.test(
      `${mig003Pg}\n${mig004Pg}\n${mig005Pg}\n${mig006Pg}\n${mig007Pg}\n${mig008Pg}\n${mig009Pg}\n${mig010Pg}\n${mig011Pg}\n${mig012Pg}\n${mig015Pg}`
    ),
    false
  );

  // Verify SQLite local migration tracker recorded all 16 migrations (001..016)
  const applied = await getDb().queryAll<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version ASC');
  assert.deepEqual(
    applied.map((r) => r.version),
    ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016']
  );
});

test('SEC-S4: APP_ENV=production strict checks, staging seed block, demo migration guard, trust proxy & distributed DB rate limit', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAppEnv = process.env.APP_ENV;
  const prevSeedStartup = process.env.SEED_ON_STARTUP;
  const prevTrustProxy = process.env.TRUST_PROXY;

  try {
    // APP_ENV=production enforces strict mode even when NODE_ENV=development
    process.env.NODE_ENV = 'development';
    process.env.APP_ENV = 'production';
    assert.equal(isStrictSecurityEnv(), true);
    assert.equal(isDemoOrSeedBlockedEnv(), true);

    // SEED_ON_STARTUP=true forbidden in staging & production
    process.env.SEED_ON_STARTUP = 'true';
    assert.throws(() => assertStartupSeedAllowed(), /SEED_ON_STARTUP=true est strictement interdit/);
    await assert.rejects(() => seedDatabaseIfEmpty(getDb()), /strictement interdit en staging ou production/);

    // Demo accounts in SQLite source blocked when targeting staging/production
    await assert.rejects(
      () => assertSourceFreeOfDemoAccountsForStrictEnv(getDb()),
      /compte\(s\) de démonstration interdits/
    );

    // Trust proxy parser
    process.env.TRUST_PROXY = 'false';
    assert.equal(getTrustProxyConfig(), false);
    process.env.TRUST_PROXY = 'true';
    assert.equal(getTrustProxyConfig(), true);
    process.env.TRUST_PROXY = '2';
    assert.equal(getTrustProxyConfig(), 2);
    process.env.TRUST_PROXY = 'loopback';
    assert.equal(getTrustProxyConfig(), 'loopback');
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
    if (prevSeedStartup === undefined) delete process.env.SEED_ON_STARTUP;
    else process.env.SEED_ON_STARTUP = prevSeedStartup;
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
  }

  // Distributed DB-backed rate limiter shared across two independent Express app instances
  await clearRateLimitBucketsForTests();
  const app1 = createConfiguredExpressApp({ isProd: false });
  const app2 = createConfiguredExpressApp({ isProd: false });
  const srv1 = http.createServer(app1);
  const srv2 = http.createServer(app2);
  await Promise.all([
    new Promise<void>((r) => srv1.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => srv2.listen(0, '127.0.0.1', () => r())),
  ]);

  try {
    const url1 = `http://127.0.0.1:${(srv1.address() as net.AddressInfo).port}`;
    const url2 = `http://127.0.0.1:${(srv2.address() as net.AddressInfo).port}`;

    // /api/v1/users/register has limit 15/min; alternate across srv1 and srv2
    let hit429 = false;
    let retryAfterHeader: string | null = null;
    for (let i = 0; i < 18; i += 1) {
      const target = i % 2 === 0 ? url1 : url2;
      const r = await apiJson('POST', '/api/v1/users/register', {}, undefined, target);
      if (r.status === 429) {
        hit429 = true;
        retryAfterHeader = r.headers.get('retry-after');
        break;
      }
      assert.equal(r.status, 400);
    }
    assert.equal(hit429, true, 'Rate limit across 2 app instances should return HTTP 429');
    assert.ok(retryAfterHeader && Number(retryAfterHeader) >= 1);

    const bucketRow = await getDb().queryOne<{ hit_count: number }>(
      "SELECT hit_count FROM rate_limit_buckets WHERE bucket_key LIKE '%auth-register%'"
    );
    assert.ok(bucketRow && Number(bucketRow.hit_count) >= 15);
  } finally {
    await clearRateLimitBucketsForTests();
    srv1.closeAllConnections?.();
    srv2.closeAllConnections?.();
    await Promise.all([
      new Promise<void>((r) => srv1.close(() => r())),
      new Promise<void>((r) => srv2.close(() => r())),
    ]);
  }
});

test('SEC-S5.1: Sale proof lifecycle never reaches JUSTIFIED or VENTE RÉALISÉE without same-case CLEAN HUMAN_VALIDATED document', async () => {
  clearRateLimitBucketsForTests();

  const sophieToken = await loginAs('sophie.laurent@exemple.fr');
  const facToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');

  // 1. Text/regex-only sale declaration (no proofDocumentId) remains strictly DECLARED (never JUSTIFIED)
  const declTextOnly = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-69006-2026-8841' },
    sophieToken
  );
  assert.equal(declTextOnly.status, 200);
  assert.equal(declTextOnly.data.saleValidationState, 'DECLARED');

  // 2. PATCH VENTE RÉALISÉE with regex-only ref and NO proof document is rejected (422)
  const patchTextOnly = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    { status: 'VENTE RÉALISÉE', saleProofType: 'ATTESTATION_NOTARIALE', saleProofReference: 'NOT-69006-2026-8841' },
    facToken
  );
  assert.equal(patchTextOnly.status, 422);

  // 3. Cross-case HUMAN_VALIDATED document (doc-101 belongs to case-gp-001, not case-fr-003) is rejected
  const declCrossCaseDoc = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-69006-2026-8841', proofDocumentId: 'doc-101' },
    sophieToken
  );
  assert.equal(declCrossCaseDoc.status, 400);

  // 4. Same-case unvalidated (AI_PROPOSED) document uploaded to case-fr-003 stays DECLARED & fails VENTE RÉALISÉE
  const unvalUpload = await apiUpload(
    'case-fr-003',
    'attestation_non_validee.pdf',
    makeMinimalPdf('Attestation notariale non validée'),
    sophieToken
  );
  assert.equal(unvalUpload.status, 201);
  const unvalDocId = String(unvalUpload.data.documentId);

  const declUnvalDoc = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-69006-2026-8841', proofDocumentId: unvalDocId },
    sophieToken
  );
  assert.equal(declUnvalDoc.status, 200);
  assert.equal(declUnvalDoc.data.saleValidationState, 'DECLARED');

  const patchUnvalDoc = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: 'NOT-69006-2026-8841',
      saleProofDocumentId: unvalDocId,
    },
    facToken
  );
  assert.equal(patchUnvalDoc.status, 422);

  // 5. Same-case CLEAN + HUMAN_VALIDATED document (doc-302) -> JUSTIFIED -> VENTE RÉALISÉE
  const declValid = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    {
      proofType: 'ATTESTATION_NOTARIALE',
      proofReference: 'NOT-69006-2026-8841',
      proofDocumentId: 'doc-302',
      externalVerificationNote: 'Vérifié contre expédition notariale',
    },
    sophieToken
  );
  assert.equal(declValid.status, 200);
  assert.equal(declValid.data.saleValidationState, 'JUSTIFIED');

  const patchValid = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: 'NOT-69006-2026-8841',
      saleProofDocumentId: 'doc-302',
    },
    facToken
  );
  assert.equal(patchValid.status, 200);

  const transRow = await getDb().queryOne<{
    status: string;
    sale_validation_state: string;
    sale_external_verification_status: string;
  }>('SELECT status, sale_validation_state, sale_external_verification_status FROM transmissions WHERE id = ?', ['trans-001']);
  assert.equal(transRow?.status, 'VENTE RÉALISÉE');
  assert.equal(transRow?.sale_validation_state, 'VALIDATED');
  assert.equal(transRow?.sale_external_verification_status, 'VERIFIED_DOCUMENT_AND_REFERENCE');
});

test('SEC-S5.2: Fail-closed audit logging aborts critical operations if audit persistence fails', async () => {
  clearRateLimitBucketsForTests();

  const adminToken = await loginAs('ops@m432hz.io');
  const db = getDb();

  await db.execRaw(`
    CREATE TRIGGER trg_test_fail_audit_ins
    BEFORE INSERT ON audit_logs
    FOR EACH ROW
    BEGIN
      SELECT RAISE(ABORT, 'SIMULATED_AUDIT_OUTAGE');
    END;
  `);

  try {
    await assert.rejects(
      () =>
        writeAuditLog({
          actorUserId: 'admin-m432hz',
          actorRole: 'admin',
          action: 'CRITICAL_OP',
          resourceType: 'user',
        }),
      /AUDIT_LOG_FAILURE/
    );

    // Critical endpoint returns 500 instead of silently swallowing audit outage, and rolls back mutation
    const res = await apiJson(
      'POST',
      '/api/v1/media/articles',
      { title: 'Test Audit Fail Closed', category: 'Guides', body: 'Contenu test' },
      adminToken
    );
    assert.equal(res.status, 500);
    const notSaved = await db.queryOne<{ id: string }>(
      "SELECT id FROM media_articles WHERE title = 'Test Audit Fail Closed'"
    );
    assert.equal(notSaved, null);
  } finally {
    await db.execRaw('DROP TRIGGER IF EXISTS trg_test_fail_audit_ins;');
  }
});

test('SEC-S5.3: Atomic AI quota reservation enforces strict ceiling under 8 concurrent Promise.all requests (zero TOCTOU)', async () => {
  clearRateLimitBucketsForTests();

  const reg = await apiJson('POST', '/api/v1/users/register', {
    email: 'quota.race@test.local',
    password: 'KreyolSecure!2026#',
    fullName: 'Quota Concurrency',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(reg.status, 201);
  const userId = String(reg.data.id);
  const userToken = String(reg.data.token);

  const prevUserQuota = process.env.AI_DAILY_QUOTA_USER;
  process.env.AI_DAILY_QUOTA_USER = '3';
  try {
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        apiJson('POST', '/api/v1/chat/ask', { question: `Question parallèle ${idx + 1} sur l'indivision` }, userToken)
      )
    );

    const okCount = burst.filter((r) => r.status === 200).length;
    const rejected429 = burst.filter((r) => r.status === 429);
    assert.equal(okCount, 3, `Expected exactly 3 allowed calls, got ${okCount}`);
    assert.equal(rejected429.length, 5, `Expected exactly 5 HTTP 429 responses, got ${rejected429.length}`);
    for (const rej of rejected429) {
      assert.ok(rej.headers.get('retry-after'));
    }

    const dbCommitted = await getDb().queryOne<{ cnt: number }>(
      "SELECT COUNT(*) as cnt FROM ai_usage_logs WHERE user_id = ? AND status = 'ALLOWED' AND reservation_state = 'COMMITTED'",
      [userId]
    );
    assert.equal(Number(dbCommitted?.cnt ?? 0), 3);
  } finally {
    if (prevUserQuota === undefined) delete process.env.AI_DAILY_QUOTA_USER;
    else process.env.AI_DAILY_QUOTA_USER = prevUserQuota;
  }
});

test('SEC-S6: CI/CD workflow enforces lrp-test guards, Docker build & migrate:up:prod and lockfile matches package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
    devDependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  const lockRaw = fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf8');
  const lock = JSON.parse(lockRaw) as {
    lockfileVersion: number;
    packages?: Record<string, { devDependencies?: Record<string, string>; version?: string }>;
  };

  assert.ok(lock.lockfileVersion >= 2);
  assert.equal(pkg.devDependencies?.esbuild, '^0.28.0');
  assert.equal(lock.packages?.['']?.devDependencies?.esbuild, '^0.28.0');
  assert.match(pkg.scripts?.['migrate:up:prod'] || '', /dist-server\/scripts\/migrate\.mjs/);

  const workflow = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci-cd-staging.yml'), 'utf8');
  assert.match(workflow, /npm ci/);
  assert.match(workflow, /docker build/);
  assert.match(workflow, /EXPECTED_TEST_SUPABASE_REF:\s*afugxnknltuphtmhpdwn/);
  assert.match(workflow, /PROTECTED_SUPABASE_REFS:\s*viubgqcafpvmbkxprcxv/);
  assert.match(workflow, /npm run migrate:up:prod/);
});
