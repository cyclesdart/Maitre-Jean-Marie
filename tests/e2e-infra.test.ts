import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { createConfiguredExpressApp } from '../server/app';
import { assertSafeTestDatabaseTarget, getStorageConfig } from '../server/config';
import { createDbAdapter, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';
import { runMigrationsUp } from '../server/migrations';
import { getEncryptedObject } from '../server/storage';

const testPgUrl = process.env.TEST_DATABASE_URL?.trim();
const s3Ready = Boolean(
  process.env.STORAGE_BACKEND === 's3' &&
    process.env.S3_BUCKET?.trim() &&
    process.env.S3_ACCESS_KEY_ID?.trim() &&
    process.env.S3_SECRET_ACCESS_KEY?.trim() &&
    process.env.S3_ACCESS_KEY_ID !== 'MY_S3_ACCESS_KEY_ID'
);
const clamReady = Boolean(process.env.CLAMAV_HOST?.trim() || process.env.CLAMAV_SOCKET?.trim());

test('E2E INFRA RÉELLE: PostgreSQL (lrp-test) + ClamAV réel + AES-256-GCM + Scaleway S3 privé', async (t) => {
  const missing: string[] = [];
  if (!testPgUrl) missing.push('TEST_DATABASE_URL (Supabase lrp-test)');
  if (!s3Ready) missing.push('STORAGE_BACKEND=s3 + S3_* (Scaleway S3 privé)');
  if (!clamReady) missing.push('CLAMAV_HOST / CLAMAV_SOCKET (ClamAV réel)');

  if (missing.length > 0) {
    t.skip(`Test E2E infrastructure réelle ignoré — services manquants : ${missing.join(', ')}`);
    return;
  }

  assertSafeTestDatabaseTarget({
    nodeEnv: 'test',
    testDatabaseUrl: testPgUrl,
    prodDatabaseUrl: process.env.DATABASE_URL?.trim(),
    stagingDatabaseUrl: process.env.STAGING_DATABASE_URL?.trim(),
    migrationDatabaseUrl: process.env.MIGRATION_DATABASE_URL?.trim(),
  });

  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  }
  if (!process.env.DOC_ENCRYPTION_MASTER_KEY) {
    process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
    process.env.DOC_ENCRYPTION_KEY_ID = 'kek-e2e-test-v1';
  }

  const pgDb = createDbAdapter({ dialect: 'postgres', connectionString: testPgUrl });
  setDbAdapterForTesting(pgDb);

  const app = createConfiguredExpressApp({ isProd: false });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

  try {
    await runMigrationsUp(pgDb);
    await seedDatabaseIfEmpty(pgDb);

    // 1. Health check across all 3 real services
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      db: boolean;
      dialect: string;
      storage: { backend: string; ok: boolean };
      clamav: { ok: boolean };
    };
    assert.equal(healthJson.db, true);
    assert.equal(healthJson.dialect, 'postgres');
    assert.equal(healthJson.storage.backend, 's3');
    assert.equal(healthJson.storage.ok, true);
    assert.equal(healthJson.clamav.ok, true);

    // 2. Register user
    const email = `e2e.${crypto.randomUUID().slice(0, 8)}@exemple.gp`;
    const regRes = await fetch(`${baseUrl}/api/v1/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'Patrimoine!2026#RealE2E',
        fullName: 'Lucie E2E Infra',
        territory: 'Guadeloupe',
        consentAccepted: true,
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { token: string; id: string };
    const token = regJson.token;

    // 3. Create case
    const caseRes = await fetch(`${baseUrl}/api/v1/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: 'Succession E2E Réelle',
        caseType: 'indivision',
        territory: 'Guadeloupe',
        commune: 'Les Abymes',
        hasRealEstate: true,
        hasDeceasedOwner: true,
        heirCount: 2,
      }),
    });
    assert.equal(caseRes.status, 201);
    const caseJson = (await caseRes.json()) as { case: { id: string } };
    const caseId = caseJson.case.id;

    // 4. Upload clean PDF -> Magic bytes -> real ClamAV -> AES-256-GCM -> real S3 -> PG metadata
    const marker = `E2E_CONFIDENTIAL_${crypto.randomUUID()}`;
    const cleanPdf = Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Length ${marker.length + 14} >>\nstream\nBT (${marker}) Tj ET\nendstream\nendobj\n%%EOF\n`,
      'utf8'
    );
    const cleanFd = new FormData();
    cleanFd.append('caseId', caseId);
    cleanFd.append('file', new Blob([cleanPdf], { type: 'application/pdf' }), 'Titre_E2E.pdf');

    const uploadRes = await fetch(`${baseUrl}/api/v1/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: cleanFd,
    });
    assert.equal(uploadRes.status, 201);
    const uploadJson = (await uploadRes.json()) as { documentId: string; storageBackend: string };
    assert.equal(uploadJson.storageBackend, 's3');

    const docRow = await pgDb.queryOne<{ storage_key: string; sha256_hash: string; encryption_alg: string }>(
      'SELECT storage_key, sha256_hash, encryption_alg FROM documents WHERE id = ?',
      [uploadJson.documentId]
    );
    assert.ok(docRow?.storage_key);
    assert.equal(docRow.encryption_alg, 'aes-256-gcm');

    // 5. Verify ciphertext stored on S3 does NOT contain plaintext
    const cfg = getStorageConfig();
    const s3Bytes = await getEncryptedObject('s3', docRow.storage_key, cfg);
    assert.equal(s3Bytes.includes(marker), false, 'L’objet S3 doit être chiffré (aucun clair)');

    // 6. Download & decrypt via API preview endpoint -> byte-for-byte integrity match
    const previewRes = await fetch(`${baseUrl}/api/v1/documents/${uploadJson.documentId}/preview`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(previewRes.status, 200);
    const downloadedBuf = Buffer.from(await previewRes.arrayBuffer());
    assert.deepEqual(downloadedBuf, cleanPdf);
    const downloadedSha = crypto.createHash('sha256').update(downloadedBuf).digest('hex');
    assert.equal(downloadedSha, docRow.sha256_hash);

    // 7. Failure scenario: EICAR PDF must be rejected (422) and NEVER stored on S3 or PG
    const eicarPdf = Buffer.from(
      '%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF\n',
      'ascii'
    );
    const eicarFd = new FormData();
    eicarFd.append('caseId', caseId);
    eicarFd.append('file', new Blob([eicarPdf], { type: 'application/pdf' }), 'Eicar_E2E.pdf');
    const eicarRes = await fetch(`${baseUrl}/api/v1/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: eicarFd,
    });
    assert.equal(eicarRes.status, 422);
    const eicarDoc = await pgDb.queryOne('SELECT id FROM documents WHERE case_id = ? AND file_name = ?', [
      caseId,
      'Eicar_E2E.pdf',
    ]);
    assert.equal(eicarDoc, null);

    // 8. Failure scenario: Bad magic bytes disguised as PDF must be rejected (400)
    const fakeExe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'binary');
    const badMagicFd = new FormData();
    badMagicFd.append('caseId', caseId);
    badMagicFd.append('file', new Blob([fakeExe], { type: 'application/pdf' }), 'Fake.pdf');
    const badMagicRes = await fetch(`${baseUrl}/api/v1/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: badMagicFd,
    });
    assert.equal(badMagicRes.status, 400);

    // 9. RGPD deletion of draft user/case MUST erase S3 object + PG metadata
    const delRes = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 200);
    await assert.rejects(getEncryptedObject('s3', docRow.storage_key, cfg));
  } finally {
    setDbAdapterForTesting(null);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    await pgDb.close();
  }
});
