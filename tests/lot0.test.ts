import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

// Ensure strict isolated test environment BEFORE importing app modules
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-lot0-test-'));
const TEST_SQLITE_PATH = path.join(TEST_ROOT, 'test-isolated.db');
const TEST_ENCRYPTED_DIR = path.join(TEST_ROOT, 'encrypted-objects');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.TEST_SQLITE_PATH = TEST_SQLITE_PATH;
process.env.LOCAL_ENCRYPTED_DIR = TEST_ENCRYPTED_DIR;
process.env.DOC_ENCRYPTION_KEY_ID = 'kek-test-v2';
process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.DOC_ENCRYPTION_PREVIOUS_KEYS = JSON.stringify({
  'kek-test-v1': crypto.randomBytes(32).toString('hex'),
});
process.env.ENABLE_DEMO_AUTH = 'false';
process.env.AI_DAILY_QUOTA_USER = '4';
process.env.AI_DAILY_QUOTA_ANON = '2';

import {
  assertDestructiveTestEnvironmentSafe,
  assertSafeTestDatabaseTarget,
  loadTestDatabaseGuardContext,
  extractPostgresTargetIdentity,
  getClamavConfig,
  getDatabaseTargetConfig,
  getRgpdRetentionConfig,
  getStorageConfig,
  isDemoAuthEnabled,
  isStrictSecurityEnv,
  resolveSessionSecret,
  sanitizeOptionalEnvInDev,
  validateSessionSecretStrength,
} from '../server/config';
import { AntivirusUnavailableError, pingClamav, scanBufferWithClamav } from '../server/antivirus';
import { handler as netlifyApiHandler } from '../netlify/functions/api';
import type { HandlerContext, HandlerEvent } from '@netlify/functions';
import { decryptDocumentBuffer, encryptDocumentBuffer, getMasterKeyRing, rewrapDocumentDek } from '../server/cryptoEnvelope';
import {
  buildPgPoolConfig,
  createDbAdapter,
  getDb,
  initDatabaseSchema,
  seedDatabaseIfEmpty,
  setDbAdapterForTesting,
  translatePlaceholdersToPg,
  type DbClient,
} from '../server/db';
import { rollbackLastMigration, runMigrationsUp, verifyDatabaseSchemaReady } from '../server/migrations';
import { TABLE_COPY_ORDER } from '../scripts/migrate-sqlite-to-pg';
import { runControlledOrphanCleanup } from '../server/orphanCleanup';
import { clearRateLimitBucketsForTests, hashPassword, resetSessionSecretCacheForTests, writeAuditLog } from '../server/security';
import { createConfiguredExpressApp } from '../server';

