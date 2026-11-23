import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateSqliteToPostgres, TABLE_COPY_ORDER } from '../scripts/migrate-sqlite-to-pg';
import { assertDestructiveTestEnvironmentSafe, verifyPgServerTestTargetIdentity } from '../server/config';
import { createDbAdapter, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { getMigrationStatus, rollbackLastMigration, runMigrationsUp, verifyDatabaseSchemaReady } from '../server/migrations';
import { getCaseDetail, getObservatoireStats, listCasesForActor, recomputeCaseMetrics } from '../server/repository';
import { writeAuditLog } from '../server/security';
import { enqueueStorageOperation, runStorageOutboxWorker } from '../server/storageOutbox';

const testPgUrl = process.env.TEST_DATABASE_URL?.trim();

const APP_TABLES_REVERSE_ORDER = [
  'storage_operations',
  'rate_limit_buckets',
  'case_assignments',
  'sale_proof_history',
  'transmission_attempts',
  'orphan_file_candidates',
  'rgpd_requests',
  'ai_usage_logs',
  'audit_logs',
  'consent_records',
  'revenue_allocations',
  'financial_events',
  'remuneration_config',
  'partnerships',
  'analytics_events',
  'media_videos',
  'media_articles',
  'chatbot_messages',
  'chatbot_conversations',
  'transmissions',
  'validations',
  'tasks',
  'document_analysis',
  'document_versions',
  'documents',
  'document_requirements',
  'case_properties',
  'case_people',
  'cases',
  'professional_accounts',
  'facilitators',
  'organizations',
  'case_types',
  'profiles',
  'users',
  'schema_migrations',
] as const;

async function resetApplicationTablesOnly(pgDb: ReturnType<typeof createDbAdapter>): Promise<void> {
  // Preserve public schema, Supabase ownership/grants, extensions, and internal schemas/objects
  for (const table of APP_TABLES_REVERSE_ORDER) {
    await pgDb.execRaw(`DROP TABLE IF EXISTS public."${table}" CASCADE;`);
  }
}

test('PostgreSQL LOT 0-BIS: pool, clean migrations up/down/up, idempotency, 24 indexes, FK/transactions, app queries & isolated SQLite->PG copy', async (t) => {
  assertDestructiveTestEnvironmentSafe(testPgUrl);

  if (!testPgUrl) {
    t.skip('TEST_DATABASE_URL non configuré : validation réelle PostgreSQL bloquée par configuration (aucun faux succès).');
    return;
  }

  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const pgDb = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-pg-mig-'));

  try {
    // 1. Pool connection & strict server-side TEST identity verification before ANY destructive DDL
    // Keep the real PostgreSQL connection failure visible in CI without ever
    // printing TEST_DATABASE_URL or its password.
    try {
      const probe = await pgDb.queryOne<{ result: number }>('SELECT 1 AS result');
      assert.equal(Number(probe?.result), 1, 'PostgreSQL test pool must respond to SELECT 1');
    } catch (error) {
      const candidate = error as { code?: unknown; message?: unknown };
      const code = typeof candidate?.code === 'string' ? candidate.code : 'UNKNOWN';
      let message = typeof candidate?.message === 'string' ? candidate.message : 'Erreur PostgreSQL inconnue';
      if (testPgUrl) message = message.split(testPgUrl).join('[TEST_DATABASE_URL REDACTED]');
      message = message.replace(/(postgres(?:ql)?:\/\/[^\s]+)/gi, '[DATABASE_URL REDACTED]');
      throw new Error(`Connexion PostgreSQL lrp-test impossible (${code}) : ${message}`);
    }
    await verifyPgServerTestTargetIdentity(pgDb, testPgUrl);

    // Reset ONLY application tables inside public (never DROP SCHEMA public CASCADE on Supabase)
    await resetApplicationTablesOnly(pgDb);

    // 2. Clean migrations from empty application state
    const upClean = await runMigrationsUp(pgDb);
    assert.deepEqual(upClean.applied, ['001', '002', '003', '004', '005', '006']);

    // 3. Idempotence check
    const upIdempotent = await runMigrationsUp(pgDb);
    assert.deepEqual(upIdempotent.applied, []);
    assert.deepEqual(upIdempotent.skipped, ['001', '002', '003', '004', '005', '006']);

    // 4. Full up -> down -> up cycle (006 -> ... -> 001 -> clean -> 001..006)
    for (const ver of ['006', '005', '004', '003', '002', '001']) {
      const rolled = await rollbackLastMigration(pgDb);
      assert.equal(rolled.rolledBack, ver);
    }
    const upReapplied = await runMigrationsUp(pgDb);
    assert.deepEqual(upReapplied.applied, ['001', '002', '003', '004', '005', '006']);

    // 4b. Concurrent migrations under PostgreSQL advisory lock (second pool connection)
    const pgDbConcurrent = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
    try {
      const [c1, c2] = await Promise.all([runMigrationsUp(pgDb), runMigrationsUp(pgDbConcurrent)]);
      assert.deepEqual(c1.applied, []);
      assert.deepEqual(c2.applied, []);
    } finally {
      await pgDbConcurrent.close();
    }

    const status = await getMigrationStatus(pgDb);
    assert.equal(status.dialect, 'postgres');
    assert.equal(status.pending.length, 0);

    const readiness = await verifyDatabaseSchemaReady(pgDb);
    assert.equal(readiness.ready, true);
    assert.equal(readiness.pending.length, 0);

    // 4c. Verify all 34 application tables + schema_migrations exist in public schema and have RLS enabled
    const tableRows = await pgDb.queryAll<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
    );
    const presentTables = new Set(tableRows.map((r) => r.table_name));
    for (const expectedTable of [...TABLE_COPY_ORDER, 'schema_migrations']) {
      assert.ok(presentTables.has(expectedTable), `Table attendue manquante dans PostgreSQL : ${expectedTable}`);
    }

    const rlsDisabled = await pgDb.queryAll<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND rowsecurity = false AND tablename <> 'lrp_environment_guard'"
    );
    assert.equal(rlsDisabled.length, 0, `Tables sans RLS actif : ${rlsDisabled.map((r) => r.tablename).join(', ')}`);

    // 5. Verify all 33 performance indexes exist
    const idxRows = await pgDb.queryAll<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%'"
    );
    assert.equal(idxRows.length, 33, `Attendu 33 index idx_*, trouvé ${idxRows.length}`);

    // 6. Verify foreign key constraints & transaction rollback on error
    await assert.rejects(
      pgDb.transaction(async (tx) => {
        await tx.execute(
          "INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u-tx-test', 'tx@exemple.fr', 'hash', 'Tx Test', 'user')"
        );
        // Invalid FK owner_user_id must fail and roll back u-tx-test too
        await tx.execute(
          "INSERT INTO cases (id, reference, owner_user_id, title, case_type, territory, commune, workflow_stage) VALUES ('c-bad', 'REF-BAD', 'non-existent-owner', 'Bad', 'indivision', 'Guadeloupe', 'Les Abymes', 'COLLECTE')"
        );
      })
    );
    const rolledBackUser = await pgDb.queryOne('SELECT id FROM users WHERE id = ?', ['u-tx-test']);
    assert.equal(rolledBackUser, null, 'Transaction rollback must undo u-tx-test when FK fails');

    // 6b. Critical business writes must roll back when their audit insert fails.
    await pgDb.execute(
      "INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)",
      ['u-audit-atomicity', 'audit-atomicity@example.test', 'hash', 'Audit Atomicity', 'user']
    );
    await pgDb.execRaw(`
      CREATE OR REPLACE FUNCTION public.test_fail_audit_insert() RETURNS trigger
      LANGUAGE plpgsql AS $audit_test$
      BEGIN
        RAISE EXCEPTION 'forced audit failure for atomicity test';
      END;
      $audit_test$;
      CREATE TRIGGER test_fail_audit_insert
      BEFORE INSERT ON public.audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.test_fail_audit_insert();
    `);
    try {
      await assert.rejects(
        pgDb.transaction(async (tx) => {
          await tx.execute('UPDATE users SET full_name = ? WHERE id = ?', ['SHOULD_ROLL_BACK', 'u-audit-atomicity']);
          await writeAuditLog({
            actorUserId: 'u-audit-atomicity',
            actorRole: 'user',
            action: 'ATOMICITY_TEST',
            resourceType: 'user',
            resourceId: 'u-audit-atomicity',
            client: tx,
          });
        }),
        /AUDIT_LOG_FAILURE/
      );
      const atomicityUser = await pgDb.queryOne<{ full_name: string }>(
        'SELECT full_name FROM users WHERE id = ?',
        ['u-audit-atomicity']
      );
      assert.equal(atomicityUser?.full_name, 'Audit Atomicity', 'PostgreSQL must roll back business write on audit failure');
      const atomicityAudit = await pgDb.queryOne(
        'SELECT id FROM audit_logs WHERE action = ? AND resource_id = ?',
        ['ATOMICITY_TEST', 'u-audit-atomicity']
      );
      assert.equal(atomicityAudit, null, 'Failed PostgreSQL audit insert must not persist');
    } finally {
      await pgDb.execRaw('DROP TRIGGER IF EXISTS test_fail_audit_insert ON public.audit_logs; DROP FUNCTION IF EXISTS public.test_fail_audit_insert();');
      await pgDb.execute('DELETE FROM users WHERE id = ?', ['u-audit-atomicity']);
    }

    // 7. Isolated SQLite -> PostgreSQL migration on a copy of existing DB (or isolated populated copy)
    const sqliteCopyPath = path.join(tmpDir, 'source-copy.db');
    const devDbPath = path.resolve(process.cwd(), 'data', 'platform.db');
    if (fs.existsSync(devDbPath)) {
      fs.copyFileSync(devDbPath, sqliteCopyPath);
    }

    const sqliteSource = createDbAdapter({ dialect: 'sqlite', sqlitePath: sqliteCopyPath });
    try {
      await initDatabaseSchema(sqliteSource);
      await seedDatabaseIfEmpty(sqliteSource);

      const summary = await migrateSqliteToPostgres({ sourceDb: sqliteSource, targetDb: pgDb });
      for (const table of TABLE_COPY_ORDER) {
        assert.equal(
          summary[table].targetCount,
          summary[table].sourceCount,
          `Table ${table}: source=${summary[table].sourceCount} !== target=${summary[table].targetCount}`
        );
      }

      // Compare IDs, relations and sensitive columns
      const srcUsers = await sqliteSource.queryAll<{ id: string; email: string; password_hash: string }>(
        'SELECT id, email, password_hash FROM users ORDER BY id ASC'
      );
      const pgUsers = await pgDb.queryAll<{ id: string; email: string; password_hash: string }>(
        'SELECT id, email, password_hash FROM users ORDER BY id ASC'
      );
      assert.deepEqual(pgUsers, srcUsers);
    } finally {
      await sqliteSource.close();
    }

    // 8. Real application queries executed directly against PostgreSQL
    setDbAdapterForTesting(pgDb);
    try {
      const facCases = await listCasesForActor({ id: 'facilitator-jm', role: 'facilitator' });
      assert.ok(facCases.length >= 3);
      const detail = await getCaseDetail('case-gp-001');
      assert.ok(detail);
      assert.equal(typeof detail.createdAt, 'string');
      assert.ok(detail.createdAt.includes('T'), 'TIMESTAMPTZ must normalize to ISO-8601 string');
      await recomputeCaseMetrics('case-gp-001');
      const obs = await getObservatoireStats();
      assert.ok(obs.totalCases >= 3);
    } finally {
      setDbAdapterForTesting(null);
    }
  } finally {
    await pgDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PostgreSQL STORAGE OUTBOX: rollback transactionnel, FOR UPDATE SKIP LOCKED concurrent, reprise crash et protection objets référencés', async (t) => {
  assertDestructiveTestEnvironmentSafe(testPgUrl);

  if (!testPgUrl) {
    t.skip('TEST_DATABASE_URL non configuré : validation réelle PostgreSQL storage_operations bloquée par configuration (aucun faux succès).');
    return;
  }

  const pgDb1 = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const pgDb2 = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-pg-outbox-'));

  try {
    await verifyPgServerTestTargetIdentity(pgDb1, testPgUrl);
    await runMigrationsUp(pgDb1);
    await pgDb1.execute('DELETE FROM storage_operations');

    // 1. Outbox enqueue inside a failing business transaction must roll back completely
    const rolledKey = `cases/case-pg-rb/docs/doc-rb/rolled_${crypto.randomUUID().slice(0, 6)}.enc`;
    await assert.rejects(
      pgDb1.transaction(async (tx) => {
        await enqueueStorageOperation(tx, {
          operationType: 'DELETE_OBJECT',
          backend: 'local-encrypted',
          storageKey: rolledKey,
        });
        await tx.execute(
          "INSERT INTO cases (id, reference, owner_user_id, title, case_type, territory, commune, workflow_stage) VALUES ('c-outbox-rb', 'REF-OB-RB', 'missing-user', 'Bad', 'indivision', 'Guadeloupe', 'Les Abymes', 'COLLECTE')"
        );
      })
    );
    const rolledOp = await pgDb1.queryOne('SELECT id FROM storage_operations WHERE storage_key = ?', [rolledKey]);
    assert.equal(rolledOp, null, 'Rollback transaction métier doit annuler insertion outbox PostgreSQL');

    // 2. Concurrent FOR UPDATE SKIP LOCKED with 2 distinct PostgreSQL pools -> zero double execution
    const keys: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const k = `cases/case-pg-conc/docs/d${i}/file_${i}_${crypto.randomUUID().slice(0, 6)}.enc`;
      keys.push(k);
      await enqueueStorageOperation(pgDb1, {
        operationType: 'DELETE_OBJECT',
        backend: 'local-encrypted',
        storageKey: k,
      });
    }

    const executionsByKey = new Map<string, number>();
    const makeTrackingDeleteFn = () => async (_backend: string, key: string) => {
      executionsByKey.set(key, (executionsByKey.get(key) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, 25));
    };

    const [rep1, rep2] = await Promise.all([
      runStorageOutboxWorker({
        db: pgDb1,
        workerId: 'pg-worker-1',
        batchSize: 2,
        maxBatches: 5,
        deleteFn: makeTrackingDeleteFn(),
      }),
      runStorageOutboxWorker({
        db: pgDb2,
        workerId: 'pg-worker-2',
        batchSize: 2,
        maxBatches: 5,
        deleteFn: makeTrackingDeleteFn(),
      }),
    ]);

    assert.equal(rep1.completed + rep2.completed, 6);
    assert.equal(rep1.lockLost + rep2.lockLost, 0);
    for (const k of keys) {
      assert.equal(executionsByKey.get(k), 1, `Aucune double exécution autorisée sur ${k}`);
    }

    // 3. Stale lock reclaim after simulated crash in PROCESSING
    const staleKey = `cases/case-pg-stale/docs/d-stale/stale_${crypto.randomUUID().slice(0, 6)}.enc`;
    const staleEnq = await enqueueStorageOperation(pgDb1, {
      operationType: 'DELETE_OBJECT',
      backend: 'local-encrypted',
      storageKey: staleKey,
    });
    assert.ok(staleEnq);
    await pgDb1.execute(
      `UPDATE storage_operations
       SET status = 'PROCESSING', attempts = 1, locked_at = ?, locked_by = 'crashed-pg-worker'
       WHERE id = ?`,
      [new Date(Date.now() - 3600_000).toISOString(), staleEnq.operation.id]
    );
    const reclaimReport = await runStorageOutboxWorker({
      db: pgDb1,
      lockTimeoutMs: 60_000,
      deleteFn: async () => undefined,
    });
    assert.equal(reclaimReport.reclaimedToPending, 1);
    assert.equal(reclaimReport.completed, 1);

    // 4. Referenced object in PostgreSQL documents MUST NEVER be deleted by outbox worker
    const activeDoc = await pgDb1.queryOne<{ id: string; storage_key: string | null; storage_path: string }>(
      'SELECT id, storage_key, storage_path FROM documents WHERE deleted_at IS NULL LIMIT 1'
    );
    if (activeDoc) {
      const refKey = activeDoc.storage_key || activeDoc.storage_path;
      let refDeleted = false;
      const refEnq = await enqueueStorageOperation(pgDb1, {
        operationType: 'DELETE_OBJECT',
        backend: 'local-encrypted',
        storageKey: refKey,
        documentId: activeDoc.id,
      });
      assert.ok(refEnq);
      const refRep = await runStorageOutboxWorker({
        db: pgDb1,
        operationIds: [refEnq.operation.id],
        deleteFn: async () => {
          refDeleted = true;
        },
      });
      assert.equal(refDeleted, false);
      assert.equal(refRep.abortedReferenced, 1);
    }
  } finally {
    await pgDb1.close();
    await pgDb2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
