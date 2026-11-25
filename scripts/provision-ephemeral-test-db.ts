// One-time confirmation of a disposable PostgreSQL instance for `npm run test:pg`.
// Run it right after creating an EMPTY database (CI service container, or a local throwaway
// cluster you created yourself). It refuses non-loopback hosts, other database names, non-empty
// databases and existing confirmations it did not write. It does not load any .env file.
import { loadTestDatabaseGuardContext, provisionEphemeralTestDatabaseMarker } from '../server/config';
import { createDbAdapter } from '../server/db';

async function main(): Promise<void> {
  const context = loadTestDatabaseGuardContext();
  if (context.mode !== 'ephemeral' || !context.testDatabaseUrl) {
    throw new Error('test:pg:provision exige TEST_DATABASE_EPHEMERAL=true et TEST_DATABASE_URL.');
  }
  const db = createDbAdapter({ dialect: 'postgres', connectionString: context.testDatabaseUrl });
  try {
    const { created } = await provisionEphemeralTestDatabaseMarker(db, context);
    console.log(
      created
        ? 'Confirmation d’instance éphémère posée et vérifiée.'
        : 'Confirmation d’instance éphémère déjà présente et cohérente (aucune écriture).'
    );
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Échec du provisionnement de la base éphémère.');
  process.exit(1);
});
