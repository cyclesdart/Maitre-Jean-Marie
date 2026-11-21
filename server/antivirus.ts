import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { getClamavConfig, isStrictSecurityEnv, redactClamavSecrets, type ClamavConfig } from './config';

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

function loadPemMaterial(
  inlineValue?: string,
  filePath?: string,
  label = 'PEM',
  secretToRedact?: string
): string | undefined {
  if (inlineValue?.trim()) {
    const normalized = inlineValue.trim().replace(/\\n/g, '\n');
    if (!/-----BEGIN [A-Z0-9 ]+-----/.test(normalized) || !/-----END [A-Z0-9 ]+-----/.test(normalized)) {
      throw new AntivirusUnavailableError(
        redactClamavSecrets(`Format PEM invalide pour ${label} ClamAV.`, [secretToRedact, inlineValue])
      );
    }
    return normalized;
  }
  if (filePath?.trim()) {
    const resolved = path.resolve(filePath.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new AntivirusUnavailableError(`Fichier ${label} ClamAV introuvable : ${resolved}`);
    }
    const content = fs.readFileSync(resolved, 'utf8');
    if (!/-----BEGIN [A-Z0-9 ]+-----/.test(content) || !/-----END [A-Z0-9 ]+-----/.test(content)) {
      throw new AntivirusUnavailableError(`Contenu PEM invalide dans le fichier ${label} ClamAV.`);
    }
    return content;
  }
  return undefined;
}

function assertClamavConfigSafeForConnection(cfg: ClamavConfig): void {
  if (cfg.tlsState === 'misconfigured' || cfg.tlsError) {
    throw new AntivirusUnavailableError(
      redactClamavSecrets(cfg.tlsError || 'Configuration TLS ClamAV invalide.', [cfg.tlsKey])
    );
  }

  const strict = isStrictSecurityEnv();
  const hasTlsMaterial = Boolean(cfg.tlsCa || cfg.tlsCaPath || cfg.tlsCert || cfg.tlsKey || cfg.tlsServername);

  if (cfg.socketPath) {
    if (cfg.tls || hasTlsMaterial || cfg.tlsRejectUnauthorized === false) {
      throw new AntivirusUnavailableError(
        'Configuration TLS ClamAV incohérente : les options TLS sont incompatibles avec CLAMAV_SOCKET.'
      );
    }
    return;
  }

  if (cfg.host) {
    if (!cfg.tls) {
      if (hasTlsMaterial) {
        throw new AntivirusUnavailableError(
          'Configuration TLS ClamAV incohérente : options TLS fournies sans CLAMAV_TLS=true (aucune connexion non chiffrée autorisée).'
        );
      }
      if (strict) {
        throw new AntivirusUnavailableError(
          'Connexion ClamAV non chiffrée interdite en staging/production : CLAMAV_TLS=true est obligatoire.'
        );
      }
      return;
    }

    if (strict && cfg.tlsRejectUnauthorized === false) {
      throw new AntivirusUnavailableError(
        'Configuration TLS ClamAV invalide : CLAMAV_TLS_REJECT_UNAUTHORIZED=false est interdit en staging/production.'
      );
    }

    if (Boolean(cfg.tlsCert) !== Boolean(cfg.tlsKey)) {
      throw new AntivirusUnavailableError(
        'Configuration mTLS ClamAV incomplète : CLAMAV_TLS_CERT et CLAMAV_TLS_KEY doivent être fournis ensemble.'
      );
    }
  }
}

function connectClamav(cfg: ClamavConfig): { socket: net.Socket | tls.TLSSocket; readyEvent: 'connect' | 'secureConnect' } {
  assertClamavConfigSafeForConnection(cfg);

  if (cfg.socketPath) {
    return { socket: net.createConnection({ path: cfg.socketPath }), readyEvent: 'connect' };
  }
  if (cfg.host) {
    if (cfg.tls) {
      const ca = loadPemMaterial(cfg.tlsCa, cfg.tlsCaPath, 'CA TLS');
      const cert = loadPemMaterial(cfg.tlsCert, undefined, 'certificat client');
      const key = loadPemMaterial(cfg.tlsKey, undefined, 'clé privée client', cfg.tlsKey);
      const rejectUnauthorized = cfg.tlsRejectUnauthorized !== false;
      try {
        const socket = tls.connect({
          host: cfg.host,
          port: cfg.port,
          servername: cfg.tlsServername || cfg.host,
          ca,
          cert,
          key,
          rejectUnauthorized,
          minVersion: 'TLSv1.2',
        });
        return { socket, readyEvent: 'secureConnect' };
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        throw new AntivirusUnavailableError(
          redactClamavSecrets(`Initialisation TLS ClamAV échouée : ${rawMsg}`, [cfg.tlsKey])
        );
      }
    }
    return { socket: net.createConnection({ host: cfg.host, port: cfg.port }), readyEvent: 'connect' };
  }
  throw new AntivirusUnavailableError(
    'Service antivirus ClamAV non configuré (CLAMAV_HOST/CLAMAV_PORT ou CLAMAV_SOCKET requis).'
  );
}

