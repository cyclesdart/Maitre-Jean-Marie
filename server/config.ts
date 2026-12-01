import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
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
/**
 * Projet Supabase `lrp-production` : la PRODUCTION (décision du 2026-12-01). Il n'y a plus de projet staging.
 * Ce projet est protégé en dur contre tout test destructif, et toute migration qui le vise exige APP_ENV=production.
 */
export const KNOWN_PRODUCTION_SUPABASE_REF = 'viubgqcafpvmbkxprcxv';
/**
 * @deprecated Ancien nom (ce projet s'appelait « staging » avant d'être désigné production). Même valeur que
 * KNOWN_PRODUCTION_SUPABASE_REF, conservé pour ne pas casser les imports existants. Ne pas l'utiliser dans du code neuf.
 */
export const KNOWN_STAGING_SUPABASE_REF = KNOWN_PRODUCTION_SUPABASE_REF;
export const BUILTIN_PROTECTED_SUPABASE_REFS = [KNOWN_PRODUCTION_SUPABASE_REF] as const;

// ---------------------------------------------------------------------------
// PostgreSQL target URL parsing
// ---------------------------------------------------------------------------

/**
 * Query parameters accepted in a PostgreSQL target URL; anything else is rejected. node-postgres
 * honours connection overrides passed as query parameters (e.g. `?host=`, `?port=`, `?user=`),
 * which would make the client connect somewhere other than the host the identity checks inspect.
 *  - TLS: sslmode, ssl, sslrootcert, sslcert, sslkey, uselibpqcompat (consumed by buildPgPoolConfig)
 *  - Supabase: options (project=<ref>), project, pgbouncer (transaction pooler flag)
 *  - libpq client: application_name, connect_timeout
 */
export const ALLOWED_POSTGRES_URL_PARAMS: ReadonlySet<string> = new Set([
  'sslmode',
  'ssl',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'uselibpqcompat',
  'options',
  'project',
  'pgbouncer',
  'application_name',
  'connect_timeout',
]);

const POSTGRES_URL_ERROR = 'URL PostgreSQL invalide';
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const DNS_HOSTNAME = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;
const MAX_PG_IDENTIFIER_BYTES = 63;

export interface PostgresTargetIdentity {
  protocol: string;
  username: string;
  /** Lower-cased DNS name, canonical dotted IPv4, or compressed IPv6 without brackets. */
  hostname: string;
  port: string;
  /** False when the URL omits the port (node-postgres then falls back to the PGPORT variable). */
  explicitPort: boolean;
  /** False when the URL omits the user (node-postgres then falls back to PGUSER or the OS user). */
  explicitUser: boolean;
  /** Decoded database name. */
  database: string;
  /** Logical database identity used for anti-collision checks (user and port ignored, except the Supabase project ref). */
  databaseIdentity: string;
  /** Full connection identity for display and naming checks; never contains a password. */
  connectionIdentity: string;
  supabaseProjectRef?: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(`${POSTGRES_URL_ERROR} : encodage pourcent invalide.`);
  }
}

function normalizePostgresHost(rawHost: string): string {
  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    const v6 = rawHost.slice(1, -1).toLowerCase();
    if (!net.isIPv6(v6)) throw new Error(`${POSTGRES_URL_ERROR} : adresse IPv6 invalide.`);
    return v6;
  }
  const host = rawHost.toLowerCase();
  if (!host) throw new Error(`${POSTGRES_URL_ERROR} : hôte absent.`);
  if (net.isIPv4(host)) return host;
  // Shorthand, octal, hex or integer IPv4 spellings (127.1, 0x7f000001, 2130706433) are refused:
  // they would defeat both the loopback check and the anti-collision comparison.
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/.test(host) || /(^|\.)0x/.test(host)) {
    throw new Error(`${POSTGRES_URL_ERROR} : adresse IPv4 non canonique refusée.`);
  }
  if (!DNS_HOSTNAME.test(host)) throw new Error(`${POSTGRES_URL_ERROR} : nom d’hôte invalide.`);
  return host;
}

/**
 * Strict parser for PostgreSQL target URLs. Error messages never echo the URL (it may carry a
 * password); at most they name an offending query-parameter key.
 */
export function extractPostgresTargetIdentity(rawUrl: string): PostgresTargetIdentity {
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed) || /\s/.test(trimmed)) {
    throw new Error(`${POSTGRES_URL_ERROR} : vide ou contenant des caractères de contrôle ou des espaces.`);
  }
  if (trimmed.includes('#')) {
    throw new Error(`${POSTGRES_URL_ERROR} : les fragments (#) sont interdits.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${POSTGRES_URL_ERROR} : syntaxe non analysable.`);
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error(`${POSTGRES_URL_ERROR} : seuls postgres:// et postgresql:// sont acceptés.`);
  }

  const hostname = normalizePostgresHost(parsed.hostname);
  const port = parsed.port || '5432';
  const portNumber = Number(port);
  if (!/^\d+$/.test(port) || portNumber < 1 || portNumber > 65535) {
    throw new Error(`${POSTGRES_URL_ERROR} : port invalide.`);
  }

  const username = safeDecode(parsed.username || '');
  if (CONTROL_CHARS.test(username)) throw new Error(`${POSTGRES_URL_ERROR} : utilisateur invalide.`);

  // Exactly one path segment: "/<database>". Rejects "", "/", "//db", "/db/extra".
  const rawPath = parsed.pathname;
  if (!rawPath.startsWith('/') || rawPath.length < 2 || rawPath.slice(1).includes('/')) {
    throw new Error(`${POSTGRES_URL_ERROR} : chemin de base absent ou ambigu.`);
  }
  const database = safeDecode(rawPath.slice(1));
  if (
    !database ||
    CONTROL_CHARS.test(database) ||
    database.includes('/') ||
    Buffer.byteLength(database, 'utf8') > MAX_PG_IDENTIFIER_BYTES
  ) {
    throw new Error(`${POSTGRES_URL_ERROR} : nom de base invalide après décodage.`);
  }

  const seenParams = new Set<string>();
  for (const [key, value] of parsed.searchParams) {
    if (!ALLOWED_POSTGRES_URL_PARAMS.has(key)) {
      throw new Error(`${POSTGRES_URL_ERROR} : paramètre de requête non autorisé (${key.replace(/[^a-z0-9_]/gi, '?')}).`);
    }
    if (seenParams.has(key)) throw new Error(`${POSTGRES_URL_ERROR} : paramètre de requête dupliqué (${key}).`);
    seenParams.add(key);
    if (CONTROL_CHARS.test(value)) throw new Error(`${POSTGRES_URL_ERROR} : valeur de paramètre invalide (${key}).`);
  }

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

  const displayHost = hostname.includes(':') ? `[${hostname}]` : hostname;
  return {
    protocol,
    username,
    hostname,
    port,
    explicitPort: parsed.port !== '',
    explicitUser: username !== '',
    database,
    databaseIdentity: supabaseProjectRef ? `supabase:${supabaseProjectRef}/${database}` : `${hostname}/${database}`,
    connectionIdentity: `${username}@${displayHost}:${port}/${database}`,
    supabaseProjectRef,
  };
}

