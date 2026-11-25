import crypto from 'node:crypto';
import type { MediaArticle, MediaEditorialHistoryEntry, MediaEditorialStatus, MediaVideo } from '../src/shared/types';
import { canTransitionMediaStatus, isMediaContentEditable } from '../src/shared/workflow';
import { getDb, type DbClient } from './db';
import { mapMediaArticleRow, mapMediaVideoRow } from './repository';

export interface MediaActor {
  id: string;
  fullName: string;
  role: string;
}

/**
 * Records one editorial transition attempt (applied or rejected), the same non-throwing,
 * append-only, never-deduplicated discipline as recordTransmissionStatusHistory (LOT 3) and
 * createNotification (LOT 5): a failure here must never corrupt or hide the editorial decision
 * it is attached to.
 */
export async function recordMediaEditorialHistory(
  params: {
    contentType: 'ARTICLE' | 'VIDEO';
    contentId: string;
    fromStatus: MediaEditorialStatus | null;
    toStatus: MediaEditorialStatus;
    outcome: 'APPLIED' | 'REJECTED';
    actor: MediaActor;
    note?: string | null;
  },
  client?: DbClient
): Promise<void> {
  const db = client ?? getDb();
  try {
    await db.execute(
      `INSERT INTO media_editorial_history (
         id, content_type, content_id, from_status, to_status, outcome, actor_user_id, actor_name, actor_role, note, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `meh-${crypto.randomUUID().slice(0, 8)}`,
        params.contentType,
        params.contentId,
        params.fromStatus ?? null,
        params.toStatus,
        params.outcome,
        params.actor.id,
        params.actor.fullName,
        params.actor.role,
        params.note ?? null,
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.error(`Failed to record media editorial history (content=${params.contentId}):`, err);
  }
}

export async function getMediaEditorialHistory(
  contentType: 'ARTICLE' | 'VIDEO',
  contentId: string,
  client?: DbClient
): Promise<MediaEditorialHistoryEntry[]> {
  const db = client ?? getDb();
  const rows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM media_editorial_history WHERE content_type = ? AND content_id = ? ORDER BY created_at ASC',
    [contentType, contentId]
  );
  return rows.map((r) => ({
    id: String(r.id),
    contentType: r.content_type as 'ARTICLE' | 'VIDEO',
    contentId: String(r.content_id),
    fromStatus: r.from_status ? (String(r.from_status) as MediaEditorialStatus) : null,
    toStatus: r.to_status as MediaEditorialStatus,
    outcome: r.outcome as 'APPLIED' | 'REJECTED',
    actorName: String(r.actor_name),
    actorRole: String(r.actor_role),
    note: r.note ? String(r.note) : null,
    createdAt: String(r.created_at),
  }));
}

// ---------------------------------------------------------------------------
// Articles
// ---------------------------------------------------------------------------

export async function listAllArticlesForAdmin(client?: DbClient): Promise<MediaArticle[]> {
  const db = client ?? getDb();
  const rows = await db.queryAll<Record<string, unknown>>('SELECT * FROM media_articles ORDER BY created_at DESC');
  return rows.map(mapMediaArticleRow);
}

export async function createArticle(
  params: {
    title: string;
    category: MediaArticle['category'];
    excerpt?: string | null;
    body: string;
    territoryFocus?: string | null;
    readTimeMinutes?: number | null;
    seoKeywords?: string[] | null;
    sourceNote?: string | null;
    credit?: string | null;
    licenseNote?: string | null;
  },
  actor: MediaActor,
  client?: DbClient
): Promise<MediaArticle> {
  const db = client ?? getDb();
  const id = `art-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `${params.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)}-${id.slice(-4)}`;
  const now = new Date().toISOString();

  // New content always starts as a draft — never automatically public, regardless of who
  // created it or how (including if an AI-assisted drafting tool is added later: see
  // AI_ASSISTED_MEDIA_NOTICE in src/shared/workflow.ts).
  // media_articles.published_at is NOT NULL (pre-existing column from migration 001, not
  // altered here). An inert placeholder (now) is stored but never exposed by mapMediaArticleRow
  // while status has never reached PUBLIÉ/ARCHIVÉ — see that mapper for the exact rule.
  await db.execute(
    `INSERT INTO media_articles (
       id, slug, title, category, excerpt, body, territory_focus, read_time_minutes, image_url,
       seo_keywords, published_at, status, author_user_id, source_note, credit, license_note,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BROUILLON', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      slug,
      params.title,
      params.category,
      params.excerpt || params.body.slice(0, 140),
      params.body,
      params.territoryFocus || 'Guadeloupe & Martinique',
      Number(params.readTimeMinutes || 5),
      '/src/assets/images/media_indivision_guide_1795174468811.jpg',
      JSON.stringify(Array.isArray(params.seoKeywords) ? params.seoKeywords : ['indivision', 'patrimoine']),
      now,
      actor.id,
      params.sourceNote ?? null,
      params.credit ?? null,
      params.licenseNote ?? null,
      now,
      now,
    ]
  );
  await recordMediaEditorialHistory(
    { contentType: 'ARTICLE', contentId: id, fromStatus: null, toStatus: 'BROUILLON', outcome: 'APPLIED', actor },
    client
  );

  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_articles WHERE id = ?', [id]);
  return mapMediaArticleRow(row!);
}

export async function updateArticleMetadata(
  id: string,
  updates: {
    title?: string;
    category?: MediaArticle['category'];
    excerpt?: string;
    body?: string;
    territoryFocus?: string;
    readTimeMinutes?: number;
    seoKeywords?: string[];
    sourceNote?: string | null;
    credit?: string | null;
    licenseNote?: string | null;
  },
  client?: DbClient
): Promise<{ ok: boolean; reason?: string; article?: MediaArticle }> {
  const db = client ?? getDb();
  const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_articles WHERE id = ?', [id]);
  if (!existing) {
    return { ok: false, reason: 'Article introuvable.' };
  }
  const status = (existing.status ? String(existing.status) : 'PUBLIÉ') as MediaEditorialStatus;
  if (!isMediaContentEditable(status)) {
    return {
      ok: false,
      reason: `Un article au statut « ${status} » ne peut pas être modifié directement : repassez-le en BROUILLON ou EN_REVUE avant de le modifier.`,
    };
  }

  await db.execute(
    `UPDATE media_articles SET
       title = COALESCE(?, title),
       category = COALESCE(?, category),
       excerpt = COALESCE(?, excerpt),
       body = COALESCE(?, body),
       territory_focus = COALESCE(?, territory_focus),
       read_time_minutes = COALESCE(?, read_time_minutes),
       seo_keywords = COALESCE(?, seo_keywords),
       source_note = COALESCE(?, source_note),
       credit = COALESCE(?, credit),
       license_note = COALESCE(?, license_note),
       updated_at = ?
     WHERE id = ?`,
    [
      updates.title ?? null,
      updates.category ?? null,
      updates.excerpt ?? null,
      updates.body ?? null,
      updates.territoryFocus ?? null,
      updates.readTimeMinutes ?? null,
      updates.seoKeywords ? JSON.stringify(updates.seoKeywords) : null,
      updates.sourceNote ?? null,
      updates.credit ?? null,
      updates.licenseNote ?? null,
      new Date().toISOString(),
      id,
    ]
  );
  const updated = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_articles WHERE id = ?', [id]);
  return { ok: true, article: mapMediaArticleRow(updated!) };
}

/**
 * Transitions an article's editorial status. If `client` is provided (e.g. a transaction the
 * caller already opened to keep this atomic with its own audit log write), the mutation runs on
 * that client directly instead of opening a nested transaction — required for correctness on
 * PostgreSQL, where a fresh getDb().transaction() call from inside an already-open transaction
 * would open an unrelated second connection/transaction rather than nesting (unlike SQLite's
 * AsyncLocalStorage-based nesting, which only collapses calls make through the exact same client
 * reference).
 */
export async function transitionArticleStatus(
  id: string,
  toStatus: MediaEditorialStatus,
  actor: MediaActor,
  note?: string | null,
  client?: DbClient
): Promise<{ ok: boolean; status: number; reason?: string; article?: MediaArticle }> {
  const db = client ?? getDb();
  const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_articles WHERE id = ?', [id]);
  if (!existing) {
    return { ok: false, status: 404, reason: 'Article introuvable.' };
  }
  const fromStatus = (existing.status ? String(existing.status) : 'PUBLIÉ') as MediaEditorialStatus;

  // A resend/replay to the SAME status is a harmless no-op — never re-runs side effects, same
  // defensive pattern already applied to transmission status transitions (LOT 3).
  if (fromStatus === toStatus) {
    return { ok: true, status: 200, article: mapMediaArticleRow(existing) };
  }

  const transition = canTransitionMediaStatus(fromStatus, toStatus);
  if (!transition.allowed) {
    await recordMediaEditorialHistory(
      { contentType: 'ARTICLE', contentId: id, fromStatus, toStatus, outcome: 'REJECTED', actor, note: transition.reason },
      client
    );
    return { ok: false, status: 422, reason: transition.reason };
  }

  const now = new Date().toISOString();
  const applyTransition = async (tx: DbClient) => {
    const sets: string[] = ['status = ?', 'updated_at = ?'];
    const args: unknown[] = [toStatus, now];
    if (toStatus === 'PUBLIÉ') {
      sets.push('published_at = ?');
      args.push(now);
    }
    if (toStatus === 'ARCHIVÉ' || (fromStatus === 'PUBLIÉ' && toStatus !== 'PUBLIÉ')) {
      sets.push('unpublished_at = ?');
      args.push(now);
    }
    if (toStatus === 'VALIDÉ') {
      sets.push('validated_by = ?', 'validated_at = ?');
      args.push(actor.fullName, now);
    }
    args.push(id);
    await tx.execute(`UPDATE media_articles SET ${sets.join(', ')} WHERE id = ?`, args);
    await recordMediaEditorialHistory(
      { contentType: 'ARTICLE', contentId: id, fromStatus, toStatus, outcome: 'APPLIED', actor, note },
      tx
    );
  };
  if (client) {
    await applyTransition(client);
  } else {
    await getDb().transaction(applyTransition);
  }

  const updated = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_articles WHERE id = ?', [id]);
  return { ok: true, status: 200, article: mapMediaArticleRow(updated!) };
}

export async function deleteArticle(id: string, client?: DbClient): Promise<{ ok: boolean; status: number; reason?: string }> {
  const db = client ?? getDb();
  const existing = await db.queryOne<Record<string, unknown>>('SELECT status FROM media_articles WHERE id = ?', [id]);
  if (!existing) {
    return { ok: false, status: 404, reason: 'Article introuvable.' };
  }
  const status = existing.status ? String(existing.status) : 'PUBLIÉ';
  if (status !== 'BROUILLON') {
    return {
      ok: false,
      status: 409,
      reason: `Un article déjà passé en revue (statut « ${status} ») ne peut pas être supprimé : archivez-le pour le retirer, afin de conserver l'historique éditorial.`,
    };
  }
  await db.execute('DELETE FROM media_articles WHERE id = ?', [id]);
  await db.execute("DELETE FROM media_editorial_history WHERE content_type = 'ARTICLE' AND content_id = ?", [id]);
  return { ok: true, status: 200 };
}

// ---------------------------------------------------------------------------
// Videos
// ---------------------------------------------------------------------------

export async function listAllVideosForAdmin(client?: DbClient): Promise<MediaVideo[]> {
  const db = client ?? getDb();
  const rows = await db.queryAll<Record<string, unknown>>('SELECT * FROM media_videos ORDER BY created_at DESC');
  return rows.map(mapMediaVideoRow);
}

export async function createVideo(
  params: {
    title: string;
    series?: string | null;
    durationLabel?: string | null;
    thumbnailUrl?: string | null;
    chapters?: { time: string; label: string }[] | null;
    transcript?: string | null;
    summary?: string | null;
    videoUrl?: string | null;
    relatedArticleId?: string | null;
    sourceNote?: string | null;
    credit?: string | null;
    licenseNote?: string | null;
  },
  actor: MediaActor,
  client?: DbClient
): Promise<{ ok: boolean; reason?: string; video?: MediaVideo }> {
  const db = client ?? getDb();

  if (params.relatedArticleId) {
    const article = await db.queryOne<{ id: string }>('SELECT id FROM media_articles WHERE id = ?', [
      params.relatedArticleId,
    ]);
    if (!article) {
      return { ok: false, reason: 'Article associé introuvable.' };
    }
  }

  const id = `vid-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  // Write path: today only an already-hosted external URL is accepted (source_type stays
  // EXTERNAL_URL). No video storage provider has been decided — see docs/PROJECT_OPEN_DECISIONS.md
  // D7 — so no upload pipeline is invented here. storage_backend/storage_key stay NULL and ready
  // for that future decision without a schema change.
  await db.execute(
    `INSERT INTO media_videos (
       id, title, series, duration_label, thumbnail_url, chapters_json, transcript, summary,
       published_at, status, source_type, video_url, related_article_id, author_user_id,
       source_note, credit, license_note, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BROUILLON', 'EXTERNAL_URL', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.title,
      params.series || 'Hors-série',
      params.durationLabel || '—',
      params.thumbnailUrl || '',
      JSON.stringify(params.chapters ?? []),
      params.transcript || '',
      params.summary || '',
      now,
      params.videoUrl ?? null,
      params.relatedArticleId ?? null,
      actor.id,
      params.sourceNote ?? null,
      params.credit ?? null,
      params.licenseNote ?? null,
      now,
      now,
    ]
  );
  await recordMediaEditorialHistory(
    { contentType: 'VIDEO', contentId: id, fromStatus: null, toStatus: 'BROUILLON', outcome: 'APPLIED', actor },
    client
  );

  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_videos WHERE id = ?', [id]);
  return { ok: true, video: mapMediaVideoRow(row!) };
}

