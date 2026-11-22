-- Rollback Migration 003 (PostgreSQL)

DROP TRIGGER IF EXISTS trg_sale_proof_history_same_case ON public.sale_proof_history;
DROP FUNCTION IF EXISTS public.enforce_sale_proof_history_same_case();

DROP TRIGGER IF EXISTS trg_doc_req_linked_doc_same_case ON public.document_requirements;
DROP FUNCTION IF EXISTS public.enforce_doc_req_linked_doc_same_case();

ALTER TABLE transmissions DROP CONSTRAINT IF EXISTS fk_transmissions_sale_proof_same_case;
ALTER TABLE validations DROP CONSTRAINT IF EXISTS fk_validations_document_same_case;
ALTER TABLE documents DROP CONSTRAINT IF EXISTS fk_documents_requirement_same_case;

ALTER TABLE documents DROP CONSTRAINT IF EXISTS uq_documents_id_case;
ALTER TABLE document_requirements DROP CONSTRAINT IF EXISTS uq_doc_req_id_case;

DROP INDEX IF EXISTS idx_case_assignments_org_active;
DROP INDEX IF EXISTS idx_case_assignments_user_active;
DROP INDEX IF EXISTS idx_case_assignments_case_active;

DROP TABLE IF EXISTS case_assignments CASCADE;

ALTER TABLE professional_accounts DROP COLUMN IF EXISTS access_active;
ALTER TABLE facilitators DROP COLUMN IF EXISTS restricted_scope;
ALTER TABLE users DROP COLUMN IF EXISTS disabled_reason;
ALTER TABLE users DROP COLUMN IF EXISTS disabled_at;