// ---------------------------------------------------------------------------
// Explicit guard configuration (read once from the environment, then passed as a value)
// ---------------------------------------------------------------------------

export type TestDatabaseMode = 'supabase' | 'ephemeral';

export interface TestDatabaseGuardContext {
  readonly nodeEnv: string;
  readonly appEnv: string;
  readonly stagingStrict: boolean;
  readonly testDatabaseUrl?: string;
  readonly prodDatabaseUrl?: string;
  readonly stagingDatabaseUrl?: string;
  readonly migrationDatabaseUrl?: string;
  readonly stagingMigrationDatabaseUrl?: string;
  readonly productionMigrationDatabaseUrl?: string;
  readonly protectedSupabaseRefs: string;
  readonly productionSupabaseRef?: string;
  readonly stagingSupabaseRef?: string;
  readonly expectedTestSupabaseRef: string;
  readonly mode: TestDatabaseMode;
  /** Instance confirmation secret for the ephemeral mode (TEST_DATABASE_EPHEMERAL_TOKEN). */
  readonly ephemeralInstanceToken?: string;
  /** PGPORT from the environment: node-postgres uses it whenever the URL omits the port. */
  readonly ambientPgPort?: string;
  /** PGUSER from the environment: node-postgres uses it whenever the URL omits the user. */
  readonly ambientPgUser?: string;
}

/**
 * The only place the destructive-test guards read the environment. The returned object is frozen;
 * every guard below takes it (or explicit parameters) as input, so changing process.env afterwards
 * cannot switch a guard's mode.
 */
export function loadTestDatabaseGuardContext(
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides: Partial<TestDatabaseGuardContext> = {}
): TestDatabaseGuardContext {
  const read = (key: string): string | undefined => {
    const value = env[key]?.trim();
    return value ? value : undefined;
  };
  const rawMode = (env.TEST_DATABASE_EPHEMERAL ?? '').trim().toLowerCase();
  if (rawMode !== '' && rawMode !== 'true' && rawMode !== 'false') {
    throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL doit valoir "true", "false" ou être vide.');
  }
  const context: TestDatabaseGuardContext = {
    nodeEnv: (read('NODE_ENV') ?? '').toLowerCase(),
    appEnv: (read('APP_ENV') ?? '').toLowerCase(),
    stagingStrict: env.STAGING_STRICT === 'true',
    testDatabaseUrl: read('TEST_DATABASE_URL'),
    prodDatabaseUrl: read('DATABASE_URL'),
    stagingDatabaseUrl: read('STAGING_DATABASE_URL'),
    migrationDatabaseUrl: read('MIGRATION_DATABASE_URL'),
    stagingMigrationDatabaseUrl: read('STAGING_MIGRATION_DATABASE_URL'),
    productionMigrationDatabaseUrl: read('PRODUCTION_MIGRATION_DATABASE_URL'),
    protectedSupabaseRefs: read('PROTECTED_SUPABASE_REFS') ?? '',
    productionSupabaseRef: read('PRODUCTION_SUPABASE_REF')?.toLowerCase(),
    stagingSupabaseRef: read('STAGING_SUPABASE_REF')?.toLowerCase(),
    expectedTestSupabaseRef: (read('EXPECTED_TEST_SUPABASE_REF') ?? '').toLowerCase(),
    mode: rawMode === 'true' ? 'ephemeral' : 'supabase',
    ephemeralInstanceToken: read('TEST_DATABASE_EPHEMERAL_TOKEN'),
    ambientPgPort: read('PGPORT'),
    ambientPgUser: read('PGUSER'),
    ...overrides,
  };
  return Object.freeze(context);
}

// ---------------------------------------------------------------------------
// Ephemeral PostgreSQL mode
// ---------------------------------------------------------------------------

/**
 * A loopback host and the lrp_ephemeral_* name are necessary but NOT sufficient: "localhost" can be
 * an SSH tunnel or port-forward to a remote server, and a database can be given any name. The
 * ephemeral mode therefore also requires an explicit instance confirmation, provisioned once on a
 * freshly created, empty database (see provisionEphemeralTestDatabaseMarker): a single row in
 * public.lrp_environment_guard binding the SHA-256 of TEST_DATABASE_EPHEMERAL_TOKEN to the server's
 * pg_control_system().system_identifier. In CI the database is a job-scoped service container.
 */
