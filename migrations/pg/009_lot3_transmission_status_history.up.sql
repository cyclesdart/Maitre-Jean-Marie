-- Migration 009 (PostgreSQL): Lot 3 — Transmission status transition history
--
-- Every attempted transition of transmissions.status (applied or rejected) is recorded here,
-- independently of sale_proof_history (which only covers the sale-proof sub-workflow) and of
-- audit_logs (a general security log not meant for direct end-user display). This is a full
-- audit trail, NOT deduplicated: unlike notifications, every attempt is recorded separately.
--
-- is_receipt_acknowledgement / receipt_note formalize ONLY the declarative acknowledgement of a
-- TRANSMIS -> REÇU transition (who stated it, when, with an optional free-text note). This is
-- NOT a legal proof of receipt and carries no probative value — see
-- RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER in src/shared/workflow.ts and PROJECT_OPEN_DECISIONS.md (D1).

CREATE TABLE IF NOT EXISTS transmission_status_history (
  id TEXT PRIMARY KEY,
  transmission_id TEXT NOT NULL REFERENCES transmissions(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('APPLIED', 'REJECTED')),
  actor_user_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  reason TEXT,
  is_receipt_acknowledgement INTEGER NOT NULL DEFAULT 0,
  receipt_note TEXT,
  notification_event_type TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transmission_status_history_transmission
  ON transmission_status_history(transmission_id, created_at ASC);

-- Apply least-privilege & RLS lockdown immediately to the new table (same pattern as 006/008)
REVOKE ALL ON TABLE public.transmission_status_history FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.transmission_status_history FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.transmission_status_history ENABLE ROW LEVEL SECURITY;
