-- Rollback Migration 012 (PostgreSQL)

DROP TABLE IF EXISTS hermes_settings CASCADE;
DROP INDEX IF EXISTS idx_hermes_actions_case;
DROP INDEX IF EXISTS idx_hermes_actions_status_proposed;
DROP INDEX IF EXISTS uq_hermes_actions_idempotency;
DROP TABLE IF EXISTS hermes_actions CASCADE;