export const EPHEMERAL_TEST_DB_NAME_PATTERN = /^lrp_ephemeral_[a-z0-9_]+$/;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);
const EPHEMERAL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

export function assertEphemeralTestDatabaseIdentity(
  identity: PostgresTargetIdentity,
  params: { expectedTestSupabaseRef: string; ephemeralInstanceToken?: string }
): void {
  if (!LOOPBACK_HOSTS.has(identity.hostname)) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL=true exige un hôte loopback (localhost, 127.0.0.1, ::1).'
    );
  }
  if (identity.supabaseProjectRef) {
    throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL=true ne peut pas cibler un projet Supabase.');
  }
  if (!EPHEMERAL_TEST_DB_NAME_PATTERN.test(identity.database)) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL=true exige une base dédiée nommée lrp_ephemeral_<suffixe>.'
    );
  }
  if (params.expectedTestSupabaseRef.trim()) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL=true est incompatible avec EXPECTED_TEST_SUPABASE_REF (cible Supabase distante).'
    );
  }
  if (!params.ephemeralInstanceToken || !EPHEMERAL_TOKEN_PATTERN.test(params.ephemeralInstanceToken)) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL=true exige TEST_DATABASE_EPHEMERAL_TOKEN (confirmation explicite de l’instance, 32 caractères [A-Za-z0-9_-] minimum).'
    );
  }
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

export function collectProtectedSupabaseRefs(params: {
  protectedSupabaseRefs?: string;
  productionSupabaseRef?: string;
  stagingSupabaseRef?: string;
  extraUrls?: Array<string | undefined>;
}): Set<string> {
  const refs = new Set<string>(BUILTIN_PROTECTED_SUPABASE_REFS);
  for (const r of parseSupabaseRefList(params.protectedSupabaseRefs)) refs.add(r);
  if (params.productionSupabaseRef?.trim()) refs.add(params.productionSupabaseRef.trim().toLowerCase());
  if (params.stagingSupabaseRef?.trim()) refs.add(params.stagingSupabaseRef.trim().toLowerCase());
  for (const url of params.extraUrls ?? []) {
    const candidate = url?.trim();
    if (!candidate) continue;
    try {
      const id = extractPostgresTargetIdentity(candidate);
      if (id.supabaseProjectRef) refs.add(id.supabaseProjectRef);
    } catch {
      // ignore unparseable auxiliary URLs during protected ref collection
    }
  }
  return refs;
}

/** Environment-reading variant, kept for the migration CLI guard (assertSafeMigrationTarget). */
export function getAllProtectedSupabaseRefs(extraRaw?: string, extraUrls?: Array<string | undefined>): Set<string> {
  const refs = collectProtectedSupabaseRefs({
    protectedSupabaseRefs: process.env.PROTECTED_SUPABASE_REFS,
    productionSupabaseRef: process.env.PRODUCTION_SUPABASE_REF,
    stagingSupabaseRef: process.env.STAGING_SUPABASE_REF,
    extraUrls,
  });
  for (const r of parseSupabaseRefList(extraRaw)) refs.add(r);
  return refs;
}

export interface SafeTestDatabaseTargetParams {
  nodeEnv: RuntimeEnv;
  appEnv?: string;
  stagingStrict?: boolean;
  testDatabaseUrl?: string;
  prodDatabaseUrl?: string;
  stagingDatabaseUrl?: string;
  migrationDatabaseUrl?: string;
  stagingMigrationDatabaseUrl?: string;
  productionMigrationDatabaseUrl?: string;
  protectedSupabaseRefs?: string;
  productionSupabaseRef?: string;
  stagingSupabaseRef?: string;
  expectedTestSupabaseRef?: string;
  mode?: TestDatabaseMode;
  ephemeralInstanceToken?: string;
  ambientPgPort?: string;
  ambientPgUser?: string;
  sqlitePath?: string;
  requireStrictDestructiveGuards?: boolean;
}

