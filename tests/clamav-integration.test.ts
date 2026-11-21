import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { AntivirusUnavailableError, pingClamav, scanBufferWithClamav } from '../server/antivirus';
import { getClamavConfig } from '../server/config';

const clamConfigured = Boolean(process.env.CLAMAV_HOST?.trim() || process.env.CLAMAV_SOCKET?.trim());

test('ClamAV LOT 0-BIS: PING, clean PDF, EICAR detection & fail-closed behavior on real clamd daemon', async (t) => {
  if (!clamConfigured) {
    t.skip('Démon ClamAV (CLAMAV_HOST / CLAMAV_SOCKET) non configuré : test clamd réel ignoré sans simulation.');
    return;
  }

  const cfg = getClamavConfig();

  // 1. PING -> PONG
  const pong = await pingClamav(cfg);
  assert.equal(pong.ok, true, `clamd indisponible : ${pong.detail}`);

  // 2. Clean minimal PDF
  const cleanPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Length 12 >>\nstream\nBT (OK) Tj ET\nendstream\nendobj\n%%EOF\n',
    'utf8'
  );
  const cleanRes = await scanBufferWithClamav(cleanPdf, cfg);
  assert.equal(cleanRes.clean, true);
  assert.equal(cleanRes.infected, false);
  assert.equal(cleanRes.rawResponse, 'stream: OK');

  // 3. EICAR official test signature
  const eicarString = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
  const eicarRes = await scanBufferWithClamav(Buffer.from(eicarString, 'ascii'), cfg);
  assert.equal(eicarRes.clean, false);
  assert.equal(eicarRes.infected, true);
  assert.ok(eicarRes.signature);

  // 4. Unreachable daemon fails closed
  await assert.rejects(
    scanBufferWithClamav(cleanPdf, { configured: true, host: '127.0.0.1', port: 1, timeoutMs: 1000 }),
    AntivirusUnavailableError
  );

  // 5. Timeout against non-responding socket fails closed
  const silentServer = net.createServer(() => {
    // Intentionally keep socket open without responding to verify timeout fail-closed
  });
  await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', () => resolve()));
  const silentPort = (silentServer.address() as net.AddressInfo).port;
  try {
    await assert.rejects(
      scanBufferWithClamav(cleanPdf, { configured: true, host: '127.0.0.1', port: silentPort, timeoutMs: 150 }),
      /interrompue|fail-closed/i
    );
  } finally {
    await new Promise<void>((resolve) => silentServer.close(() => resolve()));
  }
});
