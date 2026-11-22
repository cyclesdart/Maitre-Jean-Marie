-- Rollback Migration 003 (SQLite)

DROP TRIGGER IF EXISTS trg_sale_proof_hist_doc_same_case_upd;
DROP TRIGGER IF EXISTS trg_sale_proof_hist_doc_same_case_ins;
DROP TRIGGER IF EXISTS trg_transmissions_sale_doc_same_case_upd;
DROP TRIGGER IF EXISTS trg_transmissions_sale_doc_same_case_ins;
DROP TRIGGER IF EXISTS trg_validations_doc_same_case_upd;
DROP TRIGGER IF EXISTS trg_validations_doc_same_case_ins;
DROP TRIGGER IF EXISTS trg_doc_req_linked_doc_same_case_upd;
DROP TRIGGER IF EXISTS trg_doc_req_linked_doc_same_case_ins;
DROP TRIGGER IF EXISTS trg_documents_req_same_case_upd;
DROP TRIGGER IF EXISTS trg_documents_req_same_case_ins;

DROP INDEX IF EXISTS uq_documents_id_case;
DROP INDEX IF EXISTS uq_doc_req_id_case;

DROP INDEX IF EXISTS idx_case_assignments_org_active;
DROP INDEX IF EXISTS idx_case_assignments_user_active;
DROP INDEX IF EXISTS idx_case_assignments_case_active;

DROP TABLE IF EXISTS case_assignments;
