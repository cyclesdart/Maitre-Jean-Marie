-- Migration 011 (PostgreSQL): Lot 6 — Media editorial workflow, video write path, provenance
--
-- Adds a real editorial state machine (BROUILLON -> EN_REVUE -> VALIDÉ -> PUBLIÉ -> ARCHIVÉ) to
-- media_articles and media_videos, a write path for videos (previously absent: no URL/storage
-- reference column existed at all), and explicit provenance/rights fields distinct from one
-- another (source, author, credit, license).
--
-- DEFAULT 'PUBLIÉ' on the new status column is a deliberate backfill: every row that already
-- exists today is already publicly visible via GET /media, and must stay exactly as visible as
-- it was before this migration. Only NEW rows created after this migration start at 'BROUILLON'
-- (enforced in application code, not by this column default).

ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'PUBLIÉ'
  CHECK(status IN ('BROUILLON', 'EN_REVUE', 'VALIDÉ', 'PUBLIÉ', 'ARCHIVÉ'));
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS author_user_id TEXT REFERENCES users(id);
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS source_note TEXT;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS credit TEXT;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS license_note TEXT;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS unpublished_at TIMESTAMPTZ;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS validated_by TEXT;
ALTER TABLE media_articles ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ;
UPDATE media_articles SET created_at = published_at WHERE created_at IS NULL;
UPDATE media_articles SET updated_at = published_at WHERE updated_at IS NULL;
ALTER TABLE media_articles ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE media_articles ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'PUBLIÉ'
  CHECK(status IN ('BROUILLON', 'EN_REVUE', 'VALIDÉ', 'PUBLIÉ', 'ARCHIVÉ'));
-- source_type abstracts the eventual hosting decision (not taken here — see
-- docs/PROJECT_OPEN_DECISIONS.md D7): a video is EITHER an already-hosted external URL, or (once
-- an internal storage strategy is decided) a storage_backend/storage_key pair, never both.
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'EXTERNAL_URL'
  CHECK(source_type IN ('EXTERNAL_URL', 'INTERNAL_STORAGE'));
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS video_url TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS storage_backend TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS storage_key TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS related_article_id TEXT REFERENCES media_articles(id);
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS author_user_id TEXT REFERENCES users(id);
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS source_note TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS credit TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS license_note TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS unpublished_at TIMESTAMPTZ;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS validated_by TEXT;
ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ;
UPDATE media_videos SET created_at = published_at WHERE created_at IS NULL;
UPDATE media_videos SET updated_at = published_at WHERE updated_at IS NULL;
ALTER TABLE media_videos ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE media_videos ALTER COLUMN updated_at SET NOT NULL;

-- Editorial history: append-only, never deduplicated (same discipline as
-- transmission_status_history in LOT 3) — every transition attempt, applied or rejected, is kept.
-- Polymorphic (content_type/content_id) by the same convention already used by audit_logs
-- (resource_type/resource_id), not a composite FK into two different tables.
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_editorial_history_content
  ON media_editorial_history(content_type, content_id, created_at ASC);

-- Apply least-privilege & RLS lockdown immediately to the new table (same pattern as 006/008/009/010)
REVOKE ALL ON TABLE public.media_editorial_history FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.media_editorial_history FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.media_editorial_history ENABLE ROW LEVEL SECURITY;
