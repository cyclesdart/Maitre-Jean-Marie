import crypto from 'node:crypto';
import type { NotificationCategory, NotificationRecord } from '../src/shared/types';
import { getDb, type DbClient } from './db';

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

export type NotificationStatusFilter = 'ALL' | 'UNREAD' | 'READ';

export interface CreateNotificationInput {
  userId: string;
  category: NotificationCategory;
  eventType: string;
  title: string;
  body: string;
  caseId?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  /**
   * Deterministic key used to deduplicate a replayed business event for the same recipient
   * (e.g. the same transmission status transition fired twice). Omit for events that are
   * always allowed to repeat. Never include a wall-clock timestamp in this key.
   */
  dedupKey?: string | null;
}

export function buildNotificationDedupKey(parts: Array<string | number | null | undefined>): string {
  return parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('|');
}

function mapNotificationRow(row: Record<string, unknown>): NotificationRecord {
  return {
    id: String(row.id),
    category: row.category as NotificationCategory,
    eventType: String(row.event_type),
    title: String(row.title),
    body: String(row.body),
    caseId: row.case_id ? String(row.case_id) : null,
    referenceType: row.reference_type ? String(row.reference_type) : null,
    referenceId: row.reference_id ? String(row.reference_id) : null,
    readAt: row.read_at ? String(row.read_at) : null,
    createdAt: String(row.created_at),
  };
}

/**
 * Creates an internal notification for its recipient. This function NEVER throws: a failure to
 * write a notification must never corrupt or roll back the business transaction it is attached
 * to (LOT 5 socle requirement). Callers do not need their own try/catch around this call.
 *
 * Replaying the same logical event for the same user (same `dedupKey`) is a silent no-op, not
 * an error — the unique index (user_id, dedup_key) enforces this at the database level.
 */
export async function createNotification(
  input: CreateNotificationInput,
  client?: DbClient
): Promise<{ created: boolean; error?: string }> {
  try {
    const db = client ?? getDb();
    const now = new Date().toISOString();
    const res = await db.execute(
      `INSERT INTO notifications (id, user_id, category, event_type, title, body, case_id, reference_type, reference_id, dedup_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING`,
      [
        `ntf-${crypto.randomUUID().slice(0, 8)}`,
        input.userId,
        input.category,
        input.eventType,
        input.title,
        input.body,
        input.caseId ?? null,
        input.referenceType ?? null,
        input.referenceId ?? null,
        input.dedupKey ?? null,
        now,
      ]
    );
    return { created: res.rowCount > 0 };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur inconnue';
    console.error(`Failed to create notification (event=${input.eventType}, user=${input.userId}):`, err);
    return { created: false, error: message };
  }
}

export interface ListNotificationsParams {
  userId: string;
  page?: number;
  pageSize?: number;
  status?: NotificationStatusFilter;
  category?: NotificationCategory;
}

export interface ListNotificationsResult {
  notifications: NotificationRecord[];
  total: number;
  unreadCount: number;
  page: number;
  pageSize: number;
}

export async function listNotificationsForUser(
  params: ListNotificationsParams,
  client?: DbClient
): Promise<ListNotificationsResult> {
  const db = client ?? getDb();
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(params.pageSize ?? DEFAULT_PAGE_SIZE)));
  const offset = (page - 1) * pageSize;

  const whereParts = ['user_id = ?'];
  const whereArgs: unknown[] = [params.userId];

  if (params.status === 'UNREAD') {
    whereParts.push('read_at IS NULL');
  } else if (params.status === 'READ') {
    whereParts.push('read_at IS NOT NULL');
  }
  if (params.category) {
    whereParts.push('category = ?');
    whereArgs.push(params.category);
  }
  const whereSql = whereParts.join(' AND ');

  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT * FROM notifications WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...whereArgs, pageSize, offset]
  );
  const totalRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM notifications WHERE ${whereSql}`,
    whereArgs
  );
  const unreadRow = await db.queryOne<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [params.userId]
  );

  return {
    notifications: rows.map(mapNotificationRow),
    total: Number(totalRow?.cnt ?? 0),
    unreadCount: Number(unreadRow?.cnt ?? 0),
    page,
    pageSize,
  };
}

export async function countUnreadNotifications(userId: string, client?: DbClient): Promise<number> {
  const db = client ?? getDb();
  const row = await db.queryOne<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [userId]
  );
  return Number(row?.cnt ?? 0);
}

/**
 * Marks a single notification read/unread, scoped strictly to its owner. The caller's
 * authenticated user id is the ONLY source of truth for ownership — never a client-supplied
 * field — so a mismatched id behaves identically to a non-existent one (no existence leak).
 */
export async function markNotificationReadState(
  params: { id: string; userId: string; read: boolean },
  client?: DbClient
): Promise<{ found: boolean }> {
  const db = client ?? getDb();
  const now = new Date().toISOString();
  const res = await db.execute(
    `UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?`,
    [params.read ? now : null, params.id, params.userId]
  );
  return { found: res.rowCount > 0 };
}

export async function markAllNotificationsRead(userId: string, client?: DbClient): Promise<{ updated: number }> {
  const db = client ?? getDb();
  const now = new Date().toISOString();
  const res = await db.execute(
    'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL',
    [now, userId]
  );
  return { updated: res.rowCount };
}