/** Pure: reads no environment variable. Absent parameters are treated as unset. */
export function assertSafeTestDatabaseTarget(params: SafeTestDatabaseTargetParams): void {
  const effectiveAppEnv = (params.appEnv ?? '').trim().toLowerCase();
  const effectiveStagingStrict = params.stagingStrict === true;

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

    const protectedTargets: Array<{ label: string; url?: string }> = [
      { label: 'DATABASE_URL', url: params.prodDatabaseUrl },
      { label: 'STAGING_DATABASE_URL', url: params.stagingDatabaseUrl },
      { label: 'MIGRATION_DATABASE_URL', url: params.migrationDatabaseUrl },
      { label: 'STAGING_MIGRATION_DATABASE_URL', url: params.stagingMigrationDatabaseUrl },
      { label: 'PRODUCTION_MIGRATION_DATABASE_URL', url: params.productionMigrationDatabaseUrl },
    ];

    for (const target of protectedTargets) {
      const candidate = target.url?.trim();
      if (!candidate) continue;
      if (trimmedTest === candidate) {
        throw new Error(`ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL pointe vers la même base que ${target.label}.`);
      }
      let candidateIdentity: PostgresTargetIdentity;
      try {
        candidateIdentity = extractPostgresTargetIdentity(candidate);
      } catch {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : impossible de comparer TEST_DATABASE_URL à ${target.label} (URL protégée non analysable).`
        );
      }
      if (testIdentity.databaseIdentity === candidateIdentity.databaseIdentity) {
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
    }

    const explicitProtectedRefs = parseSupabaseRefList(params.protectedSupabaseRefs);
    const allProtectedRefs = collectProtectedSupabaseRefs({
      protectedSupabaseRefs: params.protectedSupabaseRefs,
      productionSupabaseRef: params.productionSupabaseRef,
      stagingSupabaseRef: params.stagingSupabaseRef,
    });
    const expectedTestRef = (params.expectedTestSupabaseRef ?? '').trim().toLowerCase();

    // The ephemeral mode replaces only the Supabase-project identity requirements below; every
    // other check (environment, URL syntax, protected URLs, prod/staging naming) still applies.
    const ephemeral = params.mode === 'ephemeral';

    // The destination must be fully determined by the URL. The parser already requires the host and
    // the database (so PGHOST / PGDATABASE never apply); node-postgres would otherwise take the port
    // from PGPORT and the user from PGUSER, which no check here inspects.
    if (!testIdentity.explicitPort && (ephemeral || params.ambientPgPort)) {
      throw new Error(
        'ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL doit préciser le port explicitement (destination ambiguë sinon : PGPORT).'
      );
    }
    if (!testIdentity.explicitUser && (ephemeral || params.ambientPgUser)) {
      throw new Error(
        'ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL doit préciser l’utilisateur explicitement (identité ambiguë sinon : PGUSER).'
      );
    }
    if (ephemeral) {
      assertEphemeralTestDatabaseIdentity(testIdentity, {
        expectedTestSupabaseRef: expectedTestRef,
        ephemeralInstanceToken: params.ephemeralInstanceToken,
      });
    }

    if (params.requireStrictDestructiveGuards && !ephemeral) {
      if (explicitProtectedRefs.size === 0 || !explicitProtectedRefs.has(KNOWN_PRODUCTION_SUPABASE_REF)) {
        throw new Error(
          `ISOLATION TESTS VIOLÉE : PROTECTED_SUPABASE_REFS est obligatoire et doit contenir la référence de production protégée (${KNOWN_PRODUCTION_SUPABASE_REF}).`
        );
      }
    }

    if (testIdentity.supabaseProjectRef && allProtectedRefs.has(testIdentity.supabaseProjectRef)) {
      throw new Error(
        `ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL cible un projet Supabase protégé (${testIdentity.supabaseProjectRef}) via PROTECTED_SUPABASE_REFS.`
      );
    }

    if (params.requireStrictDestructiveGuards && !ephemeral) {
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

    if (/prod(uction)?/i.test(testIdentity.connectionIdentity)) {
      throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL semble cibler une base de production.');
    }
    if (/staging/i.test(testIdentity.connectionIdentity)) {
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

/** Pure: everything comes from the explicit, frozen context (see loadTestDatabaseGuardContext). */
export function assertDestructiveTestEnvironmentSafe(
  context: TestDatabaseGuardContext,
  opts?: { sqlitePath?: string; requireStrictDestructiveGuards?: boolean }
): void {
  const nodeEnv = context.nodeEnv.trim().toLowerCase();
  const appEnv = context.appEnv.trim().toLowerCase();

  if (nodeEnv === 'production' || appEnv === 'staging' || appEnv === 'production' || context.stagingStrict) {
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
    stagingStrict: context.stagingStrict,
    testDatabaseUrl: context.testDatabaseUrl,
    prodDatabaseUrl: context.prodDatabaseUrl,
    stagingDatabaseUrl: context.stagingDatabaseUrl,
    migrationDatabaseUrl: context.migrationDatabaseUrl,
    stagingMigrationDatabaseUrl: context.stagingMigrationDatabaseUrl,
    productionMigrationDatabaseUrl: context.productionMigrationDatabaseUrl,
    protectedSupabaseRefs: context.protectedSupabaseRefs,
    productionSupabaseRef: context.productionSupabaseRef,
    stagingSupabaseRef: context.stagingSupabaseRef,
    expectedTestSupabaseRef: context.expectedTestSupabaseRef,
    mode: context.mode,
    ephemeralInstanceToken: context.ephemeralInstanceToken,
    ambientPgPort: context.ambientPgPort,
    ambientPgUser: context.ambientPgUser,
    sqlitePath: opts?.sqlitePath,
    requireStrictDestructiveGuards: opts?.requireStrictDestructiveGuards ?? Boolean(context.testDatabaseUrl),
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

    // La base builtin est la PRODUCTION : seule APP_ENV=production peut la viser. Cela couvre aussi
    // development (un .env local qui pointe par erreur sur la vraie base) et staging.
    if (identity.supabaseProjectRef === KNOWN_PRODUCTION_SUPABASE_REF && appEnv !== 'production') {
      throw new Error(
        `GARDE-FOU MIGRATION : le projet ${KNOWN_PRODUCTION_SUPABASE_REF} est la PRODUCTION ; APP_ENV=production est obligatoire (reçu : ${appEnv || 'vide'}).`
      );
    }

    // Il n'existe plus de projet staging. L'environnement staging reste possible seulement avec un projet
    // distinct, désigné explicitement par STAGING_SUPABASE_REF, jamais la production ni le projet de test.
    if (appEnv === 'staging') {
      const stagingRef = (process.env.STAGING_SUPABASE_REF || '').trim().toLowerCase();
      const prodForStaging = (process.env.PRODUCTION_SUPABASE_REF || '').trim().toLowerCase();
      if (
        !stagingRef ||
        stagingRef === KNOWN_PRODUCTION_SUPABASE_REF ||
        stagingRef === prodForStaging ||
        stagingRef === AUTHORIZED_TEST_SUPABASE_REF ||
        identity.supabaseProjectRef !== stagingRef
      ) {
        throw new Error(
          `GARDE-FOU MIGRATION : cible staging refusée (aucun projet staging n’est configuré : STAGING_SUPABASE_REF doit désigner un projet distinct de la production ${KNOWN_PRODUCTION_SUPABASE_REF} ; reçue ${identity.supabaseProjectRef || 'inconnue'}).`
        );
      }
    }

    // A production rollback is forbidden independently of whether the production
    // project ref has been configured; fail closed with the destructive-action reason.
    if (params.action === 'down' && (appEnv === 'production' || identity.supabaseProjectRef === KNOWN_PRODUCTION_SUPABASE_REF)) {
      throw new Error('GARDE-FOU MIGRATION : migrate:down est strictement interdit sur la base de production.');
    }

    if (appEnv === 'production') {
      const prodRef = (process.env.PRODUCTION_SUPABASE_REF || '').trim().toLowerCase();
      if (!prodRef || prodRef === AUTHORIZED_TEST_SUPABASE_REF) {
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
      if (appEnv === 'staging' && !allowStagingRollback) {
        throw new Error(
          'GARDE-FOU MIGRATION : migrate:down bloqué sur staging (exige une validation explicite ALLOW_STAGING_ROLLBACK=true hors CI).'
        );
      }
    }
  } else if (params.action === 'down' && (appEnv === 'production' || appEnv === 'staging')) {
    throw new Error('GARDE-FOU MIGRATION : migrate:down sans cible explicite interdit en staging/production.');
  }
}

/** Read-only probe used by the server-side identity checks (implemented by DbAdapter). */
export interface PgIdentityProbe {
  dialect: string;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** A probe that can also run the marker creation in one transaction. */
export interface PgGuardWriter extends PgIdentityProbe {
  transaction<T>(fn: (tx: PgIdentityProbe & { execute(sql: string, params?: unknown[]): Promise<unknown> }) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------
// public.lrp_environment_guard — one schema for both modes
// ---------------------------------------------------------------------------
//
// Environment metadata, deliberately NOT an application migration: migrations also run on staging
// and production, and the PostgreSQL migration test rolls migrations down and up again, which
// would destroy the lrp-test marker. It is created only by:
//  - npm run test:pg:supabase:init-guard (once, on lrp-test, with a typed confirmation);
//  - npm run test:pg:provision (on a freshly created, empty ephemeral database).
// Constraints make it a singleton and forbid mixing the two modes.

export const LRP_ENVIRONMENT_GUARD_DDL: readonly string[] = [
  `CREATE TABLE public.lrp_environment_guard (
     singleton BOOLEAN NOT NULL DEFAULT TRUE PRIMARY KEY CHECK (singleton),
     env_name TEXT NOT NULL CHECK (env_name IN ('test', 'staging', 'production')),
     instance_kind TEXT NOT NULL CHECK (instance_kind IN ('supabase', 'ephemeral')),
     project_ref TEXT,
     instance_token_sha256 TEXT,
     system_identifier TEXT,
     provisioned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     -- Explicit IS NOT NULL: a CHECK that evaluates to NULL counts as satisfied.
     CONSTRAINT lrp_environment_guard_kind_coherence CHECK (
       (instance_kind = 'supabase'
         AND project_ref IS NOT NULL AND project_ref ~ '^[a-z0-9]{20}$'
         AND instance_token_sha256 IS NULL AND system_identifier IS NULL)
       OR (instance_kind = 'ephemeral' AND project_ref IS NULL
         AND instance_token_sha256 IS NOT NULL AND instance_token_sha256 ~ '^[0-9a-f]{64}$'
         AND system_identifier IS NOT NULL AND system_identifier ~ '^[0-9]+$')
     )
   )`,
  'REVOKE ALL ON TABLE public.lrp_environment_guard FROM PUBLIC',
  `DO $$
   DECLARE
     role_name TEXT;
   BEGIN
     FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
         EXECUTE format('REVOKE ALL ON TABLE public.lrp_environment_guard FROM %I', role_name);
       END IF;
     END LOOP;
   END
   $$`,
  'ALTER TABLE public.lrp_environment_guard ENABLE ROW LEVEL SECURITY',
];

const MARKER_COLUMNS = 'env_name, instance_kind, project_ref, instance_token_sha256, system_identifier';
const EXPECTED_MARKER_COLUMNS = [
  'env_name',
  'instance_kind',
  'instance_token_sha256',
  'project_ref',
  'provisioned_at',
  'singleton',
  'system_identifier',
] as const;
const REQUIRED_MARKER_CONSTRAINTS = ['lrp_environment_guard_kind_coherence', 'lrp_environment_guard_pkey'] as const;
const GUARD_WRITE_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('lrp_environment_guard.write'))";

interface MarkerRow {
  env_name: string | null;
  instance_kind: string | null;
  project_ref: string | null;
  instance_token_sha256: string | null;
  system_identifier: string | null;
}

type ExpectedMarker =
  | { kind: 'supabase'; projectRef: string }
  | { kind: 'ephemeral'; token: string; systemIdentifier: string };

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function readServerMeta(pgDb: PgIdentityProbe) {
  const meta = await pgDb.queryOne<{ db_name: string; db_user: string; app_name: string | null; pg_version: string }>(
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
  return meta;
}

async function markerTableExists(pgDb: PgIdentityProbe): Promise<boolean> {
  const row = await pgDb.queryOne<{ present: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'lrp_environment_guard') AS present"
  );
  return row?.present === true;
}

/** An existing table only counts as a marker if it has exactly the expected shape and constraints. */
async function assertMarkerStructure(pgDb: PgIdentityProbe): Promise<void> {
  let columns: Array<{ column_name: string }>;
  let constraints: Array<{ conname: string }>;
  try {
    columns = await pgDb.queryAll<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'lrp_environment_guard' ORDER BY column_name"
    );
    constraints = await pgDb.queryAll<{ conname: string }>(
      "SELECT conname FROM pg_constraint WHERE conrelid = 'public.lrp_environment_guard'::regclass ORDER BY conname"
    );
  } catch {
    throw new Error('ISOLATION TESTS VIOLÉE : structure de lrp_environment_guard illisible : cible refusée.');
  }
  const columnNames = columns.map((c) => String(c.column_name));
  const constraintNames = new Set(constraints.map((c) => String(c.conname)));
  if (
    columnNames.join(',') !== EXPECTED_MARKER_COLUMNS.join(',') ||
    REQUIRED_MARKER_CONSTRAINTS.some((name) => !constraintNames.has(name))
  ) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : table lrp_environment_guard au format inattendu (colonnes ou contraintes) : cible refusée.'
    );
  }
}

async function readMarkerRows(pgDb: PgIdentityProbe): Promise<MarkerRow[]> {
  try {
    return await pgDb.queryAll<MarkerRow>(`SELECT ${MARKER_COLUMNS} FROM public.lrp_environment_guard LIMIT 2`);
  } catch {
    throw new Error('ISOLATION TESTS VIOLÉE : table lrp_environment_guard illisible : cible refusée.');
  }
}

function assertMarkerMatches(rows: MarkerRow[], expected: ExpectedMarker): void {
  if (rows.length === 0) {
    throw new Error('ISOLATION TESTS VIOLÉE : table lrp_environment_guard présente mais vide : cible refusée.');
  }
  if (rows.length > 1) {
    throw new Error('ISOLATION TESTS VIOLÉE : table lrp_environment_guard ambiguë (plusieurs lignes) : cible refusée.');
  }
  const marker = rows[0];
  const envName = String(marker.env_name ?? '').toLowerCase();
  if (envName !== 'test') {
    throw new Error(`ISOLATION TESTS VIOLÉE : lrp_environment_guard déclare l’environnement « ${envName || 'non défini'} ».`);
  }
  const kind = String(marker.instance_kind ?? '');
  if (kind !== expected.kind) {
    throw new Error(
      `ISOLATION TESTS VIOLÉE : lrp_environment_guard déclare une instance « ${kind || 'non définie'} », mode attendu « ${expected.kind} ».`
    );
  }
  if (expected.kind === 'supabase') {
    const ref = String(marker.project_ref ?? '').toLowerCase();
    if (ref !== expected.projectRef || marker.instance_token_sha256 || marker.system_identifier) {
      throw new Error(
        `ISOLATION TESTS VIOLÉE : lrp_environment_guard ne désigne pas le projet attendu (${ref || 'non défini'} ≠ ${expected.projectRef}).`
      );
    }
    return;
  }
  if (marker.project_ref) {
    throw new Error('ISOLATION TESTS VIOLÉE : une instance éphémère ne doit référencer aucun projet Supabase.');
  }
  if (String(marker.system_identifier ?? '') !== expected.systemIdentifier) {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : la confirmation appartient à une autre instance PostgreSQL (system_identifier différent).'
    );
  }
  if (!timingSafeHexEqual(String(marker.instance_token_sha256 ?? ''), sha256Hex(expected.token))) {
    throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_EPHEMERAL_TOKEN ne correspond pas à la confirmation de l’instance.');
  }
}

async function assertExistingMarker(pgDb: PgIdentityProbe, expected: ExpectedMarker, absentMessage: string): Promise<void> {
  if (!(await markerTableExists(pgDb))) {
    throw new Error(absentMessage);
  }
  await assertMarkerStructure(pgDb);
  assertMarkerMatches(await readMarkerRows(pgDb), expected);
}

async function readServerSystemIdentifier(pgDb: PgIdentityProbe): Promise<string> {
  let row: { system_identifier: string | null } | null;
  try {
    row = await pgDb.queryOne<{ system_identifier: string | null }>(
      'SELECT system_identifier::text AS system_identifier FROM pg_control_system()'
    );
  } catch {
    throw new Error(
      'ISOLATION TESTS VIOLÉE : identité physique de l’instance (pg_control_system) illisible : confirmation impossible.'
    );
  }
  const sid = row?.system_identifier ? String(row.system_identifier) : '';
  if (!/^\d+$/.test(sid)) {
    throw new Error('ISOLATION TESTS VIOLÉE : identité physique de l’instance (system_identifier) absente.');
  }
  return sid;
}

function resolveEphemeralTarget(context: TestDatabaseGuardContext): { identity: PostgresTargetIdentity; token: string } {
  if (!context.testDatabaseUrl) {
    throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL est absent.');
  }
  const identity = extractPostgresTargetIdentity(context.testDatabaseUrl);
  assertEphemeralTestDatabaseIdentity(identity, {
    expectedTestSupabaseRef: context.expectedTestSupabaseRef,
    ephemeralInstanceToken: context.ephemeralInstanceToken,
  });
  return { identity, token: context.ephemeralInstanceToken! };
}

function resolveSupabaseTestTarget(context: TestDatabaseGuardContext): PostgresTargetIdentity {
  if (!context.testDatabaseUrl) {
    throw new Error('ISOLATION TESTS VIOLÉE : TEST_DATABASE_URL est absent.');
  }
  const identity = extractPostgresTargetIdentity(context.testDatabaseUrl);
  if (
    context.expectedTestSupabaseRef !== AUTHORIZED_TEST_SUPABASE_REF ||
    identity.supabaseProjectRef !== AUTHORIZED_TEST_SUPABASE_REF
  ) {
    throw new Error(
      `ISOLATION TESTS VIOLÉE : identité projet attendue "${AUTHORIZED_TEST_SUPABASE_REF}", reçue "${identity.supabaseProjectRef || 'inconnue'}".`
    );
  }
  return identity;
}

async function assertEphemeralServer(pgDb: PgIdentityProbe, identity: PostgresTargetIdentity) {
  const meta = await readServerMeta(pgDb);
  if (meta.db_name !== identity.database || !EPHEMERAL_TEST_DB_NAME_PATTERN.test(meta.db_name)) {
    throw new Error(
      `ISOLATION TESTS VIOLÉE : le serveur ne confirme pas la base éphémère attendue (current_database() = ${meta.db_name}).`
    );
  }
  return { meta, systemIdentifier: await readServerSystemIdentifier(pgDb) };
}

const SUPABASE_MARKER_ABSENT = `ISOLATION TESTS VIOLÉE : table lrp_environment_guard absente : le marqueur lrp-test ('test', 'supabase', '${AUTHORIZED_TEST_SUPABASE_REF}') est obligatoire (npm run test:pg:supabase:init-guard).`;
const EPHEMERAL_MARKER_ABSENT =
  'ISOLATION TESTS VIOLÉE : aucune confirmation d’instance éphémère (lrp_environment_guard absente) ; lancez npm run test:pg:provision sur une base fraîchement créée.';

/**
 * Server-side, read-only identity check, run after connecting and before any destructive statement.
 *  - supabase mode: lrp-test project reference (URL and EXPECTED_TEST_SUPABASE_REF), then a
 *    mandatory marker: single row ('test', 'supabase', lrp-test reference), expected structure.
 *  - ephemeral mode: URL rules, current_database() equal to the URL database, then the instance
 *    confirmation: single row ('test', 'ephemeral', no project, same system_identifier, token hash).
 * The marker never replaces the connection checks, and the two modes never accept each other's marker.
 */
export async function verifyPgServerTestTargetIdentity(
  pgDb: PgIdentityProbe,
  context: TestDatabaseGuardContext
): Promise<{ dbName: string; dbUser: string; projectRef: string; mode: TestDatabaseMode }> {
  if (pgDb.dialect !== 'postgres') {
    throw new Error('ISOLATION TESTS VIOLÉE : verifyPgServerTestTargetIdentity exige une connexion PostgreSQL.');
  }

  if (context.mode === 'ephemeral') {
    const { identity, token } = resolveEphemeralTarget(context);
    const { meta, systemIdentifier } = await assertEphemeralServer(pgDb, identity);
    await assertExistingMarker(pgDb, { kind: 'ephemeral', token, systemIdentifier }, EPHEMERAL_MARKER_ABSENT);
    return { dbName: String(meta.db_name), dbUser: String(meta.db_user), projectRef: 'ephemeral', mode: 'ephemeral' };
  }

  resolveSupabaseTestTarget(context);
  const meta = await readServerMeta(pgDb);
  await assertExistingMarker(pgDb, { kind: 'supabase', projectRef: AUTHORIZED_TEST_SUPABASE_REF }, SUPABASE_MARKER_ABSENT);
  return { dbName: String(meta.db_name), dbUser: String(meta.db_user), projectRef: AUTHORIZED_TEST_SUPABASE_REF, mode: 'supabase' };
}

/**
 * Explicit, one-time confirmation of a disposable instance (npm run test:pg:provision). Writes the
 * marker only on a database that contains no table at all, never overwrites an existing marker,
 * and re-verifies the result. Running it is a deliberate declaration by CI or the developer that
 * the instance is disposable: it cannot by itself prove that "localhost" is not a tunnel.
 */
export async function provisionEphemeralTestDatabaseMarker(
  pgDb: PgGuardWriter,
  context: TestDatabaseGuardContext
): Promise<{ created: boolean }> {
  if (pgDb.dialect !== 'postgres') {
    throw new Error('ISOLATION TESTS VIOLÉE : la confirmation éphémère exige une connexion PostgreSQL.');
  }
  if (context.mode !== 'ephemeral') {
    throw new Error('ISOLATION TESTS VIOLÉE : la confirmation éphémère exige TEST_DATABASE_EPHEMERAL=true.');
  }
  assertDestructiveTestEnvironmentSafe(context);
  const { identity, token } = resolveEphemeralTarget(context);
  const { systemIdentifier } = await assertEphemeralServer(pgDb, identity);
  const expected: ExpectedMarker = { kind: 'ephemeral', token, systemIdentifier };

  if (await markerTableExists(pgDb)) {
    await assertExistingMarker(pgDb, expected, EPHEMERAL_MARKER_ABSENT);
    return { created: false };
  }

  // Concurrent writers are serialized: the checks are repeated under the lock, inside the
  // transaction that creates the marker, so the second one sees the first one's confirmation.
  const created = await pgDb.transaction(async (tx) => {
    await tx.queryOne(GUARD_WRITE_LOCK_SQL);
    if (await markerTableExists(tx)) {
      await assertExistingMarker(tx, expected, EPHEMERAL_MARKER_ABSENT);
      return false;
    }
    const tables = await tx.queryOne<{ cnt: number | string }>(
      "SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')"
    );
    if (Number(tables?.cnt ?? -1) !== 0) {
      throw new Error(
        'ISOLATION TESTS VIOLÉE : la confirmation éphémère ne peut être posée que sur une base vide fraîchement créée.'
      );
    }
    for (const statement of LRP_ENVIRONMENT_GUARD_DDL) await tx.execute(statement);
    await tx.execute(
      `INSERT INTO public.lrp_environment_guard (${MARKER_COLUMNS}) VALUES ('test', 'ephemeral', NULL, ?, ?)`,
      [sha256Hex(token), systemIdentifier]
    );
    return true;
  });
  await verifyPgServerTestTargetIdentity(pgDb, context);
  return { created };
}

/** Typed confirmation required by npm run test:pg:supabase:init-guard (LRP_TEST_GUARD_INIT_CONFIRM). */
export const LRP_TEST_GUARD_INIT_CONFIRMATION = AUTHORIZED_TEST_SUPABASE_REF;

/**
 * One-time, explicit creation of the lrp-test marker (npm run test:pg:supabase:init-guard).
 * Preconditions, all checked before any write: NODE_ENV=test, Supabase mode, the strict
 * destructive-test guard (EXPECTED_TEST_SUPABASE_REF = lrp-test, PROTECTED_SUPABASE_REFS with the
 * staging reference, no collision with DATABASE_URL / STAGING_* / MIGRATION_*), the URL project
 * reference, a typed confirmation equal to the lrp-test reference, and non-suspicious server
 * metadata. Idempotent: a coherent marker is a read-only no-op; any other existing table, empty,
 * ambiguous or foreign marker is refused and never overwritten.
 */
export async function initializeSupabaseTestEnvironmentGuard(
  pgDb: PgGuardWriter,
  context: TestDatabaseGuardContext,
  typedConfirmation: string | undefined
): Promise<{ created: boolean }> {
  if (pgDb.dialect !== 'postgres') {
    throw new Error('ISOLATION TESTS VIOLÉE : l’initialisation lrp-test exige une connexion PostgreSQL.');
  }
  if (context.mode !== 'supabase') {
    throw new Error('ISOLATION TESTS VIOLÉE : l’initialisation lrp-test est interdite en mode éphémère.');
  }
  if ((typedConfirmation ?? '').trim() !== LRP_TEST_GUARD_INIT_CONFIRMATION) {
    throw new Error(
      `ISOLATION TESTS VIOLÉE : confirmation explicite absente : LRP_TEST_GUARD_INIT_CONFIRM doit valoir la référence lrp-test (${AUTHORIZED_TEST_SUPABASE_REF}).`
    );
  }
  assertDestructiveTestEnvironmentSafe(context, { requireStrictDestructiveGuards: true });
  resolveSupabaseTestTarget(context);
  await readServerMeta(pgDb);
  const expected: ExpectedMarker = { kind: 'supabase', projectRef: AUTHORIZED_TEST_SUPABASE_REF };

  if (await markerTableExists(pgDb)) {
    await assertExistingMarker(pgDb, expected, SUPABASE_MARKER_ABSENT);
    return { created: false };
  }

  const created = await pgDb.transaction(async (tx) => {
    await tx.queryOne(GUARD_WRITE_LOCK_SQL);
    if (await markerTableExists(tx)) {
      await assertExistingMarker(tx, expected, SUPABASE_MARKER_ABSENT);
      return false;
    }
    for (const statement of LRP_ENVIRONMENT_GUARD_DDL) await tx.execute(statement);
    await tx.execute(
      `INSERT INTO public.lrp_environment_guard (${MARKER_COLUMNS}) VALUES ('test', 'supabase', ?, NULL, NULL)`,
      [AUTHORIZED_TEST_SUPABASE_REF]
    );
    return true;
  });
  await verifyPgServerTestTargetIdentity(pgDb, context);
  return { created };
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
    const guardContext = loadTestDatabaseGuardContext(process.env, { nodeEnv: env });
    const testPg = guardContext.testDatabaseUrl;
    if (testPg) {
      assertDestructiveTestEnvironmentSafe(guardContext, { requireStrictDestructiveGuards: true });
      return { dialect: 'postgres', connectionString: testPg };
    }
    const sqliteTestPath = process.env.TEST_SQLITE_PATH?.trim() || path.join(os.tmpdir(), `patrimoine-test-${process.pid}.db`);
    assertSafeTestDatabaseTarget({
      nodeEnv: env,
      appEnv: guardContext.appEnv,
      stagingStrict: guardContext.stagingStrict,
      sqlitePath: sqliteTestPath,
    });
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
  /** En-tête SSE-S3 envoyé au dépôt. « none » : aucun en-tête (SeaweedFS, certains stockages S3). Défaut : AES256. */
  s3ServerSideEncryption?: 'AES256' | 'none';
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

  const sseRaw = (process.env.S3_SERVER_SIDE_ENCRYPTION ?? '').trim();
  if (sseRaw !== '' && sseRaw !== 'AES256' && sseRaw !== 'none') {
    throw new Error('S3_SERVER_SIDE_ENCRYPTION invalide : "AES256" (défaut) ou "none" attendu.');
  }
  const serverSideEncryption: 'AES256' | 'none' = sseRaw === 'none' ? 'none' : 'AES256';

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
      s3ServerSideEncryption: serverSideEncryption,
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

export interface ObservatoryConfig {
  /**
   * Minimum number of distinct dossiers a grouped Observatoire breakdown (by territory, case
   * type, commune, transmission status, etc.) must represent before it is published — groups
   * below this size are redacted rather than exposed, to avoid indirectly re-identifying an
   * individual dossier via a small-effective-size group.
   *
   * IMPORTANT: this default is a PROVISIONAL engineering placeholder, not a validated k-anonymity
   * threshold approved by the business or legal function. See docs/PROJECT_OPEN_DECISIONS.md (D8,
   * D16) and docs/OBSERVATORY_METHODOLOGY.md. It exists only so the suppression MECHANISM has a
   * concrete value to run with — do not cite this number as an approved confidentiality policy.
   */
  minGroupSize: number;
}

export function getObservatoryConfig(): ObservatoryConfig {
  const raw = Number(process.env.OBSERVATORY_MIN_GROUP_SIZE || 5);
  const minGroupSize = Number.isFinite(raw) ? Math.max(1, Math.trunc(raw)) : 5;
  return { minGroupSize };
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