function makeMinimalPdf(textContent: string): Buffer {
  const safe = textContent.replace(/[()\\]/g, ' ');
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n%%EOF\n`,
    'utf8'
  );
}

/**
 * Ephemeral local clamd TCP server implementing the real zPING / zINSTREAM wire protocol
 * strictly inside the test harness so production code uses genuine TCP zINSTREAM parsing.
 */
async function startTestClamdServer(mode: 'clean' | 'eicar'): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let readingStream = false;
    let expectedChunkLen: number | null = null;
    const fileChunks: Buffer[] = [];

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      if (!readingStream) {
        const nulIdx = buffer.indexOf(0);
        if (nulIdx === -1) return;
        const cmd = buffer.subarray(0, nulIdx).toString('utf8');
        buffer = buffer.subarray(nulIdx + 1);
        if (cmd === 'zPING') {
          socket.end('PONG\0');
          return;
        }
        if (cmd === 'zINSTREAM') {
          readingStream = true;
        } else {
          socket.end('UNKNOWN COMMAND\0');
          return;
        }
      }

      while (readingStream) {
        if (expectedChunkLen === null) {
          if (buffer.length < 4) return;
          expectedChunkLen = buffer.readUInt32BE(0);
          buffer = buffer.subarray(4);
          if (expectedChunkLen === 0) {
            const payload = Buffer.concat(fileChunks).toString('latin1');
            if (mode === 'eicar' || payload.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
              socket.end('stream: Eicar-Test-Signature FOUND\0');
            } else {
              socket.end('stream: OK\0');
            }
            return;
          }
        }
        if (buffer.length < expectedChunkLen) return;
        fileChunks.push(buffer.subarray(0, expectedChunkLen));
        buffer = buffer.subarray(expectedChunkLen);
        expectedChunkLen = null;
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as net.AddressInfo;
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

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

async function apiJson(
  method: string,
  route: string,
  body?: unknown,
  token?: string
): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data, headers: res.headers };
}

test('1 & 2. SESSION_SECRET validation & demo-session lock', async () => {
  assert.throws(() => resolveSessionSecret({ nodeEnv: 'production', secret: '' }), /obligatoire/i);
  assert.throws(() => resolveSessionSecret({ nodeEnv: 'test', secret: '' }), /explicite/i);
  assert.equal(validateSessionSecretStrength('m432hz-patrimoine-local-secret-2026').valid, false);
  assert.equal(validateSessionSecretStrength('REPLACE_WITH_AT_LEAST_32_CHARS_RANDOM_HEX_SECRET').valid, false);
  assert.equal(validateSessionSecretStrength('short-secret').valid, false);
  assert.equal(validateSessionSecretStrength(crypto.randomBytes(32).toString('hex')).valid, true);

  // demo-session must be rejected (403) when ENABLE_DEMO_AUTH !== 'true'
  const demoRes = await apiJson('POST', '/api/v1/users/demo-session', { userId: 'admin-m432hz' });
  assert.equal(demoRes.status, 403);

  const health = await apiJson('GET', '/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.demoModeEnabled, false);
});

test('3. Argon2id hashing, password strength, legacy scrypt migration, lockout & tokenVersion revocation', async () => {
  clearRateLimitBucketsForTests();
  resetSessionSecretCacheForTests();

  // Reject weak password
  const weakReg = await apiJson('POST', '/api/v1/users/register', {
    email: 'jean.dupont@exemple.fr',
    password: 'password123',
    fullName: 'Jean Dupont',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(weakReg.status, 400);

  // Register strong user -> Argon2id hash stored
  const strongPwd = 'Patrimoine!2026#Secure';
  const okReg = await apiJson('POST', '/api/v1/users/register', {
    email: 'claire.test@exemple.gp',
    password: strongPwd,
    fullName: 'Claire Test',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(okReg.status, 201);
  const regToken = String(okReg.data.token);
  const userRow = await getDb().queryOne<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = ?',
    ['claire.test@exemple.gp']
  );
  assert.ok(userRow?.password_hash.startsWith('$argon2id$'));

  // Simulate a legacy scrypt hash and confirm transparent migration to Argon2id on login
  const legacySalt = crypto.randomBytes(16).toString('hex');
  const legacyDerived = crypto.scryptSync(strongPwd, legacySalt, 64).toString('hex');
  await getDb().execute('UPDATE users SET password_hash = ? WHERE id = ?', [
    `${legacySalt}:${legacyDerived}`,
    userRow!.id,
  ]);
  const legacyLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'claire.test@exemple.gp',
    password: strongPwd,
  });
  assert.equal(legacyLogin.status, 200);
  const upgradedRow = await getDb().queryOne<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [
    userRow!.id,
  ]);
  assert.ok(upgradedRow?.password_hash.startsWith('$argon2id$'));

  // Password change increments token_version and invalidates previous JWT immediately
  const pwdChange = await apiJson(
    'POST',
    '/api/v1/users/me/password',
    { currentPassword: strongPwd, newPassword: 'Nouveau!Patrimoine2027' },
    String(legacyLogin.data.token)
  );
  assert.equal(pwdChange.status, 200);

  const staleAccess = await apiJson('GET', '/api/v1/cases', undefined, regToken);
  assert.equal(staleAccess.status, 401);
  const freshAccess = await apiJson('GET', '/api/v1/cases', undefined, String(pwdChange.data.token));
  assert.equal(freshAccess.status, 200);

  // Brute-force lockout after 5 wrong attempts
  for (let i = 0; i < 4; i += 1) {
    const fail = await apiJson('POST', '/api/v1/users/login', {
      email: 'claire.test@exemple.gp',
      password: 'WrongPassword!999',
    });
    assert.equal(fail.status, 401);
  }
  const locked = await apiJson('POST', '/api/v1/users/login', {
    email: 'claire.test@exemple.gp',
    password: 'WrongPassword!999',
  });
  assert.equal(locked.status, 429);

  // Even the valid password is blocked while locked out
  const lockedEvenValid = await apiJson('POST', '/api/v1/users/login', {
    email: 'claire.test@exemple.gp',
    password: 'Nouveau!Patrimoine2027',
  });
  assert.equal(lockedEvenValid.status, 429);
});

test('3b. Concurrent wrong-password attempts are all counted: 5 parallel failures lock the account', async () => {
  clearRateLimitBucketsForTests();
  const email = 'lockout.concurrent@exemple.gp';
  const goodPwd = 'Patrimoine!2026#Parallele';
  const reg = await apiJson('POST', '/api/v1/users/register', {
    email,
    password: goodPwd,
    fullName: 'Lockout Concurrent',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(reg.status, 201);

  // All 5 requests read failed_login_count = 0 before any of them writes back.
  const attempts = await Promise.all(
    Array.from({ length: 5 }, () => apiJson('POST', '/api/v1/users/login', { email, password: 'WrongPassword!999' }))
  );
  for (const a of attempts) assert.ok([401, 429].includes(a.status), `unexpected status ${a.status}`);

  const row = await getDb().queryOne<{ failed_login_count: number; locked_until: string | null }>(
    'SELECT failed_login_count, locked_until FROM users WHERE email = ?',
    [email]
  );
  assert.equal(Number(row?.failed_login_count), 5, 'every concurrent failure must be counted, none lost');
  assert.ok(row?.locked_until, 'the 5th counted failure must set the lock');
  assert.equal(attempts.filter((a) => a.status === 429).length, 1, 'exactly one attempt observes the lock being set');

  const validWhileLocked = await apiJson('POST', '/api/v1/users/login', { email, password: goodPwd });
  assert.equal(validWhileLocked.status, 429, 'the lock applies even to the correct password');
});

test('4, 5 & 6. Test DB isolation guard, migrations up->down->up, PG placeholder translator, and indexes', async () => {
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        sqlitePath: path.resolve(process.cwd(), 'data', 'platform.db'),
      }),
    /ISOLATION TESTS VIOLÉE/
  );
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: 'postgresql://user:pwd@localhost:5432/same_db',
        prodDatabaseUrl: 'postgresql://user:pwd@localhost:5432/same_db',
      }),
    /ISOLATION TESTS VIOLÉE/
  );

  assert.equal(
    translatePlaceholdersToPg("SELECT * FROM users WHERE email = ? AND note != '?' AND role = ?"),
    "SELECT * FROM users WHERE email = $1 AND note != '?' AND role = $2"
  );

  const migDbPath = path.join(TEST_ROOT, 'mig-cycle.db');
  const migDb = createDbAdapter({ dialect: 'sqlite', sqlitePath: migDbPath });
  try {
    const up1 = await runMigrationsUp(migDb);
    assert.deepEqual(up1.applied, ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016']);

    const upAgain = await runMigrationsUp(migDb);
    assert.deepEqual(upAgain.applied, []);
    assert.deepEqual(upAgain.skipped, ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016']);

    const down = await rollbackLastMigration(migDb);
    assert.equal(down.rolledBack, '016');

    const up2 = await runMigrationsUp(migDb);
    assert.deepEqual(up2.applied, ['016']);

    const indexes = await migDb.queryAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'"
    );
    assert.ok(indexes.length >= 38);
  } finally {
    await migDb.close();
  }
});

test('7 & 10. AES-256-GCM envelope encryption & key rotation', () => {
  const plaintext = Buffer.from('%PDF-1.4 Titre de propriété confidentiel Deschamps', 'utf8');
  const aad = { caseId: 'case-rot-1', documentId: 'doc-rot-1' };
  const enc = encryptDocumentBuffer(plaintext, aad);

  assert.equal(enc.alg, 'aes-256-gcm');
  assert.equal(enc.keyId, 'kek-test-v2');
  assert.equal(enc.ciphertext.includes('Deschamps'), false);

  const dec = decryptDocumentBuffer(enc.ciphertext, {
    ...aad,
    keyId: enc.keyId,
    encryptedDek: enc.encryptedDek,
    iv: enc.iv,
    authTag: enc.authTag,
  });
  assert.deepEqual(dec, plaintext);

  // Wrong AAD must reject decryption
  assert.throws(() =>
    decryptDocumentBuffer(enc.ciphertext, {
      caseId: 'other-case',
      documentId: 'doc-rot-1',
      keyId: enc.keyId,
      encryptedDek: enc.encryptedDek,
      iv: enc.iv,
      authTag: enc.authTag,
    })
  );

  // Simulate document encrypted under retired key kek-test-v1, verify re-wrapping & decrypt
  const prevKeys = JSON.parse(process.env.DOC_ENCRYPTION_PREVIOUS_KEYS!);
  const v2Key = process.env.DOC_ENCRYPTION_MASTER_KEY!;
  process.env.DOC_ENCRYPTION_KEY_ID = 'kek-test-v1';
  process.env.DOC_ENCRYPTION_MASTER_KEY = prevKeys['kek-test-v1'];
  const oldEnc = encryptDocumentBuffer(plaintext, aad);
  assert.equal(oldEnc.keyId, 'kek-test-v1');

  // Rotate forward to kek-test-v2 keeping v1 in PREVIOUS_KEYS
  process.env.DOC_ENCRYPTION_KEY_ID = 'kek-test-v2';
  process.env.DOC_ENCRYPTION_MASTER_KEY = v2Key;
  const decOld = decryptDocumentBuffer(oldEnc.ciphertext, {
    ...aad,
    keyId: oldEnc.keyId,
    encryptedDek: oldEnc.encryptedDek,
    iv: oldEnc.iv,
    authTag: oldEnc.authTag,
  });
  assert.deepEqual(decOld, plaintext);

  const rewrapped = rewrapDocumentDek({ oldKeyId: 'kek-test-v1', encryptedDek: oldEnc.encryptedDek });
  assert.equal(rewrapped.newKeyId, 'kek-test-v2');
  const decRewrapped = decryptDocumentBuffer(oldEnc.ciphertext, {
    ...aad,
    keyId: rewrapped.newKeyId,
    encryptedDek: rewrapped.encryptedDek,
    iv: oldEnc.iv,
    authTag: oldEnc.authTag,
  });
  assert.deepEqual(decRewrapped, plaintext);
});

test('8 & 9. ClamAV fail-closed, EICAR block, encrypted upload + RBAC isolation + orphan cleanup', async () => {
  clearRateLimitBucketsForTests();
  const loginRes = await apiJson('POST', '/api/v1/users/login', {
    email: 'nadia.deschamps@exemple.gp',
    password: 'DemoPatrimoine2026!',
  });
  assert.equal(loginRes.status, 200);
  const nadiaToken = String(loginRes.data.token);

  const cleanPdf = makeMinimalPdf('Titre de propriete Section AB 412 Les Abymes 14/05/2021');
  const buildForm = (buf: Buffer, name: string) => {
    const fd = new FormData();
    fd.append('caseId', 'case-gp-001');
    fd.append('file', new Blob([new Uint8Array(buf)], { type: 'application/pdf' }), name);
    return fd;
  };

  // A. Fail-closed when ClamAV is not configured -> HTTP 503, nothing stored
  delete process.env.CLAMAV_HOST;
  delete process.env.CLAMAV_PORT;
  const resNoAv = await fetch(`${baseUrl}/api/v1/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${nadiaToken}` },
    body: buildForm(cleanPdf, 'Titre_Sans_AV.pdf'),
  });
  assert.equal(resNoAv.status, 503);

  // B. Infected upload blocked by real zINSTREAM response -> HTTP 422, nothing stored
  const eicarClamd = await startTestClamdServer('eicar');
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(eicarClamd.port);
  const eicarPdf = makeMinimalPdf('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
  const resInfected = await fetch(`${baseUrl}/api/v1/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${nadiaToken}` },
    body: buildForm(eicarPdf, 'Virus_Test.pdf'),
  });
  await eicarClamd.close();
  assert.equal(resInfected.status, 422);
  const infectedDoc = await getDb().queryOne('SELECT id FROM documents WHERE file_name = ?', ['Virus_Test.pdf']);
  assert.equal(infectedDoc, null);

  // C. Clean upload passes zINSTREAM, encrypts at rest, and decrypts only for authorized actors
  const cleanClamd = await startTestClamdServer('clean');
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(cleanClamd.port);
  const resClean = await fetch(`${baseUrl}/api/v1/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${nadiaToken}` },
    body: buildForm(cleanPdf, 'Titre_Chiffre_Valide.pdf'),
  });
  await cleanClamd.close();
  assert.equal(resClean.status, 201);
  const uploadJson = (await resClean.json()) as { documentId: string };
  const docRow = await getDb().queryOne<{
    storage_backend: string;
    storage_key: string;
    encryption_alg: string;
  }>('SELECT storage_backend, storage_key, encryption_alg FROM documents WHERE id = ?', [uploadJson.documentId]);
  assert.equal(docRow?.encryption_alg, 'aes-256-gcm');

  // Ciphertext on disk must NOT contain plaintext string
  const rawStoredBytes = fs.readFileSync(path.resolve(TEST_ENCRYPTED_DIR, docRow!.storage_key));
  assert.equal(rawStoredBytes.includes('Les Abymes'), false);

  // Preview decrypts cleanly for Nadia
  const previewOk = await fetch(`${baseUrl}/api/v1/documents/${uploadJson.documentId}/preview`, {
    headers: { Authorization: `Bearer ${nadiaToken}` },
  });
  assert.equal(previewOk.status, 200);
  const decryptedBytes = Buffer.from(await previewOk.arrayBuffer());
  assert.ok(decryptedBytes.toString('utf8').includes('Les Abymes'));

  // Another user (Marc) MUST get 403
  const marcLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'marc.bellony@exemple.mq',
    password: 'DemoPatrimoine2026!',
  });
  const previewForbidden = await fetch(`${baseUrl}/api/v1/documents/${uploadJson.documentId}/preview`, {
    headers: { Authorization: `Bearer ${String(marcLogin.data.token)}` },
  });
  assert.equal(previewForbidden.status, 403);

  // D. Controlled two-phase orphan cleanup: never deletes referenced files, flags & deletes orphan after grace
  const orphanPath = path.join(TEST_ENCRYPTED_DIR, 'cases', 'orphan-test.enc');
  fs.mkdirSync(path.dirname(orphanPath), { recursive: true });
  fs.writeFileSync(orphanPath, 'unreferenced-orphan-bytes');

  const phase1 = await runControlledOrphanCleanup({ graceHours: 24, actorUserId: 'admin-m432hz' });
  assert.equal(phase1.newlyFlaggedOrphans, 1);
  assert.equal(phase1.deletedAfterGrace, 0);
  assert.equal(fs.existsSync(orphanPath), true);
  assert.equal(fs.existsSync(path.resolve(TEST_ENCRYPTED_DIR, docRow!.storage_key)), true);

  // Expire grace window and run phase 2
  await getDb().execute("UPDATE orphan_file_candidates SET grace_until = '2020-01-01T00:00:00.000Z'");
  const phase2 = await runControlledOrphanCleanup({ graceHours: 24, actorUserId: 'admin-m432hz' });
  assert.equal(phase2.deletedAfterGrace, 1);
  assert.equal(fs.existsSync(orphanPath), false);
  // Referenced file MUST remain intact!
  assert.equal(fs.existsSync(path.resolve(TEST_ENCRYPTED_DIR, docRow!.storage_key)), true);
});

test('11 & 12. Security headers (Helmet prod CSP/HSTS/noSniff) & AI quotas HTTP 429', async () => {
  clearRateLimitBucketsForTests();
  const prodApp = createConfiguredExpressApp({ isProd: true });
  const prodSrv = http.createServer(prodApp);
  await new Promise<void>((resolve) => prodSrv.listen(0, '127.0.0.1', () => resolve()));
  const addr = prodSrv.address() as net.AddressInfo;

  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/health`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.ok(res.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
    assert.ok(res.headers.get('permissions-policy')?.includes('camera=()'));
    assert.equal(res.headers.get('x-powered-by'), null);
  } finally {
    await new Promise<void>((resolve) => prodSrv.close(() => resolve()));
  }

  // AI Quota check (AI_DAILY_QUOTA_ANON = 2)
  const q1 = await apiJson('POST', '/api/v1/chat/ask', { question: 'Quels documents pour une indivision ?' });
  assert.equal(q1.status, 200);
  const q2 = await apiJson('POST', '/api/v1/chat/ask', { question: 'Comment retrouver un titre de propriété ?' });
  assert.equal(q2.status, 200);
  const q3 = await apiJson('POST', '/api/v1/chat/ask', { question: 'Autre question ?' });
  assert.equal(q3.status, 429);
  assert.ok(q3.headers.get('retry-after'));
});

