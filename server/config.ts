import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type RuntimeEnv = 'production' | 'development' | 'test';
export type AppEnv = 'production' | 'staging' | 'development' | 'test';

export function getRuntimeEnv(): RuntimeEnv {
  const raw = (process.env.NODE_ENV || 'development').toLowerCase();
  if (raw === 'production') return 'production';
  if (raw === 'test') return 'test';
  return 'development';
}

export function getAppEnvironment(): AppEnv {
  const raw = (process.env.APP_ENV || '').trim().toLowerCase();
  if (raw === 'staging') return 'staging';
  if (raw === 'production') return 'production';
  if (raw === 'test') return 'test';
  if (raw === 'development') return 'development';
  return getRuntimeEnv();
}

export function isStrictSecurityEnv(overrideEnv?: RuntimeEnv): boolean {
  if (overrideEnv) {
    return overrideEnv === 'production';
  }
  return (
    getRuntimeEnv() === 'production' ||
    getAppEnvironment() === 'staging' ||
    process.env.STAGING_STRICT === 'true'
  );
}

const DEV_UNSET_SENTINELS = new Set(['fasle', 'false', 'null', 'undefined', 'none', 'unset']);

export function sanitizeOptionalEnvInDev(raw: string | undefined, opts?: { strict?: boolean; env?: RuntimeEnv }): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const env = opts?.env ?? getRuntimeEnv();
  const strict = opts?.strict ?? isStrictSecurityEnv(opts?.env);
  if (!strict && env === 'development' && DEV_UNSET_SENTINELS.has(trimmed.toLowerCase())) {
    return undefined;
  }
  return trimmed;
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number, min = 1): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.trunc(num));
}

const KNOWN_WEAK_SECRETS = new Set([
  'm432hz-patrimoine-local-secret-2026',
  'replace_with_at_least_32_chars_random_hex_secret',
  'changeme',
  'secret',
  'default',
  'development',
  'test-secret',
  '12345678901234567890123456789012',
]);

export function validateSessionSecretStrength(secret: string | undefined): { valid: boolean; reason?: string } {
  if (!secret || !secret.trim()) {
    return { valid: false, reason: 'SESSION_SECRET est absent ou vide.' };
  }
  const trimmed = secret.trim();
  if (trimmed.length < 32) {
    return { valid: false, reason: 'SESSION_SECRET doit contenir au moins 32 caractères.' };
  }
  if (KNOWN_WEAK_SECRETS.has(trimmed.toLowerCase())) {
    return { valid: false, reason: 'SESSION_SECRET utilise une valeur faible, publique ou prédéfinie interdite.' };
  }
  if (new Set(trimmed).size < 10) {
    return { valid: false, reason: 'SESSION_SECRET manque d’entropie (diversité de caractères insuffisante).' };
  }
  if (/^replace_with_/i.test(trimmed) || /^my_/i.test(trimmed)) {
    return { valid: false, reason: 'SESSION_SECRET contient encore un placeholder de configuration.' };
  }
  return { valid: true };
}

