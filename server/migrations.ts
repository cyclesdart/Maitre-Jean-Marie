import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DbClient } from './db';

export interface MigrationRecord {
  version: string;
  name: string;
  checksum: string;
  applied_at: string;
}

export interface MigrationFile {
  version: string;
  name: string;
  upPath: string;
  downPath: string;
  upSql: string;
  downSql: string;
  checksum: string;
}

function getMigrationsDir(dialect: 'postgres' | 'sqlite'): string {
  return path.resolve(process.cwd(), 'migrations', dialect === 'postgres' ? 'pg' : 'sqlite');
}

export function loadMigrationFiles(dialect: 'postgres' | 'sqlite'): MigrationFile[] {
  const dir = getMigrationsDir(dialect);
  if (!fs.existsSync(dir)) {
    throw new Error(`Répertoire de migrations introuvable : ${dir}`);
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.up.sql'))
    .sort();

  return files.map((file) => {
    const base = file.replace(/\.up\.sql$/, '');
    const [version, ...rest] = base.split('_');
    const name = rest.join('_') || base;
    const upPath = path.join(dir, file);
    const downPath = path.join(dir, `${base}.down.sql`);
    const upSql = fs.readFileSync(upPath, 'utf8');
    const downSql = fs.existsSync(downPath) ? fs.readFileSync(downPath, 'utf8') : '';
    const checksum = crypto.createHash('sha256').update(upSql).digest('hex');
    return { version, name, upPath, downPath, upSql, downSql, checksum };
  });
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  let prevWord = '';
  let prevPrevWord = '';
  let sawTriggerHeader = false;
  let inTriggerBlock = false;
  let triggerCaseDepth = 0;
  let triggerEnded = false;

  const resetStatementState = () => {
    prevWord = '';
    prevPrevWord = '';
    sawTriggerHeader = false;
    inTriggerBlock = false;
    triggerCaseDepth = 0;
    triggerEnded = false;
  };

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        if (current.trim().length > 0) current += '\n';
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += "'";
          i += 1;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"') {
        if (next === '"') {
          current += '"';
          i += 1;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) {
        j += 1;
      }
      const rawWord = sql.slice(i, j);
      const word = rawWord.toUpperCase();
      current += rawWord;
      i = j - 1;

      if (!inTriggerBlock) {
        if (
          word === 'TRIGGER' &&
          (prevWord === 'CREATE' ||
            (prevPrevWord === 'CREATE' && (prevWord === 'TEMP' || prevWord === 'TEMPORARY')))
        ) {
          sawTriggerHeader = true;
        } else if (sawTriggerHeader && word === 'BEGIN') {
          inTriggerBlock = true;
          sawTriggerHeader = false;
          triggerCaseDepth = 0;
          triggerEnded = false;
        }
      } else {
        if (word === 'CASE') {
          triggerCaseDepth += 1;
        } else if (word === 'END') {
          if (triggerCaseDepth > 0) {
            triggerCaseDepth -= 1;
          } else {
            triggerEnded = true;
          }
        }
      }

      prevPrevWord = prevWord;
      prevWord = word;
      continue;
    }

    current += ch;

    if (ch === ';') {
      if (!inTriggerBlock || triggerEnded) {
        const stmt = current.trim().replace(/;+\s*$/, '').trim();
        if (stmt.length > 0) statements.push(stmt);
        current = '';
        resetStatementState();
      }
    }
  }

  const tail = current.trim().replace(/;+\s*$/, '').trim();
  if (tail.length > 0) {
    statements.push(tail);
  }
  return statements;
}

