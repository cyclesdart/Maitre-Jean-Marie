-- Migration 011 (SQLite): Lot 6 — Media editorial workflow, video write path, provenance
--
-- See migrations/pg/011_lot6_media_editorial_workflow.up.sql for the full rationale.
-- SQLite's ALTER TABLE cannot add a NOT NULL constraint after the fact (no ALTER COLUMN), so
-- created_at/updated_at stay nullable here even though they are NOT NULL in PostgreSQL —
-- application code always populates them going forward; this is the same kind of dialect
-- divergence already accepted elsewhere in this project (e.g. RLS/REVOKE statements that only
-- exist in the PostgreSQL migrations).

ALTER TABLE media_articles ADD COLUMN status TEXT NOT NULL DEFAULT 'PUBLIÉ'
  CHECK(status IN ('BROUILLON', 'EN_REVUE', 'VALIDÉ', 'PUBLIÉ', 'ARCHIVÉ'));
ALTER TABLE media_articles ADD COLUMN author_user_id TEXT REFERENCES users(id);
ALTER TABLE media_articles ADD COLUMN source_note TEXT;
ALTER TABLE media_articles ADD COLUMN credit TEXT;
ALTER TABLE media_articles ADD COLUMN license_note TEXT;
ALTER TABLE media_articles ADD COLUMN created_at TEXT;
ALTER TABLE media_articles ADD COLUMN updated_at TEXT;
ALTER TABLE media_articles ADD COLUMN unpublished_at TEXT;
ALTER TABLE media_articles ADD COLUMN validated_by TEXT;
ALTER TABLE media_articles ADD COLUMN validated_at TEXT;
UPDATE media_articles SET created_at = published_at WHERE created_at IS NULL;
UPDATE media_articles SET updated_at = published_at WHERE updated_at IS NULL;

ALTER TABLE media_videos ADD COLUMN status TEXT NOT NULL DEFAULT 'PUBLIÉ'
  CHECK(status IN ('BROUILLON', 'EN_REVUE', 'VALIDÉ', 'PUBLIÉ', 'ARCHIVÉ'));
ALTER TABLE media_videos ADD COLUMN source_type TEXT NOT NULL DEFAULT 'EXTERNAL_URL'
  CHECK(source_type IN ('EXTERNAL_URL', 'INTERNAL_STORAGE'));
ALTER TABLE media_videos ADD COLUMN video_url TEXT;
ALTER TABLE media_videos ADD COLUMN storage_backend TEXT;
ALTER TABLE media_videos ADD COLUMN storage_key TEXT;
ALTER TABLE media_videos ADD COLUMN related_article_id TEXT REFERENCES media_articles(id);
ALTER TABLE media_videos ADD COLUMN author_user_id TEXT REFERENCES users(id);
ALTER TABLE media_videos ADD COLUMN source_note TEXT;
ALTER TABLE media_videos ADD COLUMN credit TEXT;
ALTER TABLE media_videos ADD COLUMN license_note TEXT;
ALTER TABLE media_videos ADD COLUMN created_at TEXT;
ALTER TABLE media_videos ADD COLUMN updated_at TEXT;
ALTER TABLE media_videos ADD COLUMN unpublished_at TEXT;
ALTER TABLE media_videos ADD COLUMN validated_by TEXT;
ALTER TABLE media_videos ADD COLUMN validated_at TEXT;
UPDATE media_videos SET created_at = published_at WHERE created_at IS NULL;
UPDATE media_videos SET updated_at = published_at WHERE updated_at IS NULL;

CREATE TABLE IF NOT EXISTS media_editorial_history (
  id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL CHECK(content_type IN ('ARTICLE', 'VIDEO')),
  content_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('APPLIED', 'REJECTED')),
  actor_user_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_editorial_history_content
  ON media_editorial_history(content_type, content_id, created_at ASC);
