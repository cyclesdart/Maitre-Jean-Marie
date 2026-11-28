import 'dotenv/config';
import { createDbAdapter, getDb, setDbAdapterForTesting } from '../server/db';
import { runHermesForCase } from '../server/hermes/loop';
import { isHermesEnabled } from '../server/hermes/policy';
import { verifyDatabaseSchemaReady } from '../server/migrations';

// Step 1 executor: proposals only. Nothing is approved or executed here.
// Usage: run-hermes [--json] [--loop] [--interval-ms=<ms>]   (requires HERMES_ENABLED=true)
//   --loop  repeats a pass every interval (default 300000 ms, min 10000), stops on SIGINT/SIGTERM.
//   The kill switch and HERMES_ENABLED are re-read at every pass: a disabled pass does nothing.

function intervalMs(): number {
  const arg = process.argv.find((a) => a.startsWith('--interval-ms='));
  const n = arg ? Number(arg.split('=')[1]) : 300_000;
  return Number.isFinite(n) ? Math.max(10_000, Math.trunc(n)) : 300_000;
}

async function pass(json: boolean): Promise<void> {
  if (!(await isHermesEnabled())) {
    console.log('Hermes désactivé (HERMES_ENABLED absent/false ou kill switch actif). Rien à faire.');
    return;
  }
  const cases = await getDb().queryAll<{ id: string }>(
    `SELECT id FROM cases WHERE workflow_stage NOT IN ('TRANSMIS', 'SUIVI') ORDER BY updated_at DESC`
  );
  const results = [];
  for (const c of cases) results.push(await runHermesForCase({ caseId: c.id }));
  if (json) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) {
      console.log(
        `${r.caseId}: ${r.status}, ${r.proposals.filter((p) => p.created).length} proposition(s)${r.reason ? ` (${r.reason})` : ''}`
      );
    }
  }
  // Signal de vie lu par deploy/ovh/monitor-worker.sh. Sur stderr : la sortie --json reste du JSON pur.
  const created = results.reduce((n, r) => n + r.proposals.filter((p) => p.created).length, 0);
  process.stderr.write(`Passe Hermes terminée : ${results.length} dossier(s), ${created} proposition(s) créée(s).\n`);
}

async function main(): Promise<void> {
  const json = process.argv.includes('--json');
  const loop = process.argv.includes('--loop');
  const adapter = createDbAdapter();
  setDbAdapterForTesting(adapter);
  await verifyDatabaseSchemaReady(adapter);

  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  do {
    try {
      await pass(json);
    } catch (err) {
      // A failed pass must not kill the worker: log and retry at the next interval.
      console.error('Passage Hermes échoué :', err instanceof Error ? err.message : err);
      if (!loop) throw err;
    }
    if (!loop) break;
    const until = Date.now() + intervalMs();
    while (!stopping && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
  } while (!stopping);

  await adapter.close();
}

main().catch((err) => {
  console.error('run-hermes a échoué :', err instanceof Error ? err.message : err);
  process.exit(1);
});
