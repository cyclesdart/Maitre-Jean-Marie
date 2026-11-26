import 'dotenv/config';
import { createDbAdapter, getDb, setDbAdapterForTesting } from '../server/db';
import { runHermesForCase } from '../server/hermes/loop';
import { isHermesEnabled } from '../server/hermes/policy';
import { verifyDatabaseSchemaReady } from '../server/migrations';

// Step 1 executor: one pass over open cases, proposals only. Nothing is executed here.
// Usage: tsx scripts/run-hermes.ts [--json]   (requires HERMES_ENABLED=true)
async function main(): Promise<void> {
  const json = process.argv.includes('--json');
  const adapter = createDbAdapter();
  setDbAdapterForTesting(adapter);
  await verifyDatabaseSchemaReady(adapter);

  if (!(await isHermesEnabled())) {
    console.log('Hermes désactivé (HERMES_ENABLED absent/false ou kill switch actif). Rien à faire.');
    await adapter.close();
    return;
  }
  const cases = await getDb().queryAll<{ id: string }>(
    `SELECT id FROM cases WHERE workflow_stage NOT IN ('TRANSMIS', 'SUIVI') ORDER BY updated_at DESC`
  );
  const results = [];
  for (const c of cases) results.push(await runHermesForCase({ caseId: c.id }));
  if (json) console.log(JSON.stringify(results, null, 2));
  else for (const r of results) console.log(`${r.caseId}: ${r.status}, ${r.proposals.filter((p) => p.created).length} proposition(s)${r.reason ? ` (${r.reason})` : ''}`);
  await adapter.close();
}

main().catch((err) => {
  console.error('run-hermes a échoué :', err instanceof Error ? err.message : err);
  process.exit(1);
});
