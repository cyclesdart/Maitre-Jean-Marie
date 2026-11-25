import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import type { ConnectionOptions } from 'node:tls';
import {
  getDatabaseTargetConfig,
  getRuntimeEnv,
  isDemoOrSeedBlockedEnv,
  type DatabaseTargetConfig,
} from './config';
import { runMigrationsUp } from './migrations';
import { hashPassword } from './security';

// Resolved lazily, only when SQLite is used. The Netlify function is bundled as CommonJS, where
// import.meta.url is empty: calling createRequire(import.meta.url) at module load crashed every
// request there. In CommonJS the native require exists; in ESM, createRequire is used.
function loadNodeSqlite(): typeof import('node:sqlite') {
  const nodeRequire = typeof require === 'function' ? require : createRequire(import.meta.url);
  return nodeRequire('node:sqlite') as typeof import('node:sqlite');
}

export type PgPoolerMode = 'session' | 'transaction' | 'direct';

export interface DbClient {
  dialect: 'postgres' | 'sqlite';
  poolerMode?: PgPoolerMode;
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<{ rowCount: number }>;
  execRaw(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  withDedicatedSession?<T>(fn: (sessionClient: DbClient) => Promise<T>): Promise<T>;
}

export interface DbAdapter extends DbClient {
  healthCheck(): Promise<boolean>;
  close(): Promise<void>;
  targetDescription(): string;
}

export function translatePlaceholdersToPg(sql: string): string {
  let index = 0;
  let inSingleQuote = false;
  let out = '';
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingleQuote) {
      index += 1;
      out += `$${index}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function toSqliteParam(val: unknown): SQLInputValue {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'bigint' || val instanceof Uint8Array) {
    return val;
  }
  return String(val);
}

function normalizeSqliteRow<T>(row: Record<string, unknown> | undefined): T | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v;
  }
  return out as T;
}

function createSqliteClient(sqliteDb: DatabaseSync): DbClient {
  let txMutex: Promise<void> = Promise.resolve();
  const activeTxStore = new AsyncLocalStorage<boolean>();

  const client: DbClient = {
    dialect: 'sqlite',
    async queryAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      const rows = sqliteDb.prepare(sql).all(...params.map(toSqliteParam)) as Record<string, unknown>[];
      return rows.map((r) => normalizeSqliteRow<T>(r)!);
    },
    async queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
      const row = sqliteDb.prepare(sql).get(...params.map(toSqliteParam)) as Record<string, unknown> | undefined;
      return normalizeSqliteRow<T>(row);
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
      const res = sqliteDb.prepare(sql).run(...params.map(toSqliteParam));
      return { rowCount: Number(res.changes ?? 0) };
    },
    async execRaw(sql: string): Promise<void> {
      sqliteDb.exec(sql);
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      if (activeTxStore.getStore() === true) {
        return fn(client);
      }
      let release!: () => void;
      const waitPrev = txMutex;
      txMutex = new Promise<void>((resolve) => {
        release = resolve;
      });
      await waitPrev;
      sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        const result = await activeTxStore.run(true, () => fn(client));
        sqliteDb.exec('COMMIT');
        return result;
      } catch (err) {
        sqliteDb.exec('ROLLBACK');
        throw err;
      } finally {
        release();
      }
    },
  };
  return client;
}

function normalizePgRow<T>(row: Record<string, unknown> | undefined): T | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out as T;
}

function createPgClientFromQueryable(
  poolOrClient: Pool | PoolClient,
  poolForTx?: Pool,
  poolerMode: PgPoolerMode = 'direct',
  txDepth = 0
): DbClient {
  const client: DbClient = {
    dialect: 'postgres',
    poolerMode,
    async queryAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      const pgSql = translatePlaceholdersToPg(sql);
      const res = await poolOrClient.query(pgSql, params);
      return res.rows.map((r) => normalizePgRow<T>(r as Record<string, unknown>)!);
    },
    async queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
      const pgSql = translatePlaceholdersToPg(sql);
      const res = await poolOrClient.query(pgSql, params);
      return normalizePgRow<T>(res.rows[0] as Record<string, unknown> | undefined);
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
      const pgSql = translatePlaceholdersToPg(sql);
      const res = await poolOrClient.query(pgSql, params);
      return { rowCount: Number(res.rowCount ?? 0) };
    },
    async execRaw(sql: string): Promise<void> {
      await poolOrClient.query(sql);
    },
    async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      // Nested transaction inside an already open transaction -> SAVEPOINT on same dedicated client
      if (txDepth > 0 || !poolForTx) {
        if (txDepth > 0) {
          const spName = `lot0_sp_${txDepth}`;
          await poolOrClient.query(`SAVEPOINT ${spName}`);
          const nestedClient = createPgClientFromQueryable(poolOrClient, undefined, poolerMode, txDepth + 1);
          try {
            const result = await fn(nestedClient);
            await poolOrClient.query(`RELEASE SAVEPOINT ${spName}`);
            return result;
          } catch (err) {
            await poolOrClient.query(`ROLLBACK TO SAVEPOINT ${spName}`);
            throw err;
          }
        }
        // Dedicated session client currently outside a transaction -> BEGIN/COMMIT on the same client
        const txClient = createPgClientFromQueryable(poolOrClient, undefined, poolerMode, 1);
        await poolOrClient.query('BEGIN');
        try {
          const result = await fn(txClient);
          await poolOrClient.query('COMMIT');
          return result;
        } catch (err) {
          await poolOrClient.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }

      const dedicated = await poolForTx.connect();
      let connError: Error | undefined;
      const onError = (err: Error) => {
        connError = err;
      };
      dedicated.on('error', onError);
      const txClient = createPgClientFromQueryable(dedicated, undefined, poolerMode, 1);
      try {
        await dedicated.query('BEGIN');
        const result = await fn(txClient);
        await dedicated.query('COMMIT');
        return result;
      } catch (err) {
        await dedicated.query('ROLLBACK').catch((rbErr) => {
          connError = connError ?? (rbErr instanceof Error ? rbErr : new Error(String(rbErr)));
        });
        throw err;
      } finally {
        dedicated.removeListener('error', onError);
        dedicated.release(connError);
      }
    },
    async withDedicatedSession<T>(fn: (sessionClient: DbClient) => Promise<T>): Promise<T> {
      if (!poolForTx) {
        return fn(client);
      }
      const dedicated = await poolForTx.connect();
      let connError: Error | undefined;
      const onError = (err: Error) => {
        connError = err;
      };
      dedicated.on('error', onError);
      const sessionClient = createPgClientFromQueryable(dedicated, undefined, poolerMode, 0);
      try {
        return await fn(sessionClient);
      } catch (err) {
        if (!connError && err instanceof Error && /terminat|closed|ECONNRESET|EPIPE|timeout/i.test(err.message)) {
          connError = err;
        }
        throw err;
      } finally {
        dedicated.removeListener('error', onError);
        dedicated.release(connError);
      }
    },
  };
  return client;
}

function loadOptionalCaPem(env: NodeJS.ProcessEnv): string | undefined {
  const inlineCa = env.DATABASE_SSL_CA?.trim();
  if (inlineCa) {
    const normalized = inlineCa.replace(/\\n/g, '\n');
    if (!normalized.includes('-----BEGIN CERTIFICATE-----')) {
      throw new Error('DATABASE_SSL_CA invalide : un certificat PEM valide (BEGIN CERTIFICATE) est requis.');
    }
    return normalized;
  }

  const caPath = env.DATABASE_SSL_CA_PATH?.trim();
  if (caPath) {
    const resolved = path.resolve(caPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Certificat CA PostgreSQL introuvable : ${resolved}`);
    }
    const content = fs.readFileSync(resolved, 'utf8');
    if (!content.includes('-----BEGIN CERTIFICATE-----')) {
      throw new Error(`Fichier DATABASE_SSL_CA_PATH invalide (PEM attendu) : ${resolved}`);
    }
    return content;
  }

  return undefined;
}

