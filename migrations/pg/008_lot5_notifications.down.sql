-- Rollback Migration 008 (PostgreSQL)

DROP INDEX IF EXISTS uq_notifications_user_dedup;
DROP INDEX IF EXISTS idx_notifications_user_unread;
DROP INDEX IF EXISTS idx_notifications_user_created;
DROP TABLE IF EXISTS notifications CASCADE;
