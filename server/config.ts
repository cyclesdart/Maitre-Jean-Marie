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

export interface PostgresTargetIdentity {
  raw: string;
  protocol: string;
  username: string;
  hostname: string;
  port: string;
  database: string;
  normalizedIdentity: string;
  targetWithoutPassword: string;
  supabaseProjectRef?: string;
}

export function extractPostgresTargetIdentity(rawUrl: string): PostgresTargetIdentity {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  const protocol = parsed.protocol.toLowerCase();
  const username = decodeURIComponent(parsed.username || '');
  const hostname = parsed.hostname.toLowerCase();
  const port = parsed.port || '5432';
  const database = parsed.pathname.replace(/^\/+/, '');
  const normalizedIdentity = `${username.toLowerCase()}@${hostname}/${database}`;
  const targetWithoutPassword = `${username}@${hostname}:${port}${parsed.pathname}`;

  let supabaseProjectRef: string | undefined;
  if (hostname.endsWith('.pooler.supabase.com')) {
    const dotIndex = username.indexOf('.');
    if (dotIndex > 0 && dotIndex < username.length - 1) {
      supabaseProjectRef = username.slice(dotIndex + 1).toLowerCase();
    }
  } else {
    const directMatch = hostname.match(/^db\.([a-z0-9-]+)\.supabase\.co$/i);
    if (directMatch?.[1]) {
      supabaseProjectRef = directMatch[1].toLowerCase();
    }
  }

  return {
    raw: trimmed,
    protocol,
    username,
    hostname,
    port,
    database,
    normalizedIdentity,
    targetWithoutPassword,
    supabaseProjectRef,
  };
}

