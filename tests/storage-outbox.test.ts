import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-outbox-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'outbox-test.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-outbox-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import {
  getStorageConfig,
  loadTestDatabaseGuardContext,
  redactStorageErrorMessage,
  verifyPgServerTestTargetIdentity,
} from '../server/config';
import {
  createDbAdapter,
  getDb,
  initDatabaseSchema,
  seedDatabaseIfEmpty,
  setDbAdapterForTesting,
  translatePlaceholdersToPg,
  type DbAdapter,
  type DbClient,
} from '../server/db';
import { runControlledOrphanCleanup } from '../server/orphanCleanup';
import { clearRateLimitBucketsForTests } from '../server/security';
import { buildDocumentStorageKey, deleteStoredObject, putEncryptedObject } from '../server/storage';
import {
  claimStorageOperationsBatch,
  compensateUploadedObject,
  enqueueStorageOperation,
  isStorageKeyReferenced,
  runStorageOutboxWorker,
} from '../server/storageOutbox';

let server: http.Server;
let baseUrl = '';

test.before(async () => {
  const db = getDb();
  if (db.dialect === 'postgres') {
    // Server-side identity / instance confirmation before the first migration or seed write.
    await verifyPgServerTestTargetIdentity(db, loadTestDatabaseGuardContext());
  }
  await initDatabaseSchema(db);
  await seedDatabaseIfEmpty(db);
  const app = createConfiguredExpressApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await getDb().close();
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function apiJson(method: string, urlPath: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function createUserAndDraftDoc(params: {
  email: string;
  storageBackend?: 'local-encrypted' | 's3';
  createDiskFile?: boolean;
}) {
  const db = getDb();
  await clearRateLimitBucketsForTests();
  const reg = await apiJson('POST', '/api/v1/users/register', {
    email: params.email,
    password: 'PatrimoineVault#2026!99',
    fullName: 'Client Outbox Test',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(reg.status, 201);
  const token = String(reg.data.token);
  const userId = String(reg.data.id);

  const createdCase = await apiJson(
    'POST',
    '/api/v1/cases',
    {
      title: 'Dossier Brouillon Outbox',
      caseType: 'indivision',
      territory: 'Guadeloupe',
      commune: 'Les Abymes',
      hasRealEstate: true,
      hasDeceasedOwner: true,
      heirCount: 2,
    },
    token
  );
  assert.equal(createdCase.status, 201);
  const caseId = String((createdCase.data.case as Record<string, unknown>).id);
  const docId = `doc-ob-${crypto.randomUUID().slice(0, 8)}`;
  const key = buildDocumentStorageKey(caseId, docId, 'titre_brouillon.pdf');
  const verKey = `${key}.v0`;
  const backend = params.storageBackend ?? 'local-encrypted';
  const now = new Date().toISOString();

  if (params.createDiskFile !== false && backend === 'local-encrypted') {
    await putEncryptedObject(key, Buffer.from('encrypted-payload-primary'), { caseId, documentId: docId });
    await putEncryptedObject(verKey, Buffer.from('encrypted-payload-v0'), { caseId, documentId: docId });
  }

  await db.execute(
    `INSERT INTO documents (
       id, case_id, file_name, storage_path, storage_backend, storage_key, mime_type, size_bytes, version, antivirus_status, validation_state, uploaded_at
     ) VALUES (?, ?, 'titre_brouillon.pdf', ?, ?, ?, 'application/pdf', 128, 2, 'CLEAN', 'AI_PROPOSED', ?)`,
    [docId, caseId, key, backend, key, now]
  );
  await db.execute(
    `INSERT INTO document_versions (
       id, document_id, version_number, storage_path, storage_backend, storage_key, size_bytes, created_at
     ) VALUES (?, ?, 1, ?, ?, ?, 128, ?)`,
    [`ver-ob-${crypto.randomUUID().slice(0, 8)}`, docId, verKey, backend, verKey, now]
  );

  return { token, userId, caseId, docId, key, verKey };
}

// -----------------------------------------------------------------------------------------
// Dialect-aware fault-injection triggers for the post-commit / rollback RGPD tests below.
// Mirrors the pattern already used in tests/lot0.test.ts (SQLite RAISE(ABORT)) and
// tests/pg-migrations.test.ts (Postgres CREATE FUNCTION + TRIGGER) — no production code is
// touched, only the test database's trigger catalog, scoped tightly and dropped in `finally`.
// -----------------------------------------------------------------------------------------

async function installAuditFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`
      CREATE OR REPLACE FUNCTION ${triggerName}_fn() RETURNS trigger
      LANGUAGE plpgsql AS $outbox_fail_audit$
      BEGIN
        RAISE EXCEPTION 'SIMULATED_AUDIT_OUTAGE';
      END;
      $outbox_fail_audit$;
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION ${triggerName}_fn();
    `);
  } else {
    await db.execRaw(`
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_AUDIT_OUTAGE');
      END;
    `);
  }
}

async function dropAuditFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`DROP TRIGGER IF EXISTS ${triggerName} ON audit_logs; DROP FUNCTION IF EXISTS ${triggerName}_fn();`);
  } else {
    await db.execRaw(`DROP TRIGGER IF EXISTS ${triggerName};`);
  }
}

// Fails only the informational post-commit summary audit insert (its details_json carries
// `reportingDegradedBeforeThisEntry`), never the atomic in-transaction audit entry (whose
// details_json never contains that key) — so a transactional write can still commit normally
// while this trigger is installed.
async function installSummaryAuditFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`
      CREATE OR REPLACE FUNCTION ${triggerName}_fn() RETURNS trigger
      LANGUAGE plpgsql AS $outbox_fail_summary_audit$
      BEGIN
        IF NEW.details_json LIKE '%reportingDegradedBeforeThisEntry%' THEN
          RAISE EXCEPTION 'SIMULATED_SUMMARY_AUDIT_FAILURE';
        END IF;
        RETURN NEW;
      END;
      $outbox_fail_summary_audit$;
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION ${triggerName}_fn();
    `);
  } else {
    await db.execRaw(`
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON audit_logs
      WHEN NEW.details_json LIKE '%reportingDegradedBeforeThisEntry%'
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_SUMMARY_AUDIT_FAILURE');
      END;
    `);
  }
}