export function resolveSessionSecret(opts?: { nodeEnv?: RuntimeEnv; secret?: string; devKeyFile?: string }): string {
  const env = opts?.nodeEnv ?? getRuntimeEnv();
  const strict = opts?.nodeEnv ? opts.nodeEnv === 'production' : isStrictSecurityEnv();
  const explicitSecret =
    opts?.secret !== undefined ? opts.secret : sanitizeOptionalEnvInDev(process.env.SESSION_SECRET, { strict, env });

  if (explicitSecret !== undefined && explicitSecret.trim() !== '') {
    const check = validateSessionSecretStrength(explicitSecret);
    if (!check.valid) {
      throw new Error(`Configuration sécurité invalide : ${check.reason}`);
    }
    return explicitSecret.trim();
  }

  if (strict) {
    throw new Error(
      'ERREUR FATALE DÉMARRAGE : SESSION_SECRET est obligatoire en production/staging (minimum 32 caractères aléatoires, ex. `openssl rand -hex 48`).'
    );
  }

  if (env === 'test') {
    throw new Error(
      'Configuration test invalide : SESSION_SECRET explicite et fort requis (aucune clé de repli silencieuse).'
    );
  }

  // En développement local uniquement : lecture/persistance d'un secret local unique dans data/.dev-session-secret
  // (jamais régénéré silencieusement à chaque redémarrage, et strictement interdit en production).
  const devFile = opts?.devKeyFile ?? path.resolve(process.cwd(), 'data', '.dev-session-secret');
  fs.mkdirSync(path.dirname(devFile), { recursive: true });
  if (fs.existsSync(devFile)) {
    const persisted = fs.readFileSync(devFile, 'utf8').trim();
    const check = validateSessionSecretStrength(persisted);
    if (check.valid) {
      console.warn(
        `[SECURITY WARNING] SESSION_SECRET absent de l'environnement : utilisation de la clé locale persistée (${devFile}). INTERDIT en production.`
      );
      return persisted;
    }
  }
  const generatedOnce = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(devFile, `${generatedOnce}\n`, { mode: 0o600 });
  console.warn(
    `[SECURITY WARNING] SESSION_SECRET absent de l'environnement : secret de développement initialisé une fois dans ${devFile}. INTERDIT en production.`
  );
  return generatedOnce;
}

export function isDemoAuthEnabled(): boolean {
  // Verrouillage absolu : jamais actif en production/staging ni par défaut.
  if (isStrictSecurityEnv()) return false;
  return process.env.ENABLE_DEMO_AUTH === 'true';
}

export interface DatabaseTargetConfig {
  dialect: 'postgres' | 'sqlite';
  connectionString?: string;
  sqlitePath?: string;
}

export function assertSafeTestDatabaseTarget(params: {
  nodeEnv: RuntimeEnv;
  testDatabaseUrl?: string;
  prodDatabaseUrl?: string;
  stagingDatabaseUrl?: string;
  migrationDatabaseUrl?: string;
  sqlitePath?: string;
}): void {
  if (params.nodeEnv !== 'test') return;

  if (params.testDatabaseUrl) {
    const trimmedTest = params.testDatabaseUrl.trim();
    if (params.prodDatabaseUrl && trimmedTest === params.prodDatabaseUrl.trim()) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL pointe vers la même base que DATABASE_URL.');
    }
    if (params.stagingDatabaseUrl && trimmedTest === params.stagingDatabaseUrl.trim()) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL pointe vers la base de staging.');
    }
    if (params.migrationDatabaseUrl && trimmedTest === params.migrationDatabaseUrl.trim()) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL pointe vers MIGRATION_DATABASE_URL.');
    }

    let targetWithoutPassword = trimmedTest;
    try {
      const parsed = new URL(trimmedTest);
      targetWithoutPassword = `${parsed.username}@${parsed.hostname}:${parsed.port || '5432'}${parsed.pathname}`;
    } catch {
      // Fallback to raw URL check if malformed
    }

    if (/prod(uction)?/i.test(targetWithoutPassword)) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL semble cibler une base de production.');
    }
    if (/staging/i.test(targetWithoutPassword)) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL semble cibler une base de staging.');
    }
  }

  if (params.sqlitePath) {
    const resolved = path.resolve(params.sqlitePath);
    const prodDevDb = path.resolve(process.cwd(), 'data', 'platform.db');
    if (resolved === prodDevDb) {
      throw new Error('ISOLATION TESTS VIOLÉE : les tests ne doivent jamais utiliser data/platform.db.');
    }
    const tmpRoot = path.resolve(os.tmpdir());
    if (!resolved.startsWith(tmpRoot)) {
      throw new Error(`ISOLATION TESTS VIOLÉE : la base SQLite de test doit être isolée dans ${tmpRoot}.`);
    }
  }
}

