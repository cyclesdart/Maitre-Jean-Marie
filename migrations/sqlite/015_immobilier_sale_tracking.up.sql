-- Migration 015 (SQLite): suivi immobilier d'une vente (diagnostics, conditions suspensives, jalons)
-- et types d'action Hermes DIAGNOSTIC_ALERT / DEADLINE_ALERT.
-- SQLite ne sait pas modifier une contrainte CHECK : hermes_actions est reconstruite (copie, suppression,
-- renommage) et ses index recréés à l'identique.

-- Dates d'échéance et de validité : texte ISO « AAAA-MM-JJ » dans les deux dialectes (un type DATE
-- décalerait d'un jour selon le fuseau du pilote PostgreSQL). Les retards sont calculés côté serveur.

CREATE TABLE IF NOT EXISTS property_diagnostics (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES case_properties(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('DPE', 'AMIANTE', 'PLOMB', 'ELECTRICITE', 'GAZ', 'TERMITES', 'ERP')),
  status TEXT NOT NULL DEFAULT 'MISSING' CHECK(status IN ('MISSING', 'RECEIVED', 'REJECTED')),
  issued_at TEXT,
  valid_until TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(issued_at IS NULL OR valid_until IS NULL OR valid_until >= issued_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_property_diagnostics_property_kind
  ON property_diagnostics(property_id, kind);

CREATE INDEX IF NOT EXISTS idx_property_diagnostics_case
  ON property_diagnostics(case_id, status);

CREATE TABLE IF NOT EXISTS sale_conditions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('PRET', 'PURGE_PREEMPTION', 'URBANISME', 'AUTRE')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'FULFILLED', 'WAIVED', 'FAILED')),
  due_date TEXT NOT NULL,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sale_conditions_case
  ON sale_conditions(case_id, status, due_date);

CREATE TABLE IF NOT EXISTS sale_milestones (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('COMPROMIS', 'SIGNATURE_ACTE')),
  due_date TEXT NOT NULL,
  done_at TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_milestones_case_kind
  ON sale_milestones(case_id, kind);

CREATE INDEX IF NOT EXISTS idx_sale_milestones_case
  ON sale_milestones(case_id, due_date);

CREATE TABLE hermes_actions_new (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK(action_type IN ('REMINDER', 'CHECKLIST_REVIEW', 'DOCUMENT_FLAG', 'READY_FOR_INSTRUCTION', 'BLOCKER_FLAG', 'DIAGNOSTIC_ALERT', 'DEADLINE_ALERT')),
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
