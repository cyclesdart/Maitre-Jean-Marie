import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getRuntimeEnv, isStrictSecurityEnv, sanitizeOptionalEnvInDev } from './config';

export const ENVELOPE_ALGORITHM = 'aes-256-gcm';

export interface EncryptedEnvelopePayload {
  ciphertext: Buffer;
  alg: 'aes-256-gcm';
  keyId: string;
  encryptedDek: string; // base64(iv:12 || tag:16 || wrappedDek:32)
  iv: string;           // base64(12)
  authTag: string;      // base64(16)
  sha256: string;       // sha256 hex of plaintext
}

let cachedDevMasterKey: Buffer | null = null;

function parseKeyMaterial(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  throw new Error(
    'DOC_ENCRYPTION_MASTER_KEY invalide : doit représenter exactement 32 octets (64 caractères hex ou base64 32 octets).'
  );
}

export function getMasterKeyRing(): { activeKeyId: string; keys: Map<string, Buffer> } {
  const env = getRuntimeEnv();
  const strict = isStrictSecurityEnv() && env !== 'test';
  const activeKeyId =
    sanitizeOptionalEnvInDev(process.env.DOC_ENCRYPTION_KEY_ID, { strict, env }) || 'kek-2026-v1';
  const rawMaster = sanitizeOptionalEnvInDev(process.env.DOC_ENCRYPTION_MASTER_KEY, { strict, env });
  const keys = new Map<string, Buffer>();

  if (rawMaster && !/^replace_with_/i.test(rawMaster)) {
    keys.set(activeKeyId, parseKeyMaterial(rawMaster));
  } else if (strict) {
    throw new Error(
      'ERREUR FATALE DÉMARRAGE : DOC_ENCRYPTION_MASTER_KEY est obligatoire en production/staging (32 octets en hex ou base64).'
    );
  } else if (env === 'test') {
    throw new Error(
      'Configuration test invalide : DOC_ENCRYPTION_MASTER_KEY explicite requis pour le chiffrement des tests.'
    );
  } else {
    // Development local fallback: persisted once in data/.dev-doc-kek (never in Git, never rotated silently on restart)
    if (!cachedDevMasterKey) {
      const devKeyFile = path.resolve(process.cwd(), 'data', '.dev-doc-kek');
      fs.mkdirSync(path.dirname(devKeyFile), { recursive: true });
      if (fs.existsSync(devKeyFile)) {
        cachedDevMasterKey = parseKeyMaterial(fs.readFileSync(devKeyFile, 'utf8'));
      } else {
        const fresh = crypto.randomBytes(32);
        fs.writeFileSync(devKeyFile, `${fresh.toString('hex')}\n`, { mode: 0o600 });
        cachedDevMasterKey = fresh;
        console.warn(
          `[SECURITY WARNING] DOC_ENCRYPTION_MASTER_KEY absent en développement : clé KEK locale persistée dans ${devKeyFile}.`
        );
      }
    }
    keys.set(activeKeyId, cachedDevMasterKey);
  }

  const previousJson = sanitizeOptionalEnvInDev(process.env.DOC_ENCRYPTION_PREVIOUS_KEYS, { strict, env });
  if (previousJson && previousJson !== '{}') {
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(previousJson) as Record<string, string>;
    } catch {
      throw new Error('DOC_ENCRYPTION_PREVIOUS_KEYS doit être un objet JSON valide { "keyId": "keyMaterial" }.');
    }
    for (const [kId, kVal] of Object.entries(parsed)) {
      if (kVal && !keys.has(kId)) {
        keys.set(kId, parseKeyMaterial(kVal));
      }
    }
  }

  return { activeKeyId, keys };
}

function wrapDek(dek: Buffer, kek: Buffer, keyId: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ENVELOPE_ALGORITHM, kek, iv);
  cipher.setAAD(Buffer.from(`dek-wrap:${keyId}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function unwrapDek(wrappedB64: string, kek: Buffer, keyId: string): Buffer {
  const packed = Buffer.from(wrappedB64, 'base64');
  if (packed.length < 12 + 16 + 32) {
    throw new Error('DEK chiffrée corrompue ou tronquée.');
  }
  const iv = packed.subarray(0, 12);
  const tag = packed.subarray(12, 28);
  const ciphertext = packed.subarray(28);
  const decipher = crypto.createDecipheriv(ENVELOPE_ALGORITHM, kek, iv);
  decipher.setAAD(Buffer.from(`dek-wrap:${keyId}`, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptDocumentBuffer(
  plaintext: Buffer,
  aadContext: { caseId: string; documentId: string }
): EncryptedEnvelopePayload {
  const { activeKeyId, keys } = getMasterKeyRing();
  const kek = keys.get(activeKeyId);
  if (!kek) {
    throw new Error(`Clé maître active introuvable : ${activeKeyId}`);
  }

  const sha256 = crypto.createHash('sha256').update(plaintext).digest('hex');
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ENVELOPE_ALGORITHM, dek, iv);
  cipher.setAAD(Buffer.from(`${aadContext.caseId}:${aadContext.documentId}`, 'utf8'));

  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const encryptedDek = wrapDek(dek, kek, activeKeyId);
  dek.fill(0);

  return {
    ciphertext,
    alg: ENVELOPE_ALGORITHM,
    keyId: activeKeyId,
    encryptedDek,
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    sha256,
  };
}

export function decryptDocumentBuffer(
  ciphertext: Buffer,
  metadata: {
    caseId: string;
    documentId: string;
    keyId: string;
    encryptedDek: string;
    iv: string;
    authTag: string;
  }
): Buffer {
  const { keys } = getMasterKeyRing();
  const kek = keys.get(metadata.keyId);
  if (!kek) {
    throw new Error(`Clé KEK « ${metadata.keyId} » introuvable pour déchiffrer le document ${metadata.documentId}.`);
  }

  const dek = unwrapDek(metadata.encryptedDek, kek, metadata.keyId);
  try {
    const decipher = crypto.createDecipheriv(ENVELOPE_ALGORITHM, dek, Buffer.from(metadata.iv, 'base64'));
    decipher.setAAD(Buffer.from(`${metadata.caseId}:${metadata.documentId}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(metadata.authTag, 'base64'));
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    dek.fill(0);
  }
}

export function rewrapDocumentDek(params: { oldKeyId: string; encryptedDek: string }): {
  newKeyId: string;
  encryptedDek: string;
} {
  const { activeKeyId, keys } = getMasterKeyRing();
  const oldKek = keys.get(params.oldKeyId);
  const newKek = keys.get(activeKeyId);
  if (!oldKek || !newKek) {
    throw new Error('Impossible de effectuer la rotation DEK : KEK source ou cible manquante.');
  }
  const dek = unwrapDek(params.encryptedDek, oldKek, params.oldKeyId);
  try {
    return {
      newKeyId: activeKeyId,
      encryptedDek: wrapDek(dek, newKek, activeKeyId),
    };
  } finally {
    dek.fill(0);
  }
}
