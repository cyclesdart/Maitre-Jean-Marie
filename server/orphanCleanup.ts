import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getStorageConfig, type StorageConfig } from './config';
import { getDb } from './db';
import { writeAuditLog } from './security';
import { deleteStoredObject, listStoredObjects } from './storage';
import { isStorageKeyReferenced } from './storageOutbox';

export interface OrphanCleanupReport {
  scannedObjects: number;
  referencedCount: number;
  newlyFlaggedOrphans: number;
  restoredReferences: number;
  deletedAfterGrace: number;
  dryRun: boolean;
  deletedKeys: string[];
  flaggedKeys: string[];
}

export async function runControlledOrphanCleanup(options?: {
  dryRun?: boolean;
  graceHours?: number;
  actorUserId?: string | null;
  storageConfig?: StorageConfig;
}): Promise<OrphanCleanupReport> {
  const dryRun = Boolean(options?.dryRun);
  const rawGrace = Number(options?.graceHours ?? process.env.ORPHAN_GRACE_HOURS ?? 24);
  const graceHours = Number.isFinite(rawGrace) ? Math.max(0, rawGrace) : 24;
  const db = getDb();
  const cfg = options?.storageConfig ?? getStorageConfig();

  // 1. Gather ALL referenced storage keys/paths from active or legally retained documents & versions
  const docRows = await db.queryAll<{ storage_key: string | null; storage_path: string | null }>(
    'SELECT storage_key, storage_path FROM documents WHERE deleted_at IS NULL OR retention_until IS NOT NULL'
  );
  const verRows = await db.queryAll<{ storage_key: string | null; storage_path: string | null }>(
    `SELECT v.storage_key, v.storage_path
     FROM document_versions v
     JOIN documents d ON d.id = v.document_id
     WHERE d.deleted_at IS NULL OR d.retention_until IS NOT NULL`
  );

  // Also protect keys currently owned by active outbox operations so orphan cleanup never races outbox retries
  const activeOutboxRows = await db.queryAll<{ storage_key: string }>(
    "SELECT storage_key FROM storage_operations WHERE status IN ('PENDING', 'PROCESSING')"
  );

  const referencedKeys = new Set<string>();
  const referencedAbsPaths = new Set<string>();

  for (const row of [...docRows, ...verRows]) {
    if (row.storage_key) {
      referencedKeys.add(String(row.storage_key));
    }
    if (row.storage_path) {
      referencedKeys.add(String(row.storage_path));
      referencedAbsPaths.add(path.resolve(String(row.storage_path)));
    }
  }

  const outboxProtectedKeys = new Set<string>();
  const outboxProtectedAbsPaths = new Set<string>();
  for (const row of activeOutboxRows) {
    if (row.storage_key) {
      outboxProtectedKeys.add(String(row.storage_key));
      if (path.isAbsolute(row.storage_key)) {
        outboxProtectedAbsPaths.add(path.resolve(String(row.storage_key)));
      }
    }
  }

  // 2. Enumerate stored objects from active storage backend (+ legacy uploads/* only when running against workspace uploads/)
  const candidatesOnStorage = await listStoredObjects(cfg);
  const defaultWorkspaceUploads = path.resolve(process.cwd(), 'uploads');
  const shouldScanLegacyUploads =
    cfg.backend === 'local-encrypted' &&
    path.resolve(cfg.localEncryptedDir).startsWith(defaultWorkspaceUploads);

  if (shouldScanLegacyUploads && fs.existsSync(defaultWorkspaceUploads)) {
    for (const entry of fs.readdirSync(defaultWorkspaceUploads, { withFileTypes: true })) {
      if (entry.isFile()) {
        const full = path.resolve(defaultWorkspaceUploads, entry.name);
        candidatesOnStorage.push({ backend: 'local-encrypted', key: full });
      }
    }
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const graceUntilIso = new Date(now.getTime() + graceHours * 3600 * 1000).toISOString();

  const existingPending = await db.queryAll<{
    id: string;
    storage_backend: string;
    storage_key: string;
    grace_until: string;
    status: string;
  }>("SELECT id, storage_backend, storage_key, grace_until, status FROM orphan_file_candidates WHERE status = 'PENDING'");

  const pendingByKey = new Map(existingPending.map((p) => [p.storage_key, p]));

  let newlyFlaggedOrphans = 0;
  let restoredReferences = 0;
  let deletedAfterGrace = 0;
  const deletedKeys: string[] = [];
  const flaggedKeys: string[] = [];

  for (const obj of candidatesOnStorage) {
    const isLegacyAbs = path.isAbsolute(obj.key);
    const isReferenced = isLegacyAbs
      ? referencedAbsPaths.has(path.resolve(obj.key)) || referencedKeys.has(obj.key)
      : referencedKeys.has(obj.key);

    if (isReferenced) {
      const prevPending = pendingByKey.get(obj.key);
      if (prevPending && !dryRun) {
        await db.execute("UPDATE orphan_file_candidates SET status = 'RESTORED' WHERE id = ?", [prevPending.id]);
        restoredReferences += 1;
      }
      continue;
    }

    const handledByOutbox = isLegacyAbs
      ? outboxProtectedAbsPaths.has(path.resolve(obj.key)) || outboxProtectedKeys.has(obj.key)
      : outboxProtectedKeys.has(obj.key);
    if (handledByOutbox) {
      continue;
    }

    const pending = pendingByKey.get(obj.key);
    if (!pending) {
      flaggedKeys.push(obj.key);
      newlyFlaggedOrphans += 1;
      if (!dryRun) {
        const backendLabel = isLegacyAbs ? 'local' : obj.backend;
        await db.execute(
          `INSERT INTO orphan_file_candidates (id, storage_backend, storage_key, detected_at, grace_until, status)
           VALUES (?, ?, ?, ?, ?, 'PENDING')`,
          [`orp-${crypto.randomUUID().slice(0, 8)}`, backendLabel, obj.key, nowIso, graceUntilIso]
        );
      }
    }
  }

  // 3. Delete only candidates whose grace period has expired AND are still unreferenced
  const expiredCandidates = await db.queryAll<{
    id: string;
    storage_backend: string;
    storage_key: string;
    grace_until: string;
  }>("SELECT id, storage_backend, storage_key, grace_until FROM orphan_file_candidates WHERE status = 'PENDING' AND grace_until <= ?", [
    nowIso,
  ]);

  for (const cand of expiredCandidates) {
    const stillReferenced =
      referencedKeys.has(cand.storage_key) ||
      referencedAbsPaths.has(path.resolve(cand.storage_key)) ||
      (await isStorageKeyReferenced(db, cand.storage_key));
    if (stillReferenced) {
      if (!dryRun) {
        await db.execute("UPDATE orphan_file_candidates SET status = 'RESTORED' WHERE id = ?", [cand.id]);
        restoredReferences += 1;
      }
      continue;
    }

    const handledByOutbox =
      outboxProtectedKeys.has(cand.storage_key) ||
      outboxProtectedAbsPaths.has(path.resolve(cand.storage_key));
    if (handledByOutbox) {
      continue;
    }

    deletedKeys.push(cand.storage_key);
    deletedAfterGrace += 1;
    if (!dryRun) {
      await deleteStoredObject(cand.storage_backend, cand.storage_key, cfg);
      await db.execute("UPDATE orphan_file_candidates SET status = 'DELETED', deleted_at = ? WHERE id = ?", [
        nowIso,
        cand.id,
      ]);
      await writeAuditLog({
        actorUserId: options?.actorUserId ?? null,
        action: 'ORPHAN_FILE_DELETED',
        resourceType: 'storage',
        resourceId: cand.id,
        details: { storageBackend: cand.storage_backend, storageKey: cand.storage_key },
      });
    }
  }

  if (!dryRun && (newlyFlaggedOrphans > 0 || deletedAfterGrace > 0)) {
    await writeAuditLog({
      actorUserId: options?.actorUserId ?? null,
      action: 'ORPHAN_CLEANUP_RUN',
      resourceType: 'storage',
      details: {
        scannedObjects: candidatesOnStorage.length,
        newlyFlaggedOrphans,
        deletedAfterGrace,
        restoredReferences,
      },
    });
  }

  return {
    scannedObjects: candidatesOnStorage.length,
    referencedCount: referencedKeys.size,
    newlyFlaggedOrphans,
    restoredReferences,
    deletedAfterGrace,
    dryRun,
    deletedKeys,
    flaggedKeys,
  };
}