test('13 & 14. Incomplete transmission blocking & VENTE RÉALISÉE verifiable sale proof', async () => {
  clearRateLimitBucketsForTests();
  const facLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'jeanmarie@facilitation-patrimoine.fr',
    password: 'DemoPatrimoine2026!',
  });
  assert.equal(facLogin.status, 200);
  const facToken = String(facLogin.data.token);

  // Incomplete case case-mq-002 (has exception & missing pieces) MUST be blocked with HTTP 422
  const blockedTrans = await apiJson(
    'POST',
    '/api/v1/transmissions',
    {
      caseId: 'case-mq-002',
      recipientName: 'Étude Notariale Fort-de-France',
      recipientType: 'Notaire',
    },
    facToken
  );
  assert.equal(blockedTrans.status, 422);
  assert.ok(Array.isArray(blockedTrans.data.reasons) && blockedTrans.data.reasons.length > 0);

  const attemptRow = await getDb().queryOne<{ allowed: number }>(
    'SELECT allowed FROM transmission_attempts WHERE case_id = ? ORDER BY created_at DESC LIMIT 1',
    ['case-mq-002']
  );
  assert.equal(attemptRow?.allowed, 0);

  // Sale proof validation on existing trans-001 (case-fr-003)
  // Trivial/missing proof must be rejected (422)
  const badSale = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: '12345',
    },
    facToken
  );
  assert.equal(badSale.status, 422);

  // Regex-only without HUMAN_VALIDATED proof document MUST be rejected for VENTE RÉALISÉE (422)
  const regexOnlySale = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: 'NOT-69006-2026-8841',
    },
    facToken
  );
  assert.equal(regexOnlySale.status, 422);

  // Text-only sale declaration without proofDocumentId stays at DECLARED (never JUSTIFIED)
  const declTextOnly = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    {
      proofType: 'ATTESTATION_NOTARIALE',
      proofReference: 'NOT-69006-2026-8841',
    },
    facToken
  );
  assert.equal(declTextOnly.status, 200);
  assert.equal(declTextOnly.data.saleValidationState, 'DECLARED');

  // Sale declaration WITH HUMAN_VALIDATED document moves saleValidationState -> JUSTIFIED without marking VENTE RÉALISÉE
  const declRes = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-001/sale-declaration',
    {
      proofType: 'ATTESTATION_NOTARIALE',
      proofReference: 'NOT-69006-2026-8841',
      proofDocumentId: 'doc-302',
    },
    facToken
  );
  assert.equal(declRes.status, 200);
  assert.equal(declRes.data.saleValidationState, 'JUSTIFIED');

  // Facilitator validates VENTE RÉALISÉE with structured proof + HUMAN_VALIDATED document
  const goodSale = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    {
      status: 'VENTE RÉALISÉE',
      saleProofType: 'ATTESTATION_NOTARIALE',
      saleProofReference: 'NOT-69006-2026-8841',
      saleProofDocumentId: 'doc-302',
    },
    facToken
  );
  assert.equal(goodSale.status, 200);

  const historyRows = await getDb().queryAll<{ stage: string }>(
    'SELECT stage FROM sale_proof_history WHERE transmission_id = ? ORDER BY created_at ASC',
    ['trans-001']
  );
  assert.deepEqual(
    historyRows.map((r) => r.stage),
    ['REJECTED', 'REJECTED', 'DECLARED', 'JUSTIFIED', 'VALIDATED']
  );
});

test('15. RGPD rectification, export, draft erasure & legal hold retention on transmitted dossier', async () => {
  clearRateLimitBucketsForTests();

  // A. Draft-only user -> full erasure + anonymization + session revocation
  const regDraft = await apiJson('POST', '/api/v1/users/register', {
    email: 'rgpd.draft@exemple.gp',
    password: 'Kreyol!2026#Patrimoine',
    fullName: 'Lucie Draft',
    territory: 'Guadeloupe',
    consentAccepted: true,
  });
  assert.equal(regDraft.status, 201);
  const draftToken = String(regDraft.data.token);

  const rectifyRes = await apiJson(
    'PATCH',
    '/api/v1/users/me',
    { fullName: 'Lucie Rectifiée', territory: 'Martinique', phone: '+596 696 00 11 22' },
    draftToken
  );
  assert.equal(rectifyRes.status, 200);

  const exportRes = await apiJson('GET', '/api/v1/users/me/rgpd-export', undefined, draftToken);
  assert.equal(exportRes.status, 200);
  assert.ok(exportRes.data.user);

  const delDraft = await apiJson('DELETE', '/api/v1/users/me', undefined, draftToken);
  assert.equal(delDraft.status, 200);
  assert.equal(delDraft.data.status, 'COMPLETED');

  // Token immediately invalidated after RGPD erasure
  const postDel = await apiJson('GET', '/api/v1/cases', undefined, draftToken);
  assert.equal(postDel.status, 401);

  // B. User with transmitted dossier (Sophie, case-fr-003 / trans-001) -> PARTIAL_LEGAL_HOLD
  const sophieLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'sophie.laurent@exemple.fr',
    password: 'DemoPatrimoine2026!',
  });
  assert.equal(sophieLogin.status, 200);
  const sophieToken = String(sophieLogin.data.token);

  const delLegalHold = await apiJson('POST', '/api/v1/users/me/rgpd-delete', undefined, sophieToken);
  assert.equal(delLegalHold.status, 200);
  assert.equal(delLegalHold.data.status, 'PARTIAL_LEGAL_HOLD');
  assert.ok(delLegalHold.data.retentionUntil);

  // Probative case & transmission preserved, user PII anonymized, session revoked
  const sophieAfter = await apiJson('GET', '/api/v1/cases', undefined, sophieToken);
  assert.equal(sophieAfter.status, 401);
  const transStillExists = await getDb().queryOne('SELECT id FROM transmissions WHERE id = ?', ['trans-001']);
  assert.ok(transStillExists);
  const sophieRow = await getDb().queryOne<{ full_name: string; retention_until: string | null }>(
    'SELECT full_name, retention_until FROM users WHERE id = ?',
    ['user-sophie']
  );
  assert.ok(sophieRow?.full_name.includes('anonymisé'));
  assert.ok(sophieRow?.retention_until);
});

