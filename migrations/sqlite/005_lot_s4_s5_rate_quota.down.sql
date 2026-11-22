-- Rollback Migration 005 (SQLite)

DROP INDEX IF EXISTS idx_ai_usage_user_state_created;
DROP INDEX IF EXISTS idx_rate_limit_buckets_reset;
DROP TABLE IF EXISTS rate_limit_buckets;
