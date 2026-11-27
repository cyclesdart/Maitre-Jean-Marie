-- Rollback Migration 015 (SQLite)

DROP INDEX IF EXISTS idx_sale_milestones_case;
DROP INDEX IF EXISTS uq_sale_milestones_case_kind;
DROP TABLE IF EXISTS sale_milestones;
DROP INDEX IF EXISTS idx_sale_conditions_case;
DROP TABLE IF EXISTS sale_conditions;
DROP INDEX IF EXISTS idx_property_diagnostics_case;
DROP INDEX IF EXISTS uq_property_diagnostics_property_kind;
DROP TABLE IF EXISTS property_diagnostics;

DELETE FROM hermes_actions WHERE action_type IN ('DIAGNOSTIC_ALERT', 'DEADLINE_ALERT');

CREATE TABLE hermes_actions_new (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK(action_type IN ('REMINDER', 'CHECKLIST_REVIEW', 'DOCUMENT_FLAG', 'READY_FOR_INSTRUCTION', 'BLOCKER_FLAG')),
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

INSERT INTO hermes_actions_new (id, case_id, action_type, payload_json, status, idempotency_key, proposed_by, proposed_at, decided_by, decided_at, decision_note, executed_at, error, model, prompt_tokens, output_tokens)
  SELECT id, case_id, action_type, payload_json, status, idempotency_key, proposed_by, proposed_at, decided_by, decided_at, decision_note, executed_at, error, model, prompt_tokens, output_tokens FROM hermes_actions;

DROP TABLE hermes_actions;
ALTER TABLE hermes_actions_new RENAME TO hermes_actions;

CREATE UNIQUE INDEX IF NOT EXISTS uq_hermes_actions_idempotency
  ON hermes_actions(idempotency_key);

CREATE INDEX IF NOT EXISTS idx_hermes_actions_status_proposed
  ON hermes_actions(status, proposed_at DESC);

CREATE INDEX IF NOT EXISTS idx_hermes_actions_case
  ON hermes_actions(case_id, action_type, status);
