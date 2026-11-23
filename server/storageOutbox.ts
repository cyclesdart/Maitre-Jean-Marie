import crypto from 'node:crypto';
import path from 'node:path';
import {
  getStorageConfig,
  getStorageOutboxConfig,
  redactStorageErrorMessage,
  type StorageConfig,
} from './config';
import { getDb, type DbClient } from './db';
import { writeAuditLog } from './security';
import { deleteStoredObject } from './storage';

export type StorageOperationType = 'DELETE_OBJECT' | 'COMPENSATE_UPLOAD_DELETE' | 'MIGRATION_DELETE_SOURCE';
export type StorageOperationBackend = 's3' | 'local-encrypted' | 'local';
export type StorageOperationStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface StorageOperationRecord {
  id: string;
  operationType: StorageOperationType;
  backend: StorageOperationBackend;
  storageKey: string;
  documentId: string | null;
  caseId: string | null;
  rgpdRequestId: string | null;
  reason: string | null;
  status: StorageOperationStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lockedAt: string | null;
  lockedBy: string | null;
  lastError: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueStorageOperationInput {
  operationType: StorageOperationType;
  backend: string;
  storageKey: string;
  documentId?: string | null;
  caseId?: string | null;
  rgpdRequestId?: string | null;
  reason?: string | null;
  maxAttempts?: number;
  attempts?: number;
  nextAttemptAt?: string;
  lastError?: string | null;
  now?: Date;
}

export interface StorageOutboxWorkerOptions {
  db?: DbClient;
  storageConfig?: StorageConfig;
  batchSize?: number;
  maxBatches?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  lockTimeoutMs?: number;
  workerId?: string;
  now?: Date;
  dryRun?: boolean;
  actorUserId?: string | null;
  operationIds?: string[];
  deleteFn?: (backend: string, key: string, cfg?: StorageConfig) => Promise<void>;
  onBeforeExecute?: (op: StorageOperationRecord) => Promise<void>;
}

export interface StorageOutboxWorkerReport {
  workerId: string;
  dryRun: boolean;
  reclaimedToPending: number;
  reclaimedToFailed: number;
  claimed: number;
  completed: number;
  retried: number;
  failed: number;
  abortedReferenced: number;
  lockLost: number;
  pendingInspectCount?: number;
  operationIds: string[];
  errors: Array<{ operationId: string; storageKey: string; status: StorageOperationStatus; error: string }>;
}

function mapStorageOperationRow(row: Record<string, unknown>): StorageOperationRecord {
  return {
    id: String(row.id),
    operationType: String(row.operation_type) as StorageOperationType,
    backend: String(row.backend) as StorageOperationBackend,
    storageKey: String(row.storage_key),
    documentId: row.document_id ? String(row.document_id) : null,
    caseId: row.case_id ? String(row.case_id) : null,
    rgpdRequestId: row.rgpd_request_id ? String(row.rgpd_request_id) : null,
    reason: row.reason ? String(row.reason) : null,
    status: String(row.status) as StorageOperationStatus,
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    nextAttemptAt: String(row.next_attempt_at),
    lockedAt: row.locked_at ? String(row.locked_at) : null,
    lockedBy: row.locked_by ? String(row.locked_by) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function normalizeStorageBackend(rawBackend: string | null | undefined): StorageOperationBackend | null {
  if (!rawBackend) return null;
  const trimmed = rawBackend.trim().toLowerCase();
  if (trimmed === 's3' || trimmed === 'local-encrypted' || trimmed === 'local') {
    return trimmed;
  }
  return null;
}

/**
 * Checks whether a storage key/path is still referenced by ANY active or legally retained
 * document or document version in the database.
 */
export async function isStorageKeyReferenced(db: DbClient, storageKey: string): Promise<boolean> {
  const candidates = [storageKey];
  if (path.isAbsolute(storageKey)) {
    const resolved = path.resolve(storageKey);
    if (resolved !== storageKey) {
      candidates.push(resolved);
    }
  }

  for (const candidate of candidates) {
    const activeDoc = await db.queryOne<{ id: string }>(
      `SELECT id
       FROM documents
       WHERE (deleted_at IS NULL OR retention_until IS NOT NULL)
         AND (storage_key = ? OR storage_path = ?)
       LIMIT 1`,
      [candidate, candidate]
    );
    if (activeDoc) return true;

    const activeVersion = await db.queryOne<{ id: string }>(
      `SELECT v.id
       FROM document_versions v
       JOIN documents d ON d.id = v.document_id
       WHERE (d.deleted_at IS NULL OR d.retention_until IS NOT NULL)
         AND (v.storage_key = ? OR v.storage_path = ?)
       LIMIT 1`,
      [candidate, candidate]
    );
    if (activeVersion) return true;
  }

  return false;
}

export async function enqueueStorageOperation(
  dbOrTx: DbClient,
  input: EnqueueStorageOperationInput
): Promise<{ operation: StorageOperationRecord; deduplicated: boolean } | null> {
  const backend = normalizeStorageBackend(input.backend);
  if (!backend || !input.storageKey.trim()) {
    return null;
  }

  const outboxCfg = getStorageOutboxConfig();
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const opId = `sop-${crypto.randomUUID().slice(0, 12)}`;
  const maxAttempts = Math.max(1, Math.trunc(input.maxAttempts ?? outboxCfg.maxAttempts));
  const attempts = Math.max(0, Math.trunc(input.attempts ?? 0));
  const nextAttemptAt = input.nextAttemptAt ?? nowIso;
  const redactedErr = input.lastError ? redactStorageErrorMessage(input.lastError) : null;

  const insertRes = await dbOrTx.execute(
    `INSERT INTO storage_operations (
       id, operation_type, backend, storage_key, document_id, case_id, rgpd_request_id, reason,
       status, attempts, max_attempts, next_attempt_at, last_error, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [
      opId,
      input.operationType,
      backend,
      input.storageKey,
      input.documentId ?? null,
      input.caseId ?? null,
      input.rgpdRequestId ?? null,
      input.reason ?? null,
      attempts,
      maxAttempts,
      nextAttemptAt,
      redactedErr,
      nowIso,
      nowIso,
    ]
  );

  if (insertRes.rowCount > 0) {
    const created = await dbOrTx.queryOne<Record<string, unknown>>(
      'SELECT * FROM storage_operations WHERE id = ?',
      [opId]
    );
    if (created) {
      return { operation: mapStorageOperationRow(created), deduplicated: false };
    }
  }

  const existing = await dbOrTx.queryOne<Record<string, unknown>>(
    `SELECT * FROM storage_operations
     WHERE operation_type = ? AND backend = ? AND storage_key = ? AND status IN ('PENDING', 'PROCESSING')
     LIMIT 1`,
    [input.operationType, backend, input.storageKey]
  );
  if (!existing) {
    throw new Error(`Impossible de créer ou retrouver l'opération de stockage pour ${input.storageKey}.`);
  }
  return { operation: mapStorageOperationRow(existing), deduplicated: true };
}

export async function enqueueStorageOperations(
  dbOrTx: DbClient,
  inputs: EnqueueStorageOperationInput[]
): Promise<StorageOperationRecord[]> {
  const results: StorageOperationRecord[] = [];
  const seenKeys = new Set<string>();

  for (const item of inputs) {
    const backend = normalizeStorageBackend(item.backend);
    if (!backend || !item.storageKey.trim()) continue;
    const dedupKey = `${item.operationType}:${backend}:${item.storageKey}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const enqueued = await enqueueStorageOperation(dbOrTx, item);
    if (enqueued) {
      results.push(enqueued.operation);
    }
  }
  return results;
}

export async function compensateUploadedObject(params: {
  db?: DbClient;
  storageConfig?: StorageConfig;
  backend: string;
  key: string;
  caseId?: string | null;
  documentId?: string | null;
  reason?: string;
  actorUserId?: string | null;
  deleteFn?: (backend: string, key: string, cfg?: StorageConfig) => Promise<void>;
}): Promise<{
  action: 'DELETED' | 'ENQUEUED' | 'ABORTED_REFERENCED';
  operationId?: string;
  error?: string;
}> {
  const db = params.db ?? getDb();
  const cfg = params.storageConfig ?? getStorageConfig();
  const outboxCfg = getStorageOutboxConfig();
  const deleteFn = params.deleteFn ?? deleteStoredObject;

  // Never delete an object that is still referenced by an active/retained document in DB
  if (await isStorageKeyReferenced(db, params.key)) {
    await writeAuditLog({
      actorUserId: params.actorUserId ?? null,
      action: 'UPLOAD_COMPENSATION_ABORTED_REFERENCED',
      resourceType: 'storage',
      resourceId: params.documentId ?? null,
      details: { backend: params.backend, storageKey: params.key, caseId: params.caseId ?? null },
      critical: false,
      client: db,
    });
    return { action: 'ABORTED_REFERENCED' };
  }

  try {
    await deleteFn(params.backend, params.key, cfg);
    await writeAuditLog({
      actorUserId: params.actorUserId ?? null,
      action: 'UPLOAD_COMPENSATED_DELETED',
      resourceType: 'storage',
      resourceId: params.documentId ?? null,
      details: { backend: params.backend, storageKey: params.key, reason: params.reason ?? 'SQL_TX_FAILED' },
      critical: false,
      client: db,
    });
    return { action: 'DELETED' };
  } catch (deleteErr) {
    const redactedErr = redactStorageErrorMessage(deleteErr, [cfg.s3AccessKeyId, cfg.s3SecretAccessKey]);
    const now = new Date();
    const nextAttemptAt = new Date(now.getTime() + outboxCfg.baseBackoffMs).toISOString();
    const enqueued = await enqueueStorageOperation(db, {
      operationType: 'COMPENSATE_UPLOAD_DELETE',
      backend: params.backend,
      storageKey: params.key,
      documentId: params.documentId ?? null,
      caseId: params.caseId ?? null,
      reason: params.reason ?? 'UPLOAD_SQL_COMPENSATION',
      attempts: 1,
      maxAttempts: outboxCfg.maxAttempts,
      nextAttemptAt,
      lastError: redactedErr,
      now,
    });

    await writeAuditLog({
      actorUserId: params.actorUserId ?? null,
      action: 'UPLOAD_COMPENSATION_ENQUEUED',
      resourceType: 'storage',
      resourceId: enqueued?.operation.id ?? params.documentId ?? null,
      details: {
        backend: params.backend,
        storageKey: params.key,
        reason: params.reason ?? 'UPLOAD_SQL_COMPENSATION',
        error: redactedErr,
      },
      critical: false,
      client: db,
    });

    return {
      action: 'ENQUEUED',
      operationId: enqueued?.operation.id,
      error: redactedErr,
    };
  }
}

export async function reclaimStaleStorageOperations(
  db: DbClient,
  opts?: { now?: Date; lockTimeoutMs?: number }
): Promise<{ reclaimedToPending: number; reclaimedToFailed: number }> {
  const outboxCfg = getStorageOutboxConfig();
  const now = opts?.now ?? new Date();
  const nowIso = now.toISOString();
  const lockTimeoutMs = opts?.lockTimeoutMs ?? outboxCfg.lockTimeoutMs;
  const staleBeforeIso = new Date(now.getTime() - lockTimeoutMs).toISOString();

  return db.transaction(async (tx) => {
    const staleRows = await tx.queryAll<Record<string, unknown>>(
      `SELECT id, attempts, max_attempts, last_error
       FROM storage_operations
       WHERE status = 'PROCESSING' AND locked_at IS NOT NULL AND locked_at <= ?`,
      [staleBeforeIso]
    );

    let reclaimedToPending = 0;
    let reclaimedToFailed = 0;

    for (const row of staleRows) {
      const id = String(row.id);
      const attempts = Number(row.attempts ?? 0);
      const maxAttempts = Number(row.max_attempts ?? outboxCfg.maxAttempts);

      if (attempts >= maxAttempts) {
        const res = await tx.execute(
          `UPDATE storage_operations
           SET status = 'FAILED',
               locked_at = NULL,
               locked_by = NULL,
               last_error = COALESCE(last_error, 'STALE_LOCK_MAX_ATTEMPTS_EXCEEDED'),
               updated_at = ?
           WHERE id = ? AND status = 'PROCESSING' AND locked_at <= ?`,
          [nowIso, id, staleBeforeIso]
        );
        if (res.rowCount > 0) reclaimedToFailed += 1;
      } else {
        const res = await tx.execute(
          `UPDATE storage_operations
           SET status = 'PENDING',
               locked_at = NULL,
               locked_by = NULL,
               next_attempt_at = ?,
               last_error = COALESCE(last_error, 'RECLAIMED_AFTER_STALE_LOCK'),
               updated_at = ?
           WHERE id = ? AND status = 'PROCESSING' AND locked_at <= ?`,
          [nowIso, nowIso, id, staleBeforeIso]
        );
        if (res.rowCount > 0) reclaimedToPending += 1;
      }
    }

    return { reclaimedToPending, reclaimedToFailed };
  });
}

export async function claimStorageOperationsBatch(
  db: DbClient,
  opts: {
    workerId: string;
    batchSize: number;
    now: Date;
    operationIds?: string[];
  }
): Promise<StorageOperationRecord[]> {
  const nowIso = opts.now.toISOString();
  const cleanIds = (opts.operationIds ?? []).map((id) => id.trim()).filter(Boolean);
  if (opts.operationIds && cleanIds.length === 0) {
    return [];
  }

  return db.transaction(async (tx) => {
    if (tx.dialect === 'postgres') {
      const params: unknown[] = [nowIso];
      let idFilterSql = '';
      if (cleanIds.length > 0) {
        const idPlaceholders = cleanIds.map(() => '?').join(', ');
        idFilterSql = `AND id IN (${idPlaceholders})`;
        params.push(...cleanIds);
      }
      params.push(opts.batchSize, nowIso, opts.workerId, nowIso);

      const claimed = await tx.queryAll<Record<string, unknown>>(
        `WITH cte AS (
           SELECT id
           FROM storage_operations
           WHERE status = 'PENDING'
             AND next_attempt_at <= ?
             ${idFilterSql}
           ORDER BY next_attempt_at ASC, created_at ASC
           LIMIT ?
           FOR UPDATE SKIP LOCKED
         )
         UPDATE storage_operations
         SET status = 'PROCESSING',
             attempts = attempts + 1,
             locked_at = ?,
             locked_by = ?,
             updated_at = ?
         FROM cte
         WHERE storage_operations.id = cte.id
         RETURNING storage_operations.*`,
        params
      );
      return claimed.map(mapStorageOperationRow);
    }

    // SQLite: transaction() already holds txMutex + BEGIN IMMEDIATE
    const selectParams: unknown[] = [nowIso];
    let idFilterSql = '';
    if (cleanIds.length > 0) {
      const idPlaceholders = cleanIds.map(() => '?').join(', ');
      idFilterSql = `AND id IN (${idPlaceholders})`;
      selectParams.push(...cleanIds);
    }
    selectParams.push(opts.batchSize);

    const candidates = await tx.queryAll<{ id: string }>(
      `SELECT id
       FROM storage_operations
       WHERE status = 'PENDING'
         AND next_attempt_at <= ?
         ${idFilterSql}
       ORDER BY next_attempt_at ASC, created_at ASC
       LIMIT ?`,
      selectParams
    );

    if (candidates.length === 0) {
      return [];
    }

    const claimedIds: string[] = [];
    for (const c of candidates) {
      const upd = await tx.execute(
        `UPDATE storage_operations
         SET status = 'PROCESSING',
             attempts = attempts + 1,
             locked_at = ?,
             locked_by = ?,
             updated_at = ?
         WHERE id = ? AND status = 'PENDING'`,
        [nowIso, opts.workerId, nowIso, c.id]
      );
      if (upd.rowCount === 1) {
        claimedIds.push(c.id);
      }
    }

    if (claimedIds.length === 0) {
      return [];
    }

    const rowPlaceholders = claimedIds.map(() => '?').join(', ');
    const rows = await tx.queryAll<Record<string, unknown>>(
      `SELECT * FROM storage_operations WHERE id IN (${rowPlaceholders}) ORDER BY next_attempt_at ASC, created_at ASC`,
      claimedIds
    );
    return rows.map(mapStorageOperationRow);
  });
}

export function computeNextBackoffMs(attempts: number, baseBackoffMs: number, maxBackoffMs: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(maxBackoffMs, baseBackoffMs * 2 ** exponent);
}

export async function runStorageOutboxWorker(options?: StorageOutboxWorkerOptions): Promise<StorageOutboxWorkerReport> {
  const db = options?.db ?? getDb();
  const cfg = options?.storageConfig ?? getStorageConfig();
  const outboxCfg = getStorageOutboxConfig();
  const batchSize = Math.max(1, Math.trunc(options?.batchSize ?? outboxCfg.batchSize));
  const maxBatches = Math.max(1, Math.trunc(options?.maxBatches ?? 10));
  const baseBackoffMs = options?.baseBackoffMs ?? outboxCfg.baseBackoffMs;
  const maxBackoffMs = options?.maxBackoffMs ?? outboxCfg.maxBackoffMs;
  const lockTimeoutMs = options?.lockTimeoutMs ?? outboxCfg.lockTimeoutMs;
  const workerId = options?.workerId ?? `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const deleteFn = options?.deleteFn ?? deleteStoredObject;
  const dryRun = Boolean(options?.dryRun);
  const effectiveNow = () => options?.now ?? new Date();

  const report: StorageOutboxWorkerReport = {
    workerId,
    dryRun,
    reclaimedToPending: 0,
    reclaimedToFailed: 0,
    claimed: 0,
    completed: 0,
    retried: 0,
    failed: 0,
    abortedReferenced: 0,
    lockLost: 0,
    operationIds: [],
    errors: [],
  };

  if (dryRun) {
    const nowIso = effectiveNow().toISOString();
    const due = await db.queryAll<Record<string, unknown>>(
      `SELECT id FROM storage_operations WHERE status = 'PENDING' AND next_attempt_at <= ? ORDER BY next_attempt_at ASC LIMIT ?`,
      [nowIso, batchSize]
    );
    report.pendingInspectCount = due.length;
    report.operationIds = due.map((r) => String(r.id));
    return report;
  }

  const reclaim = await reclaimStaleStorageOperations(db, {
    now: effectiveNow(),
    lockTimeoutMs,
  });
  report.reclaimedToPending = reclaim.reclaimedToPending;
  report.reclaimedToFailed = reclaim.reclaimedToFailed;

  if (reclaim.reclaimedToPending > 0 || reclaim.reclaimedToFailed > 0) {
    await writeAuditLog({
      actorUserId: options?.actorUserId ?? null,
      action: 'STORAGE_OUTBOX_RECLAIMED',
      resourceType: 'storage',
      details: {
        workerId,
        reclaimedToPending: reclaim.reclaimedToPending,
        reclaimedToFailed: reclaim.reclaimedToFailed,
      },
      critical: false,
      client: db,
    });
  }

  for (let batchIdx = 0; batchIdx < maxBatches; batchIdx += 1) {
    const batch = await claimStorageOperationsBatch(db, {
      workerId,
      batchSize,
      now: effectiveNow(),
      operationIds: options?.operationIds,
    });

    if (batch.length === 0) {
      break;
    }

    report.claimed += batch.length;

    for (const op of batch) {
      report.operationIds.push(op.id);

      // Guard 1 (outside SQL tx): NEVER delete any object still referenced in DB
      const referenced = await isStorageKeyReferenced(db, op.storageKey);
      if (referenced) {
        const nowIso = effectiveNow().toISOString();
        const abortMsg = 'ABORTED_REFERENCED_OBJECT: objet toujours référencé par un document actif ou conservé.';
        const upd = await db.execute(
          `UPDATE storage_operations
           SET status = 'FAILED',
               locked_at = NULL,
               locked_by = NULL,
               last_error = ?,
               updated_at = ?
           WHERE id = ? AND status = 'PROCESSING' AND locked_by = ?`,
          [abortMsg, nowIso, op.id, workerId]
        );
        if (upd.rowCount === 0) {
          report.lockLost += 1;
        } else {
          report.abortedReferenced += 1;
          report.failed += 1;
          report.errors.push({ operationId: op.id, storageKey: op.storageKey, status: 'FAILED', error: abortMsg });
          await writeAuditLog({
            actorUserId: options?.actorUserId ?? null,
            action: 'STORAGE_OPERATION_BLOCKED_REFERENCED',
            resourceType: 'storage',
            resourceId: op.id,
            details: { backend: op.backend, storageKey: op.storageKey, documentId: op.documentId, workerId },
            critical: false,
            client: db,
          });
        }
        continue;
      }

      // Hook for deterministic interruption/crash testing during PROCESSING
      if (options?.onBeforeExecute) {
        await options.onBeforeExecute(op);
      }

      // Execute external/local storage operation strictly OUTSIDE any SQL transaction
      try {
        await deleteFn(op.backend, op.storageKey, cfg);
        const nowIso = effectiveNow().toISOString();
        const upd = await db.execute(
          `UPDATE storage_operations
           SET status = 'COMPLETED',
               locked_at = NULL,
               locked_by = NULL,
               last_error = NULL,
               completed_at = ?,
               updated_at = ?
           WHERE id = ? AND status = 'PROCESSING' AND locked_by = ?`,
          [nowIso, nowIso, op.id, workerId]
        );

        if (upd.rowCount === 0) {
          report.lockLost += 1;
        } else {
          report.completed += 1;
          await writeAuditLog({
            actorUserId: options?.actorUserId ?? null,
            action: 'STORAGE_OPERATION_COMPLETED',
            resourceType: 'storage',
            resourceId: op.id,
            details: {
              operationType: op.operationType,
              backend: op.backend,
              storageKey: op.storageKey,
              documentId: op.documentId,
              attempts: op.attempts,
              workerId,
            },
            critical: false,
            client: db,
          });
        }
      } catch (err) {
        const execNow = effectiveNow();
        const nowIso = execNow.toISOString();
        const redactedErr = redactStorageErrorMessage(err, [cfg.s3AccessKeyId, cfg.s3SecretAccessKey]);
        const exhausted = op.attempts >= op.maxAttempts;

        if (exhausted) {
          const upd = await db.execute(
            `UPDATE storage_operations
             SET status = 'FAILED',
                 locked_at = NULL,
                 locked_by = NULL,
                 last_error = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'PROCESSING' AND locked_by = ?`,
            [redactedErr, nowIso, op.id, workerId]
          );
          if (upd.rowCount === 0) {
            report.lockLost += 1;
          } else {
            report.failed += 1;
            report.errors.push({ operationId: op.id, storageKey: op.storageKey, status: 'FAILED', error: redactedErr });
            await writeAuditLog({
              actorUserId: options?.actorUserId ?? null,
              action: 'STORAGE_OPERATION_FAILED',
              resourceType: 'storage',
              resourceId: op.id,
              details: {
                operationType: op.operationType,
                backend: op.backend,
                storageKey: op.storageKey,
                attempts: op.attempts,
                maxAttempts: op.maxAttempts,
                error: redactedErr,
                workerId,
              },
              critical: false,
              client: db,
            });
          }
        } else {
          const delayMs = computeNextBackoffMs(op.attempts, baseBackoffMs, maxBackoffMs);
          const nextAttemptIso = new Date(execNow.getTime() + delayMs).toISOString();
          const upd = await db.execute(
            `UPDATE storage_operations
             SET status = 'PENDING',
                 locked_at = NULL,
                 locked_by = NULL,
                 next_attempt_at = ?,
                 last_error = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'PROCESSING' AND locked_by = ?`,
            [nextAttemptIso, redactedErr, nowIso, op.id, workerId]
          );
          if (upd.rowCount === 0) {
            report.lockLost += 1;
          } else {
            report.retried += 1;
            report.errors.push({ operationId: op.id, storageKey: op.storageKey, status: 'PENDING', error: redactedErr });
            await writeAuditLog({
              actorUserId: options?.actorUserId ?? null,
              action: 'STORAGE_OPERATION_RETRY_SCHEDULED',
              resourceType: 'storage',
              resourceId: op.id,
              details: {
                operationType: op.operationType,
                backend: op.backend,
                storageKey: op.storageKey,
                attempts: op.attempts,
                maxAttempts: op.maxAttempts,
                nextAttemptAt: nextAttemptIso,
                error: redactedErr,
                workerId,
              },
              critical: false,
              client: db,
            });
          }
        }
      }
    }

    if (batch.length < batchSize) {
      break;
    }
  }

  return report;
}

export async function summarizeStorageOperationsByIds(
  db: DbClient,
  operationIds: string[]
): Promise<{
  status: 'COMPLETED' | 'PENDING' | 'FAILED';
  total: number;
  completed: number;
  pending: number;
  failed: number;
  operations: StorageOperationRecord[];
}> {
  const cleanIds = operationIds.map((id) => id.trim()).filter(Boolean);
  if (cleanIds.length === 0) {
    return {
      status: 'COMPLETED',
      total: 0,
      completed: 0,
      pending: 0,
      failed: 0,
      operations: [],
    };
  }

  const placeholders = cleanIds.map(() => '?').join(', ');
  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT * FROM storage_operations WHERE id IN (${placeholders}) ORDER BY created_at ASC`,
    cleanIds
  );
  const operations = rows.map(mapStorageOperationRow);
  const completed = operations.filter((o) => o.status === 'COMPLETED').length;
  const pending = operations.filter((o) => o.status === 'PENDING' || o.status === 'PROCESSING').length;
  const failed = operations.filter((o) => o.status === 'FAILED').length;

  const status: 'COMPLETED' | 'PENDING' | 'FAILED' =
    pending > 0 ? 'PENDING' : failed > 0 ? 'FAILED' : 'COMPLETED';

  return {
    status,
    total: operations.length,
    completed,
    pending,
    failed,
    operations,
  };
}

export async function listStorageOperationsSummary(
  db: DbClient,
  opts?: { status?: StorageOperationStatus; limit?: number }
): Promise<{
  counts: Record<StorageOperationStatus, number>;
  operations: StorageOperationRecord[];
}> {
  const countRows = await db.queryAll<{ status: StorageOperationStatus; cnt: number }>(
    'SELECT status, COUNT(*) as cnt FROM storage_operations GROUP BY status'
  );
  const counts: Record<StorageOperationStatus, number> = {
    PENDING: 0,
    PROCESSING: 0,
    COMPLETED: 0,
    FAILED: 0,
  };
  for (const row of countRows) {
    const s = String(row.status) as StorageOperationStatus;
    if (s in counts) {
      counts[s] = Number(row.cnt ?? 0);
    }
  }

  const limit = Math.min(200, Math.max(1, Math.trunc(opts?.limit ?? 50)));
  const rows = opts?.status
    ? await db.queryAll<Record<string, unknown>>(
        'SELECT * FROM storage_operations WHERE status = ? ORDER BY updated_at DESC LIMIT ?',
        [opts.status, limit]
      )
    : await db.queryAll<Record<string, unknown>>(
        'SELECT * FROM storage_operations ORDER BY updated_at DESC LIMIT ?',
        [limit]
      );

  return {
    counts,
    operations: rows.map(mapStorageOperationRow),
  };
}
