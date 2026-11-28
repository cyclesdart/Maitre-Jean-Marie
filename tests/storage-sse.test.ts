import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { getStorageConfig, type StorageConfig } from '../server/config';
import { putEncryptedObject } from '../server/storage';

/** Vrai serveur HTTP local qui joue le rôle d'un stockage S3 : il enregistre les en-têtes reçus. */
async function withFakeS3(run: (endpoint: string, seen: http.IncomingHttpHeaders[]) => Promise<void>) {
  const seen: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push(req.headers);
      res.writeHead(200, { ETag: '"abc"' });
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const cfg = (endpoint: string, sse?: 'AES256' | 'none'): StorageConfig => ({
  backend: 's3',
  s3Bucket: 'bucket-test',
  s3Region: 'us-east-1',
  s3Endpoint: endpoint,
  s3ForcePathStyle: true,
  s3AccessKeyId: 'TESTKEYID',
  s3SecretAccessKey: 'TESTSECRET',
  localEncryptedDir: '/tmp/unused',
  ...(sse ? { s3ServerSideEncryption: sse } : {}),
});

test('SSE-S3 : l’en-tête x-amz-server-side-encryption est envoyé par défaut et retiré avec « none »', async () => {
  await withFakeS3(async (endpoint, seen) => {
    await putEncryptedObject('k1', Buffer.from('x'), undefined, cfg(endpoint));
    await putEncryptedObject('k2', Buffer.from('x'), undefined, cfg(endpoint, 'AES256'));
    await putEncryptedObject('k3', Buffer.from('x'), undefined, cfg(endpoint, 'none'));
    assert.equal(seen[0]['x-amz-server-side-encryption'], 'AES256', 'défaut inchangé');
    assert.equal(seen[1]['x-amz-server-side-encryption'], 'AES256');
    assert.equal(seen[2]['x-amz-server-side-encryption'], undefined, 'aucun en-tête avec none');
  });
});

test('S3_SERVER_SIDE_ENCRYPTION : lecture de la configuration, valeur invalide refusée', () => {
  const keys = ['NODE_ENV', 'APP_ENV', 'STORAGE_BACKEND', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_SERVER_SIDE_ENCRYPTION'];
  const backup = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, { STORAGE_BACKEND: 's3', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 's' });
    delete process.env.S3_SERVER_SIDE_ENCRYPTION;
    assert.equal(getStorageConfig().s3ServerSideEncryption, 'AES256');
    process.env.S3_SERVER_SIDE_ENCRYPTION = 'none';
    assert.equal(getStorageConfig().s3ServerSideEncryption, 'none');
    process.env.S3_SERVER_SIDE_ENCRYPTION = 'aws:kms';
    assert.throws(() => getStorageConfig(), /S3_SERVER_SIDE_ENCRYPTION invalide/);
  } finally {
    for (const [k, v] of Object.entries(backup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v as string;
    }
  }
});
