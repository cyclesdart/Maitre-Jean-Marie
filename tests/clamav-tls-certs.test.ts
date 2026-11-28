import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { pingClamav } from '../server/antivirus';
import type { ClamavConfig } from '../server/config';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../deploy/ovh/clamav/make-tls.sh');
const HOST = 'clamav.m432hz.com';

function generate(dir: string) {
  const r = spawnSync('bash', [SCRIPT, dir], { encoding: 'utf8', env: { ...process.env, CLAMAV_TLS_HOST: HOST } });
  assert.equal(r.status, 0, r.stderr);
  const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
  return { ca: read('ca.crt'), serverCert: read('server.crt'), serverKey: read('server.key'), clientCert: read('client.crt'), clientKey: read('client.key') };
}

/** Faux clamd derrière le même TLS que nginx (certificat client obligatoire) : répond PONG à zPING. */
async function withProxy(p: { ca: string; serverCert: string; serverKey: string }, run: (port: number) => Promise<void>) {
  const server = tls.createServer(
    { ca: p.ca, cert: p.serverCert, key: p.serverKey, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    (socket) => {
      socket.on('data', (d) => d.toString().includes('PING') && socket.write('PONG\0'));
      socket.on('error', () => undefined);
    }
  );
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const cfg = (port: number, o: Partial<ClamavConfig>): ClamavConfig => ({
  configured: true, host: '127.0.0.1', port, timeoutMs: 3000, tls: true, tlsServername: HOST, tlsRejectUnauthorized: true, ...o,
});

test('make-tls.sh : les certificats générés fonctionnent avec le client ClamAV de l’application (mTLS)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clamav-tls-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'clamav-tls-other-'));
  try {
    const a = generate(dir);
    const b = generate(other); // autre CA : sert aux cas de refus
    assert.equal(fs.statSync(path.join(dir, 'ca.key')).mode & 0o077, 0, 'ca.key illisible par les autres');
    assert.equal(fs.statSync(path.join(dir, 'client.key')).mode & 0o077, 0);

    await withProxy(a, async (port) => {
      const ok = await pingClamav(cfg(port, { tlsCa: a.ca, tlsCert: a.clientCert, tlsKey: a.clientKey }));
      assert.equal(ok.ok, true, ok.detail);

      const noClientCert = await pingClamav(cfg(port, { tlsCa: a.ca }));
      assert.equal(noClientCert.ok, false, 'sans certificat client : refusé');

      const foreignClient = await pingClamav(cfg(port, { tlsCa: a.ca, tlsCert: b.clientCert, tlsKey: b.clientKey }));
      assert.equal(foreignClient.ok, false, 'certificat client d’une autre CA : refusé');

      const wrongTrust = await pingClamav(cfg(port, { tlsCa: b.ca, tlsCert: a.clientCert, tlsKey: a.clientKey }));
      assert.equal(wrongTrust.ok, false, 'serveur non reconnu par la CA fournie : refusé');

      const wrongName = await pingClamav(cfg(port, { tlsCa: a.ca, tlsCert: a.clientCert, tlsKey: a.clientKey, tlsServername: 'autre.exemple.fr' }));
      assert.equal(wrongName.ok, false, 'nom de serveur différent : refusé');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('make-tls.sh refuse un dossier de sortie situé dans un dépôt Git', () => {
  const inside = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.tmp-clamav-tls-test');
  const r = spawnSync('bash', [SCRIPT, inside], { encoding: 'utf8' });
  try {
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /dépôt Git/);
    assert.equal(fs.existsSync(path.join(inside, 'ca.key')), false);
  } finally {
    fs.rmSync(inside, { recursive: true, force: true });
  }
});
