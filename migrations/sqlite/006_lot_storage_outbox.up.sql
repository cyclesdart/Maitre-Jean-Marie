-- Migration 006 (SQLite): Durable Storage Object Lifecycle Outbox

CREATE TABLE IF NOT EXISTS storage_operations (
  id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL CHECK(operation_type IN ('DELETE_OBJECT', 'COMPENSATE_UPLOAD_DELETE', 'MIGRATION_DELETE_SOURCE')),
  backend TEXT NOT NULL CHECK(backend IN ('s3', 'local-encrypted', 'local')),
  storage_key TEXT NOT NULL,
  document_id TEXT,
  case_id TEXT,
  rgpd_request_id TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TEXT NOT NULL,
  locked_at TEXT,
  locked_by TEXT,
  last_error TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_storage_operations_poll
  ON storage_operations(status, next_attempt_at ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_storage_operations_locked
  ON storage_operations(status, locked_at);

CREATE INDEX IF NOT EXISTS idx_storage_operations_key
  ON storage_operations(backend, storage_key);

CREATE INDEX IF NOT EXISTS idx_storage_operations_rgpd
  ON storage_operations(rgpd_request_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_ops_active_target
  ON storage_operations(operation_type, backend, storage_key)
  WHERE status IN ('PENDING', 'PROCESSING');