test('16. Staging & production fail-fast configuration checks refuse unsafe startup', () => {
  const backup = {
    NODE_ENV: process.env.NODE_ENV,
    APP_ENV: process.env.APP_ENV,
    SESSION_SECRET: process.env.SESSION_SECRET,
    ENABLE_DEMO_AUTH: process.env.ENABLE_DEMO_AUTH,
    DATABASE_URL: process.env.DATABASE_URL,
    STORAGE_BACKEND: process.env.STORAGE_BACKEND,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    DOC_ENCRYPTION_MASTER_KEY: process.env.DOC_ENCRYPTION_MASTER_KEY,
  };

  try {
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'staging';
    assert.equal(isStrictSecurityEnv(), true);

    // Even if ENABLE_DEMO_AUTH=true is accidentally set, staging/prod forces it false
    process.env.ENABLE_DEMO_AUTH = 'true';
    assert.equal(isDemoAuthEnabled(), false);

    // Missing/weak SESSION_SECRET must fail-fast
    delete process.env.SESSION_SECRET;
    assert.throws(() => resolveSessionSecret(), /obligatoire en production\/staging/i);
    process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');

    // Missing PostgreSQL DATABASE_URL must fail-fast (SQLite forbidden)
    delete process.env.DATABASE_URL;
    assert.throws(() => getDatabaseTargetConfig(), /DATABASE_URL \(PostgreSQL\) est obligatoire/i);
    process.env.DATABASE_URL = 'postgresql://staging_user:secret@127.0.0.1:5432/patrimoine_staging';

    // Missing S3 config or local storage requested in staging/prod must fail-fast
    process.env.STORAGE_BACKEND = 'local-encrypted';
    assert.throws(() => getStorageConfig(), /STORAGE_BACKEND="s3" est obligatoire/i);
    process.env.STORAGE_BACKEND = 's3';
    delete process.env.S3_BUCKET;
    assert.throws(() => getStorageConfig(), /S3_BUCKET.*obligatoires/i);

    // Missing DOC_ENCRYPTION_MASTER_KEY must fail-fast in staging/prod
    delete process.env.DOC_ENCRYPTION_MASTER_KEY;
    assert.throws(() => getMasterKeyRing(), /DOC_ENCRYPTION_MASTER_KEY est obligatoire/i);
  } finally {
    for (const [k, v] of Object.entries(backup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('17. Sensitive business logic RBAC, quarantined doc blocking, and sale_proof_history / audit_logs immutability', async () => {
  clearRateLimitBucketsForTests();

  const nadiaLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'nadia.deschamps@exemple.gp',
    password: 'DemoPatrimoine2026!',
  });
  assert.equal(nadiaLogin.status, 200);
  const nadiaToken = String(nadiaLogin.data.token);

  const facLogin = await apiJson('POST', '/api/v1/users/login', {
    email: 'jeanmarie@facilitation-patrimoine.fr',
    password: 'DemoPatrimoine2026!',
  });
  assert.equal(facLogin.status, 200);
  const facToken = String(facLogin.data.token);

  // Regular user cannot create transmission, validate status, validate document, or run orphan cleanup
  const userTrans = await apiJson(
    'POST',
    '/api/v1/transmissions',
    { caseId: 'case-gp-001', recipientName: 'Notaire', recipientType: 'Notaire' },
    nadiaToken
  );
  assert.equal(userTrans.status, 403);

  const userPatchSale = await apiJson(
    'PATCH',
    '/api/v1/transmissions/trans-001/status',
    { status: 'VENTE RÉALISÉE', saleProofType: 'ATTESTATION_NOTARIALE', saleProofReference: 'NOT-971-2026-8888' },
    nadiaToken
  );
  assert.equal(userPatchSale.status, 403);

  const userValidateDoc = await apiJson(
    'POST',
    '/api/v1/facilitation/validate-document',
    { documentId: 'doc-105', decision: 'HUMAN_VALIDATED' },
    nadiaToken
  );
  assert.equal(userValidateDoc.status, 403);

  const userOrphanCleanup = await apiJson('POST', '/api/v1/admin/storage/cleanup-orphans', { dryRun: true }, nadiaToken);
  assert.equal(userOrphanCleanup.status, 403);

  // Create a dedicated transmission and verify sale-declaration alone NEVER changes status to VENTE RÉALISÉE
  const nowIso = new Date().toISOString();
  await getDb().execute(
    `INSERT INTO transmissions (id, case_id, recipient_name, recipient_type, status, sale_validation_state, package_summary, package_json, created_at, updated_at)
     VALUES ('trans-rbac-1', 'case-gp-001', 'Étude Abymes', 'Notaire', 'EN TRAITEMENT', 'NONE', 'Test', '{}', ?, ?)`,
    [nowIso, nowIso]
  );
  const decl = await apiJson(
    'POST',
    '/api/v1/transmissions/trans-rbac-1/sale-declaration',
    { proofType: 'ATTESTATION_NOTARIALE', proofReference: 'NOT-971-2026-9911', proofDocumentId: 'doc-101' },
    nadiaToken
  );
  assert.equal(decl.status, 200);
  assert.equal(decl.data.saleValidationState, 'JUSTIFIED');
  const transAfterDecl = await getDb().queryOne<{ status: string; sale_validation_state: string }>(
    'SELECT status, sale_validation_state FROM transmissions WHERE id = ?',
    ['trans-rbac-1']
  );
  assert.equal(transAfterDecl?.status, 'EN TRAITEMENT');
  assert.equal(transAfterDecl?.sale_validation_state, 'JUSTIFIED');

  // Quarantined / unscanned document MUST be blocked from preview (403) AND human validation (422)
  await getDb().execute(
    `INSERT INTO documents (id, case_id, file_name, storage_path, storage_backend, mime_type, size_bytes, version, antivirus_status, validation_state, uploaded_at)
     VALUES ('doc-quar-1', 'case-gp-001', 'Quarantained.pdf', 'seed/quar.pdf', 'seed', 'application/pdf', 1000, 1, 'QUARANTINED', 'AI_PROPOSED', ?)`,
    [new Date().toISOString()]
  );
  const quarPreview = await apiJson('GET', '/api/v1/documents/doc-quar-1/preview', undefined, nadiaToken);
  assert.equal(quarPreview.status, 403);
  const quarVal = await apiJson(
    'POST',
    '/api/v1/facilitation/validate-document',
    { documentId: 'doc-quar-1', decision: 'HUMAN_VALIDATED' },
    facToken
  );
  assert.equal(quarVal.status, 422);

  // Confirm sale_proof_history & audit_logs have no mutation/deletion endpoints
  const delHistory = await apiJson('DELETE', '/api/v1/sale-proof-history/sph-1', undefined, facToken);
  assert.equal(delHistory.status, 404);
  const delAudit = await apiJson('DELETE', '/api/v1/audit-logs/aud-1', undefined, facToken);
  assert.equal(delAudit.status, 404);
});

test('18. Configurable RGPD legal hold duration and documented legal basis', async () => {
  clearRateLimitBucketsForTests();
  const prevYears = process.env.RGPD_LEGAL_HOLD_YEARS;
  const prevBasis = process.env.RGPD_LEGAL_HOLD_BASIS;

  try {
    process.env.RGPD_LEGAL_HOLD_YEARS = '7';
    process.env.RGPD_LEGAL_HOLD_BASIS = 'Prescription probatoire civile & notariale configurée (7 ans)';

    const cfg = getRgpdRetentionConfig();
    assert.equal(cfg.legalHoldYears, 7);
    assert.ok(cfg.legalHoldBasis.includes('7 ans'));

    // Register a new user, give them a transmitted case, and verify PARTIAL_LEGAL_HOLD computes ~7 years (not hardcoded 10)
    const reg = await apiJson('POST', '/api/v1/users/register', {
      email: 'rgpd.config@exemple.mq',
      password: 'Kreyol!2026#Patrimoine',
      fullName: 'Marc Config',
      territory: 'Martinique',
      consentAccepted: true,
    });
    assert.equal(reg.status, 201);
    const token = String(reg.data.token);
    const userId = String(reg.data.id);

    const nowTs = new Date().toISOString();
    await getDb().execute(
      `INSERT INTO cases (id, reference, owner_user_id, title, case_type, territory, commune, workflow_stage, created_at, updated_at)
       VALUES ('case-rgpd-7y', 'IND-2026-MQ-777', ?, 'Test RGPD Configurable', 'indivision', 'Martinique', 'Fort-de-France', 'TRANSMIS', ?, ?)`,
      [userId, nowTs, nowTs]
    );
    await getDb().execute(
      `INSERT INTO transmissions (id, case_id, recipient_name, recipient_type, status, package_summary, package_json, created_at, updated_at)
       VALUES ('trans-rgpd-7y', 'case-rgpd-7y', 'Office Fort-de-France', 'Notaire', 'TRANSMIS', 'Synthèse', '{}', ?, ?)`,
      [nowTs, nowTs]
    );

    const exp = await apiJson('GET', '/api/v1/users/me/rgpd-export', undefined, token);
    assert.equal(exp.status, 200);
    assert.equal(exp.data.legalHoldYears, 7);

    const beforeMs = Date.now();
    const del = await apiJson('DELETE', '/api/v1/users/me', undefined, token);
    assert.equal(del.status, 200);
    assert.equal(del.data.status, 'PARTIAL_LEGAL_HOLD');
    assert.equal(del.data.legalHoldYears, 7);
    assert.ok(String(del.data.legalHoldBasis).includes('7 ans'));

    const retentionMs = new Date(String(del.data.retentionUntil)).getTime() - beforeMs;
    const approxYears = retentionMs / (365 * 24 * 3600 * 1000);
    assert.ok(approxYears > 6.9 && approxYears < 7.1, `Durée attendue ~7 ans, reçu ${approxYears}`);
  } finally {
    if (prevYears === undefined) delete process.env.RGPD_LEGAL_HOLD_YEARS;
    else process.env.RGPD_LEGAL_HOLD_YEARS = prevYears;
    if (prevBasis === undefined) delete process.env.RGPD_LEGAL_HOLD_BASIS;
    else process.env.RGPD_LEGAL_HOLD_BASIS = prevBasis;
  }
});

test('19. Supabase Supavisor pool tuning, TLS strictness, CA preservation & test DB isolation guards', () => {
  const sessionUrl =
    'postgresql://postgres.lrpstagingref:StrongTestPass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres?sslmode=require';
  const dummyCa = '-----BEGIN CERTIFICATE-----\\nTESTCA\\n-----END CERTIFICATE-----';

  const strictStaging = buildPgPoolConfig(sessionUrl, {
    strictSecurity: true,
    env: {
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      DATABASE_SSL: 'true',
      DATABASE_SSL_REJECT_UNAUTHORIZED: 'true',
      DATABASE_SSL_CA: dummyCa,
    },
  });

  assert.equal(strictStaging.poolerMode, 'session');
  assert.equal(strictStaging.tlsEnabled, true);
  assert.equal(strictStaging.rejectUnauthorized, true);
  assert.equal(strictStaging.hasCustomCa, true);
  assert.equal(strictStaging.poolConfig.max, 5);
  assert.equal(strictStaging.poolConfig.idleTimeoutMillis, 25000);
  assert.equal(strictStaging.poolConfig.connectionTimeoutMillis, 10000);
  assert.equal(strictStaging.poolConfig.keepAlive, true);
  assert.equal(strictStaging.poolConfig.allowExitOnIdle, true);
  // Ensure ?sslmode=require was stripped so pg-connection-string cannot clobber PoolConfig.ssl.ca
  assert.equal(strictStaging.poolConfig.connectionString?.includes('sslmode='), false);
  assert.equal((strictStaging.poolConfig.ssl as { rejectUnauthorized?: boolean; ca?: string }).rejectUnauthorized, true);
  assert.ok((strictStaging.poolConfig.ssl as { ca?: string }).ca?.includes('\nTESTCA\n'));

  const txUrl =
    'postgresql://postgres.lrpstagingref:StrongTestPass123@aws-0-eu-west-3.pooler.supabase.com:6543/postgres?pgbouncer=true';
  const txBuilt = buildPgPoolConfig(txUrl, {
    strictSecurity: true,
    env: { NODE_ENV: 'production', DATABASE_SSL: 'true' },
  });
  assert.equal(txBuilt.poolerMode, 'transaction');

  // Strict mode must reject rejectUnauthorized=false and sslmode=disable on remote Supabase host
  assert.throws(
    () =>
      buildPgPoolConfig(sessionUrl, {
        strictSecurity: true,
        env: { NODE_ENV: 'production', DATABASE_SSL: 'true', DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' },
      }),
    /DATABASE_SSL_REJECT_UNAUTHORIZED=false.*interdit/i
  );
  assert.throws(
    () =>
      buildPgPoolConfig(
        'postgresql://postgres.lrpstagingref:StrongTestPass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres?sslmode=disable',
        { strictSecurity: true, env: { NODE_ENV: 'production' } }
      ),
    /TLS est obligatoire/i
  );

  // Test DB guard must block staging and production targets
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: 'postgresql://postgres.lrpstaging:Pass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
      }),
    /staging/i
  );
  assert.doesNotThrow(() =>
    assertSafeTestDatabaseTarget({
      nodeEnv: 'test',
      expectedTestSupabaseRef: '',
      testDatabaseUrl: 'postgresql://postgres.lrptest999:Pass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
      prodDatabaseUrl: 'postgresql://postgres.lrpprod999:Pass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
      stagingDatabaseUrl: 'postgresql://postgres.lrpstaging999:Pass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
    })
  );
});

test('20. Migration advisory lock uses single dedicated session, blocks :6543 transaction pooler, verifyDatabaseSchemaReady & TABLE_COPY_ORDER includes tasks', async () => {
  assert.ok(TABLE_COPY_ORDER.includes('tasks'), 'TABLE_COPY_ORDER must include tasks table');
  assert.ok(TABLE_COPY_ORDER.includes('case_assignments'), 'TABLE_COPY_ORDER must include case_assignments table');
  assert.ok(TABLE_COPY_ORDER.includes('storage_operations'), 'TABLE_COPY_ORDER must include storage_operations table');
  assert.equal(TABLE_COPY_ORDER.length, 44, 'TABLE_COPY_ORDER must cover all 44 application tables');

  // Transaction pooler (:6543) must be refused for DDL migrations + session advisory locks
  const fakeTxPoolerClient: DbClient = {
    dialect: 'postgres',
    poolerMode: 'transaction',
    async queryAll() {
      return [];
    },
    async queryOne() {
      return null;
    },
    async execute() {
      return { rowCount: 0 };
    },
    async execRaw() {},
    async transaction(fn) {
      return fn(fakeTxPoolerClient);
    },
  };
  await assert.rejects(() => runMigrationsUp(fakeTxPoolerClient), /Transaction Pooler/i);
  await assert.rejects(() => rollbackLastMigration(fakeTxPoolerClient), /Transaction Pooler/i);

  // Dedicated session advisory lock must acquire and release on the SAME dedicated session client even when a migration fails
  const calls: string[] = [];
  let sessionObjId = 0;
  const fakeSessionClient: DbClient = {
    dialect: 'postgres',
    poolerMode: 'session',
    async queryAll() {
      calls.push(`s${sessionObjId}:queryAll`);
      throw new Error('simulated query failure');
    },
    async queryOne() {
      return null;
    },
    async execute(sql) {
      calls.push(`s${sessionObjId}:${sql}`);
      return { rowCount: 1 };
    },
    async execRaw() {},
    async transaction(fn) {
      return fn(fakeSessionClient);
    },
  };
  const fakePoolClient: DbClient = {
    ...fakeSessionClient,
    async withDedicatedSession(fn) {
      sessionObjId += 1;
      return fn(fakeSessionClient);
    },
  };

  await assert.rejects(() => runMigrationsUp(fakePoolClient), /simulated query failure/);
  assert.deepEqual(calls, [
    's1:SELECT pg_advisory_lock(?)',
    's1:queryAll',
    's1:SELECT pg_advisory_unlock(?)',
  ]);

  // verifyDatabaseSchemaReady passes on migrated SQLite DB and fails on empty DB
  const emptyPath = path.join(TEST_ROOT, 'empty-schema-check.db');
  const readyDb = createDbAdapter({ dialect: 'sqlite', sqlitePath: emptyPath });
  try {
    await assert.rejects(() => verifyDatabaseSchemaReady(readyDb), /Schéma base de données non initialisé/i);
    await runMigrationsUp(readyDb);
    const check = await verifyDatabaseSchemaReady(readyDb);
    assert.equal(check.ready, true);
    assert.equal(check.appliedCount, 16);
  } finally {
    await readyDb.close();
  }
});

test('21. Dev sentinel sanitization, ClamAV timeout fail-closed & Netlify Functions Express adapter routing', async () => {
  // 1. Sentinel strings ignored ONLY in non-strict development; never in production or test
  assert.equal(sanitizeOptionalEnvInDev('fasle', { strict: false, env: 'development' }), undefined);
  assert.equal(sanitizeOptionalEnvInDev('false', { strict: false, env: 'development' }), undefined);
  assert.equal(sanitizeOptionalEnvInDev('fasle', { strict: true, env: 'production' }), 'fasle');
  assert.equal(sanitizeOptionalEnvInDev('fasle', { strict: false, env: 'test' }), 'fasle');

  // 2. ClamAV TLS config parsing & silent socket timeout (fail-closed)
  const prevHost = process.env.CLAMAV_HOST;
  const prevTls = process.env.CLAMAV_TLS;
  process.env.CLAMAV_HOST = 'clamav.exemple.fr';
  process.env.CLAMAV_TLS = 'true';
  try {
    const clamCfg = getClamavConfig();
    assert.equal(clamCfg.configured, true);
    assert.equal(clamCfg.tls, true);
    assert.equal(clamCfg.tlsRejectUnauthorized, true);
  } finally {
    if (prevHost === undefined) delete process.env.CLAMAV_HOST;
    else process.env.CLAMAV_HOST = prevHost;
    if (prevTls === undefined) delete process.env.CLAMAV_TLS;
    else process.env.CLAMAV_TLS = prevTls;
  }

  const silentSockets = new Set<net.Socket>();
  const silentClamd = net.createServer((sock) => {
    silentSockets.add(sock);
    sock.on('close', () => silentSockets.delete(sock));
  });
  await new Promise<void>((resolve) => silentClamd.listen(0, '127.0.0.1', () => resolve()));
  const silentPort = (silentClamd.address() as net.AddressInfo).port;
  try {
    await assert.rejects(
      scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), {
        configured: true,
        host: '127.0.0.1',
        port: silentPort,
        timeoutMs: 120,
      }),
      /interrompue|fail-closed/i
    );
  } finally {
    for (const sock of silentSockets) sock.destroy();
    await new Promise<void>((resolve) => silentClamd.close(() => resolve()));
  }

  // 3. Netlify Functions Express handler path normalization & /api/v1/health execution
  const makeEvent = (rawPath: string): HandlerEvent => ({
    rawUrl: `https://staging.patrimoine.example.fr${rawPath}`,
    rawQuery: '',
    path: rawPath,
    httpMethod: 'GET',
    headers: { host: 'staging.patrimoine.example.fr' },
    multiValueHeaders: {},
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    body: null,
    isBase64Encoded: false,
  });
  const ctx = {} as HandlerContext;

  for (const testPath of ['/api/v1/health', '/.netlify/functions/api/v1/health', '/.netlify/functions/api/api/v1/health']) {
    const resp = await netlifyApiHandler(makeEvent(testPath), ctx);
    assert.ok(resp);
    assert.equal(resp.statusCode, 200, `Path ${testPath} should return 200`);
    const parsed = JSON.parse(resp.body || '{}') as { ok?: boolean; db?: boolean };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.db, true);
  }
});

