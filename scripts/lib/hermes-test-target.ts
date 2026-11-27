// Ouverture des cibles de test Hermes, avec les protections du dépôt.
//   sqlite   : fichier local .hermes-test/hermes-test.db (cible par défaut, aucun risque pour Supabase).
//   lrp-test : base PostgreSQL de test (TEST_DATABASE_URL), après les gardes d'isolation existantes.
// Jamais lrp-staging, jamais la production : DATABASE_URL n'est JAMAIS lue ici.
import path from 'node:path';
import {
  assertDestructiveTestEnvironmentSafe,
  isDemoOrSeedBlockedEnv,
  loadTestDatabaseGuardContext,
  verifyPgServerTestTargetIdentity,
} from '../../server/config';
import { createDbAdapter, type DbAdapter } from '../../server/db';
import { runMigrationsUp } from '../../server/migrations';

export type TestTarget = 'sqlite' | 'lrp-test';

export const SQLITE_TEST_PATH = path.resolve(process.cwd(), '.hermes-test', 'hermes-test.db');

export interface OpenedTarget {
  db: DbAdapter;
  /** Description lisible de la base visée, à afficher avant toute écriture. */
  label: string;
  close(): Promise<void>;
}

export function parseTarget(arg: string | undefined): TestTarget {
  const value = (arg ?? 'sqlite').trim().toLowerCase();
  if (value === 'sqlite' || value === 'lrp-test') return value;
  throw new Error(`--target=${arg} refusé : valeurs acceptées « sqlite » ou « lrp-test » (jamais lrp-staging ni la production).`);
}

export async function openTestTarget(target: TestTarget): Promise<OpenedTarget> {
  if (isDemoOrSeedBlockedEnv()) {
    throw new Error('Cible refusée : environnement staging ou production détecté (APP_ENV, NODE_ENV ou STAGING_STRICT).');
  }

  if (target === 'sqlite') {
    const db = createDbAdapter({ dialect: 'sqlite', sqlitePath: SQLITE_TEST_PATH });
    await runMigrationsUp(db);
    return { db, label: `sqlite ${path.relative(process.cwd(), SQLITE_TEST_PATH)}`, close: () => db.close() };
  }

  const context = loadTestDatabaseGuardContext();
  if (context.mode !== 'supabase' || !context.testDatabaseUrl) {
    throw new Error('--target=lrp-test exige TEST_DATABASE_URL (lrp-test) et TEST_DATABASE_EPHEMERAL vide.');
  }
  assertDestructiveTestEnvironmentSafe(context);
  const db = createDbAdapter({ dialect: 'postgres', connectionString: context.testDatabaseUrl });
  try {
    // Identité serveur et marqueur lrp-test vérifiés AVANT toute écriture.
    const verified = await verifyPgServerTestTargetIdentity(db, context);
    await runMigrationsUp(db);
    return { db, label: `lrp-test (projet ${verified.projectRef}, base ${verified.dbName})`, close: () => db.close() };
  } catch (err) {
    await db.close();
    throw err;
  }
}
