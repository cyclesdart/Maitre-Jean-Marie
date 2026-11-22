-- Migration 003 (PostgreSQL): Lot S2 & S2-BIS Isolation, Disabled Users, Case Assignments & Cross-Case Document Integrity

-- 1. Account disabling & actor scoping controls
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_reason TEXT;

ALTER TABLE facilitators ADD COLUMN IF NOT EXISTS restricted_scope INTEGER NOT NULL DEFAULT 0;
ALTER TABLE professional_accounts ADD COLUMN IF NOT EXISTS access_active INTEGER NOT NULL DEFAULT 1;

-- 2. Explicit case assignments for professionals and scoped facilitators
CREATE TABLE IF NOT EXISTS case_assignments (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  assignee_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  actor_role TEXT NOT NULL CHECK(actor_role IN ('facilitator', 'professional')),
  scope_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(scope_status IN ('ACTIVE', 'REVOKED')),
  granted_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  CHECK (assignee_user_id IS NOT NULL OR organization_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_case_assignments_case_active ON case_assignments(case_id, scope_status);
CREATE INDEX IF NOT EXISTS idx_case_assignments_user_active ON case_assignments(assignee_user_id, scope_status);
CREATE INDEX IF NOT EXISTS idx_case_assignments_org_active ON case_assignments(organization_id, scope_status);

-- 3. Composite uniqueness (id, case_id) & foreign keys preventing cross-case document/requirement/validation/sale links
ALTER TABLE document_requirements ADD CONSTRAINT uq_doc_req_id_case UNIQUE (id, case_id);
ALTER TABLE documents ADD CONSTRAINT uq_documents_id_case UNIQUE (id, case_id);

ALTER TABLE documents
  ADD CONSTRAINT fk_documents_requirement_same_case
  FOREIGN KEY (requirement_id, case_id)
  REFERENCES document_requirements(id, case_id);

ALTER TABLE validations
  ADD CONSTRAINT fk_validations_document_same_case
  FOREIGN KEY (document_id, case_id)
  REFERENCES documents(id, case_id)
  ON DELETE CASCADE;

ALTER TABLE transmissions
  ADD CONSTRAINT fk_transmissions_sale_proof_same_case
  FOREIGN KEY (sale_proof_document_id, case_id)
  REFERENCES documents(id, case_id);

-- 4. Triggers for bidirectional requirement->document & sale_proof_history cross-case integrity
CREATE OR REPLACE FUNCTION public.enforce_doc_req_linked_doc_same_case()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.linked_document_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.documents d
      WHERE d.id = NEW.linked_document_id AND d.case_id <> NEW.case_id
    ) THEN
      RAISE EXCEPTION 'CROSS_CASE_LINKED_DOCUMENT_VIOLATION: requirement % (case %) cannot link document % from another case',
        NEW.id, NEW.case_id, NEW.linked_document_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_doc_req_linked_doc_same_case ON public.document_requirements;
CREATE TRIGGER trg_doc_req_linked_doc_same_case
  BEFORE INSERT OR UPDATE OF linked_document_id, case_id ON public.document_requirements
  FOR EACH ROW EXECUTE FUNCTION public.enforce_doc_req_linked_doc_same_case();

CREATE OR REPLACE FUNCTION public.enforce_sale_proof_history_same_case()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.proof_document_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.documents d
      JOIN public.transmissions t ON t.id = NEW.transmission_id
      WHERE d.id = NEW.proof_document_id AND d.case_id = t.case_id
    ) THEN
      RAISE EXCEPTION 'CROSS_CASE_SALE_HISTORY_VIOLATION: proof_document_id % does not belong to transmission % case',
        NEW.proof_document_id, NEW.transmission_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sale_proof_history_same_case ON public.sale_proof_history;
CREATE TRIGGER trg_sale_proof_history_same_case
  BEFORE INSERT OR UPDATE OF proof_document_id, transmission_id ON public.sale_proof_history
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sale_proof_history_same_case();
