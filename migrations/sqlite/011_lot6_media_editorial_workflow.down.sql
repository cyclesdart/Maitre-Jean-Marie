-- Rollback Migration 011 (SQLite)

DROP INDEX IF EXISTS idx_media_editorial_history_content;
DROP TABLE IF EXISTS media_editorial_history;

ALTER TABLE media_videos DROP COLUMN validated_at;
ALTER TABLE media_videos DROP COLUMN validated_by;
ALTER TABLE media_videos DROP COLUMN unpublished_at;
ALTER TABLE media_videos DROP COLUMN updated_at;
ALTER TABLE media_videos DROP COLUMN created_at;
ALTER TABLE media_videos DROP COLUMN license_note;
ALTER TABLE media_videos DROP COLUMN credit;
ALTER TABLE media_videos DROP COLUMN source_note;
ALTER TABLE media_videos DROP COLUMN author_user_id;
ALTER TABLE media_videos DROP COLUMN related_article_id;
ALTER TABLE media_videos DROP COLUMN storage_key;
ALTER TABLE media_videos DROP COLUMN storage_backend;
ALTER TABLE media_videos DROP COLUMN video_url;
ALTER TABLE media_videos DROP COLUMN source_type;
ALTER TABLE media_videos DROP COLUMN status;

ALTER TABLE media_articles DROP COLUMN validated_at;
ALTER TABLE media_articles DROP COLUMN validated_by;
ALTER TABLE media_articles DROP COLUMN unpublished_at;
ALTER TABLE media_articles DROP COLUMN updated_at;
ALTER TABLE media_articles DROP COLUMN created_at;
ALTER TABLE media_articles DROP COLUMN license_note;
ALTER TABLE media_articles DROP COLUMN credit;
ALTER TABLE media_articles DROP COLUMN source_note;
ALTER TABLE media_articles DROP COLUMN author_user_id;
ALTER TABLE media_articles DROP COLUMN status;