function parseSupabaseRefList(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function assertSafeTestDatabaseTarget(params: {
  nodeEnv: RuntimeEnv;
  appEnv?: string;
  stagingStrict?: boolean;
  testDatabaseUrl?: string;
  prodDatabaseUrl?: string;
  stagingDatabaseUrl?: string;
  migrationDatabaseUrl?: string;
  stagingMigrationDatabaseUrl?: string;
  protectedSupabaseRefs?: string;
  expectedTestSupabaseRef?: string;
  sqlitePath?: string;
}): void {
  const effectiveAppEnv = (params.appEnv ?? process.env.APP_ENV ?? '').trim().toLowerCase();
  const effectiveStagingStrict = params.stagingStrict ?? process.env.STAGING_STRICT === 'true';

  if (
    params.nodeEnv === 'production' ||
    effectiveAppEnv === 'staging' ||
    effectiveAppEnv === 'production' ||
    effectiveStagingStrict
  ) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : les tests destructifs sont strictement interdits en environnement staging ou production (NODE_ENV=production, APP_ENV=staging|production ou STAGING_STRICT=true).'
    );
  }

  if (params.nodeEnv !== 'test') return;

  if (params.testDatabaseUrl) {
    const trimmedTest = params.testDatabaseUrl.trim();
    let testIdentity: PostgresTargetIdentity;
    try {
      testIdentity = extractPostgresTargetIdentity(trimmedTest);
    } catch {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL est malformée et ne peut pas être validée.');
    }

    if (testIdentity.protocol !== 'postgres:' && testIdentity.protocol !== 'postgresql:') {
      throw new Error(
        'ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL doit utiliser le protocole postgres:// ou postgresql://.'
      );
    }

    const protectedTargets: Array<{ label: string; url?: string }> = [
      { label: 'DATABASE_URL', url: params.prodDatabaseUrl },
      { label: 'STAGING_DATABASE_URL', url: params.stagingDatabaseUrl },
      { label: 'MIGRATION_DATABASE_URL', url: params.migrationDatabaseUrl },
      { label: 'STAGING_MIGRATION_DATABASE_URL', url: params.stagingMigrationDatabaseUrl },
    ];

    for (const target of protectedTargets) {
      const candidate = target.url?.trim();
      if (!candidate) continue;
      if (trimmedTest === candidate) {
        throw new Error(`ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL pointe vers la même base que ${target.label}.`);
      }
      try {
        const candidateIdentity = extractPostgresTargetIdentity(candidate);
        if (testIdentity.normalizedIdentity === candidateIdentity.normalizedIdentity) {
          throw new Error(
            `ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL cible la même base que ${target.label} (port ou paramètres différents).`
          );
        }
        if (
          testIdentity.supabaseProjectRef &&
          candidateIdentity.supabaseProjectRef &&
          testIdentity.supabaseProjectRef === candidateIdentity.supabaseProjectRef
        ) {
          throw new Error(
            `ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL cible le même projet Supabase (${testIdentity.supabaseProjectRef}) que ${target.label}.`
          );
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('ISOLATION TESTS VIOLÉE')) {
          throw err;
        }
      }
    }

    const protectedRefs = parseSupabaseRefList(params.protectedSupabaseRefs ?? process.env.PROTECTED_SUPABASE_REFS);
    if (testIdentity.supabaseProjectRef && protectedRefs.has(testIdentity.supabaseProjectRef)) {
      throw new Error(
        `ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL cible un projet Supabase protégé (${testIdentity.supabaseProjectRef}) via PROTECTED_SUPABASE_REFS.`
      );
    }

    const expectedTestRef = (params.expectedTestSupabaseRef ?? process.env.EXPECTED_TEST_SUPABASE_REF ?? '')
      .trim()
      .toLowerCase();
    if (expectedTestRef) {
      if (!testIdentity.supabaseProjectRef) {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : EXPECTED_TEST_SUPABASE_REF (${expectedTestRef}) est défini mais aucun project ref Supabase n'a pu être extrait de TEST_DATABASE_URL.`
        );
      }
      if (testIdentity.supabaseProjectRef !== expectedTestRef) {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL cible le projet Supabase "${testIdentity.supabaseProjectRef}" au lieu de "${expectedTestRef}" (EXPECTED_TEST_SUPABASE_REF).`
        );
      }
    }

    if (/prod(uction)?/i.test(testIdentity.targetWithoutPassword)) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL semble cibler une base de production.');
    }
    if (/staging/i.test(testIdentity.targetWithoutPassword)) {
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

export function assertDestructiveTestEnvironmentSafe(
  testDatabaseUrl?: string,
  opts?: {
    nodeEnv?: string;
    appEnv?: string;
    stagingStrict?: boolean;
    prodDatabaseUrl?: string;
    stagingDatabaseUrl?: string;
    migrationDatabaseUrl?: string;
    stagingMigrationDatabaseUrl?: string;
    protectedSupabaseRefs?: string;
    expectedTestSupabaseRef?: string;
    sqlitePath?: string;
  }
): void {
  const nodeEnv = (opts?.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  const appEnv = (opts?.appEnv ?? process.env.APP_ENV ?? '').trim().toLowerCase();
  const stagingStrict = opts?.stagingStrict ?? process.env.STAGING_STRICT === 'true';

  if (nodeEnv === 'production' || appEnv === 'staging' || appEnv === 'production' || stagingStrict) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : les tests destructifs sont strictement interdits lorsque NODE_ENV=production, APP_ENV=staging|production ou STAGING_STRICT=true.'
    );
  }

  assertSafeTestDatabaseTarget({
    nodeEnv: 'test',
    appEnv,
    stagingStrict,
    testDatabaseUrl,
    prodDatabaseUrl: opts?.prodDatabaseUrl ?? process.env.DATABASE_URL?.trim(),
    stagingDatabaseUrl: opts?.stagingDatabaseUrl ?? process.env.STAGING_DATABASE_URL?.trim(),
    migrationDatabaseUrl: opts?.migrationDatabaseUrl ?? process.env.MIGRATION_DATABASE_URL?.trim(),
    stagingMigrationDatabaseUrl: opts?.stagingMigrationDatabaseUrl ?? process.env.STAGING_MIGRATION_DATABASE_URL?.trim(),
    protectedSupabaseRefs: opts?.protectedSupabaseRefs ?? process.env.PROTECTED_SUPABASE_REFS,
    expectedTestSupabaseRef: opts?.expectedTestSupabaseRef ?? process.env.EXPECTED_TEST_SUPABASE_REF,
    sqlitePath: opts?.sqlitePath,
  });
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
        stagingMigrationDatabaseUrl: process.env.STAGING_MIGRATION_DATABASE_URL?.trim(),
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

export type ClamavTlsState = 'unconfigured' | 'disabled' | 'misconfigured' | 'enabled';

export interface ClamavConfig {
  configured: boolean;
  tlsState?: ClamavTlsState;
  tlsError?: string;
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

export function redactClamavSecrets(message: string, secrets: Array<string | undefined> = []): string {
  let sanitized = message.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[CLAMAV_TLS_KEY_REDACTED]'
  );
  for (const secret of secrets) {
    if (!secret) continue;
    const trimmed = secret.trim();
    if (!trimmed) continue;
    const expanded = trimmed.replace(/\\n/g, '\n');
    for (const variant of new Set([secret, trimmed, expanded])) {
      if (variant.length >= 4 && sanitized.includes(variant)) {
        sanitized = sanitized.split(variant).join('[CLAMAV_TLS_KEY_REDACTED]');
      }
    }
  }
  return sanitized;
}

function hasPemEnvelope(raw: string): boolean {
  const normalized = raw.trim().replace(/\\n/g, '\n');
  return /-----BEGIN [A-Z0-9 ]+-----/.test(normalized) && /-----END [A-Z0-9 ]+-----/.test(normalized);
}

export function getClamavConfig(opts?: {
  env?: Record<string, string | undefined>;
  strictSecurity?: boolean;
}): ClamavConfig {
  const sourceEnv = opts?.env ?? process.env;
  const strict = opts?.strictSecurity ?? isStrictSecurityEnv();
  const runtimeEnv: RuntimeEnv = strict
    ? 'production'
    : (sourceEnv.NODE_ENV || '').toLowerCase() === 'test'
      ? 'test'
      : 'development';

  const readOpt = (key: string) => sanitizeOptionalEnvInDev(sourceEnv[key], { strict, env: runtimeEnv });

  const socketPath = readOpt('CLAMAV_SOCKET');
  const host = readOpt('CLAMAV_HOST');
  const port = parsePositiveIntEnv(sourceEnv.CLAMAV_PORT, 3310, 1);
  const timeoutMs = parsePositiveIntEnv(sourceEnv.CLAMAV_TIMEOUT_MS, 15000, 100);
  const tlsRaw = sourceEnv.CLAMAV_TLS?.trim().toLowerCase();
  const tlsRejectRaw = sourceEnv.CLAMAV_TLS_REJECT_UNAUTHORIZED?.trim().toLowerCase();
  const tlsCa = readOpt('CLAMAV_TLS_CA');
  const tlsCaPath = readOpt('CLAMAV_TLS_CA_PATH');
  const tlsCert = readOpt('CLAMAV_TLS_CERT');
  const tlsKey = readOpt('CLAMAV_TLS_KEY');
  const tlsServername = readOpt('CLAMAV_TLS_SERVERNAME');

  const tlsBoolValid = !tlsRaw || tlsRaw === 'true' || tlsRaw === 'false';
  const tlsRejectBoolValid = !tlsRejectRaw || tlsRejectRaw === 'true' || tlsRejectRaw === 'false';
  const tls = tlsRaw === 'true';
  const tlsRejectUnauthorized = tlsRejectRaw !== 'false';
  const hasTlsOptions = Boolean(tlsCa || tlsCaPath || tlsCert || tlsKey || tlsServername);

  let tlsState: ClamavTlsState = 'unconfigured';
  let tlsError: string | undefined;

  if (!tlsBoolValid) {
    tlsState = 'misconfigured';
    tlsError = `Configuration TLS ClamAV invalide : CLAMAV_TLS doit être "true" ou "false" (reçu "${tlsRaw}").`;
  } else if (!tlsRejectBoolValid) {
    tlsState = 'misconfigured';
    tlsError = `Configuration TLS ClamAV invalide : CLAMAV_TLS_REJECT_UNAUTHORIZED doit être "true" ou "false".`;
  } else if (!socketPath && !host) {
    if (tls || tlsRejectRaw === 'false' || hasTlsOptions) {
      tlsState = 'misconfigured';
      tlsError = 'Configuration TLS ClamAV incohérente : options CLAMAV_TLS_* définies sans CLAMAV_HOST.';
    } else {
      tlsState = 'unconfigured';
    }
  } else if (socketPath) {
    if (tls || tlsRejectRaw === 'false' || hasTlsOptions) {
      tlsState = 'misconfigured';
      tlsError = 'Configuration TLS ClamAV incohérente : TLS ne s’applique pas à un socket Unix CLAMAV_SOCKET.';
    } else {
      tlsState = 'disabled';
    }
  } else if (host) {
    if (tlsRejectRaw === 'false' && strict) {
      tlsState = 'misconfigured';
      tlsError =
        'Configuration TLS ClamAV invalide : CLAMAV_TLS_REJECT_UNAUTHORIZED=false est strictement interdit en staging/production.';
    } else if (!tls) {
      if (hasTlsOptions) {
        tlsState = 'misconfigured';
        tlsError =
          'Configuration TLS ClamAV incohérente : certificats/CA/servername TLS fournis sans CLAMAV_TLS=true (aucune dégradation non chiffrée autorisée).';
      } else if (strict) {
        tlsState = 'misconfigured';
        tlsError =
          'Configuration TLS ClamAV invalide : CLAMAV_TLS=true est obligatoire en staging/production lorsque CLAMAV_HOST est configuré.';
      } else {
        tlsState = 'disabled';
      }
    } else {
      if (Boolean(tlsCert) !== Boolean(tlsKey)) {
        tlsState = 'misconfigured';
        tlsError =
          'Configuration mTLS ClamAV incomplète : CLAMAV_TLS_CERT et CLAMAV_TLS_KEY doivent être configurés ensemble.';
      } else if (tlsCa && !hasPemEnvelope(tlsCa)) {
        tlsState = 'misconfigured';
        tlsError = 'Configuration TLS ClamAV invalide : CLAMAV_TLS_CA ne contient pas un certificat PEM valide.';
      } else if (tlsCert && !hasPemEnvelope(tlsCert)) {
        tlsState = 'misconfigured';
        tlsError = 'Configuration mTLS ClamAV invalide : CLAMAV_TLS_CERT ne contient pas un certificat PEM valide.';
      } else if (tlsKey && !hasPemEnvelope(tlsKey)) {
        tlsState = 'misconfigured';
        tlsError = 'Configuration mTLS ClamAV invalide : CLAMAV_TLS_KEY ne contient pas une clé privée PEM valide.';
      } else if (tlsCaPath) {
        const resolvedCa = path.resolve(tlsCaPath);
        if (!fs.existsSync(resolvedCa) || !fs.statSync(resolvedCa).isFile()) {
          tlsState = 'misconfigured';
          tlsError = `Configuration TLS ClamAV invalide : fichier CLAMAV_TLS_CA_PATH introuvable (${resolvedCa}).`;
        } else {
          tlsState = 'enabled';
        }
      } else {
        tlsState = 'enabled';
      }
    }
  }

  if (tlsError) {
    tlsError = redactClamavSecrets(tlsError, [tlsKey]);
  }

  if (strict && tlsState === 'misconfigured') {
    throw new Error(`ERREUR FATALE DÉMARRAGE : ${tlsError}`);
  }

  const configured = Boolean(socketPath || (host && Number.isFinite(port) && port > 0));
  return {
    configured,
    tlsState,
    tlsError,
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