async function dropSummaryAuditFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  await dropAuditFailureTrigger(db, triggerName);
}

// Fails the outbox worker's claim UPDATE (status -> PROCESSING), simulating the worker
// machinery itself throwing (distinct from a per-operation deleteFn failure, which the worker
// already catches and retries internally).
async function installClaimFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`
      CREATE OR REPLACE FUNCTION ${triggerName}_fn() RETURNS trigger
      LANGUAGE plpgsql AS $outbox_fail_claim$
      BEGIN
        RAISE EXCEPTION 'SIMULATED_WORKER_CLAIM_FAILURE';
      END;
      $outbox_fail_claim$;
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON storage_operations
      FOR EACH ROW
      WHEN (NEW.status = 'PROCESSING')
      EXECUTE FUNCTION ${triggerName}_fn();
    `);
  } else {
    await db.execRaw(`
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON storage_operations
      WHEN NEW.status = 'PROCESSING'
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_WORKER_CLAIM_FAILURE');
      END;
    `);
  }
}

async function dropClaimFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`DROP TRIGGER IF EXISTS ${triggerName} ON storage_operations; DROP FUNCTION IF EXISTS ${triggerName}_fn();`);
  } else {
    await db.execRaw(`DROP TRIGGER IF EXISTS ${triggerName};`);
  }
}

// Fails only the final best-effort reporting UPDATE on rgpd_requests (the transactional INSERT
// that happens earlier, inside db.transaction, is unaffected since this trigger fires on UPDATE).
async function installRgpdRequestsUpdateFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`
      CREATE OR REPLACE FUNCTION ${triggerName}_fn() RETURNS trigger
      LANGUAGE plpgsql AS $outbox_fail_rgpd_update$
      BEGIN
        RAISE EXCEPTION 'SIMULATED_RGPD_REQUESTS_REPORTING_UPDATE_FAILURE';
      END;
      $outbox_fail_rgpd_update$;
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON rgpd_requests
      FOR EACH ROW EXECUTE FUNCTION ${triggerName}_fn();
    `);
  } else {
    await db.execRaw(`
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON rgpd_requests
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_RGPD_REQUESTS_REPORTING_UPDATE_FAILURE');
      END;
    `);
  }
}

async function dropRgpdRequestsUpdateFailureTrigger(db: DbClient, triggerName: string): Promise<void> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`DROP TRIGGER IF EXISTS ${triggerName} ON rgpd_requests; DROP FUNCTION IF EXISTS ${triggerName}_fn();`);
  } else {
    await db.execRaw(`DROP TRIGGER IF EXISTS ${triggerName};`);
  }
}

// summarizeStorageOperationsByIds only ever issues a plain SELECT, which no SQL trigger can
// intercept in either SQLite or PostgreSQL (BEFORE/AFTER triggers fire on INSERT/UPDATE/DELETE,
// never on SELECT). To exercise its failure path through the real HTTP route without touching
// production code, this wraps the live DbAdapter at the infrastructure boundary: every call is
// delegated unchanged to the real adapter (same connection/pool, real transactions, real tx
// clients handed to db.transaction callbacks) except the one exact query shape used by
// summarizeStorageOperationsByIds, which is made to throw. This is not a mock of business logic
// — every table, transaction and route still runs for real; only that single read is faulted.
function wrapDbWithQueryAllFailure(
  realDb: DbAdapter,
  shouldFail: (sql: string) => boolean,
  errorMessage: string
): DbAdapter {
  return {
    dialect: realDb.dialect,
    poolerMode: realDb.poolerMode,
    async queryAll<T>(sql: string, params?: unknown[]): Promise<T[]> {
      if (shouldFail(sql)) {
        throw new Error(errorMessage);
      }
      return realDb.queryAll<T>(sql, params);
    },
    queryOne: (sql, params) => realDb.queryOne(sql, params),
    execute: (sql, params) => realDb.execute(sql, params),
    execRaw: (sql) => realDb.execRaw(sql),
    transaction: (fn) => realDb.transaction(fn),
    withDedicatedSession: realDb.withDedicatedSession
      ? (fn) => realDb.withDedicatedSession!(fn)
      : undefined,
    healthCheck: () => realDb.healthCheck(),
    close: () => realDb.close(),
    targetDescription: () => realDb.targetDescription(),
  };
}

// The exact query text summarizeStorageOperationsByIds issues (server/storageOutbox.ts):
// `SELECT * FROM storage_operations WHERE id IN (...) ORDER BY created_at ASC`. This shape is
// unique to that function: claimStorageOperationsBatch's own id-filtered SELECT always orders by
// `next_attempt_at ASC, created_at ASC`, and listStorageOperationsSummary never filters by id.
function isSummarizeStorageOperationsQuery(sql: string): boolean {
  return (
    sql.includes('FROM storage_operations WHERE id IN') &&
    sql.includes('ORDER BY created_at ASC') &&
    !sql.includes('next_attempt_at')
  );
}