export interface BuiltPgPoolConfig {
  poolConfig: PoolConfig;
  poolerMode: PgPoolerMode;
  tlsEnabled: boolean;
  rejectUnauthorized: boolean;
  hasCustomCa: boolean;
}

export function buildPgPoolConfig(
  rawConnectionString: string,
  opts?: { env?: NodeJS.ProcessEnv; strictSecurity?: boolean }
): BuiltPgPoolConfig {
  const env = opts?.env ?? process.env;
  const runtimeEnv = (env.NODE_ENV || getRuntimeEnv()).toLowerCase();
  const appEnv = (env.APP_ENV || '').trim().toLowerCase();
  const strict =
    opts?.strictSecurity ??
    ((runtimeEnv === 'production' ||
      appEnv === 'staging' ||
      appEnv === 'production' ||
      env.STAGING_STRICT === 'true') &&
      runtimeEnv !== 'test');

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawConnectionString);
  } catch {
    throw new Error('DATABASE_URL PostgreSQL invalide : format URL requis.');
  }

  const host = parsedUrl.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const port = Number(parsedUrl.port || 5432);
  const pgBouncerParam = parsedUrl.searchParams.get('pgbouncer')?.toLowerCase() === 'true';

  let poolerMode: PgPoolerMode = 'direct';
  if (port === 6543 || pgBouncerParam) {
    poolerMode = 'transaction';
  } else if (host.includes('pooler.supabase.com')) {
    poolerMode = 'session';
  }

  const urlSslMode = parsedUrl.searchParams.get('sslmode')?.toLowerCase();
  const urlSsl = parsedUrl.searchParams.get('ssl')?.toLowerCase();
  const urlUselibpq = parsedUrl.searchParams.get('uselibpqcompat')?.toLowerCase() === 'true';

  // Strip URL SSL params before passing connectionString to pg.Pool because pg-connection-string
  // overrides PoolConfig.ssl whenever sslmode/ssl/sslrootcert appears in the URL query string.
  const sanitizedUrl = new URL(parsedUrl.toString());
  for (const key of ['sslmode', 'ssl', 'uselibpqcompat', 'sslcert', 'sslkey', 'sslrootcert']) {
    sanitizedUrl.searchParams.delete(key);
  }

  const explicitlyDisabledSsl =
    env.DATABASE_SSL?.toLowerCase() === 'false' ||
    urlSslMode === 'disable' ||
    urlSsl === '0' ||
    urlSsl === 'false';

  if (strict && !isLocalHost && explicitlyDisabledSsl) {
    throw new Error(
      'Sécurité PostgreSQL violée : TLS est obligatoire en staging/production (supprimez sslmode=disable / DATABASE_SSL=false).'
    );
  }

  const tlsEnabled =
    !explicitlyDisabledSsl &&
    (env.DATABASE_SSL?.toLowerCase() === 'true' ||
      Boolean(urlSslMode && ['prefer', 'require', 'verify-ca', 'verify-full', 'no-verify'].includes(urlSslMode)) ||
      urlSsl === 'true' ||
      urlSsl === '1' ||
      (strict && !isLocalHost));

  const caPem = loadOptionalCaPem(env);
  const explicitlyUnverified =
    env.DATABASE_SSL_REJECT_UNAUTHORIZED?.toLowerCase() === 'false' ||
    urlSslMode === 'no-verify' ||
    (urlUselibpq && urlSslMode === 'require' && !caPem);

  if (strict && !isLocalHost && explicitlyUnverified) {
    throw new Error(
      'Sécurité PostgreSQL violée : DATABASE_SSL_REJECT_UNAUTHORIZED=false (ou sslmode=no-verify) est interdit en staging/production. Configurez DATABASE_SSL_CA ou DATABASE_SSL_CA_PATH.'
    );
  }

  const rejectUnauthorized = !explicitlyUnverified;

  let sslOption: false | ConnectionOptions | undefined;
  if (tlsEnabled) {
    sslOption = caPem ? { rejectUnauthorized, ca: caPem } : { rejectUnauthorized };
  } else if (explicitlyDisabledSsl) {
    sslOption = false;
  }

  const rawMax = Number(env.PG_POOL_MAX || 5);
  const max = Number.isFinite(rawMax) ? Math.max(1, Math.trunc(rawMax)) : 5;
  const rawIdle = Number(env.PG_IDLE_TIMEOUT_MS || 25000);
  const idleTimeoutMillis = Number.isFinite(rawIdle) ? Math.max(1000, Math.trunc(rawIdle)) : 25000;
  const rawConnectTimeout = Number(env.PG_CONNECT_TIMEOUT_MS || 10000);
  const connectionTimeoutMillis = Number.isFinite(rawConnectTimeout)
    ? Math.max(1000, Math.trunc(rawConnectTimeout))
    : 10000;

  return {
    poolConfig: {
      connectionString: sanitizedUrl.toString(),
      max,
      idleTimeoutMillis,
      connectionTimeoutMillis,
      keepAlive: env.PG_KEEP_ALIVE !== 'false',
      allowExitOnIdle: env.PG_ALLOW_EXIT_ON_IDLE !== 'false',
      ssl: sslOption,
    },
    poolerMode,
    tlsEnabled,
    rejectUnauthorized,
    hasCustomCa: Boolean(caPem),
  };
}

