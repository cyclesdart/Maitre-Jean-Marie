-- Rollback Migration 005 (PostgreSQL)

ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_external_verification_note;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_external_verification_status;

DROP INDEX IF EXISTS idx_ai_usage_user_state_created;
ALTER TABLE ai_usage_logs DROP COLUMN IF EXISTS reservation_state;

DROP INDEX IF EXISTS idx_rate_limit_buckets_reset;
DROP TABLE IF EXISTS rate_limit_buckets CASCADE;
