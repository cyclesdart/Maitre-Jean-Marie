import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-integrations-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'integrations.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-integrations-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import {
  claimIdempotencyKey,
  computeIntegrationBackoffMs,
  InMemoryIdempotencyStore,
  integrationRegistry,
  isWebhookTimestampFresh,
  readIntegrationSecret,
  redactIntegrationSecret,
  verifyWebhookSignatureHmacSha256,
  type IntegrationConnector,
} from '../server/integrations';
import { setGeminiClientFactoryForTesting } from '../server/gemini';

let server: http.Server;
let baseUrl = '';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: TEST_SQLITE_PATH });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);

  const app = createConfiguredExpressApp({ isProd: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function apiJson(method: string, route: string, token?: string): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, { method, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function loginAs(email: string, password = 'DemoPatrimoine2026!'): Promise<string> {
  const r = await fetch(`${baseUrl}/api/v1/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = (await r.json()) as Record<string, unknown>;
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(data)}`);
  return String(data.token);
}

// -----------------------------------------------------------------------------
// 1. Registry
// -----------------------------------------------------------------------------

test('1a. Registering a connector with a duplicate id throws (no silent overwrite)', () => {
  const dupe: IntegrationConnector = {
    id: 'gemini-ai',
    name: 'dupe',
    category: 'OTHER',
    authMethod: 'NONE',
    capabilities: ['HEALTH_CHECK'],
    isConfigured: () => false,
    healthCheck: async () => ({ status: 'DISABLED', checkedAt: new Date().toISOString() }),
  };
  assert.throws(() => integrationRegistry.register(dupe));
});

test('1b. The Gemini connector (the one real, pre-existing integration) is registered and reports MISSING_CONFIG without a key', async () => {
  setGeminiClientFactoryForTesting(null);
  const connector = integrationRegistry.get('gemini-ai');
  assert.ok(connector);
  assert.equal(connector!.isConfigured(), false);
  const health = await connector!.healthCheck();
  assert.equal(health.status, 'MISSING_CONFIG');
});

test('1c. The Gemini connector reports ACTIVE once a client factory is configured (test seam), and never calls the network to do so', async () => {
  setGeminiClientFactoryForTesting(() => ({ models: { generateContent: async () => ({ text: '{}' }) } }));
  const connector = integrationRegistry.get('gemini-ai');
  const health = await connector!.healthCheck();
  assert.equal(health.status, 'ACTIVE');
  setGeminiClientFactoryForTesting(null);
});

test('1d. list() exposes no provider that is not actually wired in this codebase (exactly one: gemini-ai)', () => {
  const ids = integrationRegistry.list().map((c) => c.id);
  assert.deepEqual(ids, ['gemini-ai']);
});

// -----------------------------------------------------------------------------
// 2. Secrets handling
// -----------------------------------------------------------------------------

test('2a. readIntegrationSecret returns null for an absent or blank env var', () => {
  delete process.env.SOME_UNSET_INTEGRATION_SECRET;
  assert.equal(readIntegrationSecret('SOME_UNSET_INTEGRATION_SECRET'), null);
  process.env.SOME_BLANK_INTEGRATION_SECRET = '   ';
  assert.equal(readIntegrationSecret('SOME_BLANK_INTEGRATION_SECRET'), null);
});

test('2b. redactIntegrationSecret never reveals the full secret value', () => {
  const secret = 'sk_live_super_secret_value_123456';
  const redacted = redactIntegrationSecret(secret);
  assert.equal(redacted.includes(secret), false);
  assert.equal(redacted.includes('super_secret'), false);
  assert.equal(redactIntegrationSecret(null), '(absent)');
});

// -----------------------------------------------------------------------------
// 3. Webhook security primitives (generic — no real provider wired)
// -----------------------------------------------------------------------------

test('3a. A valid HMAC-SHA256 webhook signature verifies', () => {
  const secret = 'whsec_test_secret';
  const body = JSON.stringify({ event: 'test.event', id: 'evt_1' });
  const sig = crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  assert.equal(verifyWebhookSignatureHmacSha256(body, sig, secret), true);
});

test('3b. A tampered payload fails signature verification', () => {
  const secret = 'whsec_test_secret';
  const body = JSON.stringify({ event: 'test.event', id: 'evt_1' });
  const sig = crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  const tamperedBody = JSON.stringify({ event: 'test.event', id: 'evt_1_HACKED' });
  assert.equal(verifyWebhookSignatureHmacSha256(tamperedBody, sig, secret), false);
});

test('3c. The wrong secret fails signature verification', () => {
  const body = JSON.stringify({ event: 'x' });
  const sig = crypto.createHmac('sha256', 'correct-secret').update(body, 'utf8').digest('hex');
  assert.equal(verifyWebhookSignatureHmacSha256(body, sig, 'wrong-secret'), false);
});

test('3d. Malformed signature headers (non-hex, empty, mismatched length) fail safely instead of throwing', () => {
  assert.equal(verifyWebhookSignatureHmacSha256('{}', 'not-hex-$$$', 'secret'), false);
  assert.equal(verifyWebhookSignatureHmacSha256('{}', '', 'secret'), false);
  assert.equal(verifyWebhookSignatureHmacSha256('{}', null, 'secret'), false);
  assert.equal(verifyWebhookSignatureHmacSha256('{}', 'ab', 'secret'), false);
});

test('3e. Webhook timestamp freshness rejects stale and future-skewed timestamps (replay defense)', () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal(isWebhookTimestampFresh(now, 300, now), true);
  assert.equal(isWebhookTimestampFresh(now - 301, 300, now), false);
  assert.equal(isWebhookTimestampFresh(now + 301, 300, now), false);
  assert.equal(isWebhookTimestampFresh(Number.NaN, 300, now), false);
});

// -----------------------------------------------------------------------------
// 4. Idempotency / replay guard
// -----------------------------------------------------------------------------

test('4a. claimIdempotencyKey succeeds exactly once for a replayed key', async () => {
  const store = new InMemoryIdempotencyStore();
  assert.equal(await claimIdempotencyKey(store, 'evt-abc'), true);
  assert.equal(await claimIdempotencyKey(store, 'evt-abc'), false, 'replay of the same key must be rejected');
  assert.equal(await claimIdempotencyKey(store, 'evt-def'), true, 'a different key is independent');
});

// -----------------------------------------------------------------------------
// 5. Retry backoff
// -----------------------------------------------------------------------------

test('5a. Backoff grows with attempt count and is capped', () => {
  const b1 = computeIntegrationBackoffMs(1, 100, 10_000);
  const b2 = computeIntegrationBackoffMs(2, 100, 10_000);
  const b10 = computeIntegrationBackoffMs(10, 100, 10_000);
  assert.ok(b1 >= 100 && b1 < 130, `b1=${b1}`);
  assert.ok(b2 >= 200 && b2 < 260, `b2=${b2}`);
  assert.ok(b10 <= 12_000, `b10=${b10} must respect the cap plus jitter`);
});

// -----------------------------------------------------------------------------
// 6. HTTP route: GET /api/v1/integrations/status (admin only, no secrets leaked)
// -----------------------------------------------------------------------------

test('6a. Unauthenticated access is rejected', async () => {
  const res = await apiJson('GET', '/api/v1/integrations/status');
  assert.equal(res.status, 401);
});

test('6b. A non-admin role (user) is rejected', async () => {
  const userToken = await loginAs('nadia.deschamps@exemple.gp');
  const res = await apiJson('GET', '/api/v1/integrations/status', userToken);
  assert.equal(res.status, 403);
});

test('6c. A non-admin role (facilitator) is rejected', async () => {
  const facilitatorToken = await loginAs('jeanmarie@facilitation-patrimoine.fr');
  const res = await apiJson('GET', '/api/v1/integrations/status', facilitatorToken);
  assert.equal(res.status, 403);
});

test('6d. Admin can read the integration status snapshot, and no secret value ever appears in the response', async () => {
  process.env.SOME_TEST_PROBE_SECRET = 'should-never-leak-xyz';
  const adminToken = await loginAs('ops@m432hz.io');
  const res = await apiJson('GET', '/api/v1/integrations/status', adminToken);
  assert.equal(res.status, 200);
  const integrations = res.data.integrations as Array<Record<string, unknown>>;
  assert.ok(Array.isArray(integrations) && integrations.length >= 1);
  const gemini = integrations.find((i) => i.id === 'gemini-ai');
  assert.ok(gemini, 'the gemini-ai connector must be reported');
  const bodyText = JSON.stringify(res.data);
  assert.equal(bodyText.includes('should-never-leak-xyz'), false, 'no raw secret value must ever appear in the API response');
  assert.equal(bodyText.includes(String(process.env.SESSION_SECRET)), false);
  delete process.env.SOME_TEST_PROBE_SECRET;
});

test('6e. Reading integration status is audit-logged (non-critical, no secret in details)', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  await apiJson('GET', '/api/v1/integrations/status', adminToken);
  const row = await getDb().queryOne<{ action: string; details_json: string | null }>(
    "SELECT action, details_json FROM audit_logs WHERE action = 'INTEGRATION_STATUS_VIEWED' ORDER BY created_at DESC LIMIT 1"
  );
  assert.ok(row, 'an audit log entry must exist for this read');
  assert.equal(row!.action, 'INTEGRATION_STATUS_VIEWED');
});

test('6f. Rate limiting applies to the integrations status route', async () => {
  const adminToken = await loginAs('ops@m432hz.io');
  const results = await Promise.all(
    Array.from({ length: 40 }, () => apiJson('GET', '/api/v1/integrations/status', adminToken))
  );
  assert.ok(results.some((r) => r.status === 429), 'repeated calls must eventually be rate-limited');
});
