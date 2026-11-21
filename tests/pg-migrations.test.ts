import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateSqliteToPostgres, TABLE_COPY_ORDER } from '../scripts/migrate-sqlite-to-pg';
import { assertSafeTestDatabaseTarget } from '../server/config';
import { createDbAdapter, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { getMigrationStatus, rollbackLastMigration, runMigrationsUp, verifyDatabaseSchemaReady } from '../server/migrations';
import { getCaseDetail, getObservatoireStats, listCasesForActor, recomputeCaseMetrics } from '../server/repository';

const testPgUrl = process.env.TEST_DATABASE_URL?.trim();

const APP_TABLES_REVERSE_ORDER = [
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
  if (!testPgUrl) {
    t.skip('TEST_DATABASE_URL non configuré : validation réelle PostgreSQL bloquée par configuration (aucun faux succès).');
    return;
  }

  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
  if (appEnv === 'staging' || appEnv === 'production' || process.env.STAGING_STRICT === 'true') {
    throw new Error('ISOLATION TESTS VIOLÉE : tests/pg-migrations.test.ts interdit en environnement staging ou production.');
  }

  assertSafeTestDatabaseTarget({
    nodeEnv: 'test',
    testDatabaseUrl: testPgUrl,
    prodDatabaseUrl: process.env.DATABASE_URL?.trim(),
    stagingDatabaseUrl: process.env.STAGING_DATABASE_URL?.trim(),
    migrationDatabaseUrl: process.env.MIGRATION_DATABASE_URL?.trim(),
  });

  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const pgDb = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-pg-mig-'));

  try {
    // 1. Pool connection check
    const healthy = await pgDb.healthCheck();
    assert.equal(healthy, true, 'PostgreSQL test pool must respond to SELECT 1');

    // Reset ONLY application tables inside public (never DROP SCHEMA public CASCADE on Supabase)
    await resetApplicationTablesOnly(pgDb);

    // 2. Clean migrations from empty application state
    const upClean = await runMigrationsUp(pgDb);
    assert.deepEqual(upClean.applied, ['001', '002']);

    // 3. Idempotence check
    const upIdempotent = await runMigrationsUp(pgDb);
    assert.deepEqual(upIdempotent.applied, []);
    assert.deepEqual(upIdempotent.skipped, ['001', '002']);

    // 4. Full up -> down -> down -> up cycle (002 -> 001 -> clean -> 001 -> 002)
    const down002 = await rollbackLastMigration(pgDb);
    assert.equal(down002.rolledBack, '002');
    const down001 = await rollbackLastMigration(pgDb);
    assert.equal(down001.rolledBack, '001');
    const upReapplied = await runMigrationsUp(pgDb);
    assert.deepEqual(upReapplied.applied, ['001', '002']);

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

    // 4c. Verify all 32 application tables + schema_migrations exist in public schema
    const tableRows = await pgDb.queryAll<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
    );
    const presentTables = new Set(tableRows.map((r) => r.table_name));
    for (const expectedTable of [...TABLE_COPY_ORDER, 'schema_migrations']) {
      assert.ok(presentTables.has(expectedTable), `Table attendue manquante dans PostgreSQL : ${expectedTable}`);
    }

    // 5. Verify all 24 performance indexes exist
    const idxRows = await pgDb.queryAll<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%'"
    );
    assert.equal(idxRows.length, 24, `Attendu 24 index idx_*, trouvé ${idxRows.length}`);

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
