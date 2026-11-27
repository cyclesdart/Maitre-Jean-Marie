-- Rollback Migration 016 (PostgreSQL)
ALTER TABLE sale_conditions DROP COLUMN IF EXISTS resolved_at;
