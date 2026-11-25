import type { Handler, HandlerContext, HandlerEvent, HandlerResponse } from '@netlify/functions';
import express from 'express';
import serverless from 'serverless-http';
import { createConfiguredExpressApp } from '../../server/app';
import { getStorageConfig, redactStorageErrorMessage, resolveSessionSecret } from '../../server/config';
import { getMasterKeyRing } from '../../server/cryptoEnvelope';
import { getDb } from '../../server/db';
import { verifyDatabaseSchemaReady } from '../../server/migrations';

let readyPromise: Promise<void> | null = null;

async function ensureServerlessRuntimeReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      resolveSessionSecret();
      getStorageConfig();
      getMasterKeyRing();
      // Runtime never executes DDL migrations on Netlify; CI/CD runs `npm run migrate:up` beforehand.
      await verifyDatabaseSchemaReady(getDb());
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

const netlifyExpressApp = express();

// Normalize incoming Netlify function path so /api/v1/* routes match consistently
// regardless of whether Netlify forwards /.netlify/functions/api/* or /api/*.
netlifyExpressApp.use((req, _res, next) => {
  if (req.url.startsWith('/.netlify/functions/api')) {
    req.url = req.url.slice('/.netlify/functions/api'.length) || '/';
  }
  if (!req.url.startsWith('/api/') && req.url !== '/api') {
    req.url = req.url.startsWith('/') ? `/api${req.url}` : `/api/${req.url}`;
  }
  next();
});

netlifyExpressApp.use(createConfiguredExpressApp({ isProd: true }));

const serverlessHandler = serverless(netlifyExpressApp, {
  binary: ['application/pdf', 'application/octet-stream', 'image/*', 'multipart/form-data'],
});

export const handler: Handler = async (event: HandlerEvent, context: HandlerContext): Promise<HandlerResponse> => {
  try {
    await ensureServerlessRuntimeReady();
  } catch (err) {
    // Left unhandled, Netlify answers 502 with the raw error and stack trace (internal paths).
    console.error('Serverless runtime initialisation failed:', redactStorageErrorMessage(err));
    return {
      statusCode: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ ok: false, error: 'Service temporairement indisponible.' }),
    };
  }
  return (await serverlessHandler(event, context)) as HandlerResponse;
};
