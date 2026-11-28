import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getStorageConfig, redactStorageErrorMessage, type StorageConfig } from './config';

export interface StoredObjectRef {
  backend: 's3' | 'local-encrypted';
  key: string;
}

function sanitizeStorageError(action: string, key: string, err: unknown, cfg?: StorageConfig): Error {
  const redacted = redactStorageErrorMessage(err, [cfg?.s3AccessKeyId, cfg?.s3SecretAccessKey]);
  return new Error(`Erreur stockage objet (${action} / ${key}) : ${redacted}`);
}

function buildS3Client(cfg: StorageConfig): S3Client {
  return new S3Client({
    region: cfg.s3Region || 'eu-west-3',
    endpoint: cfg.s3Endpoint,
    forcePathStyle: cfg.s3ForcePathStyle,
    requestHandler: undefined,
    maxAttempts: 2,
    credentials: {
      accessKeyId: cfg.s3AccessKeyId!,
      secretAccessKey: cfg.s3SecretAccessKey!,
    },
  });
}

export function buildDocumentStorageKey(caseId: string, docId: string, originalName: string): string {
  const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return `cases/${caseId}/docs/${docId}/${crypto.randomUUID().slice(0, 8)}_${safeName}.enc`;
}

export async function putEncryptedObject(
  key: string,
  ciphertext: Buffer,
  metadata?: Record<string, string>,
  overrideConfig?: StorageConfig
): Promise<StoredObjectRef> {
  const cfg = overrideConfig ?? getStorageConfig();

  if (cfg.backend === 's3') {
    const client = buildS3Client(cfg);
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.s3Bucket!,
          Key: key,
          Body: ciphertext,
          ContentType: 'application/octet-stream',
          // Le contenu est déjà chiffré par l'application (AES-256-GCM). SSE-S3 est facultatif : S3_SERVER_SIDE_ENCRYPTION=none le retire.
          ...(cfg.s3ServerSideEncryption === 'none' ? {} : { ServerSideEncryption: 'AES256' as const }),
          Metadata: metadata,
        })
      );
      return { backend: 's3', key };
    } catch (err) {
      throw sanitizeStorageError('PutObject', key, err, cfg);
    }
  }

  const targetPath = path.resolve(cfg.localEncryptedDir, key);
  if (!targetPath.startsWith(path.resolve(cfg.localEncryptedDir))) {
    throw new Error('Chemin de stockage invalide.');
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, ciphertext, { mode: 0o600 });
  return { backend: 'local-encrypted', key };
}

export async function getEncryptedObject(
  backend: string,
  key: string,
  overrideConfig?: StorageConfig
): Promise<Buffer> {
  const cfg = overrideConfig ?? getStorageConfig();

  if (backend === 's3') {
    if (!cfg.s3Bucket || !cfg.s3AccessKeyId || !cfg.s3SecretAccessKey) {
      throw new Error('Configuration S3 requise pour lire un objet S3.');
    }
    const client = buildS3Client(cfg);
    try {
      const res = await client.send(
        new GetObjectCommand({
          Bucket: cfg.s3Bucket,
          Key: key,
        })
      );
      if (!res.Body) {
        throw new Error(`Objet S3 vide ou introuvable : ${key}`);
      }
      const bytes = await res.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (err) {
      throw sanitizeStorageError('GetObject', key, err, cfg);
    }
  }

  // Encrypted local storage
  const encryptedPath = path.resolve(cfg.localEncryptedDir, key);
  if (!encryptedPath.startsWith(path.resolve(cfg.localEncryptedDir))) {
    throw new Error('Chemin de stockage invalide.');
  }
  if (fs.existsSync(encryptedPath)) {
    return fs.readFileSync(encryptedPath);
  }
  throw new Error(`Objet chiffré introuvable sur le stockage local : ${key}`);
}

export async function deleteStoredObject(
  backend: string,
  key: string,
  overrideConfig?: StorageConfig
): Promise<void> {
  const cfg = overrideConfig ?? getStorageConfig();

  if (backend === 's3') {
    if (!cfg.s3Bucket || !cfg.s3AccessKeyId || !cfg.s3SecretAccessKey) {
      throw new Error('Configuration S3 requise pour supprimer un objet S3.');
    }
    const client = buildS3Client(cfg);
    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: cfg.s3Bucket,
          Key: key,
        })
      );
      return;
    } catch (err) {
      throw sanitizeStorageError('DeleteObject', key, err, cfg);
    }
  }

  if (backend === 'local-encrypted') {
    const encryptedPath = path.resolve(cfg.localEncryptedDir, key);
    if (encryptedPath.startsWith(path.resolve(cfg.localEncryptedDir)) && fs.existsSync(encryptedPath)) {
      fs.unlinkSync(encryptedPath);
    }
    return;
  }

  // Legacy unencrypted upload file path cleanup (e.g. uploads/<file>)
  const legacyUploadDir = path.resolve(process.cwd(), 'uploads');
  const resolved = path.resolve(key);
  if (resolved.startsWith(legacyUploadDir) && fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
}

export async function listStoredObjects(
  overrideConfig?: StorageConfig
): Promise<{ backend: 's3' | 'local-encrypted'; key: string }[]> {
  const cfg = overrideConfig ?? getStorageConfig();

  if (cfg.backend === 's3') {
    const client = buildS3Client(cfg);
    const items: { backend: 's3' | 'local-encrypted'; key: string }[] = [];
    let continuationToken: string | undefined;
    do {
      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: cfg.s3Bucket!,
          Prefix: 'cases/',
          ContinuationToken: continuationToken,
        })
      );
      for (const obj of res.Contents ?? []) {
        if (obj.Key) items.push({ backend: 's3', key: obj.Key });
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);
    return items;
  }

  const root = path.resolve(cfg.localEncryptedDir);
  if (!fs.existsSync(root)) return [];
  const results: { backend: 's3' | 'local-encrypted'; key: string }[] = [];

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        results.push({ backend: 'local-encrypted', key: rel });
      }
    }
  }
  walk(root);
  return results;
}

export async function generatePresignedDownloadUrl(
  key: string,
  expiresInSeconds = 120,
  overrideConfig?: StorageConfig
): Promise<string | null> {
  const cfg = overrideConfig ?? getStorageConfig();
  if (cfg.backend !== 's3') return null;
  const boundedExpiry = Math.min(900, Math.max(1, Math.trunc(expiresInSeconds)));
  const client = buildS3Client(cfg);
  const cmd = new GetObjectCommand({
    Bucket: cfg.s3Bucket!,
    Key: key,
  });
  return getSignedUrl(client, cmd, { expiresIn: boundedExpiry });
}

export async function checkStorageHealth(overrideConfig?: StorageConfig): Promise<{
  backend: 's3' | 'local-encrypted';
  ok: boolean;
  detail: string;
}> {
  const cfg = overrideConfig ?? getStorageConfig();
  if (cfg.backend === 's3') {
    try {
      const client = buildS3Client(cfg);
      await client.send(new HeadBucketCommand({ Bucket: cfg.s3Bucket! }));
      return { backend: 's3', ok: true, detail: `Bucket ${cfg.s3Bucket} accessible` };
    } catch (err) {
      return {
        backend: 's3',
        ok: false,
        detail: redactStorageErrorMessage(err, [cfg.s3AccessKeyId, cfg.s3SecretAccessKey]) || 'Bucket S3 inaccessible',
      };
    }
  }
  fs.mkdirSync(cfg.localEncryptedDir, { recursive: true });
  return { backend: 'local-encrypted', ok: true, detail: `Stockage local chiffré (${cfg.localEncryptedDir})` };
}