test('22. SQLite adapter normalizes rows to Object.prototype for PostgreSQL parity and assert.deepStrictEqual', async () => {
  const parityDbPath = path.join(TEST_ROOT, 'sqlite-row-parity.db');
  const parityDb = createDbAdapter({ dialect: 'sqlite', sqlitePath: parityDbPath });
  try {
    await parityDb.execRaw(`
      CREATE TABLE row_parity_check (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        note TEXT
      );
    `);
    await parityDb.execute(
      'INSERT INTO row_parity_check (id, email, password_hash, attempts, note) VALUES (?, ?, ?, ?, ?)',
      ['u-1', 'alpha@exemple.gp', '$argon2id$hash1', 0, null]
    );
    await parityDb.execute(
      'INSERT INTO row_parity_check (id, email, password_hash, attempts, note) VALUES (?, ?, ?, ?, ?)',
      ['u-2', 'beta@exemple.mq', '$argon2id$hash2', 2, 'ok']
    );

    const rows = await parityDb.queryAll<{
      id: string;
      email: string;
      password_hash: string;
      attempts: number;
      note: string | null;
    }>('SELECT id, email, password_hash, attempts, note FROM row_parity_check ORDER BY id ASC');

    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(Object.getPrototypeOf(row), Object.prototype);
      assert.equal(typeof row.hasOwnProperty, 'function');
      assert.deepEqual(Object.keys(row), ['id', 'email', 'password_hash', 'attempts', 'note']);
    }

    assert.deepStrictEqual(rows, [
      { id: 'u-1', email: 'alpha@exemple.gp', password_hash: '$argon2id$hash1', attempts: 0, note: null },
      { id: 'u-2', email: 'beta@exemple.mq', password_hash: '$argon2id$hash2', attempts: 2, note: 'ok' },
    ]);

    const one = await parityDb.queryOne<{
      id: string;
      email: string;
      password_hash: string;
      attempts: number;
      note: string | null;
    }>('SELECT id, email, password_hash, attempts, note FROM row_parity_check WHERE id = ?', ['u-2']);

    assert.ok(one);
    assert.equal(Object.getPrototypeOf(one), Object.prototype);
    assert.deepEqual(Object.keys(one), ['id', 'email', 'password_hash', 'attempts', 'note']);
    assert.deepStrictEqual(one, {
      id: 'u-2',
      email: 'beta@exemple.mq',
      password_hash: '$argon2id$hash2',
      attempts: 2,
      note: 'ok',
    });

    const missing = await parityDb.queryOne('SELECT id FROM row_parity_check WHERE id = ?', ['does-not-exist']);
    assert.equal(missing, null);
  } finally {
    await parityDb.close();
  }
});

