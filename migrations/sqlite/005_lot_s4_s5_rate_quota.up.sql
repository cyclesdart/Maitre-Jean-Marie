-- Migration 005 (SQLite): Lot S4 & S5 Distributed Rate Limiting + Atomic AI Quota Reservation + Sale Verification Metadata

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  window_reset_at TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset ON rate_limit_buckets(window_reset_at);

ALTER TABLE ai_usage_logs
  ADD COLUMN reservation_state TEXT NOT NULL DEFAULT 'COMMITTED';

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_state_created
  ON ai_usage_logs(user_id, status, reservation_state, created_at DESC);

ALTER TABLE transmissions ADD COLUMN sale_external_verification_status TEXT DEFAULT 'NOT_VERIFIED';
ALTER TABLE transmissions ADD COLUMN sale_external_verification_note TEXT;
