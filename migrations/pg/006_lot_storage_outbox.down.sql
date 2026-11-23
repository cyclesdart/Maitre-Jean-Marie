-- Rollback Migration 006 (PostgreSQL)

DROP INDEX IF EXISTS uq_storage_ops_active_target;
DROP INDEX IF EXISTS idx_storage_operations_rgpd;
DROP INDEX IF EXISTS idx_storage_operations_key;
DROP INDEX IF EXISTS idx_storage_operations_locked;
DROP INDEX IF EXISTS idx_storage_operations_poll;
DROP TABLE IF EXISTS storage_operations CASCADE;