export function createDbAdapter(overrideConfig?: DatabaseTargetConfig): DbAdapter {
  const cfg = overrideConfig ?? getDatabaseTargetConfig();

  if (cfg.dialect === 'postgres') {
    const built = buildPgPoolConfig(cfg.connectionString!);
    const pool = new Pool(built.poolConfig);
    pool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err);
    });
    const base = createPgClientFromQueryable(pool, pool, built.poolerMode, 0);
    return {
      ...base,
      async healthCheck(): Promise<boolean> {
        try {
          await pool.query('SELECT 1');
          return true;
        } catch {
          return false;
        }
      },
      async close(): Promise<void> {
        await pool.end();
      },
      targetDescription(): string {
        return `postgresql(${built.poolerMode})`;
      },
    };
  }

  const sqlitePath = cfg.sqlitePath!;
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  const { DatabaseSync } = loadNodeSqlite();
  const sqliteDb: DatabaseSync = new DatabaseSync(sqlitePath);
  sqliteDb.exec('PRAGMA busy_timeout = 5000;');
  sqliteDb.exec('PRAGMA journal_mode = WAL;');
  sqliteDb.exec('PRAGMA foreign_keys = ON;');
  const base = createSqliteClient(sqliteDb);

  return {
    ...base,
    async healthCheck(): Promise<boolean> {
      try {
        sqliteDb.prepare('SELECT 1').get();
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      sqliteDb.close();
    },
    targetDescription(): string {
      return `sqlite:${sqlitePath}`;
    },
  };
}

let activeAdapter: DbAdapter | null = null;

export function getDb(): DbAdapter {
  if (!activeAdapter) {
    activeAdapter = createDbAdapter();
  }
  return activeAdapter;
}

export function setDbAdapterForTesting(adapter: DbAdapter | null): void {
  activeAdapter = adapter;
}

export async function initDatabaseSchema(targetDb: DbAdapter = getDb()): Promise<void> {
  await runMigrationsUp(targetDb);
}

