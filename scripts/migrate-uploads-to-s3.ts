import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getStorageConfig, type StorageConfig } from '../server/config';
import { decryptDocumentBuffer, encryptDocumentBuffer } from '../server/cryptoEnvelope';
import { createDbAdapter, type DbAdapter } from '../server/db';
import { buildDocumentStorageKey, getEncryptedObject, putEncryptedObject } from '../server/storage';
import { compensateUploadedObject, enqueueStorageOperation } from '../server/storageOutbox';

export interface S3MigrationResult {
  dryRun: boolean;
  deleteSourceAfterVerify: boolean;
  totalCandidates: number;
  migrated: number;
  skippedMissing: number;
  deletedSources: number;
  details: { id: string; status: string; targetKey?: string; sha256Verified?: boolean }[];
}

export async function migrateLocalUploadsToS3(params: {
  db: DbAdapter;
  cfg: StorageConfig;
  dryRun?: boolean;
  deleteSourceAfterVerify?: boolean;
}): Promise<S3MigrationResult> {
  const dryRun = Boolean(params.dryRun);
  const deleteSourceAfterVerify = Boolean(params.deleteSourceAfterVerify);
  const { db, cfg } = params;

  if (!dryRun && cfg.backend !== 's3') {
    throw new Error('STORAGE_BACKEND="s3" + S3_BUCKET / identifiants S3 valides requis pour migrer vers S3 (ou utilisez --dry-run).');
  }

  const docs = await db.queryAll<{
    id: string;
    case_id: string;
    file_name: string;
    storage_path: string;
    storage_backend: string;
    storage_key: string | null;
    sha256_hash: string | null;
    encryption_alg: string | null;
    encryption_key_id: string | null;
    encrypted_dek: string | null;
    encryption_iv: string | null;
    encryption_auth_tag: string | null;
  }>(
    `SELECT id, case_id, file_name, storage_path, storage_backend, storage_key,
            sha256_hash, encryption_alg, encryption_key_id, encrypted_dek, encryption_iv, encryption_auth_tag
     FROM documents
     WHERE deleted_at IS NULL AND storage_backend IN ('local', 'local-encrypted') AND storage_path NOT LIKE 'seed/%'`
  );

  let migrated = 0;
  let skippedMissing = 0;
  let deletedSources = 0;
  const details: { id: string; status: string; targetKey?: string; sha256Verified?: boolean }[] = [];

  for (const doc of docs) {
    const localPath = path.isAbsolute(doc.storage_path)
      ? doc.storage_path
      : path.resolve(cfg.localEncryptedDir, doc.storage_key || doc.storage_path);

    if (!fs.existsSync(localPath)) {
      skippedMissing += 1;
      details.push({ id: doc.id, status: 'SKIPPED_FILE_NOT_ON_DISK' });
      continue;
    }

    const targetKey = buildDocumentStorageKey(doc.case_id, doc.id, doc.file_name);
    if (dryRun) {
      details.push({ id: doc.id, status: 'WOULD_ENCRYPT_AND_UPLOAD_TO_S3', targetKey });
      migrated += 1;
      continue;
    }

    const diskBytes = fs.readFileSync(localPath);
    let plaintext: Buffer;
    if (
      doc.storage_backend === 'local-encrypted' &&
      doc.encryption_alg === 'aes-256-gcm' &&
      doc.encryption_key_id &&
      doc.encrypted_dek &&
      doc.encryption_iv &&
      doc.encryption_auth_tag
    ) {
      plaintext = decryptDocumentBuffer(diskBytes, {
        caseId: doc.case_id,
        documentId: doc.id,
        keyId: doc.encryption_key_id,
        encryptedDek: doc.encrypted_dek,
        iv: doc.encryption_iv,
        authTag: doc.encryption_auth_tag,
      });
    } else {
      plaintext = diskBytes;
    }

    const expectedSha256 = crypto.createHash('sha256').update(plaintext).digest('hex');
    if (doc.sha256_hash && doc.sha256_hash !== expectedSha256) {
      throw new Error(`Intégrité source compromise pour le document ${doc.id} avant upload S3.`);
    }

    const envelope = encryptDocumentBuffer(plaintext, { caseId: doc.case_id, documentId: doc.id });
    await putEncryptedObject(
      targetKey,
      envelope.ciphertext,
      { caseId: doc.case_id, documentId: doc.id, sha256: envelope.sha256, keyId: envelope.keyId },
      cfg
    );

    // Read-back & decrypt from S3 and commit DB atomically; compensate uploaded S3 blob on failure
    try {
      const s3Ciphertext = await getEncryptedObject('s3', targetKey, cfg);
      const s3Decrypted = decryptDocumentBuffer(s3Ciphertext, {
        caseId: doc.case_id,
        documentId: doc.id,
        keyId: envelope.keyId,
        encryptedDek: envelope.encryptedDek,
        iv: envelope.iv,
        authTag: envelope.authTag,
      });
      const actualSha256 = crypto.createHash('sha256').update(s3Decrypted).digest('hex');
      if (actualSha256 !== expectedSha256) {
        throw new Error(`Échec de vérification SHA-256 après relecture S3 pour ${doc.id}. Source conservée.`);
      }

      await db.transaction(async (tx) => {
        await tx.execute(
          `UPDATE documents
           SET storage_backend = 's3',
               storage_key = ?,
               storage_path = ?,
               sha256_hash = ?,
               encryption_alg = ?,
               encryption_key_id = ?,
               encrypted_dek = ?,
               encryption_iv = ?,
               encryption_auth_tag = ?
           WHERE id = ?`,
          [
            targetKey,
            targetKey,
            envelope.sha256,
            envelope.alg,
            envelope.keyId,
            envelope.encryptedDek,
            envelope.iv,
            envelope.authTag,
            doc.id,
          ]
        );
        await tx.execute(
          `UPDATE document_versions
           SET storage_backend = 's3', storage_key = ?, storage_path = ?, sha256_hash = ?, encryption_key_id = ?
           WHERE document_id = ?`,
          [targetKey, targetKey, envelope.sha256, envelope.keyId, doc.id]
        );
      });
    } catch (postUploadErr) {
      await compensateUploadedObject({
        db,
        storageConfig: cfg,
        backend: 's3',
        key: targetKey,
        caseId: doc.case_id,
        documentId: doc.id,
        reason: 'MIGRATION_S3_VERIFY_OR_DB_FAILED',
      }).catch(() => undefined);
      throw postUploadErr;
    }

    if (deleteSourceAfterVerify && fs.existsSync(localPath)) {
      try {
        fs.unlinkSync(localPath);
        deletedSources += 1;
      } catch (unlinkErr) {
        await enqueueStorageOperation(db, {
          operationType: 'MIGRATION_DELETE_SOURCE',
          backend: doc.storage_backend === 'local-encrypted' ? 'local-encrypted' : 'local',
          storageKey: doc.storage_backend === 'local-encrypted' ? doc.storage_key || doc.storage_path : localPath,
          documentId: doc.id,
          caseId: doc.case_id,
          reason: 'MIGRATION_SOURCE_UNLINK_FAILED',
          lastError: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
        });
      }
    }

    migrated += 1;
    details.push({ id: doc.id, status: 'MIGRATED_TO_S3_ENCRYPTED', targetKey, sha256Verified: true });
  }

  return {
    dryRun,
    deleteSourceAfterVerify,
    totalCandidates: docs.length,
    migrated,
    skippedMissing,
    deletedSources,
    details,
  };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const deleteSourceAfterVerify = process.argv.includes('--delete-source-after-verify');
  const cfg = getStorageConfig();
  const db = createDbAdapter();
  try {
    const result = await migrateLocalUploadsToS3({ db, cfg, dryRun, deleteSourceAfterVerify });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await db.close();
  }
}

const isCli = process.argv[1]?.includes('migrate-uploads-to-s3');
if (isCli) {
  main().catch((err) => {
    console.error('Uploads -> S3 migration failed:', err);
    process.exit(1);
  });
}
