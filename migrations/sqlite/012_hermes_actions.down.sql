-- Rollback Migration 012 (SQLite)

DROP TABLE IF EXISTS hermes_settings;
DROP INDEX IF EXISTS idx_hermes_actions_case;
DROP INDEX IF EXISTS idx_hermes_actions_status_proposed;
DROP INDEX IF EXISTS uq_hermes_actions_idempotency;
DROP TABLE IF EXISTS hermes_actions;
