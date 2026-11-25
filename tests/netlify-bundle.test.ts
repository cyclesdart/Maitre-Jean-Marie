import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Regression test for the deployed Netlify function: it is bundled as CommonJS, unlike the tsx/ESM
// runtime used by the other suites, so module-load failures there (e.g. createRequire on an empty
// import.meta.url) are invisible to them.
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-netlify-bundle-test-'));
// Inside the repository so the bundle resolves its external native modules (argon2) normally.
const BUNDLE_DIR = path.join(process.cwd(), 'node_modules', '.cache', 'lrp-netlify-bundle-test');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-netlify-bundle-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { build } from 'esbuild';
import { createDbAdapter, initDatabaseSchema } from '../server/db';

type NetlifyHandler = (event: Record<string, unknown>, context: Record<string, unknown>) => Promise<{
  statusCode: number;
  body?: string;
}>;

async function bundleFunction(name: string): Promise<NetlifyHandler> {
  const outfile = path.join(BUNDLE_DIR, `${name}.cjs`);
  // Same shape as Netlify's esbuild bundler for this function (netlify.toml: external_node_modules).
  await build({
    entryPoints: [path.join(process.cwd(), 'netlify', 'functions', 'api.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['argon2', 'pg-native'],
    outfile,
    logLevel: 'silent',
  });
  const mod = createRequire(path.join(process.cwd(), 'package.json'))(outfile) as { handler: NetlifyHandler };
  assert.equal(typeof mod.handler, 'function', 'the CommonJS bundle must load and export its handler');
  return mod.handler;
}

const healthEvent = {
  rawUrl: 'https://staging.patrimoine.example.fr/api/v1/health',
  rawQuery: '',
  path: '/api/v1/health',
  httpMethod: 'GET',
  headers: { host: 'staging.patrimoine.example.fr' },
  multiValueHeaders: {},
  queryStringParameters: null,
  multiValueQueryStringParameters: null,
  body: null,
  isBase64Encoded: false,
};

test.after(() => {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  fs.rmSync(BUNDLE_DIR, { recursive: true, force: true });
});

test('NETLIFY-1. an initialisation failure answers a generic 503, never a stack trace or internal path', async () => {
  process.env.TEST_SQLITE_PATH = path.join(TEST_ROOT, 'not-migrated.db');
  const handler = await bundleFunction('api-uninitialised');
  const response = await handler(healthEvent, {});
  assert.equal(response.statusCode, 503);
  const body = String(response.body ?? '');
  assert.deepEqual(JSON.parse(body), { ok: false, error: 'Service temporairement indisponible.' });
  assert.ok(!/trace|stack|errorType|\/var\/task|node_modules|\.ts:/i.test(body), 'no internal detail in the response');
});

test('NETLIFY-2. the CommonJS bundle serves /api/v1/health on a migrated database (SQLite loaded lazily)', async () => {
  const dbPath = path.join(TEST_ROOT, 'migrated.db');
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: dbPath });
  await initDatabaseSchema(adapter);
  await adapter.close();
  process.env.TEST_SQLITE_PATH = dbPath;

  const handler = await bundleFunction('api-ready');
  const response = await handler(healthEvent, {});
  assert.equal(response.statusCode, 200, String(response.body));
  const parsed = JSON.parse(String(response.body)) as { ok?: boolean; db?: boolean };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.db, true);
});
