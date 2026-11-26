-- Migration 012 (SQLite): Hermes step 1 — proposal queue + settings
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
  proposed_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  executed_at TEXT,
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
