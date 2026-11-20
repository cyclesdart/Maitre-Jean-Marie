import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { createServer as createViteServer } from 'vite';
import { getRuntimeEnv, getStorageConfig, isStrictSecurityEnv, resolveSessionSecret } from './server/config';
import { getMasterKeyRing } from './server/cryptoEnvelope';
import { getDb, initDatabaseSchema, seedDatabaseIfEmpty } from './server/db';
import { verifyDatabaseSchemaReady } from './server/migrations';
import { createApiRouter } from './server/routes';

const PORT =
  getRuntimeEnv() === 'production'
    ? Number(process.env.PORT || 3000)
    : Number(process.env.DEV_PORT || 3000);

export function createConfiguredExpressApp(options?: { isProd?: boolean }): express.Express {
  const isProd = options?.isProd ?? getRuntimeEnv() === 'production';
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
          scriptSrc: isProd ? ["'self'"] : ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: isProd ? ["'self'"] : ["'self'", 'ws:', 'wss:', 'http:', 'https:'],
          frameAncestors: isProd ? ["'none'"] : ["'self'", 'https://aistudio.google.com', 'https://*.google.com'],
          formAction: ["'self'"],
        },
      },
      frameguard: isProd ? { action: 'deny' } : false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      noSniff: true,
      crossOriginEmbedderPolicy: false,
      hsts: isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    })
  );

  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });

  app.use('/api/v1', createApiRouter());
  return app;
}

export function shouldAutoMigrateOnStartup(): boolean {
  if (process.env.AUTO_MIGRATE_ON_STARTUP === 'true') return true;
  if (process.env.AUTO_MIGRATE_ON_STARTUP === 'false') return false;
  if (process.env.NETLIFY === 'true') return false;
  return !isStrictSecurityEnv();
}

async function startServer() {
  // Fail-fast on invalid/missing production secrets & storage/encryption config
  resolveSessionSecret();
  getStorageConfig();
  getMasterKeyRing();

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
