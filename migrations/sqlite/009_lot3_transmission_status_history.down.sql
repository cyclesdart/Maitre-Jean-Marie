-- Rollback Migration 009 (SQLite)

DROP INDEX IF EXISTS idx_transmission_status_history_transmission;
DROP TABLE IF EXISTS transmission_status_history;
