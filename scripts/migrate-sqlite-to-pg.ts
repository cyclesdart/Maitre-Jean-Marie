import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafeMigrationTarget, isDemoOrSeedBlockedEnv } from '../server/config';
import { createDbAdapter, type DbAdapter } from '../server/db';
import { runMigrationsUp } from '../server/migrations';

export const TABLE_COPY_ORDER = [
  'case_types',
  'users',
  'profiles',
  'facilitators',
  'organizations',
  'professional_accounts',
  'consent_records',
  'cases',
  'case_assignments',
  'tasks',
  'case_people',
  'case_properties',
  'property_diagnostics',
  'sale_conditions',
  'sale_milestones',
  'document_requirements',
  'documents',
  'document_versions',
  'document_analysis',
  'document_cross_references',
  'validations',
  'transmissions',
  'chatbot_conversations',
  'chatbot_messages',
  'media_articles',
  'media_videos',
  'media_editorial_history',
  'partnerships',
  'remuneration_config',
  'financial_events',
  'revenue_allocations',
  'audit_logs',
  'analytics_events',
  'ai_usage_logs',
  'rgpd_requests',
  'orphan_file_candidates',
  'transmission_attempts',
  'sale_proof_history',
  'transmission_status_history',
  'notifications',
  'hermes_actions',
  'hermes_settings',
  'rate_limit_buckets',
  'storage_operations',
];

const DEMO_USER_IDS = new Set([
  'user-nadia',
  'user-marc',
  'user-sophie',
  'facilitator-jm',
  'admin-m432hz',
  'pro-notaire',
]);

const DEMO_EMAIL_REGEX = /@(exemple\.(gp|mq|fr)|facilitation-patrimoine\.fr|m432hz\.io|notaires\.exemple\.fr)$/i;

export interface SqliteToPgSummaryRow {
  sourceCount: number;
  inserted: number;
  targetCount: number;
}

export async function assertSourceFreeOfDemoAccountsForStrictEnv(sourceDb: DbAdapter): Promise<void> {
  if (!isDemoOrSeedBlockedEnv()) return;
  const users = await sourceDb.queryAll<{ id: string; email: string }>('SELECT id, email FROM users');
  const demoHits = users.filter((u) => DEMO_USER_IDS.has(String(u.id)) || DEMO_EMAIL_REGEX.test(String(u.email)));
  if (demoHits.length > 0) {
    throw new Error(
      `SÉCURITÉ STAGING/PROD : la base SQLite source contient ${demoHits.length} compte(s) de démonstration interdits en environnement staging ou production (${demoHits.map((d) => d.id).join(', ')}).`
    );
  }
}

export async function migrateSqliteToPostgres(params: {
  sourceDb: DbAdapter;
  targetDb: DbAdapter;
  dryRun?: boolean;
  allowDemoSeedData?: boolean;
}): Promise<Record<string, SqliteToPgSummaryRow>> {
  const { sourceDb, targetDb, dryRun = false, allowDemoSeedData = false } = params;
  await runMigrationsUp(sourceDb);
  await runMigrationsUp(targetDb);

  if (!allowDemoSeedData) {
    await assertSourceFreeOfDemoAccountsForStrictEnv(sourceDb);
  }

  const summary: Record<string, SqliteToPgSummaryRow> = {};

  if (dryRun) {
    for (const table of TABLE_COPY_ORDER) {
      const srcCount = await sourceDb.queryOne<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM ${table}`);
      const dstCount = await targetDb.queryOne<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM ${table}`);
      summary[table] = {
        sourceCount: Number(srcCount?.cnt ?? 0),
        inserted: 0,
        targetCount: Number(dstCount?.cnt ?? 0),
      };
    }
    return summary;
  }

  await targetDb.transaction(async (tx) => {
    for (const table of TABLE_COPY_ORDER) {
      const rows = await sourceDb.queryAll<Record<string, unknown>>(`SELECT * FROM ${table}`);
      let inserted = 0;

      for (const row of rows) {
        const cols = Object.keys(row);
        const placeholders = cols.map(() => '?').join(', ');
        const values = cols.map((c) => row[c]);
        const res = await tx.execute(
          `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
          values
        );
        inserted += res.rowCount;
      }

      const dstCount = await tx.queryOne<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM ${table}`);
      summary[table] = {
        sourceCount: rows.length,
        inserted,
        targetCount: Number(dstCount?.cnt ?? 0),
      };
      if (summary[table].targetCount < summary[table].sourceCount) {
        throw new Error(
          `Échec vérification intégrité table ${table} : source=${summary[table].sourceCount}, cible=${summary[table].targetCount}.`
        );
      }
    }
  });

  return summary;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const sourcePathArg = process.argv.find((a) => a.startsWith('--sqlite='))?.split('=')[1];
  const sqlitePath = path.resolve(sourcePathArg || process.env.SQLITE_SOURCE_PATH || path.join(process.cwd(), 'data', 'platform.db'));
  const pgUrl =
    process.env.MIGRATION_DATABASE_URL?.trim() ||
    process.env.TARGET_DATABASE_URL?.trim() ||
    process.env.DATABASE_URL?.trim();

  if (!fs.existsSync(sqlitePath)) {
    throw new Error(`Base SQLite source introuvable : ${sqlitePath}`);
  }
  if (!pgUrl || !/^postgres(ql)?:\/\//i.test(pgUrl)) {
    throw new Error('DATABASE_URL / MIGRATION_DATABASE_URL PostgreSQL valide requis pour la migration.');
  }

  assertSafeMigrationTarget({ action: 'up', connectionString: pgUrl });

  const sourceDb = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  const targetDb = createDbAdapter({ dialect: 'postgres', connectionString: pgUrl });

  try {
    const summary = await migrateSqliteToPostgres({ sourceDb, targetDb, dryRun });
    console.log(
      JSON.stringify({ dryRun, status: dryRun ? 'DRY_RUN' : 'MIGRATION_VERIFIED', sqlitePath, summary }, null, 2)
    );
  } finally {
    await sourceDb.close();
    await targetDb.close();
  }
}

const isCli = process.argv[1]?.includes('migrate-sqlite-to-pg');
if (isCli) {
  main().catch((err) => {
    console.error('SQLite -> PostgreSQL migration failed:', err);
    process.exit(1);
  });
}