test('1. RGPD suppression réussie : outbox créée dans la transaction, objets et versions supprimés, statuts COMPLETED', async () => {
  const db = getDb();
  const cfg = getStorageConfig();
  const { token, userId, docId, key, verKey } = await createUserAndDraftDoc({
    email: `outbox-ok-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });

  const primaryDiskPath = path.resolve(cfg.localEncryptedDir, key);
  const versionDiskPath = path.resolve(cfg.localEncryptedDir, verKey);
  assert.equal(fs.existsSync(primaryDiskPath), true);
  assert.equal(fs.existsSync(versionDiskPath), true);

  const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.status, 'COMPLETED');
  assert.equal(delRes.data.logicalErasureCompleted, true);
  assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
  assert.equal(delRes.data.physicalDeletionStatus, 'COMPLETED');

  // Physical files and versions must be gone from storage
  assert.equal(fs.existsSync(primaryDiskPath), false);
  assert.equal(fs.existsSync(versionDiskPath), false);

  // storage_operations must track both document key and version key as COMPLETED
  const ops = await db.queryAll<{ id: string; status: string; storage_key: string; completed_at: string | null }>(
    'SELECT id, status, storage_key, completed_at FROM storage_operations WHERE document_id = ?',
    [docId]
  );
  assert.equal(ops.length, 2);
  for (const op of ops) {
    assert.equal(op.status, 'COMPLETED');
    assert.ok(op.completed_at);
  }

  // rgpd_requests & session revocation must match
  const rgpdRow = await db.queryOne<{ status: string; details_json: string }>(
    'SELECT status, details_json FROM rgpd_requests WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1',
    [userId]
  );
  assert.equal(rgpdRow?.status, 'COMPLETED');
  const details = JSON.parse(rgpdRow!.details_json) as Record<string, unknown>;
  assert.equal(details.logicalErasureCompleted, true);
  assert.equal(details.physicalDeletionStatus, 'COMPLETED');

  const postDel = await apiJson('GET', '/api/v1/cases', undefined, token);
  assert.equal(postDel.status, 401);
});

test('2. RGPD échec de suppression stockage + reprise avec backoff + rédaction des secrets dans last_error', async () => {
  const db = getDb();
  const prevStorage = {
    STORAGE_BACKEND: process.env.STORAGE_BACKEND,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
  };

  const fakeSecret = 'SCW_TEST_SECRET_NEVER_EXPOSE_987654';
  const fakeKeyId = 'SCWACCESSKEYNEVER99';

  process.env.STORAGE_BACKEND = 's3';
  process.env.S3_BUCKET = 'lrp-outbox-test-bucket';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:1';
  process.env.S3_ACCESS_KEY_ID = fakeKeyId;
  process.env.S3_SECRET_ACCESS_KEY = fakeSecret;
  process.env.S3_FORCE_PATH_STYLE = 'true';

  try {
    const { token, userId, docId } = await createUserAndDraftDoc({
      email: `outbox-s3fail-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
      storageBackend: 's3',
      createDiskFile: false,
    });

    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);
    assert.equal(delRes.status, 202);
    assert.equal(delRes.data.status, 'PENDING_STORAGE_DELETION');
    assert.equal(delRes.data.logicalErasureCompleted, true);
    assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
    assert.equal(delRes.data.physicalDeletionStatus, 'PENDING');
    assert.equal(
      String(delRes.data.message).includes('effacées du stockage'),
      false,
      'La réponse API ne doit JAMAIS prétendre que le stockage a été effacé si la suppression a échoué'
    );

    const ops = await db.queryAll<{ status: string; attempts: number; last_error: string }>(
      'SELECT status, attempts, last_error FROM storage_operations WHERE document_id = ?',
      [docId]
    );
    assert.equal(ops.length, 2);
    for (const op of ops) {
      assert.equal(op.status, 'PENDING');
      assert.equal(op.attempts, 1);
      assert.ok(op.last_error);
      assert.equal(op.last_error.includes(fakeSecret), false);
      assert.equal(op.last_error.includes(fakeKeyId), false);
    }

    const rgpdRow = await db.queryOne<{ status: string; details_json: string }>(
      'SELECT status, details_json FROM rgpd_requests WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1',
      [userId]
    );
    assert.equal(rgpdRow?.status, 'COMPLETED');
    const parsedDetails = JSON.parse(rgpdRow!.details_json) as Record<string, unknown>;
    assert.equal(parsedDetails.logicalErasureStatus, 'COMPLETED');
    assert.equal(parsedDetails.physicalDeletionStatus, 'PENDING');
  } finally {
    for (const [k, v] of Object.entries(prevStorage)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // Worker recovery & transition to COMPLETED / FAILED with scrubbed secrets
  const scrubbed = redactStorageErrorMessage(
    new Error('connect failed postgres://admin:SuperSecretPass@db.internal:5432/prod?X-Amz-Signature=abc123 Authorization: Bearer tok123')
  );
  assert.equal(scrubbed.includes('SuperSecretPass'), false);
  assert.equal(scrubbed.includes('abc123'), false);
  assert.equal(scrubbed.includes('tok123'), false);

  const retryCaseId = `case-retry-${crypto.randomUUID().slice(0, 6)}`;
  const retryKey = buildDocumentStorageKey(retryCaseId, 'doc-retry', 'retry.pdf');
  await putEncryptedObject(retryKey, Buffer.from('retry-bytes'), { caseId: retryCaseId, documentId: 'doc-retry' });
  const diskTarget = path.resolve(getStorageConfig().localEncryptedDir, retryKey);

  const enq = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: retryKey,
    maxAttempts: 3,
  });
  assert.ok(enq);

  const failReport = await runStorageOutboxWorker({
    db,
    operationIds: [enq.operation.id],
    baseBackoffMs: 1000,
    maxBackoffMs: 5000,
    deleteFn: async () => {
      throw new Error('Network error contacting https://s3.fr-par.scw.cloud/bucket?X-Amz-Credential=secret123');
    },
  });
  assert.equal(failReport.retried, 1);
  assert.equal(fs.existsSync(diskTarget), true);

  const pendingRow = await db.queryOne<{ status: string; attempts: number; last_error: string }>(
    'SELECT status, attempts, last_error FROM storage_operations WHERE id = ?',
    [enq.operation.id]
  );
  assert.equal(pendingRow?.status, 'PENDING');
  assert.equal(pendingRow?.attempts, 1);
  assert.equal(pendingRow?.last_error?.includes('secret123'), false);

  // Before next_attempt_at, worker must NOT claim early
  const tooEarly = await runStorageOutboxWorker({
    db,
    operationIds: [enq.operation.id],
    now: new Date(Date.now() + 100),
  });
  assert.equal(tooEarly.claimed, 0);

  // Once next_attempt_at is reached, worker recovers and deletes file
  const recover = await runStorageOutboxWorker({
    db,
    operationIds: [enq.operation.id],
    now: new Date(Date.now() + 10_000),
  });
  assert.equal(recover.completed, 1);
  assert.equal(fs.existsSync(diskTarget), false);

  // Exhausting maxAttempts transitions status to FAILED
  const failMax = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: `cases/max-fail/docs/d1/fail_${crypto.randomUUID().slice(0, 6)}.enc`,
    maxAttempts: 2,
  });
  assert.ok(failMax);
  await runStorageOutboxWorker({
    db,
    operationIds: [failMax.operation.id],
    baseBackoffMs: 1,
    deleteFn: async () => {
      throw new Error('Transient error 1');
    },
  });
  const secondFail = await runStorageOutboxWorker({
    db,
    operationIds: [failMax.operation.id],
    now: new Date(Date.now() + 10_000),
    deleteFn: async () => {
      throw new Error('Terminal error 2');
    },
  });
  assert.equal(secondFail.failed, 1);
  const failedRow = await db.queryOne<{ status: string; attempts: number }>(
    'SELECT status, attempts FROM storage_operations WHERE id = ?',
    [failMax.operation.id]
  );
  assert.equal(failedRow?.status, 'FAILED');
  assert.equal(failedRow?.attempts, 2);
});

