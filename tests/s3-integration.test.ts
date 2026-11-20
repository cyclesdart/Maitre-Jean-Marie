import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLocalUploadsToS3 } from '../scripts/migrate-uploads-to-s3';
import { getStorageConfig } from '../server/config';
import { decryptDocumentBuffer, encryptDocumentBuffer } from '../server/cryptoEnvelope';
import { createDbAdapter, initDatabaseSchema, seedDatabaseIfEmpty } from '../server/db';
import {
  buildDocumentStorageKey,
  checkStorageHealth,
  deleteStoredObject,
  generatePresignedDownloadUrl,
  getEncryptedObject,
  putEncryptedObject,
} from '../server/storage';

const s3Configured = Boolean(
  process.env.STORAGE_BACKEND === 's3' &&
    process.env.S3_BUCKET?.trim() &&
    process.env.S3_ACCESS_KEY_ID?.trim() &&
    process.env.S3_SECRET_ACCESS_KEY?.trim() &&
    process.env.S3_ACCESS_KEY_ID !== 'MY_S3_ACCESS_KEY_ID'
);

test('S3 LOT 0-BIS: bucket santé, chiffrement au repos sans clair, lecture autorisée/refusée, URL présignée, suppression, migration & erreur réseau', async (t) => {
  if (!s3Configured) {
    t.skip('Bucket S3 privé non configuré (STORAGE_BACKEND=s3 / S3_BUCKET / identifiants absents) : test S3 réel ignoré sans simulation.');
    return;
  }

  if (!process.env.DOC_ENCRYPTION_MASTER_KEY) {
    process.env.DOC_ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
    process.env.DOC_ENCRYPTION_KEY_ID = 'kek-s3-test-v1';
  }
  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const cfg = getStorageConfig();
  assert.equal(cfg.backend, 's3');

  // 1. Bucket health
  const health = await checkStorageHealth(cfg);
  assert.equal(health.ok, true, `Bucket S3 inaccessible : ${health.detail}`);

  // 2. Upload encrypted file & verify no plaintext stored in S3 object
  const sampleText = '%PDF-1.4 Document confidentiel S3 LOT0-BIS Indivision Deschamps';
  const plaintext = Buffer.from(sampleText, 'utf8');
  const caseId = `case-s3test-${crypto.randomUUID().slice(0, 6)}`;
  const docId = `doc-s3test-${crypto.randomUUID().slice(0, 6)}`;
  const key = buildDocumentStorageKey(caseId, docId, 'test_confidentiel.pdf');
  const envelope = encryptDocumentBuffer(plaintext, { caseId, documentId: docId });

  const uploaded = await putEncryptedObject(key, envelope.ciphertext, { caseId, documentId: docId }, cfg);
  assert.equal(uploaded.backend, 's3');

  try {
    // 3. Raw S3 GetObject returns ciphertext only (no plaintext visible)
    const rawS3Bytes = await getEncryptedObject('s3', key, cfg);
    assert.equal(rawS3Bytes.includes('Deschamps'), false, 'Aucun texte en clair ne doit exister dans le bucket S3');

    // 4. Authorized decryption roundtrip matches SHA-256
    const decrypted = decryptDocumentBuffer(rawS3Bytes, {
      caseId,
      documentId: docId,
      keyId: envelope.keyId,
      encryptedDek: envelope.encryptedDek,
      iv: envelope.iv,
      authTag: envelope.authTag,
    });
    assert.deepEqual(decrypted, plaintext);

    // 5. Public unauthenticated URL MUST NOT allow anonymous direct download (private bucket check)
    if (cfg.s3Endpoint) {
      const baseEndpoint = cfg.s3Endpoint.replace(/\/$/, '');
      const publicAttemptUrl = `${baseEndpoint}/${cfg.s3Bucket}/${key}`;
      const pubRes = await fetch(publicAttemptUrl);
      assert.ok(pubRes.status === 403 || pubRes.status === 401 || pubRes.status === 404, 'Le bucket S3 doit être strictement privé');
    }

    // 6. Presigned URL generation, validity, and expiry
    const presigned = await generatePresignedDownloadUrl(key, 2, cfg);
    assert.ok(presigned);
    const signedRes = await fetch(presigned);
    assert.equal(signedRes.status, 200);
    const signedBytes = Buffer.from(await signedRes.arrayBuffer());
    assert.equal(signedBytes.includes('Deschamps'), false, 'Même via URL présignée, l’objet S3 reste chiffré côté application');

    await new Promise((resolve) => setTimeout(resolve, 2600));
    const expiredRes = await fetch(presigned);
    assert.equal(expiredRes.status, 403, 'L’URL présignée expirée doit être refusée (403)');

    // 7. Network / missing object error handling
    await assert.rejects(
      getEncryptedObject('s3', `${key}.missing`, cfg),
      /Erreur stockage objet/
    );
    await assert.rejects(
      getEncryptedObject('s3', key, { ...cfg, s3Endpoint: 'http://127.0.0.1:1', s3ForcePathStyle: true }),
      /Erreur stockage objet/
    );

    // 8. Sample local -> S3 migration with SHA-256 verification before source cleanup
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-s3-mig-'));
    const migDb = createDbAdapter({ dialect: 'sqlite', sqlitePath: path.join(tmpDir, 'mig.db') });
    const migCfg = { ...cfg, localEncryptedDir: path.join(tmpDir, 'local-enc') };
    const sampleLocalFile = path.join(tmpDir, 'sample-local.pdf');
    fs.writeFileSync(sampleLocalFile, plaintext);

    try {
      await initDatabaseSchema(migDb);
      await seedDatabaseIfEmpty(migDb);
      await migDb.execute(
        `INSERT INTO documents (id, case_id, file_name, storage_path, storage_backend, mime_type, size_bytes, version, antivirus_status, validation_state, uploaded_at)
         VALUES ('doc-mig-s3', 'case-gp-001', 'Sample.pdf', ?, 'local', 'application/pdf', ?, 1, 'CLEAN', 'AI_PROPOSED', ?)`,
        [sampleLocalFile, plaintext.length, new Date().toISOString()]
      );
      await migDb.execute(
        `INSERT INTO document_versions (id, document_id, version_number, storage_path, storage_backend, size_bytes, created_at)
         VALUES ('ver-mig-s3', 'doc-mig-s3', 1, ?, 'local', ?, ?)`,
        [sampleLocalFile, plaintext.length, new Date().toISOString()]
      );

      const migResult = await migrateLocalUploadsToS3({
        db: migDb,
        cfg: migCfg,
        deleteSourceAfterVerify: true,
      });
      assert.equal(migResult.migrated, 1);
      assert.equal(migResult.deletedSources, 1);
      assert.equal(fs.existsSync(sampleLocalFile), false, 'Source supprimée uniquement après vérification SHA-256 S3');

      const migratedDoc = await migDb.queryOne<{ storage_backend: string; storage_key: string }>(
        "SELECT storage_backend, storage_key FROM documents WHERE id = 'doc-mig-s3'"
      );
      assert.equal(migratedDoc?.storage_backend, 's3');
      if (migratedDoc?.storage_key) {
        await deleteStoredObject('s3', migratedDoc.storage_key, cfg);
      }
    } finally {
      await migDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    // 9. Controlled deletion verification
    await deleteStoredObject('s3', key, cfg);
    await assert.rejects(getEncryptedObject('s3', key, cfg));
  }
});
