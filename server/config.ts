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
  const appEnv = getAppEnvironment();
  return (
    getRuntimeEnv() === 'production' ||
    appEnv === 'staging' ||
    appEnv === 'production' ||
    process.env.STAGING_STRICT === 'true'
  );
}

export function isDemoOrSeedBlockedEnv(): boolean {
  const runtimeEnv = getRuntimeEnv();
  const appEnv = getAppEnvironment();
  return (
    runtimeEnv === 'production' ||
    appEnv === 'production' ||
    appEnv === 'staging' ||
    process.env.STAGING_STRICT === 'true'
  );
}

export function getTrustProxyConfig(): boolean | number | string {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw) return 1;
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0') return false;
  if (lower === 'true') return true;
  if (/^\d+$/.test(raw)) {
    const hops = Number.parseInt(raw, 10);
    return Number.isFinite(hops) && hops >= 0 ? hops : 1;
  }
  return raw;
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

export const AUTHORIZED_TEST_SUPABASE_REF = 'afugxnknltuphtmhpdwn';
export const KNOWN_STAGING_SUPABASE_REF = 'viubgqcafpvmbkxprcxv';
export const BUILTIN_PROTECTED_SUPABASE_REFS = [KNOWN_STAGING_SUPABASE_REF] as const;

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

  if (!supabaseProjectRef) {
    const optParam = parsed.searchParams.get('options') || '';
    const projectMatch = optParam.match(/project=([a-z0-9-]+)/i) || parsed.searchParams.get('project')?.match(/^([a-z0-9-]+)$/i);
    if (projectMatch?.[1]) {
      supabaseProjectRef = projectMatch[1].toLowerCase();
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

export function getAllProtectedSupabaseRefs(extraRaw?: string, extraUrls?: Array<string | undefined>): Set<string> {
  const refs = new Set<string>(BUILTIN_PROTECTED_SUPABASE_REFS);
  for (const r of parseSupabaseRefList(process.env.PROTECTED_SUPABASE_REFS)) {
    refs.add(r);
  }
  for (const r of parseSupabaseRefList(extraRaw)) {
    refs.add(r);
  }
  const prodRef = process.env.PRODUCTION_SUPABASE_REF?.trim().toLowerCase();
  if (prodRef) refs.add(prodRef);
  const stagingRef = process.env.STAGING_SUPABASE_REF?.trim().toLowerCase();
  if (stagingRef) refs.add(stagingRef);

  for (const url of extraUrls ?? []) {
    const candidate = url?.trim();
    if (!candidate) continue;
    try {
      const id = extractPostgresTargetIdentity(candidate);
      if (id.supabaseProjectRef) {
        refs.add(id.supabaseProjectRef);
      }
    } catch {
      // ignore unparseable auxiliary URLs during protected ref collection
    }
  }
  return refs;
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
  requireStrictDestructiveGuards?: boolean;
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

    if (!testIdentity.database) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL ne spécifie aucun nom de base identifiable.');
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
        throw new Error(
          `ISOLATION TESTS VIOLÉE : impossible de comparer TEST_DATABASE_URL à ${target.label} (URL protégée non analysable).`
        );
      }
    }

    const explicitProtectedRefs = parseSupabaseRefList(params.protectedSupabaseRefs ?? process.env.PROTECTED_SUPABASE_REFS);
    const allProtectedRefs = getAllProtectedSupabaseRefs(params.protectedSupabaseRefs);

    if (params.requireStrictDestructiveGuards) {
      if (explicitProtectedRefs.size === 0 || !explicitProtectedRefs.has(KNOWN_STAGING_SUPABASE_REF)) {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : PROTECTED_SUPABASE_REFS est obligatoire et doit contenir la référence staging protégée (${KNOWN_STAGING_SUPABASE_REF}).`
        );
      }
    }

    if (testIdentity.supabaseProjectRef && allProtectedRefs.has(testIdentity.supabaseProjectRef)) {
      throw new Error(
        `ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL cible un projet Supabase protégé (${testIdentity.supabaseProjectRef}) via PROTECTED_SUPABASE_REFS.`
      );
    }

    const expectedTestRef = (params.expectedTestSupabaseRef ?? process.env.EXPECTED_TEST_SUPABASE_REF ?? '')
      .trim()
      .toLowerCase();

    if (params.requireStrictDestructiveGuards) {
      if (!expectedTestRef) {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : EXPECTED_TEST_SUPABASE_REF est obligatoire et doit valoir "${AUTHORIZED_TEST_SUPABASE_REF}" pour tout test PG destructif.`
        );
      }
      if (expectedTestRef !== AUTHORIZED_TEST_SUPABASE_REF) {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : EXPECTED_TEST_SUPABASE_REF ("${expectedTestRef}") ne correspond pas au projet de test autorisé "${AUTHORIZED_TEST_SUPABASE_REF}".`
        );
      }
    }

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
    requireStrictDestructiveGuards?: boolean;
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

  if (nodeEnv !== 'test') {
    throw new Error('ISOLATION TESTS VIOLÉE : NODE_ENV=test est obligatoire pour exécuter les tests destructifs.');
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
    requireStrictDestructiveGuards: opts?.requireStrictDestructiveGuards ?? Boolean(testDatabaseUrl),
  });
}

export function assertSafeMigrationTarget(params: {
  action: 'up' | 'down' | 'status';
  connectionString?: string;
  nodeEnv?: string;
  appEnv?: string;
  allowStagingRollback?: boolean;
}): void {
  const nodeEnv = (params.nodeEnv ?? process.env.NODE_ENV ?? 'development').trim().toLowerCase();
  const appEnv = (params.appEnv ?? process.env.APP_ENV ?? nodeEnv).trim().toLowerCase();
  const rawUrl = params.connectionString?.trim();
  const strictTargetEnv = appEnv === 'staging' || appEnv === 'production';

  if (!rawUrl && strictTargetEnv) {
    throw new Error('GARDE-FOU MIGRATION : une URL PostgreSQL explicite est obligatoire en staging/production.');
  }

  if (rawUrl) {
    let identity: PostgresTargetIdentity;
    try {
      identity = extractPostgresTargetIdentity(rawUrl);
    } catch {
      throw new Error('GARDE-FOU MIGRATION : URL PostgreSQL cible malformée et non identifiable.');
    }

    const protectedRefs = getAllProtectedSupabaseRefs();
    if (nodeEnv === 'test' && identity.supabaseProjectRef && protectedRefs.has(identity.supabaseProjectRef)) {
      throw new Error(
        `GARDE-FOU MIGRATION : exécution en NODE_ENV=test interdite sur un projet Supabase protégé (${identity.supabaseProjectRef}).`
      );
    }

    // Fail closed: a staging/production migration must identify the Supabase project
    // and match the reference explicitly assigned to that environment.
    if (strictTargetEnv && !identity.supabaseProjectRef) {
      throw new Error('GARDE-FOU MIGRATION : impossible d’identifier le projet Supabase cible en staging/production.');
    }

    if (appEnv === 'staging') {
      const stagingRef = (process.env.STAGING_SUPABASE_REF || KNOWN_STAGING_SUPABASE_REF).trim().toLowerCase();
      if (stagingRef !== KNOWN_STAGING_SUPABASE_REF || identity.supabaseProjectRef !== stagingRef) {
        throw new Error(
          `GARDE-FOU MIGRATION : cible staging refusée (référence attendue ${KNOWN_STAGING_SUPABASE_REF}, reçue ${identity.supabaseProjectRef || 'inconnue'}).`
        );
      }
    }

    // A production rollback is forbidden independently of whether the production
    // project ref has been configured; fail closed with the destructive-action reason.
    if (params.action === 'down' && appEnv === 'production') {
      throw new Error('GARDE-FOU MIGRATION : migrate:down est strictement interdit sur la base de production.');
    }

    if (appEnv === 'production') {
      const prodRef = (process.env.PRODUCTION_SUPABASE_REF || '').trim().toLowerCase();
      if (!prodRef || prodRef === KNOWN_STAGING_SUPABASE_REF || prodRef === AUTHORIZED_TEST_SUPABASE_REF) {
        throw new Error('GARDE-FOU MIGRATION : PRODUCTION_SUPABASE_REF doit être configurée avec la référence de production réelle.');
      }
      if (identity.supabaseProjectRef !== prodRef) {
        throw new Error(
          `GARDE-FOU MIGRATION : cible production refusée (référence attendue ${prodRef}, reçue ${identity.supabaseProjectRef || 'inconnue'}).`
        );
      }
    }

    if (params.action === 'down') {
      const prodRef = process.env.PRODUCTION_SUPABASE_REF?.trim().toLowerCase();
      if (prodRef && identity.supabaseProjectRef === prodRef) {
        throw new Error('GARDE-FOU MIGRATION : migrate:down est strictement interdit sur la base de production.');
      }
      const allowStagingRollback = params.allowStagingRollback ?? process.env.ALLOW_STAGING_ROLLBACK === 'true';
      if (
        (appEnv === 'staging' || identity.supabaseProjectRef === KNOWN_STAGING_SUPABASE_REF) &&
        !allowStagingRollback
      ) {
        throw new Error(
          'GARDE-FOU MIGRATION : migrate:down bloqué sur staging (exige une validation explicite ALLOW_STAGING_ROLLBACK=true hors CI).'
        );
      }
    }
  } else if (params.action === 'down' && (appEnv === 'production' || appEnv === 'staging')) {
    throw new Error('GARDE-FOU MIGRATION : migrate:down sans cible explicite interdit en staging/production.');
  }
}

export async function verifyPgServerTestTargetIdentity(
  pgDb: {
    dialect: string;
    queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  },
  rawTestUrl: string
): Promise<{ dbName: string; dbUser: string; projectRef: string }> {
  if (pgDb.dialect !== 'postgres') {
    throw new Error('ISOLATION TESTS VIOLÉE : verifyPgServerTestTargetIdentity exige une connexion PostgreSQL.');
  }
  const identity = extractPostgresTargetIdentity(rawTestUrl);
  const expectedRef = (process.env.EXPECTED_TEST_SUPABASE_REF || '').trim().toLowerCase();
  if (expectedRef !== AUTHORIZED_TEST_SUPABASE_REF || identity.supabaseProjectRef !== AUTHORIZED_TEST_SUPABASE_REF) {
    throw new Error(
      `ISOLATION TESTS VIOLÉE : identité projet attendue "${AUTHORIZED_TEST_SUPABASE_REF}", reçue "${identity.supabaseProjectRef || 'inconnue'}".`
    );
  }
  const meta = await pgDb.queryOne<{
    db_name: string;
    db_user: string;
    app_name: string | null;
    pg_version: string;
  }>(
    "SELECT current_database() AS db_name, current_user AS db_user, current_setting('application_name', true) AS app_name, version() AS pg_version"
  );
  if (!meta || !meta.db_name || !meta.db_user) {
    throw new Error('ISOLATION TESTS VIOLÉE : impossible de vérifier l’identité du serveur PostgreSQL cible.');
  }
  const combined = `${meta.db_name} ${meta.db_user} ${meta.app_name || ''}`.toLowerCase();
  if (/staging|prod(uction)?/.test(combined) || combined.includes(KNOWN_STAGING_SUPABASE_REF)) {
    throw new Error(
      `ISOLATION TESTS VIOLÉE : métadonnées serveur PostgreSQL suspectes (${meta.db_user}@${meta.db_name}). Abandon immédiat.`
    );
  }
  // Optional database-level environment marker table check (fail-closed if tagged staging/production)
  const markerExists = await pgDb.queryOne<{ present: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'lrp_environment_guard') AS present"
  );
  if (markerExists?.present) {
    const marker = await pgDb.queryOne<{ env_name: string; project_ref: string | null }>(
      'SELECT env_name, project_ref FROM public.lrp_environment_guard LIMIT 1'
    );
    if (
      marker &&
      (marker.env_name.toLowerCase() !== 'test' ||
        (marker.project_ref && marker.project_ref.toLowerCase() !== AUTHORIZED_TEST_SUPABASE_REF))
    ) {
      throw new Error(
        `ISOLATION TESTS VIOLÉE : table lrp_environment_guard protège cet environnement (${marker.env_name} / ${marker.project_ref || 'non défini'}).`
      );
    }
  }
  return {
    dbName: String(meta.db_name),
    dbUser: String(meta.db_user),
    projectRef: identity.supabaseProjectRef,
  };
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
      assertDestructiveTestEnvironmentSafe(testPg, {
        nodeEnv: env,
        prodDatabaseUrl: process.env.DATABASE_URL?.trim(),
        stagingDatabaseUrl: process.env.STAGING_DATABASE_URL?.trim(),
        migrationDatabaseUrl: process.env.MIGRATION_DATABASE_URL?.trim(),
        stagingMigrationDatabaseUrl: process.env.STAGING_MIGRATION_DATABASE_URL?.trim(),
        requireStrictDestructiveGuards: true,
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
  const tlsRaw = readOpt('CLAMAV_TLS')?.toLowerCase();
  const tlsRejectRaw = readOpt('CLAMAV_TLS_REJECT_UNAUTHORIZED')?.toLowerCase();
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

export interface StorageOutboxConfig {
  batchSize: number;
  maxAttempts: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  lockTimeoutMs: number;
}

export function getStorageOutboxConfig(): StorageOutboxConfig {
  return {
    batchSize: Math.min(200, parsePositiveIntEnv(process.env.STORAGE_OUTBOX_BATCH_SIZE, 25, 1)),
    maxAttempts: Math.min(50, parsePositiveIntEnv(process.env.STORAGE_OUTBOX_MAX_ATTEMPTS, 5, 1)),
    baseBackoffMs: parsePositiveIntEnv(process.env.STORAGE_OUTBOX_BASE_BACKOFF_MS, 1000, 50),
    maxBackoffMs: parsePositiveIntEnv(process.env.STORAGE_OUTBOX_MAX_BACKOFF_MS, 300000, 500),
    lockTimeoutMs: parsePositiveIntEnv(process.env.STORAGE_OUTBOX_LOCK_TIMEOUT_MS, 60000, 1000),
  };
}

export function redactStorageErrorMessage(err: unknown, extraSecrets: Array<string | undefined> = []): string {
  const rawMsg = err instanceof Error ? err.message : String(err || 'Erreur stockage inconnue');
  let sanitized = rawMsg
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/([?&](?:X-Amz-Credential|X-Amz-Signature|X-Amz-Security-Token|AWSAccessKeyId|Signature|token|secret|password|key)=)[^&\s'"]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+):([^@\s/]+)@/gi, '$1[REDACTED]:[REDACTED]@')
    .replace(/(SCW[A-Z0-9]{10,}|AKIA[A-Z0-9]{10,}|ASIA[A-Z0-9]{10,})/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED_TOKEN]')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');

  const secretsToScrub = [
    ...extraSecrets,
    process.env.S3_ACCESS_KEY_ID,
    process.env.S3_SECRET_ACCESS_KEY,
    process.env.DATABASE_URL,
    process.env.MIGRATION_DATABASE_URL,
    process.env.TEST_DATABASE_URL,
    process.env.SESSION_SECRET,
    process.env.DOC_ENCRYPTION_MASTER_KEY,
    process.env.GEMINI_API_KEY,
  ];

  for (const secret of secretsToScrub) {
    if (!secret) continue;
    const trimmed = secret.trim();
    if (trimmed.length >= 6 && sanitized.includes(trimmed)) {
      sanitized = sanitized.split(trimmed).join('[REDACTED]');
    }
  }

  return sanitized.slice(0, 500);
}