export async function updateVideoMetadata(
  id: string,
  updates: {
    title?: string;
    series?: string;
    durationLabel?: string;
    thumbnailUrl?: string;
    chapters?: { time: string; label: string }[];
    transcript?: string;
    summary?: string;
    videoUrl?: string | null;
    relatedArticleId?: string | null;
    sourceNote?: string | null;
    credit?: string | null;
    licenseNote?: string | null;
  },
  client?: DbClient
): Promise<{ ok: boolean; reason?: string; video?: MediaVideo }> {
  const db = client ?? getDb();
  const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_videos WHERE id = ?', [id]);
  if (!existing) {
    return { ok: false, reason: 'Vidéo introuvable.' };
  }
  const status = (existing.status ? String(existing.status) : 'PUBLIÉ') as MediaEditorialStatus;
  if (!isMediaContentEditable(status)) {
    return {
      ok: false,
      reason: `Une vidéo au statut « ${status} » ne peut pas être modifiée directement : repassez-la en BROUILLON ou EN_REVUE avant de la modifier.`,
    };
  }
  if (updates.relatedArticleId) {
    const article = await db.queryOne<{ id: string }>('SELECT id FROM media_articles WHERE id = ?', [
      updates.relatedArticleId,
    ]);
    if (!article) {
      return { ok: false, reason: 'Article associé introuvable.' };
    }
  }

  await db.execute(
    `UPDATE media_videos SET
       title = COALESCE(?, title),
       series = COALESCE(?, series),
       duration_label = COALESCE(?, duration_label),
       thumbnail_url = COALESCE(?, thumbnail_url),
       chapters_json = COALESCE(?, chapters_json),
       transcript = COALESCE(?, transcript),
       summary = COALESCE(?, summary),
       video_url = CASE WHEN ? THEN ? ELSE video_url END,
       related_article_id = CASE WHEN ? THEN ? ELSE related_article_id END,
       source_note = COALESCE(?, source_note),
       credit = COALESCE(?, credit),
       license_note = COALESCE(?, license_note),
       updated_at = ?
     WHERE id = ?`,
    [
      updates.title ?? null,
      updates.series ?? null,
      updates.durationLabel ?? null,
      updates.thumbnailUrl ?? null,
      updates.chapters ? JSON.stringify(updates.chapters) : null,
      updates.transcript ?? null,
      updates.summary ?? null,
      Object.prototype.hasOwnProperty.call(updates, 'videoUrl') ? 1 : 0,
      updates.videoUrl ?? null,
      Object.prototype.hasOwnProperty.call(updates, 'relatedArticleId') ? 1 : 0,
      updates.relatedArticleId ?? null,
      updates.sourceNote ?? null,
      updates.credit ?? null,
      updates.licenseNote ?? null,
      new Date().toISOString(),
      id,
    ]
  );
  const updated = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_videos WHERE id = ?', [id]);
  return { ok: true, video: mapMediaVideoRow(updated!) };
}