test('3. Interruption brutale pendant PROCESSING et récupération après expiration du verrou', async () => {
  const db = getDb();
  const key = buildDocumentStorageKey('case-crash', 'doc-crash', 'crash.pdf');
  await putEncryptedObject(key, Buffer.from('crash-payload'), { caseId: 'case-crash', documentId: 'doc-crash' });
  const diskTarget = path.resolve(getStorageConfig().localEncryptedDir, key);

  const enq = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: key,
    maxAttempts: 4,
  });
  assert.ok(enq);

  // Simulate abrupt crash (SIGKILL-like throw) right after row is claimed in PROCESSING
  await assert.rejects(
    runStorageOutboxWorker({
      db,
      operationIds: [enq.operation.id],
      workerId: 'crashed-worker-1',
      onBeforeExecute: async () => {
        throw new Error('SIMULATED_PROCESS_KILL');
      },
    }),
    /SIMULATED_PROCESS_KILL/
  );

  const stuck = await db.queryOne<{ status: string; locked_by: string | null; attempts: number }>(
    'SELECT status, locked_by, attempts FROM storage_operations WHERE id = ?',
    [enq.operation.id]
  );
  assert.equal(stuck?.status, 'PROCESSING');
  assert.equal(stuck?.locked_by, 'crashed-worker-1');
  assert.equal(stuck?.attempts, 1);
  assert.equal(fs.existsSync(diskTarget), true);

  // Active lock not yet expired must NOT be stolen prematurely
  const noSteal = await runStorageOutboxWorker({
    db,
    operationIds: [enq.operation.id],
    lockTimeoutMs: 120_000,
    now: new Date(),
  });
  assert.equal(noSteal.reclaimedToPending, 0);
  assert.equal(noSteal.claimed, 0);

  // Once lockTimeoutMs expires, worker reclaims lock and completes deletion
  const recovered = await runStorageOutboxWorker({
    db,
    operationIds: [enq.operation.id],
    lockTimeoutMs: 120_000,
    now: new Date(Date.now() + 180_000),
  });
  assert.equal(recovered.reclaimedToPending, 1);
  assert.equal(recovered.completed, 1);
  assert.equal(fs.existsSync(diskTarget), false);
});

test('4. Compensation d’upload : suppression immédiate + enfilement COMPENSATE_UPLOAD_DELETE si échec + reprise', async () => {
  const db = getDb();
  const cfg = getStorageConfig();

  // 4a. Immediate compensatory delete succeeds
  const keyA = buildDocumentStorageKey('case-comp', 'doc-comp-a', 'comp_a.pdf');
  await putEncryptedObject(keyA, Buffer.from('orphan-upload-a'), { caseId: 'case-comp', documentId: 'doc-comp-a' });
  const diskA = path.resolve(cfg.localEncryptedDir, keyA);
  assert.equal(fs.existsSync(diskA), true);

  const resA = await compensateUploadedObject({
    db,
    backend: 'local-encrypted',
    key: keyA,
    caseId: 'case-comp',
    documentId: 'doc-comp-a',
    reason: 'SQL_TX_ROLLED_BACK',
  });
  assert.equal(resA.action, 'DELETED');
  assert.equal(fs.existsSync(diskA), false);

  // 4b. Compensatory delete fails -> COMPENSATE_UPLOAD_DELETE persisted in storage_operations -> worker recovers
  const keyB = buildDocumentStorageKey('case-comp', 'doc-comp-b', 'comp_b.pdf');
  await putEncryptedObject(keyB, Buffer.from('orphan-upload-b'), { caseId: 'case-comp', documentId: 'doc-comp-b' });
  const diskB = path.resolve(cfg.localEncryptedDir, keyB);

  const resB = await compensateUploadedObject({
    db,
    backend: 'local-encrypted',
    key: keyB,
    caseId: 'case-comp',
    documentId: 'doc-comp-b',
    reason: 'SQL_TX_ROLLED_BACK',
    deleteFn: async () => {
      throw new Error('S3 timeout with secret SCWFAKEKEY9999999999');
    },
  });
  assert.equal(resB.action, 'ENQUEUED');
  assert.ok(resB.operationId);
  assert.equal(fs.existsSync(diskB), true);

  const queuedRow = await db.queryOne<{ operation_type: string; status: string; last_error: string }>(
    'SELECT operation_type, status, last_error FROM storage_operations WHERE id = ?',
    [resB.operationId]
  );
  assert.equal(queuedRow?.operation_type, 'COMPENSATE_UPLOAD_DELETE');
  assert.equal(queuedRow?.status, 'PENDING');
  assert.equal(queuedRow?.last_error?.includes('SCWFAKEKEY9999999999'), false);

  const workerRep = await runStorageOutboxWorker({
    db,
    operationIds: [resB.operationId!],
    now: new Date(Date.now() + 60_000),
  });
  assert.equal(workerRep.completed, 1);
  assert.equal(fs.existsSync(diskB), false);
});

