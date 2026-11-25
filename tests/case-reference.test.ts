import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-case-reference-test-'));

process.env.NODE_ENV = 'test';
process.env.GEMINI_API_KEY = '';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = path.join(TEST_ROOT, 'case-reference.db');
process.env.LOCAL_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-case-reference-v1';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENABLE_DEMO_AUTH = 'false';

import { createConfiguredExpressApp } from '../server';
import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { MAX_CASE_REFERENCE_ATTEMPTS, setCaseReferenceSuffixGeneratorForTesting } from '../server/repository';
import { clearRateLimitBucketsForTests } from '../server/security';

const REFERENCE_PATTERN = /^IND-(\d{4})-GP-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

let server: http.Server;
let baseUrl = '';
let token = '';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath: process.env.TEST_SQLITE_PATH! });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
  server = http.createServer(createConfiguredExpressApp({ isProd: false }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const login = await post('/api/v1/users/login', { email: 'nadia.deschamps@exemple.gp', password: 'DemoPatrimoine2026!' });
  assert.equal(login.status, 200);
  token = String(login.data.token);
});

test.after(async () => {
  setCaseReferenceSuffixGeneratorForTesting(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await getDb().close();
  setDbAdapterForTesting(null);
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function post(route: string, body: unknown, auth?: string): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  const res = await fetch(`${baseUrl}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const createCase = (label: string) =>
  post('/api/v1/cases', { title: `Dossier ${label}`, caseType: 'indivision', territory: 'Guadeloupe', commune: 'Les Abymes' }, token);

async function counts(): Promise<Record<string, number>> {
  const db = getDb();
  const result: Record<string, number> = {};
  for (const table of ['cases', 'document_requirements', 'case_people', 'chatbot_conversations', 'chatbot_messages', 'analytics_events']) {
    result[table] = Number((await db.queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM ${table}`))?.cnt ?? 0);
  }
  result.case_created_audits = Number(
    (await db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'CASE_CREATED'"))?.cnt ?? 0
  );
  return result;
}

test('REF-1. a new reference uses the creation year and a 6-character unambiguous suffix', async () => {
  clearRateLimitBucketsForTests();
  const res = await createCase('format');
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const reference = String((res.data.case as { reference: string }).reference);
  const match = reference.match(REFERENCE_PATTERN);
  assert.ok(match, reference);
  assert.equal(Number(match![1]), new Date().getUTCFullYear());
});

test('REF-2. a reference collision is retried in a fresh transaction: the case is created once, without partial rows', async () => {
  clearRateLimitBucketsForTests();
  setCaseReferenceSuffixGeneratorForTesting(() => 'AAAAAA');
  const first = await createCase('collision-owner');
  assert.equal(first.status, 201);
  const before = await counts();

  const suffixes = ['AAAAAA', 'AAAAAA', 'BBBBBB'];
  setCaseReferenceSuffixGeneratorForTesting(() => suffixes.shift() ?? 'CCCCCC');
  const second = await createCase('collision-retry');
  setCaseReferenceSuffixGeneratorForTesting(null);
  assert.equal(second.status, 201, JSON.stringify(second.data));
  assert.match(String((second.data.case as { reference: string }).reference), /-BBBBBB$/);

  const after = await counts();
  assert.equal(after.cases, before.cases + 1, 'one case row only');
  assert.equal(after.case_created_audits, before.case_created_audits + 1, 'one audit entry only');
  assert.equal(after.chatbot_conversations, before.chatbot_conversations + 1, 'the rolled-back attempts left nothing behind');
});

test('REF-3. when every attempt collides, creation fails explicitly and writes nothing', async () => {
  clearRateLimitBucketsForTests();
  const before = await counts();
  let calls = 0;
  setCaseReferenceSuffixGeneratorForTesting(() => {
    calls += 1;
    return 'AAAAAA';
  });
  const res = await createCase('exhausted');
  setCaseReferenceSuffixGeneratorForTesting(null);
  assert.equal(res.status, 500);
  assert.equal(calls, MAX_CASE_REFERENCE_ATTEMPTS, 'bounded number of attempts');
  assert.deepEqual(await counts(), before, '0 write: no case, requirement, person, message, event or audit row');
});

test('REF-4. repeated creation of the same type and territory never collides with the real generator', async () => {
  clearRateLimitBucketsForTests();
  const references = new Set<string>();
  for (let i = 0; i < 80; i += 1) {
    const res = await createCase(`repeat-${i}`);
    assert.equal(res.status, 201, JSON.stringify(res.data));
    const reference = String((res.data.case as { reference: string }).reference);
    assert.match(reference, REFERENCE_PATTERN);
    references.add(reference);
  }
  assert.equal(references.size, 80);
});