test('23. Destructive test isolation guards block staging/prod envs, same Supabase refs across ports, and require explicit TEST_DATABASE_URL', () => {
  // 1. Immediate block on APP_ENV=staging|production, STAGING_STRICT=true, or NODE_ENV=production even without TEST_DATABASE_URL
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(loadTestDatabaseGuardContext({}, { appEnv: 'staging', nodeEnv: 'test' })),
    /ISOLATION TESTS VIOLÉE/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(loadTestDatabaseGuardContext({}, { appEnv: 'production', nodeEnv: 'test' })),
    /ISOLATION TESTS VIOLÉE/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(loadTestDatabaseGuardContext({}, { stagingStrict: true, nodeEnv: 'test' })),
    /ISOLATION TESTS VIOLÉE/
  );
  assert.throws(
    () => assertDestructiveTestEnvironmentSafe(loadTestDatabaseGuardContext({}, { nodeEnv: 'production' })),
    /ISOLATION TESTS VIOLÉE/
  );

  // 2. Supabase random project ref extraction & cross-port/cross-host collision detection (without keywords staging/prod)
  const pooler5432 = 'postgresql://postgres.xqzabc12345:PassA@aws-0-eu-west-3.pooler.supabase.com:5432/postgres';
  const pooler6543 =
    'postgresql://postgres.xqzabc12345:PassB@aws-0-eu-west-3.pooler.supabase.com:6543/postgres?pgbouncer=true';
  const directCo = 'postgresql://postgres:PassC@db.xqzabc12345.supabase.co:5432/postgres?sslmode=require';

  assert.equal(extractPostgresTargetIdentity(pooler5432).supabaseProjectRef, 'xqzabc12345');
  assert.equal(extractPostgresTargetIdentity(pooler6543).supabaseProjectRef, 'xqzabc12345');
  assert.equal(extractPostgresTargetIdentity(directCo).supabaseProjectRef, 'xqzabc12345');

  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: pooler6543,
        stagingMigrationDatabaseUrl: pooler5432,
      }),
    /STAGING_MIGRATION_DATABASE_URL/
  );
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: pooler6543,
        productionMigrationDatabaseUrl: pooler5432,
      }),
    /PRODUCTION_MIGRATION_DATABASE_URL/
  );
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: directCo,
        migrationDatabaseUrl: pooler5432,
      }),
    /MIGRATION_DATABASE_URL/
  );

  // 3. PROTECTED_SUPABASE_REFS & EXPECTED_TEST_SUPABASE_REF enforce strict ref isolation on opaque Supabase IDs
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: pooler5432,
        protectedSupabaseRefs: 'xqzabc12345, zzzzz99999',
      }),
    /PROTECTED_SUPABASE_REFS/
  );
  assert.throws(
    () =>
      assertSafeTestDatabaseTarget({
        nodeEnv: 'test',
        testDatabaseUrl: pooler5432,
        expectedTestSupabaseRef: 'reallrptestref1',
      }),
    /EXPECTED_TEST_SUPABASE_REF/
  );
  assert.doesNotThrow(() =>
    assertSafeTestDatabaseTarget({
      nodeEnv: 'test',
      testDatabaseUrl: 'postgresql://postgres.reallrptestref1:Pass123@aws-0-eu-west-3.pooler.supabase.com:5432/postgres',
      protectedSupabaseRefs: 'xqzabc12345, yyyyy88888',
      expectedTestSupabaseRef: 'reallrptestref1',
    })
  );

  // 4. getDatabaseTargetConfig in NODE_ENV=test never falls back to DATABASE_URL or MIGRATION_DATABASE_URL
  const prevTestUrl = process.env.TEST_DATABASE_URL;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevMigUrl = process.env.MIGRATION_DATABASE_URL;
  const prevTestSqlite = process.env.TEST_SQLITE_PATH;
  try {
    delete process.env.TEST_DATABASE_URL;
    process.env.DATABASE_URL = pooler5432;
    process.env.MIGRATION_DATABASE_URL = pooler5432;
    process.env.TEST_SQLITE_PATH = path.join(TEST_ROOT, 'isolated-fallback-check.db');
    const cfg = getDatabaseTargetConfig();
    assert.equal(cfg.dialect, 'sqlite');
    assert.equal(cfg.connectionString, undefined);
  } finally {
    if (prevTestUrl === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = prevTestUrl;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevMigUrl === undefined) delete process.env.MIGRATION_DATABASE_URL;
    else process.env.MIGRATION_DATABASE_URL = prevMigUrl;
    if (prevTestSqlite === undefined) delete process.env.TEST_SQLITE_PATH;
    else process.env.TEST_SQLITE_PATH = prevTestSqlite;
  }
});

