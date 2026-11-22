-- Migration 003 (SQLite): Lot S2 & S2-BIS Isolation, Disabled Users, Case Assignments & Cross-Case Document Integrity

ALTER TABLE users ADD COLUMN disabled_at TEXT;
ALTER TABLE users ADD COLUMN disabled_reason TEXT;

ALTER TABLE facilitators ADD COLUMN restricted_scope INTEGER NOT NULL DEFAULT 0;
ALTER TABLE professional_accounts ADD COLUMN access_active INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS case_assignments (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  assignee_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('facilitator', 'professional')),
  scope_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(scope_status IN ('ACTIVE', 'REVOKED')),
  granted_by TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK (assignee_user_id IS NOT NULL OR organization_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_case_assignments_case_active ON case_assignments(case_id, scope_status);
CREATE INDEX IF NOT EXISTS idx_case_assignments_user_active ON case_assignments(assignee_user_id, scope_status);
CREATE INDEX IF NOT EXISTS idx_case_assignments_org_active ON case_assignments(organization_id, scope_status);

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_req_id_case ON document_requirements(id, case_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_documents_id_case ON documents(id, case_id);

CREATE TRIGGER IF NOT EXISTS trg_documents_req_same_case_ins
BEFORE INSERT ON documents
FOR EACH ROW
WHEN NEW.requirement_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM document_requirements r
      WHERE r.id = NEW.requirement_id AND r.case_id = NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_REQUIREMENT_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_documents_req_same_case_upd
BEFORE UPDATE OF requirement_id, case_id ON documents
FOR EACH ROW
WHEN NEW.requirement_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM document_requirements r
      WHERE r.id = NEW.requirement_id AND r.case_id = NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_REQUIREMENT_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_doc_req_linked_doc_same_case_ins
BEFORE INSERT ON document_requirements
FOR EACH ROW
WHEN NEW.linked_document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = NEW.linked_document_id AND d.case_id <> NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_LINKED_DOCUMENT_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_doc_req_linked_doc_same_case_upd
BEFORE UPDATE OF linked_document_id, case_id ON document_requirements
FOR EACH ROW
WHEN NEW.linked_document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = NEW.linked_document_id AND d.case_id <> NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_LINKED_DOCUMENT_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_validations_doc_same_case_ins
BEFORE INSERT ON validations
FOR EACH ROW
WHEN NEW.document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = NEW.document_id AND d.case_id = NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_VALIDATION_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_validations_doc_same_case_upd
BEFORE UPDATE OF document_id, case_id ON validations
FOR EACH ROW
WHEN NEW.document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = NEW.document_id AND d.case_id = NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_VALIDATION_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_transmissions_sale_doc_same_case_ins
BEFORE INSERT ON transmissions
FOR EACH ROW
WHEN NEW.sale_proof_document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = NEW.sale_proof_document_id AND d.case_id = NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_SALE_PROOF_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_transmissions_sale_doc_same_case_upd
BEFORE UPDATE OF sale_proof_document_id, case_id ON transmissions
FOR EACH ROW
WHEN NEW.sale_proof_document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = NEW.sale_proof_document_id AND d.case_id = NEW.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_SALE_PROOF_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_sale_proof_hist_doc_same_case_ins
BEFORE INSERT ON sale_proof_history
FOR EACH ROW
WHEN NEW.proof_document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1
      FROM documents d
      JOIN transmissions t ON t.id = NEW.transmission_id
      WHERE d.id = NEW.proof_document_id AND d.case_id = t.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_SALE_HISTORY_VIOLATION')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_sale_proof_hist_doc_same_case_upd
BEFORE UPDATE OF proof_document_id, transmission_id ON sale_proof_history
FOR EACH ROW
WHEN NEW.proof_document_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1
      FROM documents d
      JOIN transmissions t ON t.id = NEW.transmission_id
      WHERE d.id = NEW.proof_document_id AND d.case_id = t.case_id
    )
    THEN RAISE(ABORT, 'CROSS_CASE_SALE_HISTORY_VIOLATION')
  END;
END;
