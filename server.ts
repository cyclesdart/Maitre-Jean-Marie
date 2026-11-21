import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createConfiguredExpressApp } from './server/app';
import { getClamavConfig, getRuntimeEnv, getStorageConfig, isStrictSecurityEnv, resolveSessionSecret } from './server/config';
import { getMasterKeyRing } from './server/cryptoEnvelope';
import { getDb, initDatabaseSchema, seedDatabaseIfEmpty } from './server/db';
import { verifyDatabaseSchemaReady } from './server/migrations';

export { createConfiguredExpressApp };

const PORT =
  getRuntimeEnv() === 'production'
    ? Number(process.env.PORT || 3000)
    : Number(process.env.DEV_PORT || 3000);

export function shouldAutoMigrateOnStartup(): boolean {
  if (process.env.AUTO_MIGRATE_ON_STARTUP === 'true') return true;
  if (process.env.AUTO_MIGRATE_ON_STARTUP === 'false') return false;
  if (process.env.NETLIFY === 'true') return false;
  return !isStrictSecurityEnv();
}

async function startServer() {
  // Fail-fast on invalid/missing production secrets & storage/encryption/ClamAV TLS config
  resolveSessionSecret();
  getStorageConfig();
  getMasterKeyRing();
  getClamavConfig();

  if (shouldAutoMigrateOnStartup()) {
    await initDatabaseSchema();
    await seedDatabaseIfEmpty();
  } else {
    // Lightweight read-only schema check: migrations must be executed in CI/CD before deploy
    await verifyDatabaseSchemaReady(getDb());
    if (process.env.SEED_ON_STARTUP === 'true') {
      await seedDatabaseIfEmpty();
    }
  }

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = getRuntimeEnv() === 'production' && fs.existsSync(distDir);
  const app = createConfiguredExpressApp({ isProd });

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Patrimoine & Indivision SaaS server running on http://0.0.0.0:${PORT}`);
  });

  const gracefulShutdown = async () => {
    httpServer.close(async () => {
      await getDb().close().catch(() => undefined);
      process.exit(0);
    });
  };
  process.once('SIGTERM', gracefulShutdown);
  process.once('SIGINT', gracefulShutdown);
}

if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