test('5 & 6. Un objet encore référencé n’est JAMAIS supprimé + compatibilité avec orphanCleanup', async () => {
  const db = getDb();
  const cfg = getStorageConfig();
  const { docId, key } = await createUserAndDraftDoc({
    email: `outbox-ref-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });
  const diskTarget = path.resolve(cfg.localEncryptedDir, key);
  assert.equal(fs.existsSync(diskTarget), true);
  assert.equal(await isStorageKeyReferenced(db, key), true);

  // Even if someone erroneously enqueues DELETE_OBJECT for an active doc, worker MUST abort
  let deleteCalled = false;
  const bogus = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: key,
    documentId: docId,
  });
  assert.ok(bogus);
  const workerRep = await runStorageOutboxWorker({
    db,
    operationIds: [bogus.operation.id],
    deleteFn: async () => {
      deleteCalled = true;
    },
  });
  assert.equal(deleteCalled, false);
  assert.equal(workerRep.abortedReferenced, 1);
  assert.equal(fs.existsSync(diskTarget), true);

  // Compensation must also refuse deleting a referenced object
  const compRef = await compensateUploadedObject({
    db,
    backend: 'local-encrypted',
    key,
    documentId: docId,
  });
  assert.equal(compRef.action, 'ABORTED_REFERENCED');
  assert.equal(fs.existsSync(diskTarget), true);

  // Orphan cleanup must NEVER flag or delete active referenced key, nor race an active outbox key
  const unrefPendingKey = buildDocumentStorageKey('case-orphan-protect', 'doc-pend', 'pending_outbox.pdf');
  await putEncryptedObject(unrefPendingKey, Buffer.from('protected-by-outbox'), {
    caseId: 'case-orphan-protect',
    documentId: 'doc-pend',
  });
  const pendingOutbox = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: unrefPendingKey,
  });
  assert.ok(pendingOutbox);

  const orphanRep = await runControlledOrphanCleanup({ graceHours: 0, storageConfig: cfg });
  assert.equal(orphanRep.flaggedKeys.includes(key), false);
  assert.equal(orphanRep.deletedKeys.includes(key), false);
  assert.equal(orphanRep.flaggedKeys.includes(unrefPendingKey), false, 'Clé gérée par outbox active protégée contre double traitement');
  assert.equal(fs.existsSync(diskTarget), true);

  // Clean up test outbox item
  await runStorageOutboxWorker({ db, operationIds: [pendingOutbox.operation.id] });
});

test('7 & 8. Idempotence, déduplication et concurrence multi-workers SQLite sans double traitement', async () => {
  const db = getDb();

  // Deduplication of active operation + idempotent deletion of already-absent file
  const missingKey = buildDocumentStorageKey('case-idem', 'doc-idem', 'absent.pdf');
  const firstEnq = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: missingKey,
  });
  const dupEnq = await enqueueStorageOperation(db, {
    operationType: 'DELETE_OBJECT',
    backend: 'local-encrypted',
    storageKey: missingKey,
  });
  assert.ok(firstEnq && dupEnq);
  assert.equal(firstEnq.deduplicated, false);
  assert.equal(dupEnq.deduplicated, true);
  assert.equal(dupEnq.operation.id, firstEnq.operation.id);

  const repIdem1 = await runStorageOutboxWorker({ db, operationIds: [firstEnq.operation.id] });
  assert.equal(repIdem1.completed, 1);
  const repIdem2 = await runStorageOutboxWorker({ db, operationIds: [firstEnq.operation.id] });
  assert.equal(repIdem2.claimed, 0);

  // Two concurrent workers against SQLite -> zero double execution across 6 files
  const batchKeys: string[] = [];
  const batchIds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const k = buildDocumentStorageKey('case-conc', `doc-conc-${i}`, `conc_${i}.pdf`);
    await putEncryptedObject(k, Buffer.from(`conc-${i}`), { caseId: 'case-conc', documentId: `doc-conc-${i}` });
    const enq = await enqueueStorageOperation(db, {
      operationType: 'DELETE_OBJECT',
      backend: 'local-encrypted',
      storageKey: k,
    });
    assert.ok(enq);
    batchKeys.push(k);
    batchIds.push(enq.operation.id);
  }

  const execCounts = new Map<string, number>();
  const concurrentDelete = async (backend: string, k: string) => {
    execCounts.set(k, (execCounts.get(k) ?? 0) + 1);
    await new Promise((r) => setTimeout(r, 15));
    await deleteStoredObject(backend, k);
  };

  const [w1, w2] = await Promise.all([
    runStorageOutboxWorker({ db, workerId: 'sqlite-w1', batchSize: 2, maxBatches: 5, operationIds: batchIds, deleteFn: concurrentDelete }),
    runStorageOutboxWorker({ db, workerId: 'sqlite-w2', batchSize: 2, maxBatches: 5, operationIds: batchIds, deleteFn: concurrentDelete }),
  ]);

  assert.equal(w1.completed + w2.completed, 6);
  assert.equal(w1.lockLost + w2.lockLost, 0);
  for (const k of batchKeys) {
    assert.equal(execCounts.get(k), 1);
  }
});

test('9. Routes admin outbox + contrat SQL PostgreSQL FOR UPDATE SKIP LOCKED + DB dédiée isolée', async () => {
  // Non-admin rejected with 403
  const userReg = await apiJson('POST', '/api/v1/users/register', {
    email: `nonadmin-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
    password: 'PatrimoineVault#2026!99',
    fullName: 'Citoyen Standard',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(userReg.status, 201);
  const nonAdminToken = String(userReg.data.token);
  const forbiddenList = await apiJson('GET', '/api/v1/admin/storage/operations', undefined, nonAdminToken);
  assert.equal(forbiddenList.status, 403);
  const forbiddenRun = await apiJson('POST', '/api/v1/admin/storage/process-outbox', {}, nonAdminToken);
  assert.equal(forbiddenRun.status, 403);

  // Admin can inspect and trigger outbox worker
  const adminLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'ops@m432hz.io',
    password: 'DemoPatrimoine2026!',
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = String(adminLogin.data.token);

  const opsList = await apiJson('GET', '/api/v1/admin/storage/operations?limit=10', undefined, adminToken);
  assert.equal(opsList.status, 200);
  assert.ok(opsList.data.counts);

  const triggerRes = await apiJson('POST', '/api/v1/admin/storage/process-outbox', { dryRun: true }, adminToken);
  assert.equal(triggerRes.status, 200);
  assert.equal((triggerRes.data.report as Record<string, unknown>).dryRun, true);

  // Verify PostgreSQL FOR UPDATE SKIP LOCKED SQL generation contract
  const recordedSql: string[] = [];
  const fakePgTx: DbClient = {
    dialect: 'postgres',
    async queryAll<T>(sql: string) {
      recordedSql.push(translatePlaceholdersToPg(sql));
      return [] as T[];
    },
    async queryOne<T>() {
      return null as T | null;
    },
    async execute() {
      return { rowCount: 0 };
    },
    async execRaw() {},
    async transaction<T>(fn: (tx: DbClient) => Promise<T>) {
      return fn(fakePgTx);
    },
  };

  await claimStorageOperationsBatch(fakePgTx, {
    workerId: 'pg-contract-worker',
    batchSize: 5,
    now: new Date(),
  });
  assert.equal(recordedSql.length, 1);
  assert.match(recordedSql[0], /FOR UPDATE SKIP LOCKED/i);
  assert.match(recordedSql[0], /RETURNING storage_operations\.\*/i);
  assert.match(recordedSql[0], /\$1/);
  assert.match(recordedSql[0], /\$5/);

  // Verify isolated SQLite DB lifecycle + migration 006 up/down via standalone adapter
  const isoPath = path.join(TEST_ROOT, 'isolated-worker.db');
  const isoDb = createDbAdapter({ dialect: 'sqlite', sqlitePath: isoPath });
  setDbAdapterForTesting(isoDb);
  try {
    await initDatabaseSchema(isoDb);
    const key = buildDocumentStorageKey('case-iso', 'doc-iso', 'iso.pdf');
    await enqueueStorageOperation(isoDb, {
      operationType: 'DELETE_OBJECT',
      backend: 'local-encrypted',
      storageKey: key,
    });
    const rep = await runStorageOutboxWorker({ db: isoDb, dryRun: true });
    assert.equal(rep.pendingInspectCount, 1);
  } finally {
    setDbAdapterForTesting(null);
    await isoDb.close();
  }
});

// -----------------------------------------------------------------------------------------
// POST-COMMIT PHASE tests (handleRgpdErasure). db.transaction() has already resolved/committed
// by the time any of these faults are injected: the logical erasure, the legal-hold/rgpd_requests
// row, the outbox enqueue and the atomic in-transaction audit entry are durably persisted before
// any of the following code runs. None of these scenarios may ever surface as a misleading
// HTTP 500 — only as `reportingDegraded: true` alongside the real, already-committed outcome.
// -----------------------------------------------------------------------------------------

test('10. Transaction RGPD commitée puis exception du worker au flush : pas de 500 trompeur, reportingDegraded=true, mutation déjà persistée, reprise possible', async () => {
  const db = getDb();
  const cfg = getStorageConfig();
  const { token, userId, docId, key, verKey } = await createUserAndDraftDoc({
    email: `outbox-workerexc-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });

  const triggerName = 'test_fail_claim_worker_exc';
  await installClaimFailureTrigger(db, triggerName);
  try {
    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);

    // Must NOT be a misleading 500: the logical mutation already committed before the flush ran.
    assert.equal(delRes.status, 202);
    assert.equal(delRes.data.logicalErasureCompleted, true);
    assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
    assert.equal(delRes.data.reportingDegraded, true);
    assert.notEqual(delRes.data.physicalDeletionStatus, 'COMPLETED');
    assert.equal(
      String(delRes.data.message).includes('effacées du stockage et session révoquée.'),
      false,
      'la réponse ne doit jamais prétendre que le stockage a été effacé tant que ce n’est pas confirmé'
    );

    // The logical erasure really happened despite the worker exception.
    const userRow = await db.queryOne<{ full_name: string; deleted_at: string | null }>(
      'SELECT full_name, deleted_at FROM users WHERE id = ?',
      [userId]
    );
    assert.equal(userRow?.full_name, 'Compte supprimé (RGPD)');
    assert.ok(userRow?.deleted_at);

    // Outbox operations must survive untouched, still pending, ready for a later retry (reprise).
    const ops = await db.queryAll<{ status: string }>(
      'SELECT status FROM storage_operations WHERE document_id = ?',
      [docId]
    );
    assert.equal(ops.length, 2);
    for (const op of ops) {
      assert.equal(op.status, 'PENDING');
    }

    const primaryDiskPath = path.resolve(cfg.localEncryptedDir, key);
    const versionDiskPath = path.resolve(cfg.localEncryptedDir, verKey);
    assert.equal(fs.existsSync(primaryDiskPath), true, 'le fichier ne doit pas être supprimé avant confirmation');
    assert.equal(fs.existsSync(versionDiskPath), true);
  } finally {
    await dropClaimFailureTrigger(db, triggerName);
  }

  // Reprise: once the fault is cleared, a normal worker run completes the physical deletion.
  const recovery = await runStorageOutboxWorker({ db, actorUserId: userId });
  assert.equal(recovery.completed, 2);
  assert.equal(fs.existsSync(path.resolve(cfg.localEncryptedDir, key)), false);
  assert.equal(fs.existsSync(path.resolve(cfg.localEncryptedDir, verKey)), false);
});

test('11. Transaction RGPD commitée puis échec de l’audit de synthèse post-commit : reportingDegraded=true, pas de 500, mutation et outbox déjà persistés', async () => {
  const db = getDb();
  const { token, userId, docId } = await createUserAndDraftDoc({
    email: `outbox-summaryaudit-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });

  const triggerName = 'test_fail_summary_audit';
  await installSummaryAuditFailureTrigger(db, triggerName);
  try {
    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);

    // Physical deletion itself succeeds (local-encrypted, no fault injected there); only the
    // informational post-commit audit write fails. Still not a 500, and 202 (not 200) since
    // the reporting/audit confirmation of this request is itself degraded.
    assert.equal(delRes.status, 202);
    assert.equal(delRes.data.logicalErasureCompleted, true);
    assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
    assert.equal(delRes.data.physicalDeletionStatus, 'COMPLETED');
    assert.equal(delRes.data.reportingDegraded, true);

    const userRow = await db.queryOne<{ full_name: string }>('SELECT full_name FROM users WHERE id = ?', [userId]);
    assert.equal(userRow?.full_name, 'Compte supprimé (RGPD)');

    const ops = await db.queryAll<{ status: string }>(
      'SELECT status FROM storage_operations WHERE document_id = ?',
      [docId]
    );
    assert.equal(ops.length, 2);
    for (const op of ops) assert.equal(op.status, 'COMPLETED');

    // The atomic in-transaction audit entry (written with client: tx, before any post-commit
    // code ran) must still be present — the trigger only targets the summary entry's shape.
    const atomicAudit = await db.queryOne<{ id: string }>(
      "SELECT id FROM audit_logs WHERE action = 'RGPD_ERASURE_COMPLETED' AND resource_id = ? AND details_json NOT LIKE '%reportingDegradedBeforeThisEntry%'",
      [userId]
    );
    assert.ok(atomicAudit, 'l’entrée d’audit atomique écrite dans la transaction doit subsister');

    // The blocked informational summary entry must be absent.
    const summaryAudit = await db.queryOne<{ id: string }>(
      "SELECT id FROM audit_logs WHERE resource_id = ? AND details_json LIKE '%reportingDegradedBeforeThisEntry%'",
      [userId]
    );
    assert.equal(summaryAudit, null, 'l’entrée de synthèse bloquée ne doit pas avoir persisté');
  } finally {
    await dropSummaryAuditFailureTrigger(db, triggerName);
  }
});

test('12. Transaction RGPD commitée puis échec de la mise à jour finale de rgpd_requests : reportingDegraded=true, ligne transactionnelle non altérée ni inventée', async () => {
  const db = getDb();
  const { token, userId } = await createUserAndDraftDoc({
    email: `outbox-reportupdate-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });

  const triggerName = 'test_fail_rgpd_requests_update';
  await installRgpdRequestsUpdateFailureTrigger(db, triggerName);
  try {
    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);
    assert.equal(delRes.status, 202);
    assert.equal(delRes.data.logicalErasureCompleted, true);
    assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
    assert.equal(delRes.data.reportingDegraded, true);

    const row = await db.queryOne<{ status: string; details_json: string }>(
      'SELECT status, details_json FROM rgpd_requests WHERE user_id = ? ORDER BY requested_at DESC LIMIT 1',
      [userId]
    );
    assert.ok(row, 'la ligne insérée atomiquement dans la transaction doit exister');
    assert.equal(row?.status, 'COMPLETED');
    const details = JSON.parse(row!.details_json) as Record<string, unknown>;
    // `physicalDeletionCounts` is only ever added by the (blocked) post-commit UPDATE: its
    // absence proves the row still holds exactly what the transaction itself wrote, not a
    // fabricated or partially-applied state.
    assert.equal(details.physicalDeletionCounts, undefined);
    assert.equal(details.logicalErasureCompleted, true);
  } finally {
    await dropRgpdRequestsUpdateFailureTrigger(db, triggerName);
  }
});

test('13. Échec du traitement physique (S3 injoignable) laisse les opérations outbox en PENDING/retry sans dégradation du reporting (reportingDegraded=false), puis reprise réelle une fois la cible atteignable', async () => {
  const db = getDb();
  const cfg = getStorageConfig();
  const prevStorage = {
    STORAGE_BACKEND: process.env.STORAGE_BACKEND,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
  };

  // No real S3 bucket is ever contacted here: this endpoint is unroutable on purpose, and no
  // dedicated S3 test bucket is configured in this environment, so this test never attempts a
  // genuine S3 round-trip — only the local fault path and, below, a local-encrypted recovery.
  process.env.STORAGE_BACKEND = 's3';
  process.env.S3_BUCKET = 'lrp-outbox-test-bucket-13';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:1';
  process.env.S3_ACCESS_KEY_ID = 'SCWACCESSKEYNEVER13';
  process.env.S3_SECRET_ACCESS_KEY = 'SCW_TEST_SECRET_NEVER_EXPOSE_013';
  process.env.S3_FORCE_PATH_STYLE = 'true';

  let docId = '';
  let userId = '';
  try {
    const created = await createUserAndDraftDoc({
      email: `outbox-physicalfail-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
      storageBackend: 's3',
      createDiskFile: false,
    });
    docId = created.docId;
    userId = created.userId;

    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, created.token);

    // Per-operation physical failure, correctly caught and scheduled for retry by the worker
    // itself: this is a normal, well-handled outcome, NOT a reporting degradation.
    assert.equal(delRes.status, 202);
    assert.equal(delRes.data.logicalErasureCompleted, true);
    assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
    assert.equal(delRes.data.reportingDegraded, false);
    assert.notEqual(delRes.data.physicalDeletionStatus, 'COMPLETED');

    const ops = await db.queryAll<{ id: string; status: string; attempts: number; storage_key: string }>(
      'SELECT id, status, attempts, storage_key FROM storage_operations WHERE document_id = ?',
      [docId]
    );
    assert.equal(ops.length, 2);
    for (const op of ops) {
      assert.equal(op.status, 'PENDING');
      assert.ok(op.attempts >= 1);
    }
  } finally {
    for (const [k, v] of Object.entries(prevStorage)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // Real reprise: the underlying obstacle (unreachable S3 endpoint) is now fixed — the exact
  // same durably-enqueued rows are repointed to a backend that is genuinely reachable in this
  // test environment (local-encrypted, never a real S3 bucket), with the files they expect to
  // delete actually present on disk, then a normal (non-dry-run) worker run is required to
  // complete them for real.
  const opsBeforeRecovery = await db.queryAll<{ id: string; storage_key: string }>(
    'SELECT id, storage_key FROM storage_operations WHERE document_id = ?',
    [docId]
  );
  assert.equal(opsBeforeRecovery.length, 2);
  for (const op of opsBeforeRecovery) {
    await putEncryptedObject(op.storage_key, Buffer.from('recovered-payload'), {
      caseId: 'case-recovery-13',
      documentId: docId,
    });
    await db.execute('UPDATE storage_operations SET backend = ?, status = ?, next_attempt_at = ? WHERE id = ?', [
      'local-encrypted',
      'PENDING',
      new Date().toISOString(),
      op.id,
    ]);
  }

  const recovery = await runStorageOutboxWorker({ db, actorUserId: userId });
  assert.equal(recovery.completed, 2, 'les deux opérations doivent réellement être complétées, pas seulement inspectées');

  const afterRecovery = await db.queryAll<{ status: string; completed_at: string | null }>(
    'SELECT status, completed_at FROM storage_operations WHERE document_id = ?',
    [docId]
  );
  assert.equal(afterRecovery.length, 2);
  for (const op of afterRecovery) {
    assert.equal(op.status, 'COMPLETED');
    assert.ok(op.completed_at);
  }
  for (const op of opsBeforeRecovery) {
    assert.equal(fs.existsSync(path.resolve(cfg.localEncryptedDir, op.storage_key)), false);
  }
});

test('14. Rollback RGPD direct : un échec de l’audit critique transactionnel annule intégralement la mutation, le legal-hold/rgpd_requests et l’enqueue outbox', async () => {
  const db = getDb();
  const { token, userId, docId } = await createUserAndDraftDoc({
    email: `outbox-rollback-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });

  const beforeUser = await db.queryOne<{ full_name: string; email: string; deleted_at: string | null }>(
    'SELECT full_name, email, deleted_at FROM users WHERE id = ?',
    [userId]
  );
  assert.ok(beforeUser);
  assert.equal(beforeUser?.deleted_at, null);

  const triggerName = 'test_fail_all_audit_inserts_rollback';
  await installAuditFailureTrigger(db, triggerName);
  try {
    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);
    assert.equal(delRes.status, 500, 'un échec transactionnel réel doit rester un 500, contrairement aux échecs post-commit');

    // 1. Anonymisation NON persistée.
    const afterUser = await db.queryOne<{ full_name: string; email: string; deleted_at: string | null }>(
      'SELECT full_name, email, deleted_at FROM users WHERE id = ?',
      [userId]
    );
    assert.equal(afterUser?.full_name, beforeUser?.full_name);
    assert.equal(afterUser?.email, beforeUser?.email);
    assert.equal(afterUser?.deleted_at, null);

    const docRow = await db.queryOne<{ deleted_at: string | null }>('SELECT deleted_at FROM documents WHERE id = ?', [docId]);
    assert.equal(docRow?.deleted_at, null, 'le document brouillon ne doit pas être marqué supprimé');

    // 2. Enregistrement RGPD transactionnel NON persisté.
    const rgpdCount = await db.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM rgpd_requests WHERE user_id = ?',
      [userId]
    );
    assert.equal(Number(rgpdCount?.cnt ?? 0), 0);

    // 3. Opérations outbox associées NON enregistrées.
    const opsCount = await db.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM storage_operations WHERE document_id = ?',
      [docId]
    );
    assert.equal(Number(opsCount?.cnt ?? 0), 0);

    // 4. Réponse d’erreur appropriée déjà vérifiée ci-dessus (500).
  } finally {
    await dropAuditFailureTrigger(db, triggerName);
  }

  // La session n’a pas été révoquée puisque la mutation n’a jamais été commise.
  const postFailure = await apiJson('GET', '/api/v1/cases', undefined, token);
  assert.equal(postFailure.status, 200);
});

test('15. Transaction RGPD commitée puis échec du résumé physique post-commit (summarizeStorageOperationsByIds) : reportingDegraded=true, 202, jamais COMPLETED sans confirmation, fallback PENDING cohérent', async () => {
  const realDb = getDb() as DbAdapter;
  const { token, userId, docId } = await createUserAndDraftDoc({
    email: `outbox-summaryfetchfail-${crypto.randomUUID().slice(0, 6)}@exemple.gp`,
  });

  const wrapped = wrapDbWithQueryAllFailure(
    realDb,
    isSummarizeStorageOperationsQuery,
    'SIMULATED_STORAGE_OPERATIONS_SUMMARY_FETCH_FAILURE'
  );

  setDbAdapterForTesting(wrapped);
  try {
    const delRes = await apiJson('DELETE', '/api/v1/users/me', undefined, token);

    // Pas de 500 trompeur : la mutation transactionnelle (anonymisation, rgpd_requests, enqueue
    // outbox, audit atomique) est déjà commise avant que cette requête SELECT n'échoue.
    assert.equal(delRes.status, 202);
    assert.equal(delRes.data.logicalErasureCompleted, true);
    assert.equal(delRes.data.logicalErasureStatus, 'COMPLETED');
    assert.equal(delRes.data.reportingDegraded, true);

    // Le statut physique ne devient jamais COMPLETED sans confirmation réelle : puisque la
    // lecture de confirmation a elle-même échoué, le code de repli (routes.ts) retombe sur
    // PENDING, jamais sur un COMPLETED qu'il ne peut pas prouver.
    assert.equal(delRes.data.physicalDeletionStatus, 'PENDING');
    assert.equal(
      String(delRes.data.message).includes('effacées du stockage et session révoquée.'),
      false,
      'la réponse ne doit jamais prétendre que le stockage a été effacé tant que ce n’est pas confirmé'
    );
  } finally {
    setDbAdapterForTesting(null);
  }

  // Effacement transactionnel réellement conservé en base (pas seulement le statut HTTP) : la
  // requête défaillante n'a jamais touché la transaction métier elle-même.
  const userRow = await realDb.queryOne<{ full_name: string; deleted_at: string | null }>(
    'SELECT full_name, deleted_at FROM users WHERE id = ?',
    [userId]
  );
  assert.equal(userRow?.full_name, 'Compte supprimé (RGPD)');
  assert.ok(userRow?.deleted_at);

  // L'enqueue outbox effectué dans la même transaction a bien été conservé. Le flush
  // synchrone (non intercepté par ce test) a réellement complété les deux opérations : le
  // repli PENDING renvoyé au client est donc délibérément prudent (jamais optimiste) face à
  // l'incertitude introduite par l'échec du résumé, même quand la réalité est déjà meilleure.
  const ops = await realDb.queryAll<{ status: string }>(
    'SELECT status FROM storage_operations WHERE document_id = ?',
    [docId]
  );
  assert.equal(ops.length, 2);
  assert.ok(ops.every((o) => o.status === 'COMPLETED'));
});
