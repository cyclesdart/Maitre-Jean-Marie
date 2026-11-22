-- Migration 005 (PostgreSQL): Lot S4 & S5 Distributed Rate Limiting + Atomic AI Quota Reservation + Sale Verification Metadata

-- 1. Distributed rate-limit buckets shared across Cloud Run / serverless instances
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  window_reset_at TIMESTAMPTZ NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset ON rate_limit_buckets(window_reset_at);

-- Apply S3 least-privilege & RLS lockdown immediately to new table
REVOKE ALL ON TABLE public.rate_limit_buckets FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.rate_limit_buckets FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

-- 2. Atomic AI quota reservation state (prevents concurrent race condition)
ALTER TABLE ai_usage_logs
  ADD COLUMN IF NOT EXISTS reservation_state TEXT NOT NULL DEFAULT 'COMMITTED'
  CHECK (reservation_state IN ('RESERVED', 'COMMITTED', 'RELEASED'));

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_state_created
  ON ai_usage_logs(user_id, status, reservation_state, created_at DESC);

-- 3. Sale proof verification traceability metadata
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_external_verification_status TEXT DEFAULT 'NOT_VERIFIED';
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_external_verification_note TEXT;