export function getDatabaseTargetConfig(): DatabaseTargetConfig {
  const env = getRuntimeEnv();
  const strict = isStrictSecurityEnv();

  if (strict && env !== 'test') {
    const dbUrl = process.env.DATABASE_URL?.trim();
    if (!dbUrl) {
      throw new Error(
        'ERREUR FATALE DÉMARRAGE : DATABASE_URL (PostgreSQL) est obligatoire en production/staging. SQLite est interdit.'
      );
    }
    if (!/^postgres(ql)?:\/\//i.test(dbUrl)) {
      throw new Error('ERREUR FATALE DÉMARRAGE : DATABASE_URL doit utiliser le protocole postgres:// ou postgresql://.');
    }
    return { dialect: 'postgres', connectionString: dbUrl };
  }

  if (env === 'test') {
    const testPg = process.env.TEST_DATABASE_URL?.trim();
    if (testPg) {
      assertSafeTestDatabaseTarget({
        nodeEnv: env,
        testDatabaseUrl: testPg,
        prodDatabaseUrl: process.env.DATABASE_URL?.trim(),
        stagingDatabaseUrl: process.env.STAGING_DATABASE_URL?.trim(),
        migrationDatabaseUrl: process.env.MIGRATION_DATABASE_URL?.trim(),
      });
      return { dialect: 'postgres', connectionString: testPg };
    }
    const sqliteTestPath = process.env.TEST_SQLITE_PATH?.trim() || path.join(os.tmpdir(), `patrimoine-test-${process.pid}.db`);
    assertSafeTestDatabaseTarget({ nodeEnv: env, sqlitePath: sqliteTestPath });
    return { dialect: 'sqlite', sqlitePath: sqliteTestPath };
  }

  const devPg = process.env.DATABASE_URL?.trim();
  if (devPg && /^postgres(ql)?:\/\//i.test(devPg)) {
    return { dialect: 'postgres', connectionString: devPg };
  }

  console.warn('[DB WARNING] DATABASE_URL absent en développement : utilisation locale SQLite data/platform.db (non autorisé en production).');
  return { dialect: 'sqlite', sqlitePath: path.resolve(process.cwd(), 'data', 'platform.db') };
}

export interface StorageConfig {
  backend: 's3' | 'local-encrypted';
  s3Bucket?: string;
  s3Region?: string;
  s3Endpoint?: string;
  s3ForcePathStyle?: boolean;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  localEncryptedDir: string;
}

export function getStorageConfig(): StorageConfig {
  const env = getRuntimeEnv();
  const strict = isStrictSecurityEnv() && env !== 'test';
  const requestedRaw = sanitizeOptionalEnvInDev(process.env.STORAGE_BACKEND, { strict, env });
  const requested = (requestedRaw || (strict ? 's3' : 'local-encrypted')).toLowerCase();
  const bucket = sanitizeOptionalEnvInDev(process.env.S3_BUCKET, { strict, env });
  const region = sanitizeOptionalEnvInDev(process.env.S3_REGION, { strict, env }) || 'eu-west-3';
  const accessKeyId = sanitizeOptionalEnvInDev(process.env.S3_ACCESS_KEY_ID, { strict, env });
  const secretAccessKey = sanitizeOptionalEnvInDev(process.env.S3_SECRET_ACCESS_KEY, { strict, env });

  if (strict) {
    if (requested !== 's3') {
      throw new Error('ERREUR FATALE DÉMARRAGE : STORAGE_BACKEND="s3" est obligatoire en production/staging.');
    }
    if (!bucket || !accessKeyId || !secretAccessKey || accessKeyId === 'MY_S3_ACCESS_KEY_ID') {
      throw new Error(
        'ERREUR FATALE DÉMARRAGE : S3_BUCKET, S3_ACCESS_KEY_ID et S3_SECRET_ACCESS_KEY sont obligatoires en production/staging.'
      );
    }
  }

  if (requested === 's3' && bucket && accessKeyId && secretAccessKey && accessKeyId !== 'MY_S3_ACCESS_KEY_ID') {
    return {
      backend: 's3',
      s3Bucket: bucket,
      s3Region: region,
      s3Endpoint: sanitizeOptionalEnvInDev(process.env.S3_ENDPOINT, { strict, env }),
      s3ForcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      s3AccessKeyId: accessKeyId,
      s3SecretAccessKey: secretAccessKey,
      localEncryptedDir: path.resolve(process.cwd(), 'uploads', 'encrypted'),
    };
  }

  return {
    backend: 'local-encrypted',
    localEncryptedDir:
      sanitizeOptionalEnvInDev(process.env.LOCAL_ENCRYPTED_DIR, { strict, env }) ||
      path.resolve(process.cwd(), 'uploads', 'encrypted'),
  };
}

