-- Rollback Migration 009 (PostgreSQL)

DROP INDEX IF EXISTS idx_transmission_status_history_transmission;
DROP TABLE IF EXISTS transmission_status_history CASCADE;
