-- Rollback Migration 011 (PostgreSQL)

DROP INDEX IF EXISTS idx_media_editorial_history_content;
DROP TABLE IF EXISTS media_editorial_history CASCADE;

ALTER TABLE media_videos DROP COLUMN IF EXISTS validated_at;
ALTER TABLE media_videos DROP COLUMN IF EXISTS validated_by;
ALTER TABLE media_videos DROP COLUMN IF EXISTS unpublished_at;
ALTER TABLE media_videos DROP COLUMN IF EXISTS updated_at;
ALTER TABLE media_videos DROP COLUMN IF EXISTS created_at;
ALTER TABLE media_videos DROP COLUMN IF EXISTS license_note;
ALTER TABLE media_videos DROP COLUMN IF EXISTS credit;
ALTER TABLE media_videos DROP COLUMN IF EXISTS source_note;
ALTER TABLE media_videos DROP COLUMN IF EXISTS author_user_id;
ALTER TABLE media_videos DROP COLUMN IF EXISTS related_article_id;
ALTER TABLE media_videos DROP COLUMN IF EXISTS storage_key;
ALTER TABLE media_videos DROP COLUMN IF EXISTS storage_backend;
ALTER TABLE media_videos DROP COLUMN IF EXISTS video_url;
ALTER TABLE media_videos DROP COLUMN IF EXISTS source_type;
ALTER TABLE media_videos DROP COLUMN IF EXISTS status;

ALTER TABLE media_articles DROP COLUMN IF EXISTS validated_at;
ALTER TABLE media_articles DROP COLUMN IF EXISTS validated_by;
ALTER TABLE media_articles DROP COLUMN IF EXISTS unpublished_at;
ALTER TABLE media_articles DROP COLUMN IF EXISTS updated_at;
ALTER TABLE media_articles DROP COLUMN IF EXISTS created_at;
ALTER TABLE media_articles DROP COLUMN IF EXISTS license_note;
ALTER TABLE media_articles DROP COLUMN IF EXISTS credit;
ALTER TABLE media_articles DROP COLUMN IF EXISTS source_note;
ALTER TABLE media_articles DROP COLUMN IF EXISTS author_user_id;
ALTER TABLE media_articles DROP COLUMN IF EXISTS status;
