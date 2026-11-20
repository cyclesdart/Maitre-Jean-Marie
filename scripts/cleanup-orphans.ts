import 'dotenv/config';
import { createDbAdapter, setDbAdapterForTesting } from '../server/db';
import { runControlledOrphanCleanup } from '../server/orphanCleanup';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const graceArg = process.argv.find((a) => a.startsWith('--grace-hours='))?.split('=')[1];
  const graceHours = graceArg !== undefined ? Number(graceArg) : undefined;

  const db = createDbAdapter();
  setDbAdapterForTesting(db);

  try {
    const report = await runControlledOrphanCleanup({ dryRun, graceHours, actorUserId: 'cli-cleanup' });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    setDbAdapterForTesting(null);
    await db.close();
  }
}

main().catch((err) => {
  console.error('Orphan cleanup CLI failed:', err);
  process.exit(1);
});
