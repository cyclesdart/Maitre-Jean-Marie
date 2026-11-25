// One-time, explicit creation of the lrp-test environment marker (public.lrp_environment_guard).
// See docs/security/LRP_TEST_GUARD_INITIALIZATION.md for the preconditions and the exact command.
//   --check : read-only verification, never writes.
// Loads the operator's .env (TLS CA, protected references); every guard still applies, and the
// write additionally requires LRP_TEST_GUARD_INIT_CONFIRM typed on the command line.
import 'dotenv/config';
import {
  initializeSupabaseTestEnvironmentGuard,
  loadTestDatabaseGuardContext,
  verifyPgServerTestTargetIdentity,
} from '../server/config';
import { createDbAdapter } from '../server/db';

async function main(): Promise<void> {
  const checkOnly = process.argv.includes('--check');
  const context = loadTestDatabaseGuardContext();
  if (context.mode !== 'supabase' || !context.testDatabaseUrl) {
    throw new Error('test:pg:supabase:init-guard exige TEST_DATABASE_URL (lrp-test) et TEST_DATABASE_EPHEMERAL vide.');
  }
  const db = createDbAdapter({ dialect: 'postgres', connectionString: context.testDatabaseUrl });
  try {
    if (checkOnly) {
      const verified = await verifyPgServerTestTargetIdentity(db, context);
      console.log(`Marqueur lrp-test présent et cohérent (projet ${verified.projectRef}). Aucune écriture.`);
      return;
    }
    const { created } = await initializeSupabaseTestEnvironmentGuard(db, context, process.env.LRP_TEST_GUARD_INIT_CONFIRM);
    console.log(
      created
        ? 'Marqueur lrp-test créé et vérifié.'
        : 'Marqueur lrp-test déjà présent et cohérent (aucune écriture).'
    );
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Échec de l’initialisation du marqueur lrp-test.');
  process.exit(1);
});
