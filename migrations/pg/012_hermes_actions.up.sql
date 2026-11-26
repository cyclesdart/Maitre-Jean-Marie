-- Migration 012 (PostgreSQL): Hermes step 1 — proposal queue + settings
--
-- Hermes (administrative agent) only ever writes rows with status PROPOSED. A human
-- (facilitator/admin) approves or rejects. No column here can carry a transmission status
-- or a sale-proof decision: those stay behind canTransitionTransmissionStatus and
-- validateSaleProofInput.

CREATE TABLE IF NOT EXISTS hermes_actions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK(action_type IN ('REMINDER', 'CHECKLIST_REVIEW', 'DOCUMENT_FLAG')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PROPOSED' CHECK(status IN ('PROPOSED', 'APPROVED', 'EXECUTED', 'REJECTED', 'FAILED')),
  idempotency_key TEXT NOT NULL,
  proposed_by TEXT NOT NULL DEFAULT 'hermes',
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  executed_at TIMESTAMPTZ,
  error TEXT,
  model TEXT,
  prompt_tokens INTEGER,
  output_tokens INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_hermes_actions_idempotency
  ON hermes_actions(idempotency_key);

CREATE INDEX IF NOT EXISTS idx_hermes_actions_status_proposed
  ON hermes_actions(status, proposed_at DESC);

CREATE INDEX IF NOT EXISTS idx_hermes_actions_case
  ON hermes_actions(case_id, action_type, status);

-- Key/value store: kill switch ('kill_switch') and per-case run locks ('lock:<caseId>').
CREATE TABLE IF NOT EXISTS hermes_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- Least-privilege & RLS lockdown (same pattern as migrations 006 and 008). Hermes and the
-- facilitator routes use the server role, never the Data API.
REVOKE ALL ON TABLE public.hermes_actions FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.hermes_actions FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.hermes_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hermes_settings FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.hermes_settings FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.hermes_settings ENABLE ROW LEVEL SECURITY;