test('24. ClamAV TLS/mTLS contract: 4 config states, SNI, CA/CA_PATH, mTLS, strict staging refusals & zero CLAMAV_TLS_KEY leakage', async () => {
  const pkiDir = path.join(TEST_ROOT, 'clamav-tls-pki');
  fs.mkdirSync(pkiDir, { recursive: true });

  const caKey = path.join(pkiDir, 'ca.key');
  const caCert = path.join(pkiDir, 'ca.crt');
  const srvKey = path.join(pkiDir, 'server.key');
  const srvCsr = path.join(pkiDir, 'server.csr');
  const srvExt = path.join(pkiDir, 'server.ext');
  const srvCert = path.join(pkiDir, 'server.crt');
  const cliKey = path.join(pkiDir, 'client.key');
  const cliCsr = path.join(pkiDir, 'client.csr');
  const cliExt = path.join(pkiDir, 'client.ext');
  const cliCert = path.join(pkiDir, 'client.crt');

  // Generate ephemeral test PKI locally via OpenSSL (zero external ClamAV access)
  const runOpenSsl = (args: string[]) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  runOpenSsl([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', caKey, '-out', caCert, '-days', '2',
    '-subj', '/CN=LRP-ClamAV-Test-CA',
  ]);
  fs.writeFileSync(srvExt, 'subjectAltName=DNS:clamav-sni.internal.test\nextendedKeyUsage=serverAuth\n');
  runOpenSsl([
    'req', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', srvKey, '-out', srvCsr,
    '-subj', '/CN=clamav-sni.internal.test',
  ]);
  runOpenSsl([
    'x509', '-req', '-in', srvCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial',
    '-out', srvCert, '-days', '2', '-extfile', srvExt,
  ]);

  fs.writeFileSync(cliExt, 'extendedKeyUsage=clientAuth\n');
  runOpenSsl([
    'req', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', cliKey, '-out', cliCsr,
    '-subj', '/CN=lrp-app-client',
  ]);
  runOpenSsl([
    'x509', '-req', '-in', cliCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial',
    '-out', cliCert, '-days', '2', '-extfile', cliExt,
  ]);

  const caPem = fs.readFileSync(caCert, 'utf8');
  const srvKeyPem = fs.readFileSync(srvKey, 'utf8');
  const srvCertPem = fs.readFileSync(srvCert, 'utf8');
  const cliKeyPem = fs.readFileSync(cliKey, 'utf8');
  const cliCertPem = fs.readFileSync(cliCert, 'utf8');

  const startTlsMockClamd = async (opts: { requestCert: boolean; rejectUnauthorized: boolean }) => {
    const server = tls.createServer(
      {
        key: srvKeyPem,
        cert: srvCertPem,
        ca: caPem,
        requestCert: opts.requestCert,
        rejectUnauthorized: opts.rejectUnauthorized,
        minVersion: 'TLSv1.2',
      },
      (sock) => {
        let buf = Buffer.alloc(0);
        let inStream = false;
        let payload = Buffer.alloc(0);
        sock.on('data', (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          if (!inStream && buf.includes('zPING\0')) {
            sock.end('PONG\0');
            return;
          }
          if (!inStream && buf.includes('zINSTREAM\0')) {
            inStream = true;
            const idx = buf.indexOf('zINSTREAM\0');
            buf = buf.subarray(idx + 'zINSTREAM\0'.length);
          }
          while (inStream && buf.length >= 4) {
            const len = buf.readUInt32BE(0);
            if (len === 0) {
              const text = payload.toString('utf8');
              if (text.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
                sock.end('stream: Win.Test.EICAR_HDB-1 FOUND\0');
              } else {
                sock.end('stream: OK\0');
              }
              return;
            }
            if (buf.length < 4 + len) break;
            payload = Buffer.concat([payload, buf.subarray(4, 4 + len)]);
            buf = buf.subarray(4 + len);
          }
        });
      }
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    return {
      port,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  // A. Verify 4 configuration states explicitly
  const stateUnconfigured = getClamavConfig({ env: {}, strictSecurity: false });
  assert.equal(stateUnconfigured.configured, false);
  assert.equal(stateUnconfigured.tlsState, 'unconfigured');

  // 7. TLS disabled ONLY allowed in non-strict local/test environment
  const stateDisabledLocal = getClamavConfig({
    env: { NODE_ENV: 'test', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: '3310', CLAMAV_TLS: 'false' },
    strictSecurity: false,
  });
  assert.equal(stateDisabledLocal.configured, true);
  assert.equal(stateDisabledLocal.tls, false);
  assert.equal(stateDisabledLocal.tlsState, 'disabled');

  // Staging/prod rejects TLS disabled for CLAMAV_HOST (never silently allows plaintext TCP)
  assert.throws(
    () =>
      getClamavConfig({
        env: { NODE_ENV: 'production', APP_ENV: 'staging', CLAMAV_HOST: 'clamav-staging.example.fr', CLAMAV_TLS: 'false' },
        strictSecurity: true,
      }),
    /CLAMAV_TLS=true est obligatoire/i
  );

  // 5. Refusal of rejectUnauthorized=false in staging/production (never silently overridden)
  assert.throws(
    () =>
      getClamavConfig({
        env: {
          NODE_ENV: 'production',
          APP_ENV: 'staging',
          CLAMAV_HOST: 'clamav-staging.example.fr',
          CLAMAV_TLS: 'true',
          CLAMAV_TLS_REJECT_UNAUTHORIZED: 'false',
        },
        strictSecurity: true,
      }),
    /CLAMAV_TLS_REJECT_UNAUTHORIZED=false.*interdit/i
  );

  // Misconfigured state in non-strict mode (options without CLAMAV_TLS=true, half mTLS, missing CA path)
  const stateTlsOptsWithoutTls = getClamavConfig({
    env: { NODE_ENV: 'test', CLAMAV_HOST: '127.0.0.1', CLAMAV_TLS: 'false', CLAMAV_TLS_CA: caPem },
    strictSecurity: false,
  });
  assert.equal(stateTlsOptsWithoutTls.tlsState, 'misconfigured');
  await assert.rejects(() => scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), stateTlsOptsWithoutTls), AntivirusUnavailableError);

  const stateHalfMtls = getClamavConfig({
    env: { NODE_ENV: 'test', CLAMAV_HOST: '127.0.0.1', CLAMAV_TLS: 'true', CLAMAV_TLS_CERT: cliCertPem },
    strictSecurity: false,
  });
  assert.equal(stateHalfMtls.tlsState, 'misconfigured');
  await assert.rejects(() => scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), stateHalfMtls), AntivirusUnavailableError);

  const stateMissingCaPath = getClamavConfig({
    env: { NODE_ENV: 'test', CLAMAV_HOST: '127.0.0.1', CLAMAV_TLS: 'true', CLAMAV_TLS_CA_PATH: path.join(pkiDir, 'missing-ca.pem') },
    strictSecurity: false,
  });
  assert.equal(stateMissingCaPath.tlsState, 'misconfigured');

  // Strict mode rejects programmatic override with tlsRejectUnauthorized=false
  const prevAppEnv = process.env.APP_ENV;
  process.env.APP_ENV = 'staging';
  try {
    await assert.rejects(
      () =>
        scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), {
          configured: true,
          tlsState: 'enabled',
          host: '127.0.0.1',
          port: 3311,
          timeoutMs: 1000,
          tls: true,
          tlsRejectUnauthorized: false,
        }),
      /CLAMAV_TLS_REJECT_UNAUTHORIZED=false.*interdit/i
    );
  } finally {
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
  }

  // B. Real TLS handshake tests against local TLS mock clamd (no external infra)
  const tlsSrv = await startTlsMockClamd({ requestCert: false, rejectUnauthorized: false });
  try {
    // 1 + 3. TLS enabled + rejectUnauthorized=true + CLAMAV_TLS_SERVERNAME + inline CA
    const validTlsCfg = getClamavConfig({
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: String(tlsSrv.port),
        CLAMAV_TLS: 'true',
        CLAMAV_TLS_REJECT_UNAUTHORIZED: 'true',
        CLAMAV_TLS_SERVERNAME: 'clamav-sni.internal.test',
        CLAMAV_TLS_CA: caPem.replace(/\n/g, '\\n'),
      },
      strictSecurity: true,
    });
    assert.equal(validTlsCfg.tlsState, 'enabled');
    const pong = await pingClamav(validTlsCfg);
    assert.equal(pong.ok, true);
    assert.match(pong.detail, /TLS/);

    const cleanScan = await scanBufferWithClamav(Buffer.from('%PDF-1.4 CLEAN\n%%EOF\n'), validTlsCfg);
    assert.equal(cleanScan.clean, true);

    // Same via CLAMAV_TLS_CA_PATH
    const validCaPathCfg = getClamavConfig({
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: String(tlsSrv.port),
        CLAMAV_TLS: 'true',
        CLAMAV_TLS_REJECT_UNAUTHORIZED: 'true',
        CLAMAV_TLS_SERVERNAME: 'clamav-sni.internal.test',
        CLAMAV_TLS_CA_PATH: caCert,
      },
      strictSecurity: true,
    });
    const pathPong = await pingClamav(validCaPathCfg);
    assert.equal(pathPong.ok, true);

    // Wrong SNI servername must fail certificate verification (fail-closed)
    const wrongSniCfg = getClamavConfig({
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: String(tlsSrv.port),
        CLAMAV_TLS: 'true',
        CLAMAV_TLS_REJECT_UNAUTHORIZED: 'true',
        CLAMAV_TLS_SERVERNAME: 'wrong-host.internal.test',
        CLAMAV_TLS_CA: caPem,
      },
      strictSecurity: true,
    });
    await assert.rejects(() => scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), wrongSniCfg), AntivirusUnavailableError);

    // 2. TLS enabled WITHOUT CA when private CA is required -> must fail closed (never downgrade)
    const noCaCfg = getClamavConfig({
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: String(tlsSrv.port),
        CLAMAV_TLS: 'true',
        CLAMAV_TLS_REJECT_UNAUTHORIZED: 'true',
        CLAMAV_TLS_SERVERNAME: 'clamav-sni.internal.test',
      },
      strictSecurity: true,
    });
    await assert.rejects(() => scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), noCaCfg), AntivirusUnavailableError);
  } finally {
    await tlsSrv.close();
  }

  // C. Real mTLS handshake tests (server requires valid client certificate)
  const mtlsSrv = await startTlsMockClamd({ requestCert: true, rejectUnauthorized: true });
  try {
    // Missing client cert/key must fail closed against mTLS server
    const noClientCertCfg = getClamavConfig({
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: String(mtlsSrv.port),
        CLAMAV_TLS: 'true',
        CLAMAV_TLS_REJECT_UNAUTHORIZED: 'true',
        CLAMAV_TLS_SERVERNAME: 'clamav-sni.internal.test',
        CLAMAV_TLS_CA: caPem,
      },
      strictSecurity: true,
    });
    await assert.rejects(
      () => scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), noClientCertCfg),
      AntivirusUnavailableError
    );

    // Valid mTLS client cert + key succeeds
    const validMtlsCfg = getClamavConfig({
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: String(mtlsSrv.port),
        CLAMAV_TLS: 'true',
        CLAMAV_TLS_REJECT_UNAUTHORIZED: 'true',
        CLAMAV_TLS_SERVERNAME: 'clamav-sni.internal.test',
        CLAMAV_TLS_CA: caPem,
        CLAMAV_TLS_CERT: cliCertPem.replace(/\n/g, '\\n'),
        CLAMAV_TLS_KEY: cliKeyPem.replace(/\n/g, '\\n'),
      },
      strictSecurity: true,
    });
    assert.equal(validMtlsCfg.tlsState, 'enabled');
    const mtlsScan = await scanBufferWithClamav(Buffer.from('%PDF-1.4 MTLS\n%%EOF\n'), validMtlsCfg);
    assert.equal(mtlsScan.clean, true);

    // 6. Verify CLAMAV_TLS_KEY never leaks in errors or logs (malformed key + mismatched/invalid key)
    const secretSentinel = 'SECRET_CLAMAV_KEY_TOKEN_DO_NOT_LEAK_918273';
    const bogusInvalidKey = `NOT_A_PEM_${secretSentinel}`;
    assert.throws(
      () =>
        getClamavConfig({
          env: {
            NODE_ENV: 'production',
            APP_ENV: 'staging',
            CLAMAV_HOST: '127.0.0.1',
            CLAMAV_PORT: String(mtlsSrv.port),
            CLAMAV_TLS: 'true',
            CLAMAV_TLS_CERT: cliCertPem,
            CLAMAV_TLS_KEY: bogusInvalidKey,
          },
          strictSecurity: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes(secretSentinel), false);
        assert.equal(err.message.includes('PRIVATE KEY'), false);
        return true;
      }
    );

    const bogusPemKey = `-----BEGIN PRIVATE KEY-----\n${secretSentinel}\n-----END PRIVATE KEY-----`;
    await assert.rejects(
      () =>
        scanBufferWithClamav(Buffer.from('%PDF-1.4\n%%EOF\n'), {
          configured: true,
          tlsState: 'enabled',
          host: '127.0.0.1',
          port: mtlsSrv.port,
          timeoutMs: 1000,
          tls: true,
          tlsRejectUnauthorized: true,
          tlsServername: 'clamav-sni.internal.test',
          tlsCa: caPem,
          tlsCert: cliCertPem,
          tlsKey: bogusPemKey,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AntivirusUnavailableError);
        assert.equal(err.message.includes(secretSentinel), false);
        assert.equal(err.message.includes('-----BEGIN PRIVATE KEY-----'), false);
        return true;
      }
    );
  } finally {
    await mtlsSrv.close();
  }
});






