-- Migration 008 (PostgreSQL): Lot 5 — Internal Notifications Socle
--
-- Recipient-scoped, in-app-only notification feed. No external channel (email/SMS/push) is
-- introduced by this migration. Deduplication of replayed business events is enforced at the
-- database level via a partial unique index on (user_id, dedup_key).

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK(category IN ('TRANSMISSION', 'SALE_PROOF', 'SYSTEM')),
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  case_id TEXT REFERENCES cases(id) ON DELETE CASCADE,
  reference_type TEXT,
  reference_id TEXT,
  dedup_key TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications(user_id)
  WHERE read_at IS NULL;

-- Idempotent creation: replaying the same business event (same user + same deterministic
-- dedup_key) must never create a second notification row.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedup
  ON notifications(user_id, dedup_key)
  WHERE dedup_key IS NOT NULL;

-- Apply least-privilege & RLS lockdown immediately to the new table (same pattern as migration 006)
REVOKE ALL ON TABLE public.notifications FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.notifications FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