export async function pingClamav(overrideConfig?: ClamavConfig): Promise<{ ok: boolean; detail: string }> {
  let cfg: ClamavConfig;
  try {
    cfg = overrideConfig ?? getClamavConfig();
  } catch (err) {
    return {
      ok: false,
      detail: redactClamavSecrets(err instanceof Error ? err.message : 'Configuration ClamAV invalide'),
    };
  }
  if (!cfg.configured) {
    return { ok: false, detail: 'ClamAV non configuré (CLAMAV_HOST / CLAMAV_SOCKET absent).' };
  }
  return new Promise((resolve) => {
    let conn: { socket: net.Socket | tls.TLSSocket; readyEvent: 'connect' | 'secureConnect' };
    try {
      conn = connectClamav(cfg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur connexion ClamAV';
      resolve({ ok: false, detail: redactClamavSecrets(msg, [cfg.tlsKey]) });
      return;
    }
    const { socket, readyEvent } = conn;
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ ok: false, detail: 'Délai dépassé lors du PING ClamAV.' });
    }, Math.min(cfg.timeoutMs, 3000));

    socket.on(readyEvent, () => {
      socket.write('zPING\0');
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('PONG')) {
        clearTimeout(timer);
        socket.end();
        resolve({ ok: true, detail: cfg.tls ? 'clamd PONG (TLS)' : 'clamd PONG' });
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: redactClamavSecrets(err.message, [cfg.tlsKey]) });
    });
  });
}

/**
 * Scans a buffer with ClamAV `clamd` via `zINSTREAM` (TCP, TLS/mTLS gateway, or Unix socket).
 * STRICT FAIL-CLOSED POLICY:
 * - Throws AntivirusUnavailableError if daemon is unconfigured, misconfigured, unreachable, times out, or returns an unexpected response.
 * - Returns { clean: false, infected: true, signature } on `FOUND`.
 * - Returns { clean: true, infected: false } ONLY on exact `stream: OK`.
 */
export async function scanBufferWithClamav(
  buffer: Buffer,
  overrideConfig?: ClamavConfig
): Promise<AntivirusScanResult> {
  let cfg: ClamavConfig;
  try {
    cfg = overrideConfig ?? getClamavConfig();
  } catch (err) {
    throw new AntivirusUnavailableError(
      redactClamavSecrets(err instanceof Error ? err.message : String(err))
    );
  }
  if (!cfg.configured) {
    throw new AntivirusUnavailableError(
      'Dépôt bloqué (fail-closed) : le démon antivirus ClamAV est requis mais non configuré.'
    );
  }

  return new Promise((resolve, reject) => {
    let conn: { socket: net.Socket | tls.TLSSocket; readyEvent: 'connect' | 'secureConnect' };
    try {
      conn = connectClamav(cfg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reject(
        err instanceof AntivirusUnavailableError
          ? new AntivirusUnavailableError(redactClamavSecrets(err.message, [cfg.tlsKey]))
          : new AntivirusUnavailableError(redactClamavSecrets(msg, [cfg.tlsKey]))
      );
      return;
    }
    const { socket, readyEvent } = conn;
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
      fail(
        new AntivirusUnavailableError(
          redactClamavSecrets(`Service antivirus ClamAV indisponible (${err.message}). Dépôt refusé.`, [cfg.tlsKey])
        )
      );
    });

    socket.on(readyEvent, () => {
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
        const msg = err instanceof Error ? err.message : 'flux';
        fail(
          new AntivirusUnavailableError(
            redactClamavSecrets(`Erreur d'envoi vers ClamAV : ${msg}`, [cfg.tlsKey])
          )
        );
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