test('Critical business mutation rolls back when its transactional audit write fails', async () => {
  const db = getDb();
  const user = await db.queryOne<{ id: string; full_name: string }>(
    'SELECT id, full_name FROM users WHERE email = ?',
    ['claire.test@exemple.gp']
  );
  assert.ok(user, 'fixture user from authentication tests must exist');
  const originalName = user.full_name;

  await db.execRaw(`
    CREATE TRIGGER IF NOT EXISTS test_fail_audit_insert
    BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'forced audit failure for atomicity test');
    END;
  `);

  try {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.execute('UPDATE users SET full_name = ? WHERE id = ?', ['SHOULD_ROLL_BACK', user.id]);
        await writeAuditLog({
          actorUserId: user.id,
          actorRole: 'user',
          action: 'ATOMICITY_TEST',
          resourceType: 'user',
          resourceId: user.id,
          client: tx,
        });
      }),
      /AUDIT_LOG_FAILURE/
    );

    const after = await db.queryOne<{ full_name: string }>('SELECT full_name FROM users WHERE id = ?', [user.id]);
    assert.equal(after?.full_name, originalName, 'business mutation must roll back with the failed audit insert');
    const audit = await db.queryOne<{ id: string }>(
      'SELECT id FROM audit_logs WHERE action = ? AND resource_id = ?',
      ['ATOMICITY_TEST', user.id]
    );
    assert.equal(audit, null, 'failed audit record must not persist');
  } finally {
    await db.execRaw('DROP TRIGGER IF EXISTS test_fail_audit_insert');
  }
});
