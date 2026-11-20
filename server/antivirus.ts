import net from 'node:net';
import { getClamavConfig, type ClamavConfig } from './config';

export class AntivirusUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AntivirusUnavailableError';
  }
}

export interface AntivirusScanResult {
  clean: boolean;
  infected: boolean;
  signature: string | null;
  engine: string;
  scannedAt: string;
  rawResponse: string;
}

function connectClamav(cfg: ClamavConfig): net.Socket {
  if (cfg.socketPath) {
    return net.createConnection({ path: cfg.socketPath });
  }
  if (cfg.host) {
    return net.createConnection({ host: cfg.host, port: cfg.port });
  }
  throw new AntivirusUnavailableError(
    'Service antivirus ClamAV non configuré (CLAMAV_HOST/CLAMAV_PORT ou CLAMAV_SOCKET requis).'
  );
}

export async function pingClamav(overrideConfig?: ClamavConfig): Promise<{ ok: boolean; detail: string }> {
  const cfg = overrideConfig ?? getClamavConfig();
  if (!cfg.configured) {
    return { ok: false, detail: 'ClamAV non configuré (CLAMAV_HOST / CLAMAV_SOCKET absent).' };
  }
  return new Promise((resolve) => {
    const socket = connectClamav(cfg);
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ ok: false, detail: 'Délai dépassé lors du PING ClamAV.' });
    }, Math.min(cfg.timeoutMs, 3000));

    socket.on('connect', () => {
      socket.write('zPING\0');
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('PONG')) {
        clearTimeout(timer);
        socket.end();
        resolve({ ok: true, detail: 'clamd PONG' });
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: err.message });
    });
  });
}

/**
 * Scans a buffer with ClamAV `clamd` via `zINSTREAM`.
 * STRICT FAIL-CLOSED POLICY:
 * - Throws AntivirusUnavailableError if daemon is unconfigured, unreachable, times out, or returns an unexpected response.
 * - Returns { clean: false, infected: true, signature } on `FOUND`.
 * - Returns { clean: true, infected: false } ONLY on exact `stream: OK`.
 */
export async function scanBufferWithClamav(
  buffer: Buffer,
  overrideConfig?: ClamavConfig
): Promise<AntivirusScanResult> {
  const cfg = overrideConfig ?? getClamavConfig();
  if (!cfg.configured) {
    throw new AntivirusUnavailableError(
      'Dépôt bloqué (fail-closed) : le démon antivirus ClamAV est requis mais non configuré.'
    );
  }

  return new Promise((resolve, reject) => {
    const socket = connectClamav(cfg);
    const chunks: Buffer[] = [];
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new AntivirusUnavailableError(`Analyse antivirus interrompue après ${cfg.timeoutMs} ms (fail-closed).`));
    }, cfg.timeoutMs);

    socket.on('error', (err) => {
      fail(new AntivirusUnavailableError(`Service antivirus ClamAV indisponible (${err.message}). Dépôt refusé.`));
    });

    socket.on('connect', () => {
      try {
        socket.write('zINSTREAM\0');
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < buffer.length; offset += chunkSize) {
          const slice = buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
          const lenHeader = Buffer.allocUnsafe(4);
          lenHeader.writeUInt32BE(slice.length, 0);
          socket.write(lenHeader);
          socket.write(slice);
        }
        const eof = Buffer.alloc(4, 0);
        socket.write(eof);
      } catch (err) {
        fail(new AntivirusUnavailableError(`Erreur d'envoi vers ClamAV : ${err instanceof Error ? err.message : 'flux'}`));
      }
    });

    socket.on('data', (data) => {
      chunks.push(data);
    });

    socket.on('end', () => {
      if (settled) return;
      clearTimeout(timer);
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
      const scannedAt = new Date().toISOString();

      if (raw === 'stream: OK') {
        resolve({
          clean: true,
          infected: false,
          signature: null,
          engine: 'clamd-zinstream',
          scannedAt,
          rawResponse: raw,
        });
        return;
      }

      const foundMatch = raw.match(/^stream:\s*(.+?)\s+FOUND$/i);
      if (foundMatch) {
        resolve({
          clean: false,
          infected: true,
          signature: foundMatch[1],
          engine: 'clamd-zinstream',
          scannedAt,
          rawResponse: raw,
        });
        return;
      }

      reject(
        new AntivirusUnavailableError(
          `Réponse antivirus non concluante (« ${raw || 'vide'} »). Par sécurité (fail-closed), le fichier est refusé.`
        )
      );
    });
  });
}