export async function transitionVideoStatus(
  id: string,
  toStatus: MediaEditorialStatus,
  actor: MediaActor,
  note?: string | null,
  client?: DbClient
): Promise<{ ok: boolean; status: number; reason?: string; video?: MediaVideo }> {
  const db = client ?? getDb();
  const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_videos WHERE id = ?', [id]);
  if (!existing) {
    return { ok: false, status: 404, reason: 'Vidéo introuvable.' };
  }
  const fromStatus = (existing.status ? String(existing.status) : 'PUBLIÉ') as MediaEditorialStatus;

  if (fromStatus === toStatus) {
    return { ok: true, status: 200, video: mapMediaVideoRow(existing) };
  }

  const transition = canTransitionMediaStatus(fromStatus, toStatus);
  if (!transition.allowed) {
    await recordMediaEditorialHistory(
      { contentType: 'VIDEO', contentId: id, fromStatus, toStatus, outcome: 'REJECTED', actor, note: transition.reason },
      client
    );
    return { ok: false, status: 422, reason: transition.reason };
  }

  const now = new Date().toISOString();
  const applyTransition = async (tx: DbClient) => {
    const sets: string[] = ['status = ?', 'updated_at = ?'];
    const args: unknown[] = [toStatus, now];
    if (toStatus === 'PUBLIÉ') {
      sets.push('published_at = ?');
      args.push(now);
    }
    if (toStatus === 'ARCHIVÉ' || (fromStatus === 'PUBLIÉ' && toStatus !== 'PUBLIÉ')) {
      sets.push('unpublished_at = ?');
      args.push(now);
    }
    if (toStatus === 'VALIDÉ') {
      sets.push('validated_by = ?', 'validated_at = ?');
      args.push(actor.fullName, now);
    }
    args.push(id);
    await tx.execute(`UPDATE media_videos SET ${sets.join(', ')} WHERE id = ?`, args);
    await recordMediaEditorialHistory(
      { contentType: 'VIDEO', contentId: id, fromStatus, toStatus, outcome: 'APPLIED', actor, note },
      tx
    );
  };
  if (client) {
    await applyTransition(client);
  } else {
    await getDb().transaction(applyTransition);
  }

  const updated = await db.queryOne<Record<string, unknown>>('SELECT * FROM media_videos WHERE id = ?', [id]);
  return { ok: true, status: 200, video: mapMediaVideoRow(updated!) };
}

export async function deleteVideo(id: string, client?: DbClient): Promise<{ ok: boolean; status: number; reason?: string }> {
  const db = client ?? getDb();
  const existing = await db.queryOne<Record<string, unknown>>('SELECT status FROM media_videos WHERE id = ?', [id]);
  if (!existing) {
    return { ok: false, status: 404, reason: 'Vidéo introuvable.' };
  }
  const status = existing.status ? String(existing.status) : 'PUBLIÉ';
  if (status !== 'BROUILLON') {
    return {
      ok: false,
      status: 409,
      reason: `Une vidéo déjà passée en revue (statut « ${status} ») ne peut pas être supprimée : archivez-la pour la retirer, afin de conserver l'historique éditorial.`,
    };
  }
  await db.execute('DELETE FROM media_videos WHERE id = ?', [id]);
  await db.execute("DELETE FROM media_editorial_history WHERE content_type = 'VIDEO' AND content_id = ?", [id]);
  return { ok: true, status: 200 };
}