async function ensureMigrationsTable(db: DbClient): Promise<void> {
  await db.execRaw(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

async function executeSqliteIdempotentMigration(tx: DbClient, sql: string): Promise<void> {
  const statements = splitSqlStatements(sql);
  for (const stmt of statements) {
    const alterMatch = stmt.match(/^ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+COLUMN\s+([a-zA-Z0-9_]+)\s+/i);
    if (alterMatch) {
      const table = alterMatch[1];
      const column = alterMatch[2];
      const cols = await tx.queryAll<{ name: string }>(`PRAGMA table_info(${table})`);
      if (cols.some((c) => c.name.toLowerCase() === column.toLowerCase())) {
        continue;
      }
    }
    await tx.execRaw(`${stmt};`);
  }
}

const PG_MIGRATION_ADVISORY_LOCK_KEY = 84321001;

function assertPgMigrationSessionSafe(db: DbClient): void {
  if (db.dialect === 'postgres' && db.poolerMode === 'transaction') {
    throw new Error(
      'Migrations bloquées sur Supavisor Transaction Pooler (port 6543 / pgbouncer=true) : utilisez le Session Pooler (port 5432, MIGRATION_DATABASE_URL ou DATABASE_URL) pour les migrations et verrous consultatifs.'
    );
  }
}

async function withMigrationAdvisoryLock<T>(db: DbClient, fn: (sessionDb: DbClient) => Promise<T>): Promise<T> {
  assertPgMigrationSessionSafe(db);
  if (db.dialect !== 'postgres') {
    return fn(db);
  }

  const runWithSession = async (sessionDb: DbClient): Promise<T> => {
    await sessionDb.execute('SELECT pg_advisory_lock(?)', [PG_MIGRATION_ADVISORY_LOCK_KEY]);
    try {
      return await fn(sessionDb);
    } finally {
      try {
        await sessionDb.execute('SELECT pg_advisory_unlock(?)', [PG_MIGRATION_ADVISORY_LOCK_KEY]);
      } catch (unlockErr) {
        console.error('Failed to release PostgreSQL migration advisory lock:', unlockErr);
      }
    }
  };

  if (db.withDedicatedSession) {
    return db.withDedicatedSession(runWithSession);
  }
  return runWithSession(db);
}

export async function runMigrationsUp(db: DbClient): Promise<{ applied: string[]; skipped: string[] }> {
  return withMigrationAdvisoryLock(db, async (sessionDb) => {
    await ensureMigrationsTable(sessionDb);
    const migrations = loadMigrationFiles(sessionDb.dialect);
    const appliedRows = await sessionDb.queryAll<MigrationRecord>(
      'SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC'
    );
    const appliedMap = new Map(appliedRows.map((r) => [r.version, r]));

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const mig of migrations) {
      const existing = appliedMap.get(mig.version);
      if (existing) {
        if (existing.checksum !== mig.checksum) {
          throw new Error(
            `Intégrité migration compromise : la migration ${mig.version}_${mig.name} a déjà été exécutée avec un checksum différent.`
          );
        }
        skipped.push(mig.version);
        continue;
      }

      await sessionDb.transaction(async (tx) => {
        if (sessionDb.dialect === 'sqlite') {
          await executeSqliteIdempotentMigration(tx, mig.upSql);
        } else {
          await tx.execRaw(mig.upSql);
        }
        await tx.execute(
          'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
          [mig.version, mig.name, mig.checksum, new Date().toISOString()]
        );
      });
      applied.push(mig.version);
    }

    return { applied, skipped };
  });
}

export async function rollbackLastMigration(db: DbClient): Promise<{ rolledBack: string | null }> {
  return withMigrationAdvisoryLock(db, async (sessionDb) => {
    await ensureMigrationsTable(sessionDb);
    const last = await sessionDb.queryOne<MigrationRecord>(
      'SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version DESC LIMIT 1'
    );
    if (!last) {
      return { rolledBack: null };
    }
    const migrations = loadMigrationFiles(sessionDb.dialect);
    const mig = migrations.find((m) => m.version === last.version);
    if (!mig || !mig.downSql.trim()) {
      throw new Error(`Script de retour arrière (.down.sql) introuvable pour la migration ${last.version}.`);
    }

    await sessionDb.transaction(async (tx) => {
      await tx.execRaw(mig.downSql);
      await tx.execute('DELETE FROM schema_migrations WHERE version = ?', [last.version]);
    });

    return { rolledBack: last.version };
  });
}

export async function getMigrationStatus(db: DbClient): Promise<{
  dialect: 'postgres' | 'sqlite';
  applied: MigrationRecord[];
  pending: string[];
}> {
  await ensureMigrationsTable(db);
  const migrations = loadMigrationFiles(db.dialect);
  const applied = await db.queryAll<MigrationRecord>(
    'SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC'
  );
  const appliedSet = new Set(applied.map((a) => a.version));
  const pending = migrations.filter((m) => !appliedSet.has(m.version)).map((m) => `${m.version}_${m.name}`);
  return { dialect: db.dialect, applied, pending };
}

/**
 * Lightweight startup check (zero DDL, zero advisory lock): verifies that CI/CD migrations
 * have already been applied and match expected checksums.
 */
export async function verifyDatabaseSchemaReady(db: DbClient): Promise<{
  ready: boolean;
  appliedCount: number;
  pending: string[];
}> {
  const migrations = loadMigrationFiles(db.dialect);
  let appliedRows: MigrationRecord[];
  try {
    appliedRows = await db.queryAll<MigrationRecord>(
      'SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC'
    );
  } catch (err) {
    throw new Error(
      `Schéma base de données non initialisé (table schema_migrations absente ou inaccessible). Exécutez "npm run migrate:up" avant le démarrage (${err instanceof Error ? err.message : 'erreur SQL'}).`
    );
  }

  const appliedMap = new Map(appliedRows.map((r) => [r.version, r]));
  const pending: string[] = [];
  for (const mig of migrations) {
    const existing = appliedMap.get(mig.version);
    if (!existing) {
      pending.push(`${mig.version}_${mig.name}`);
      continue;
    }
    if (existing.checksum !== mig.checksum) {
      throw new Error(
        `Intégrité schéma compromise : la migration ${mig.version}_${mig.name} a un checksum différent de celui appliqué en base.`
      );
    }
  }

  if (pending.length > 0) {
    throw new Error(
      `Migrations PostgreSQL en attente (${pending.join(', ')}). Exécutez "npm run migrate:up" via CI/CD avant de démarrer l'application.`
    );
  }

  return { ready: true, appliedCount: appliedRows.length, pending };
}
