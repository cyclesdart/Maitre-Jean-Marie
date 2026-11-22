import 'dotenv/config';
import { assertSafeMigrationTarget } from '../server/config';
import { createDbAdapter } from '../server/db';
import { getMigrationStatus, rollbackLastMigration, runMigrationsUp } from '../server/migrations';

async function main() {
  const cmd = (process.argv[2] || 'status').toLowerCase();
  if (!['up', 'down', 'status'].includes(cmd)) {
    console.error(`Commande inconnue : ${cmd}. Utilisez 'up', 'down' ou 'status'.`);
    process.exitCode = 1;
    return;
  }
  const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  assertSafeMigrationTarget({
    action: cmd as 'up' | 'down' | 'status',
    connectionString: migrationUrl || process.env.DATABASE_URL?.trim(),
  });
  const db = migrationUrl
    ? createDbAdapter({ dialect: 'postgres', connectionString: migrationUrl })
    : createDbAdapter();

  try {
    if (cmd === 'up') {
      const res = await runMigrationsUp(db);
      console.log(JSON.stringify({ action: 'migrate:up', dialect: db.dialect, ...res }, null, 2));
      return;
    }

    if (cmd === 'down') {
      const res = await rollbackLastMigration(db);
      console.log(JSON.stringify({ action: 'migrate:down', dialect: db.dialect, ...res }, null, 2));
      return;
    }

    if (cmd === 'status') {
      const status = await getMigrationStatus(db);
      console.log(JSON.stringify({ action: 'migrate:status', ...status }, null, 2));
      return;
    }

    console.error(`Commande inconnue : ${cmd}. Utilisez 'up', 'down' ou 'status'.`);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
