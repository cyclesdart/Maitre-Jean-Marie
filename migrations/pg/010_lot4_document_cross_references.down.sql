-- Rollback Migration 010 (PostgreSQL)

DROP INDEX IF EXISTS idx_doc_cross_ref_case_status;
DROP INDEX IF EXISTS uq_doc_cross_ref_cluster;
DROP TABLE IF EXISTS document_cross_references CASCADE;