export async function seedDatabaseIfEmpty(targetDb: DbAdapter = getDb()): Promise<void> {
  if (isDemoOrSeedBlockedEnv()) {
    throw new Error(
      'SÉCURITÉ DONNÉES : seedDatabaseIfEmpty() (comptes et données de démonstration) est strictement interdit en staging ou production.'
    );
  }
  const precheckUsers = await targetDb.queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
  if (Number(precheckUsers?.cnt ?? 0) > 0) return;

  const now = '2026-11-18T10:00:00.000Z';
  const defaultPwdHash = await hashPassword('DemoPatrimoine2026!');

  await targetDb.transaction(async (tx) => {
    const existingUsers = await tx.queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
    if (Number(existingUsers?.cnt ?? 0) > 0) return;

    // 1. Case types (idempotent in case of prior partial seed)
    await tx.execute(
      'INSERT INTO case_types (code, label, description, active) VALUES (?, ?, ?, 1) ON CONFLICT (code) DO NOTHING',
      ['indivision', 'Indivision immobilière ou familiale', 'Identification des co-indivisaires, titres et parcelles.']
    );
    await tx.execute(
      'INSERT INTO case_types (code, label, description, active) VALUES (?, ?, ?, 1) ON CONFLICT (code) DO NOTHING',
      ['succession', 'Succession ouverte', 'Réunion des actes d’état civil, notoriété et inventaire patrimonial.']
    );
    await tx.execute(
      'INSERT INTO case_types (code, label, description, active) VALUES (?, ?, ?, 1) ON CONFLICT (code) DO NOTHING',
      ['vente', 'Projet de vente en indivision', 'Préparation complète du dossier avant signature chez le notaire.']
    );
    await tx.execute(
      'INSERT INTO case_types (code, label, description, active) VALUES (?, ?, ?, 1) ON CONFLICT (code) DO NOTHING',
      ['transmission', 'Transmission patrimoniale', 'Organisation anticipée et évaluation documentaire du patrimoine.']
    );
    await tx.execute(
      'INSERT INTO case_types (code, label, description, active) VALUES (?, ?, ?, 1) ON CONFLICT (code) DO NOTHING',
      ['patrimoine', 'Régularisation de patrimoine', 'Reconstitution des titres de propriété et relevés cadastraux.']
    );

    // 2. Users (hashed with Argon2id)
    const insertUserSql =
      'INSERT INTO users (id, email, password_hash, full_name, role, territory, phone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
  await tx.execute(insertUserSql, ['user-nadia', 'nadia.deschamps@exemple.gp', defaultPwdHash, 'Nadia Deschamps', 'user', 'Guadeloupe', '+590 690 12 34 56', now]);
  await tx.execute(insertUserSql, ['user-marc', 'marc.bellony@exemple.mq', defaultPwdHash, 'Marc-Antoine Bellony', 'user', 'Martinique', '+596 696 45 78 90', now]);
  await tx.execute(insertUserSql, ['user-sophie', 'sophie.laurent@exemple.fr', defaultPwdHash, 'Sophie Laurent', 'user', 'France métropolitaine', '+33 6 12 34 56 78', now]);
  await tx.execute(insertUserSql, ['facilitator-jm', 'jeanmarie@facilitation-patrimoine.fr', defaultPwdHash, 'Maître Jean-Marie', 'facilitator', 'Guadeloupe', '+590 590 00 11 22', now]);
  await tx.execute(insertUserSql, ['admin-m432hz', 'ops@m432hz.io', defaultPwdHash, 'M432Hz Opérateur', 'admin', 'France métropolitaine', '+33 1 80 00 00 00', now]);
  await tx.execute(insertUserSql, ['pro-notaire', 'office.caraibes@notaires.exemple.fr', defaultPwdHash, 'Étude Notariale Caraïbes', 'professional', 'Guadeloupe', '+590 590 88 99 00', now]);

  await tx.execute(
    'INSERT INTO profiles (user_id, preferred_territory, city, notes, updated_at) VALUES (?, ?, ?, ?, ?)',
    ['user-nadia', 'Guadeloupe', 'Les Abymes', 'Dossier familial prioritaire concernant une maison individuelle et parcelle.', now]
  );

  await tx.execute(
    'INSERT INTO facilitators (id, user_id, display_name, title, organization, active) VALUES (?, ?, ?, ?, ?, 1)',
    ['fac-1', 'facilitator-jm', 'Maître Jean-Marie', 'Facilitateur Patrimonial', 'Cabinet Jean-Marie Facilitation']
  );

  await tx.execute(
    'INSERT INTO organizations (id, name, org_type, territory, siret, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['org-notaire-1', 'Office Notarial Pointe-à-Pitre / Les Abymes', 'Office notarial', 'Guadeloupe', '81234567800019', 'PREPARED', now]
  );

  await tx.execute(
    'INSERT INTO professional_accounts (id, user_id, organization_id, profession, office_name, commercial_active, extension_status, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
    ['pro-acc-1', 'pro-notaire', 'org-notaire-1', 'Notaire', 'Étude Notariale Caraïbes', 'PRÉPARÉ POUR EXTENSION', now]
  );

  const insertConsentSql =
    'INSERT INTO consent_records (id, user_id, purpose, granted, policy_version, recorded_at) VALUES (?, ?, ?, 1, ?, ?)';
  await tx.execute(insertConsentSql, ['cons-1', 'user-nadia', 'Préparation documentaire & facilitation patrimoniale', 'v1.0-2026', now]);
  await tx.execute(insertConsentSql, ['cons-2', 'user-marc', 'Préparation documentaire & facilitation patrimoniale', 'v1.0-2026', now]);
  await tx.execute(insertConsentSql, ['cons-3', 'user-sophie', 'Préparation documentaire & facilitation patrimoniale', 'v1.0-2026', now]);

  // 4. Cases
  const insertCaseSql = `
    INSERT INTO cases (
      id, reference, owner_user_id, title, case_type, territory, commune,
      has_real_estate, has_deceased_owner, heir_count, estimated_value_eur, summary,
      workflow_stage, completeness_score, missing_count, exception_count, human_validated_count,
      is_blocked, blocked_reason, facilitator_notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  await tx.execute(insertCaseSql, [
    'case-gp-001', 'IND-2026-GP-001', 'user-nadia', 'Indivision familiale — Maison Deschamps (Les Abymes)',
    'indivision', 'Guadeloupe', 'Les Abymes', 1, 1, 4, 245000,
    'Indivision suite au décès du père en 2021. 4 héritiers identifiés, bien bâti sur parcelle cadastrale AB-412.',
    'A_COMPLETER', 78, 2, 0, 4, 0, null,
    'Dossier bien engagé. Il manque encore le titre de propriété original et l’acte de notoriété (ou confirmation s’il reste à établir).',
    '2026-11-10T09:00:00.000Z', '2026-11-18T11:20:00.000Z',
  ]);
  await tx.execute(insertCaseSql, [
    'case-mq-002', 'VEN-2026-MQ-002', 'user-marc', 'Projet de vente en indivision — Terrain Morne-Rouge',
    'vente', 'Martinique', 'Fort-de-France', 1, 0, 3, 180000,
    'Vente souhaitée d’un terrain familial entre trois frères et sœurs. Une pièce scannée présente une incertitude sur la parcelle.',
    'ANALYSE_IA', 45, 3, 1, 1, 1,
    'Exception IA en attente de validation : extrait cadastral partiellement illisible.',
    'Contacter Marc-Antoine pour confirmer le numéro exact de section cadastrale.',
    '2026-11-12T14:30:00.000Z', '2026-11-18T16:00:00.000Z',
  ]);
  await tx.execute(insertCaseSql, [
    'case-fr-003', 'TRN-2026-FR-003', 'user-sophie', 'Transmission anticipée — Appartement Lyon 6e',
    'transmission', 'France métropolitaine', 'Lyon', 1, 0, 2, 420000,
    'Dossier complet et validé par Maître Jean-Marie, transmis à l’office notarial destinataire.',
    'TRANSMIS', 100, 0, 0, 5, 0, null,
    'Synthèse structurée transmise avec l’ensemble des justificatifs certifiés par validation humaine.',
    '2026-10-28T08:15:00.000Z', '2026-11-17T17:45:00.000Z',
  ]);

  const insertPersonSql =
    'INSERT INTO case_people (id, case_id, full_name, role_in_case, share_percent, identity_verified) VALUES (?, ?, ?, ?, ?, ?)';
  await tx.execute(insertPersonSql, ['p-1', 'case-gp-001', 'Nadia Deschamps', 'Demandeuse / Co-indivisaire', 25, 1]);
  await tx.execute(insertPersonSql, ['p-2', 'case-gp-001', 'Lucien Deschamps', 'Co-indivisaire', 25, 1]);
  await tx.execute(insertPersonSql, ['p-3', 'case-gp-001', 'Céline Deschamps', 'Co-indivisaire', 25, 0]);
  await tx.execute(insertPersonSql, ['p-4', 'case-gp-001', 'Marc Deschamps', 'Co-indivisaire', 25, 0]);
  await tx.execute(insertPersonSql, ['p-5', 'case-mq-002', 'Marc-Antoine Bellony', 'Demandeur / Co-indivisaire', 33.3, 1]);
  await tx.execute(insertPersonSql, ['p-6', 'case-fr-003', 'Sophie Laurent', 'Donatrice', 100, 1]);

  const insertPropSql =
    'INSERT INTO case_properties (id, case_id, label, territory, commune, cadastral_ref, estimated_value_eur) VALUES (?, ?, ?, ?, ?, ?, ?)';
  await tx.execute(insertPropSql, ['prop-1', 'case-gp-001', 'Maison familiale R+1', 'Guadeloupe', 'Les Abymes', 'Section AB n° 412', 245000]);
  await tx.execute(insertPropSql, ['prop-2', 'case-mq-002', 'Terrain agricole et constructible', 'Martinique', 'Morne-Rouge', 'Section D n° 189', 180000]);
  await tx.execute(insertPropSql, ['prop-3', 'case-fr-003', 'Appartement T4 Cours Franklin Roosevelt', 'France métropolitaine', 'Lyon', 'Section AK n° 74 (lot 12)', 420000]);

  const insertReqSql = `
    INSERT INTO document_requirements (id, case_id, code, title, category, why, how_to_obtain, required, status, linked_document_id, facilitator_note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const insertDocSql = `
    INSERT INTO documents (id, case_id, requirement_id, file_name, storage_path, storage_backend, mime_type, size_bytes, version, antivirus_status, validation_state, validated_by, validated_at, uploaded_at)
    VALUES (?, ?, ?, ?, ?, 'seed', ?, ?, ?, 'CLEAN', ?, ?, ?, ?)
  `;
  const insertAnaSql = `
    INSERT INTO document_analysis (
      id, document_id, label_badge, proposed_doc_type, confidence,
      extracted_people, extracted_dates, extracted_addresses, extracted_references, extracted_parcels,
      summary, ocr_text, has_exception, exception_reason, prompt_injection_detected, created_at
    ) VALUES (?, ?, 'PROPOSITION IA', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `;

  await tx.execute(insertReqSql, ['req-101', 'case-gp-001', 'piece_identite_demandeur', "Pièce d'identité du demandeur", 'identite', 'Vérifier votre identité.', 'Scan PDF recto-verso CNI ou passeport.', 1, 'HUMAN_VALIDATED', 'doc-101', 'CNI conforme.']);
  await tx.execute(insertReqSql, ['req-102', 'case-gp-001', 'acte_deces', 'Acte de décès', 'succession', 'Nécessaire pour documenter la succession.', 'Demande gratuite en mairie.', 1, 'HUMAN_VALIDATED', 'doc-102', 'Acte vérifié par Maître Jean-Marie.']);
  await tx.execute(insertReqSql, ['req-103', 'case-gp-001', 'livret_famille', 'Livret de famille complet', 'etat_civil', 'Établit la filiation entre héritiers.', 'Scan PDF de toutes les pages.', 1, 'HUMAN_VALIDATED', 'doc-103', null]);
  await tx.execute(insertReqSql, ['req-104', 'case-gp-001', 'extrait_naissance', 'Extraits d’acte de naissance', 'etat_civil', 'Confirme l’état civil de chaque héritier.', 'Service-public.fr ou mairie.', 1, 'HUMAN_VALIDATED', 'doc-104', null]);
  await tx.execute(insertReqSql, ['req-105', 'case-gp-001', 'extrait_cadastral', 'Extrait cadastral (Section AB n° 412)', 'propriete', 'Identifie la parcelle exacte en Guadeloupe.', 'cadastre.gouv.fr', 1, 'AI_PROPOSED', 'doc-105', null]);
  await tx.execute(insertReqSql, ['req-106', 'case-gp-001', 'titre_propriete', 'Titre de propriété ou attestation immobilière', 'propriete', 'Prouve l’origine de propriété du bien aux Abymes.', 'Acte notarié ou relevé SPF (3233-SD).', 1, 'MISSING', null, 'Pièce prioritaire manquante.']);
  await tx.execute(insertReqSql, ['req-107', 'case-gp-001', 'pieces_identite_heritiers', "Pièces d'identité des autres héritiers", 'identite', 'Requis pour tous les co-indivisaires.', 'Copie PDF recto-verso de Céline et Marc.', 1, 'MISSING', null, 'En attente de transmission familiale.']);

  await tx.execute(insertDocSql, ['doc-101', 'case-gp-001', 'req-101', 'CNI_Nadia_Deschamps.pdf', 'seed/cni_nadia.pdf', 'application/pdf', 412000, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);
  await tx.execute(insertAnaSql, ['ana-101', 'doc-101', "Pièce d'identité", 0.96, '["Nadia Deschamps"]', '["14/05/1979"]', '["Les Abymes, Guadeloupe"]', '["CNI-971-88412"]', '[]', 'PROPOSITION IA : Ce document semble être une pièce d’identité concernant Nadia Deschamps.', 'République Française Carte Nationale d’Identité Nadia Deschamps née le 14/05/1979 aux Abymes.', 0, null, now]);

  await tx.execute(insertDocSql, ['doc-102', 'case-gp-001', 'req-102', 'Acte_Deces_Henri_Deschamps.pdf', 'seed/acte_deces.pdf', 'application/pdf', 298400, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);
  await tx.execute(insertAnaSql, ['ana-102', 'doc-102', 'Acte de décès', 0.94, '["Henri Deschamps"]', '["03/11/2021"]', '["Pointe-à-Pitre, Guadeloupe"]', '["ACTE-2021-419"]', '[]', 'PROPOSITION IA : Ce document semble être un acte de décès concernant Henri Deschamps.', 'Mairie de Pointe-à-Pitre — Extrait d’acte de décès de Henri Deschamps survenu le 03/11/2021.', 0, null, now]);

  await tx.execute(insertDocSql, ['doc-103', 'case-gp-001', 'req-103', 'Livret_Famille_Deschamps.pdf', 'seed/livret.pdf', 'application/pdf', 1240000, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);
  await tx.execute(insertAnaSql, ['ana-103', 'doc-103', 'Livret de famille', 0.91, '["Henri Deschamps", "Nadia Deschamps", "Lucien Deschamps", "Céline Deschamps", "Marc Deschamps"]', '["18/06/1976"]', '["Les Abymes"]', '[]', '[]', 'PROPOSITION IA : Ce document semble être un livret de famille recensant 4 enfants.', 'Livret de famille Deschamps — 4 enfants inscrits.', 0, null, now]);

  await tx.execute(insertDocSql, ['doc-104', 'case-gp-001', 'req-104', 'Extraits_Naissance_Indivision.pdf', 'seed/naissance.pdf', 'application/pdf', 530000, 1, 'HUMAN_VALIDATED', 'M432HZ_SUPPORT', now, now]);
  await tx.execute(insertAnaSql, ['ana-104', 'doc-104', 'Extrait de naissance', 0.89, '["Nadia Deschamps", "Lucien Deschamps"]', '["14/05/1979", "22/09/1982"]', '["Les Abymes"]', '[]', '[]', 'PROPOSITION IA : Ce document semble contenir des extraits d’acte de naissance.', 'Extraits d’acte de naissance délivrés par la mairie des Abymes.', 0, null, now]);

  await tx.execute(insertDocSql, ['doc-105', 'case-gp-001', 'req-105', 'Plan_Cadastral_AB412.pdf', 'seed/cadastre.pdf', 'application/pdf', 684000, 1, 'AI_PROPOSED', null, null, now]);
  await tx.execute(insertAnaSql, ['ana-105', 'doc-105', 'Extrait cadastral', 0.87, '[]', '["15/11/2026"]', '["Les Abymes, 97139"]', '["CAD-97101-AB412"]', '["Section AB n° 412"]', 'PROPOSITION IA : Ce document semble être un extrait cadastral pour la parcelle Section AB n° 412.', 'Extrait du plan cadastral — Commune des Abymes — Section AB n° 412 — Contenance 620 m2.', 0, null, now]);

  await tx.execute(insertReqSql, ['req-201', 'case-mq-002', 'piece_identite_demandeur', "Pièce d'identité du demandeur", 'identite', 'Vérifier votre identité.', 'Scan PDF recto-verso.', 1, 'HUMAN_VALIDATED', 'doc-201', null]);
  await tx.execute(insertReqSql, ['req-202', 'case-mq-002', 'extrait_cadastral', 'Extrait cadastral (Morne-Rouge)', 'propriete', 'Identifier la parcelle à vendre.', 'cadastre.gouv.fr', 1, 'EXCEPTION_REVIEW', 'doc-202', 'Scan partiellement illisible signalé par l’IA.']);
  await tx.execute(insertReqSql, ['req-203', 'case-mq-002', 'titre_propriete', 'Titre de propriété', 'propriete', 'Indispensable avant compromis de vente.', 'Acte notarié ou relevé SPF.', 1, 'MISSING', null, null]);
  await tx.execute(insertReqSql, ['req-204', 'case-mq-002', 'pieces_identite_heritiers', "Pièces d'identité des co-indivisaires", 'identite', 'Accord de tous les indivisaires requis.', 'Scan PDF de chaque co-indivisaire.', 1, 'MISSING', null, null]);

  await tx.execute(insertDocSql, ['doc-201', 'case-mq-002', 'req-201', 'Passeport_Marc_Bellony.pdf', 'seed/passeport_marc.pdf', 'application/pdf', 385000, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);
  await tx.execute(insertAnaSql, ['ana-201', 'doc-201', "Pièce d'identité", 0.95, '["Marc-Antoine Bellony"]', '["09/03/1981"]', '["Fort-de-France"]', '["PP-972-1920"]', '[]', 'PROPOSITION IA : Ce document semble être une pièce d’identité concernant Marc-Antoine Bellony.', 'Passeport Marc-Antoine Bellony Fort-de-France.', 0, null, now]);

  await tx.execute(insertDocSql, ['doc-202', 'case-mq-002', 'req-202', 'Scan_Cadastre_Flou.pdf', 'seed/scan_flou.pdf', 'application/pdf', 142000, 1, 'EXCEPTION_REVIEW', null, null, now]);
  await tx.execute(insertAnaSql, ['ana-202', 'doc-202', 'Document ambigu', 0.48, '[]', '[]', '["Morne-Rouge"]', '[]', '["Section D ?"]', 'PROPOSITION IA : Document ambigu ou partiellement illisible, vérification humaine nécessaire.', 'Scan basse résolution illisible Section D n°...', 1, 'Document illisible : numéro de parcelle tronqué sur le scan déposé.', now]);

  await tx.execute(insertReqSql, ['req-301', 'case-fr-003', 'piece_identite_demandeur', "Pièce d'identité du demandeur", 'identite', 'Vérifier votre identité.', 'Scan PDF CNI.', 1, 'HUMAN_VALIDATED', 'doc-301', null]);
  await tx.execute(insertReqSql, ['req-302', 'case-fr-003', 'titre_propriete', 'Titre de propriété', 'propriete', 'Justifier la propriété du bien à transmettre.', 'Acte notarié.', 1, 'HUMAN_VALIDATED', 'doc-302', null]);
  await tx.execute(insertReqSql, ['req-303', 'case-fr-003', 'estimation_patrimoine', 'Estimation du patrimoine', 'patrimoine', 'Évaluer la valeur de transmission.', 'Avis de valeur.', 1, 'HUMAN_VALIDATED', 'doc-303', null]);

  await tx.execute(insertDocSql, ['doc-301', 'case-fr-003', 'req-301', 'CNI_Sophie_Laurent.pdf', 'seed/cni_sophie.pdf', 'application/pdf', 310000, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);
  await tx.execute(insertDocSql, ['doc-302', 'case-fr-003', 'req-302', 'Titre_Lyon6_Sophie_Laurent.pdf', 'seed/titre_lyon.pdf', 'application/pdf', 1540000, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);
  await tx.execute(insertDocSql, ['doc-303', 'case-fr-003', 'req-303', 'Estimation_Lyon6_2026.pdf', 'seed/estim_lyon.pdf', 'application/pdf', 490000, 1, 'HUMAN_VALIDATED', 'MAITRE_JEAN_MARIE', now, now]);

  await tx.execute(
    `INSERT INTO transmissions (id, case_id, recipient_name, recipient_type, recipient_email, status, sale_verified_by, package_summary, package_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'trans-001', 'case-fr-003', 'Office Notarial Bellecour — Me Delacroix', 'Notaire',
      'accueil@bellecour-notaires.exemple.fr', 'EN TRAITEMENT', null,
      'Dossier complet 100 % validé par Maître Jean-Marie — 3 pièces certifiées, synthèse patrimoniale jointe.',
      JSON.stringify({ reference: 'TRN-2026-FR-003', completenessScore: 100, documentsCount: 3 }),
      '2026-11-17T17:45:00.000Z', '2026-11-18T09:15:00.000Z',
    ]
  );

  await tx.execute('INSERT INTO chatbot_conversations (id, user_id, case_id, created_at) VALUES (?, ?, ?, ?)', ['conv-1', 'user-nadia', 'case-gp-001', now]);
  const insertMsgSql =
    'INSERT INTO chatbot_messages (id, conversation_id, case_id, sender_role, sender_name, body, is_reminder, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';
  await tx.execute(insertMsgSql, [
    'msg-1', 'conv-1', 'case-gp-001', 'system', 'Suivi automatique',
    'Votre dossier est actuellement complet à 78 %. Il manque encore 2 documents (Titre de propriété et pièces d’identité des co-indivisaires).',
    1, null, '2026-11-18T08:00:00.000Z',
  ]);
  await tx.execute(insertMsgSql, [
    'msg-2', 'conv-1', 'case-gp-001', 'facilitator', 'Maître Jean-Marie',
    'Bonjour Nadia, votre acte de décès et votre livret de famille sont validés. Dès que vous aurez retrouvé l’attestation immobilière ou relevé du Service de la Publicité Foncière, déposez le PDF ici.',
    0, null, '2026-11-18T11:20:00.000Z',
  ]);

  // created_at/updated_at are NOT NULL without default in PostgreSQL (migration 011); seed rows
  // take the same values as the 011 backfill rule (= published_at).
  const withSeedTimestamps = (row: unknown[]): unknown[] => [...row, row[row.length - 1], row[row.length - 1]];
  const insertArticleSql = `
    INSERT INTO media_articles (id, slug, title, category, excerpt, body, territory_focus, read_time_minutes, image_url, seo_keywords, published_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  await tx.execute(insertArticleSql, withSeedTimestamps([
    'art-1', 'sortir-indivision-guadeloupe-documents-essentiels',
    'Sortir de l’indivision en Guadeloupe : les 6 documents à réunir avant de consulter un notaire',
    'Guides',
    'Pourquoi les dossiers d’indivision prennent du retard aux Antilles et comment préparer un dossier exploitable sans multiplier les déplacements.',
    "En Guadeloupe comme en Martinique, de nombreuses parcelles restent en indivision sur deux ou trois générations. La principale cause de blocage n'est pas l'absence d'accord de principe, mais l'éparpillement des pièces : acte de décès, livret de famille incomplet, ou absence de référence cadastrale exacte. En préparant en amont votre pièce d'identité, le livret de famille, les actes de naissance avec filiation, le titre de propriété (ou demande 3233-SD au Service de la Publicité Foncière) et le plan cadastral sur cadastre.gouv.fr, vous permettez au notaire d'ouvrir immédiatement l'instruction sans perte de temps.",
    'Guadeloupe', 6, '/src/assets/images/media_indivision_guide_1795174468811.jpg',
    '["indivision", "guadeloupe", "notaire", "documents", "titre de propriété"]', '2026-11-10T10:00:00.000Z',
  ]));
  await tx.execute(insertArticleSql, withSeedTimestamps([
    'art-2', 'indivision-martinique-retrouver-titre-propriete',
    'Martinique : comment retrouver un titre de propriété ancien ou perdu ?',
    'Cas concrets',
    'La méthode étape par étape auprès du Service de la Publicité Foncière (formulaire 3233-SD) pour reconstituer l’origine d’un bien.',
    "Lorsqu'un bien familial en Martinique a été acquis il y a plusieurs décennies, il arrive que les héritiers n'aient plus l'acte authentique papier. Deux pistes complémentaires existent : identifier l'étude notariale ayant reçu l'acte d'origine (ou son successeur via la Chambre des Notaires) et déposer une demande de renseignements sommaires urgents ou de copie d'acte via le formulaire Cerfa 3233-SD auprès du Service de la Publicité Foncière compétent (Fort-de-France). Munissez-vous de la commune, de la section cadastrale et du nom complet du propriétaire initial.",
    'Martinique', 5, '/src/assets/images/media_guadeloupe_heritage_1795174469183.jpg',
    '["martinique", "titre de propriété", "patrimoine", "succession"]', '2026-11-12T10:00:00.000Z',
  ]));
  await tx.execute(insertArticleSql, withSeedTimestamps([
    'art-3', 'acte-de-notoriete-definition-et-delais',
    'Acte de notoriété : à quoi sert-il et qui peut l’établir ?',
    'Questions fréquentes',
    'Comprendre la différence entre livret de famille, acte de décès et acte de notoriété dans le règlement d’une succession.',
    "L'acte de notoriété est un acte authentique dressé exclusivement par un notaire après un décès. Il constate officiellement la qualité d'héritier de chaque membre de la famille et fixe la répartition des droits. Si vous ne possédez pas encore d'acte de notoriété au moment de constituer votre dossier préparatoire, cela ne vous empêche pas de réunir l'acte de décès, le livret de famille et les extraits d'acte de naissance : ce sont précisément ces pièces qui permettront au notaire destinataire de rédiger l'acte de notoriété.",
    'France métropolitaine', 4, '/src/assets/images/media_indivision_guide_1795174468811.jpg',
    '["acte de notoriété", "succession", "héritage", "notaire"]', '2026-11-14T10:00:00.000Z',
  ]));
  await tx.execute(insertArticleSql, withSeedTimestamps([
    'art-4', 'interview-maitre-jean-marie-facilitation-patrimoniale',
    'Entretien avec Maître Jean-Marie : « Rendre simple pour les familles ce qui est complexe pour les professionnels »',
    'Interviews',
    'Comment la facilitation numérique réduit les allers-retours documentaires entre héritiers dispersés entre les Antilles et l’Hexagone.',
    "Dans de nombreuses familles ultramarines, un héritier vit aux Abymes, un autre à Fort-de-France et un troisième à Lyon ou Paris. La facilitation patrimoniale vise à centraliser les justificatifs en un seul espace sécurisé, à vérifier leur lisibilité par analyse automatisée puis contrôle humain, et à transmettre un dossier structuré et exploitable au notaire choisi par la famille.",
    'Guadeloupe & Martinique', 7, '/src/assets/images/facilitator_portrait_1795174468624.jpg',
    '["indivision", "patrimoine", "guadeloupe", "martinique", "france"]', '2026-11-16T10:00:00.000Z',
  ]));

  const insertVideoSql = `
    INSERT INTO media_videos (id, title, series, duration_label, thumbnail_url, chapters_json, transcript, summary, published_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  await tx.execute(insertVideoSql, withSeedTimestamps([
    'vid-1', 'Comprendre l’indivision en 4 minutes : droits, blocages et solutions concrètes',
    'Série Fondamentaux M432Hz', '04:18', '/src/assets/images/hero_patrimoine_caribbean_1795174468990.jpg',
    JSON.stringify([
      { time: '00:00', label: 'Qu’est-ce que l’indivision ?' },
      { time: '01:15', label: 'Règle des 2/3 vs unanimité pour vendre' },
      { time: '02:40', label: 'Les pièces indispensables du dossier' },
    ]),
    "Transcription complète : L'indivision naît le plus souvent d'une succession lorsque plusieurs héritiers reçoivent ensemble un même bien immobilier. Pour les actes d'administration courante, la majorité des deux tiers des droits indivis suffit. En revanche, pour vendre le bien immobilier à l'amiable, l'unanimité des co-indivisaires est en principe requise, sauf procédure judiciaire spécifique. Avant toute démarche notariale, réunir l'ensemble des pièces d'état civil et le titre de propriété évite des mois d'attente.",
    'Décryptage clair des règles de majorité en indivision et de l’impact d’un dossier documentaire complet.', '2026-11-15T10:00:00.000Z',
  ]));
  await tx.execute(insertVideoSql, withSeedTimestamps([
    'vid-2', 'Préparer une vente en indivision entre la Guadeloupe et l’Hexagone',
    'Série Territoires & Patrimoine', '06:05', '/src/assets/images/media_guadeloupe_heritage_1795174469183.jpg',
    JSON.stringify([
      { time: '00:00', label: 'Distance géographique et procurations' },
      { time: '02:10', label: 'Vérification cadastrale aux Antilles' },
      { time: '04:30', label: 'Transmission structurée au notaire' },
    ]),
    "Transcription complète : Lorsque les co-indivisaires résident entre les Antilles et la France métropolitaine, la collecte papier est la première source d'abandon. En numérisant en PDF chaque pièce d'identité, le livret de famille et l'extrait cadastral, le dossier peut être contrôlé à distance et transmis proprement au notaire qui organisera le cas échéant les procurations authentiques.",
    'Retour d’expérience sur la coordination à distance des co-indivisaires et la vérification cadastrale.', '2026-11-17T10:00:00.000Z',
  ]));

  await tx.execute(
    'INSERT INTO partnerships (id, partner_name, partner_type, territory, status, agreement_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['part-1', 'Réseau Conseil Patrimoine Outre-Mer (étude de partenariat)', 'Partenaire patrimonial', 'Guadeloupe & Martinique', 'À VALIDER', 'Cadre contractuel en cours de revue juridique et déontologique.', now]
  );

  await tx.execute(
    `INSERT INTO remuneration_config (id, model_name, m432hz_percent, facilitator_percent, legal_validation_status, legal_disclaimer, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      'remun-default', 'Modèle interne configurable (50 % M432Hz / 50 % Maître Jean-Marie)', 50, 50,
      'À VALIDER JURIDIQUEMENT',
      "RÈGLE JURIDIQUE CRITIQUE : Aucun mécanisme de commission ne doit être activé en contradiction avec le droit applicable, les règles professionnelles et les obligations déontologiques des professions réglementées. Cette configuration est strictement interne et hypothétique tant qu'elle n'est pas validée juridiquement.",
      now,
    ]
  );

  await tx.execute(
    'INSERT INTO financial_events (id, case_id, partner_id, event_label, status, gross_amount_eur, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['fin-1', 'case-fr-003', 'part-1', 'Hypothèse dossier transmis — TRN-2026-FR-003 (soumis à validation)', 'POTENTIEL', 900, now]
  );
  await tx.execute(
    'INSERT INTO revenue_allocations (id, financial_event_id, recipient_entity, share_percent, amount_eur, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ['alloc-1a', 'fin-1', 'M432Hz', 50, 450, now]
  );
  await tx.execute(
    'INSERT INTO revenue_allocations (id, financial_event_id, recipient_entity, share_percent, amount_eur, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ['alloc-1b', 'fin-1', 'MAÎTRE JEAN-MARIE', 50, 450, now]
  );

  await tx.execute(
    'INSERT INTO financial_events (id, case_id, partner_id, event_label, status, gross_amount_eur, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['fin-2', 'case-gp-001', 'part-1', 'Hypothèse dossier en préparation — IND-2026-GP-001', 'POTENTIEL', 700, now]
  );
  await tx.execute(
    'INSERT INTO revenue_allocations (id, financial_event_id, recipient_entity, share_percent, amount_eur, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ['alloc-2a', 'fin-2', 'M432Hz', 50, 350, now]
  );
  await tx.execute(
    'INSERT INTO revenue_allocations (id, financial_event_id, recipient_entity, share_percent, amount_eur, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ['alloc-2b', 'fin-2', 'MAÎTRE JEAN-MARIE', 50, 350, now]
  );

  await tx.execute(
    'INSERT INTO audit_logs (id, actor_user_id, actor_role, action, resource_type, resource_id, ip_address, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['aud-1', 'admin-m432hz', 'admin', 'PLATFORM_INITIALIZED', 'system', 'platform', '127.0.0.1', JSON.stringify({ note: 'Base relationnelle et données initiales initialisées.' }), now]
  );
  await tx.execute(
    'INSERT INTO analytics_events (id, event_type, actor_user_id, case_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ['ev-1', 'CASE_CREATED', 'user-nadia', 'case-gp-001', JSON.stringify({ territory: 'Guadeloupe', caseType: 'indivision' }), '2026-11-10T09:00:00.000Z']
  );
    await tx.execute(
      'INSERT INTO analytics_events (id, event_type, actor_user_id, case_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['ev-2', 'DOCUMENT_UPLOADED', 'user-nadia', 'case-gp-001', JSON.stringify({ docType: 'Extrait cadastral' }), '2026-11-18T10:00:00.000Z']
    );
  });
}
