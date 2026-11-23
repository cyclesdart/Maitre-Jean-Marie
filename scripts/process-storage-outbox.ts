import 'dotenv/config';
import { getStorageOutboxConfig, redactStorageErrorMessage } from '../server/config';
import { createDbAdapter, setDbAdapterForTesting } from '../server/db';
import { verifyDatabaseSchemaReady } from '../server/migrations';
import { runStorageOutboxWorker } from '../server/storageOutbox';

function parseIntArg(prefix: string): number | undefined {
  const arg = process.argv.find((a) => a.startsWith(prefix));
  if (!arg) return undefined;
  const val = Number(arg.slice(prefix.length));
  return Number.isFinite(val) ? Math.trunc(val) : undefined;
}

function parseHelp(): boolean {
  return process.argv.includes('--help') || process.argv.includes('-h');
}

function printUsage(): void {
  console.log(
    [
      'Usage: node dist-server/scripts/process-storage-outbox.mjs [options]',
      '  --once               Exécute un cycle de traitement puis quitte (par défaut)',
      '  --loop               Exécute en boucle continue avec --interval-ms (SIGTERM/SIGINT graceful)',
      '  --interval-ms=<ms>   Intervalle entre cycles en mode --loop (défaut: 30000, min: 1000)',
      '  --batch-size=<n>     Nombre max d’opérations par lot (défaut: STORAGE_OUTBOX_BATCH_SIZE)',
      '  --max-batches=<n>    Nombre max de lots par cycle (défaut: 10)',
      '  --dry-run            Inspecte les opérations éligibles sans modifier l’état ni supprimer',
      '  --json               Sortie JSON structurée',
      '  --help, -h           Affiche cette aide',
    ].join('\n')
  );
}

async function main(): Promise<void> {
  if (parseHelp()) {
    printUsage();
    return;
  }

  const loop = process.argv.includes('--loop');
  const dryRun = process.argv.includes('--dry-run');
  const jsonOutput = process.argv.includes('--json');
  const outboxCfg = getStorageOutboxConfig();
  const batchSize = parseIntArg('--batch-size=') ?? outboxCfg.batchSize;
  const maxBatches = parseIntArg('--max-batches=') ?? 10;
  const intervalMs = Math.max(1000, parseIntArg('--interval-ms=') ?? 30_000);

  const db = createDbAdapter();
  setDbAdapterForTesting(db);

  let stopping = false;
  const handleStop = () => {
    stopping = true;
  };
  process.on('SIGINT', handleStop);
  process.on('SIGTERM', handleStop);

  try {
    await verifyDatabaseSchemaReady(db);

    let iteration = 0;
    do {
      iteration += 1;
      const report = await runStorageOutboxWorker({
        db,
        batchSize,
        maxBatches,
        dryRun,
      });

      if (jsonOutput) {
        console.log(JSON.stringify({ iteration, report }));
      } else {
        console.log(
          `[storage-outbox] cycle=${iteration} dryRun=${report.dryRun} reclaimed=${report.reclaimedToPending}/${report.reclaimedToFailed} claimed=${report.claimed} completed=${report.completed} retried=${report.retried} failed=${report.failed} abortedReferenced=${report.abortedReferenced}`
        );
      }

      if (!loop || stopping) {
        break;
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalMs);
        const pollStop = setInterval(() => {
          if (stopping) {
            clearTimeout(timer);
            clearInterval(pollStop);
            resolve();
          }
        }, 250);
        pollStop.unref();
      });
    } while (!stopping);
  } finally {
    process.off('SIGINT', handleStop);
    process.off('SIGTERM', handleStop);
    setDbAdapterForTesting(null);
    await db.close();
  }
}

const isCli = process.argv[1]?.includes('process-storage-outbox');
if (isCli) {
  main().catch((err) => {
    console.error('Storage outbox worker failed:', redactStorageErrorMessage(err));
    process.exit(1);
  });
}
