import express from 'express';
import helmet from 'helmet';
import { getRuntimeEnv, getTrustProxyConfig } from './config';
import { createApiRouter } from './routes';

export function createConfiguredExpressApp(options?: { isProd?: boolean }): express.Express {
  const isProd = options?.isProd ?? getRuntimeEnv() === 'production';
  const app = express();

  app.set('trust proxy', getTrustProxyConfig());
  app.disable('x-powered-by');

  const adsenseEnabled = Boolean(
    process.env.ADSENSE_CLIENT_ID?.trim() || process.env.VITE_ADSENSE_CLIENT_ID?.trim()
  );

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
          scriptSrc: isProd
            ? ["'self'", ...(adsenseEnabled ? ['https://pagead2.googlesyndication.com'] : [])]
            : ["'self'", "'unsafe-inline'", "'unsafe-eval'", ...(adsenseEnabled ? ['https://pagead2.googlesyndication.com'] : [])],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: isProd
            ? ["'self'", ...(adsenseEnabled ? ['https://pagead2.googlesyndication.com'] : [])]
            : ["'self'", 'ws:', 'wss:', 'http:', 'https:'],
          frameSrc: adsenseEnabled ? ["'self'", 'https://googleads.g.doubleclick.net', 'https://tpc.googlesyndication.com'] : ["'self'"],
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