export interface ClamavConfig {
  configured: boolean;
  host?: string;
  port: number;
  socketPath?: string;
  timeoutMs: number;
  tls?: boolean;
  tlsCa?: string;
  tlsCaPath?: string;
  tlsCert?: string;
  tlsKey?: string;
  tlsServername?: string;
  tlsRejectUnauthorized?: boolean;
}

export function getClamavConfig(): ClamavConfig {
  const socketPath = sanitizeOptionalEnvInDev(process.env.CLAMAV_SOCKET);
  const host = sanitizeOptionalEnvInDev(process.env.CLAMAV_HOST);
  const port = parsePositiveIntEnv(process.env.CLAMAV_PORT, 3310, 1);
  const timeoutMs = parsePositiveIntEnv(process.env.CLAMAV_TIMEOUT_MS, 15000, 100);
  const tls = process.env.CLAMAV_TLS === 'true';
  const tlsCa = sanitizeOptionalEnvInDev(process.env.CLAMAV_TLS_CA);
  const tlsCaPath = sanitizeOptionalEnvInDev(process.env.CLAMAV_TLS_CA_PATH);
  const tlsCert = sanitizeOptionalEnvInDev(process.env.CLAMAV_TLS_CERT);
  const tlsKey = sanitizeOptionalEnvInDev(process.env.CLAMAV_TLS_KEY);
  const tlsServername = sanitizeOptionalEnvInDev(process.env.CLAMAV_TLS_SERVERNAME);
  const tlsRejectUnauthorized = isStrictSecurityEnv() ? true : process.env.CLAMAV_TLS_REJECT_UNAUTHORIZED !== 'false';
  const configured = Boolean(socketPath || (host && Number.isFinite(port) && port > 0));
  return {
    configured,
    host,
    port,
    socketPath,
    timeoutMs,
    tls,
    tlsCa,
    tlsCaPath,
    tlsCert,
    tlsKey,
    tlsServername,
    tlsRejectUnauthorized,
  };
}

export interface AiQuotaConfig {
  dailyUserLimit: number;
  monthlyUserLimit: number;
  dailyAnonLimit: number;
  dailyUserTokenCap: number;
}

export function getAiQuotaConfig(): AiQuotaConfig {
  return {
    dailyUserLimit: parsePositiveIntEnv(process.env.AI_DAILY_QUOTA_USER, 30, 1),
    monthlyUserLimit: parsePositiveIntEnv(process.env.AI_MONTHLY_QUOTA_USER, 300, 1),
    dailyAnonLimit: parsePositiveIntEnv(process.env.AI_DAILY_QUOTA_ANON, 10, 1),
    dailyUserTokenCap: parsePositiveIntEnv(process.env.AI_DAILY_TOKEN_CAP_USER, 250000, 1000),
  };
}

export interface RgpdRetentionConfig {
  legalHoldYears: number;
  legalHoldBasis: string;
}

export function getRgpdRetentionConfig(): RgpdRetentionConfig {
  const rawYears = Number(process.env.RGPD_LEGAL_HOLD_YEARS || 5);
  const legalHoldYears = Number.isFinite(rawYears) ? Math.min(30, Math.max(1, Math.trunc(rawYears))) : 5;
  const legalHoldBasis =
    sanitizeOptionalEnvInDev(process.env.RGPD_LEGAL_HOLD_BASIS) ||
    'Article 17(3)(b) et (e) du RGPD — obligation légale et constatation, exercice ou défense de droits en justice (dossiers déjà transmis à un officier public ou notaire).';
  return { legalHoldYears, legalHoldBasis };
}
