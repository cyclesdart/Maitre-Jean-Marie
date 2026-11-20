-- Rollback Migration 002 (PostgreSQL)

DROP INDEX IF EXISTS idx_sale_proof_history_trans;
DROP INDEX IF EXISTS idx_transmission_attempts_case;
DROP INDEX IF EXISTS idx_orphan_candidates_status_grace;
DROP INDEX IF EXISTS idx_rgpd_requests_user;
DROP INDEX IF EXISTS idx_ai_usage_ip_created;
DROP INDEX IF EXISTS idx_ai_usage_user_created;
DROP INDEX IF EXISTS idx_financial_events_case;
DROP INDEX IF EXISTS idx_consent_records_user;
DROP INDEX IF EXISTS idx_analytics_events_case_type;
DROP INDEX IF EXISTS idx_audit_logs_created_actor;
DROP INDEX IF EXISTS idx_chatbot_msg_case_created;
DROP INDEX IF EXISTS idx_chatbot_conv_user_case;
DROP INDEX IF EXISTS idx_transmissions_case_created;
DROP INDEX IF EXISTS idx_validations_case_doc;
DROP INDEX IF EXISTS idx_doc_analysis_doc;
DROP INDEX IF EXISTS idx_doc_versions_doc;
DROP INDEX IF EXISTS idx_documents_storage_key;
DROP INDEX IF EXISTS idx_documents_req;
DROP INDEX IF EXISTS idx_documents_case_uploaded;
DROP INDEX IF EXISTS idx_doc_req_case_status;
DROP INDEX IF EXISTS idx_case_properties_case;
DROP INDEX IF EXISTS idx_case_people_case;
DROP INDEX IF EXISTS idx_cases_stage_territory;
DROP INDEX IF EXISTS idx_cases_owner_updated;

DROP TABLE IF EXISTS sale_proof_history CASCADE;
DROP TABLE IF EXISTS transmission_attempts CASCADE;
DROP TABLE IF EXISTS orphan_file_candidates CASCADE;
DROP TABLE IF EXISTS rgpd_requests CASCADE;
DROP TABLE IF EXISTS ai_usage_logs CASCADE;

ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_validation_state;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_validated_by;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_validated_at;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_declared_by;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_declared_at;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_proof_document_id;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_proof_reference;
ALTER TABLE transmissions DROP COLUMN IF EXISTS sale_proof_type;

ALTER TABLE document_versions DROP COLUMN IF EXISTS encryption_key_id;
ALTER TABLE document_versions DROP COLUMN IF EXISTS sha256_hash;
ALTER TABLE document_versions DROP COLUMN IF EXISTS storage_key;
ALTER TABLE document_versions DROP COLUMN IF EXISTS storage_backend;

ALTER TABLE documents DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE documents DROP COLUMN IF EXISTS retention_until;
ALTER TABLE documents DROP COLUMN IF EXISTS scanned_at;
ALTER TABLE documents DROP COLUMN IF EXISTS scan_result;
ALTER TABLE documents DROP COLUMN IF EXISTS scan_engine;
ALTER TABLE documents DROP COLUMN IF EXISTS encryption_auth_tag;
ALTER TABLE documents DROP COLUMN IF EXISTS encryption_iv;
ALTER TABLE documents DROP COLUMN IF EXISTS encrypted_dek;
ALTER TABLE documents DROP COLUMN IF EXISTS encryption_key_id;
ALTER TABLE documents DROP COLUMN IF EXISTS encryption_alg;
ALTER TABLE documents DROP COLUMN IF EXISTS sha256_hash;
ALTER TABLE documents DROP COLUMN IF EXISTS storage_key;
ALTER TABLE documents DROP COLUMN IF EXISTS storage_backend;

ALTER TABLE users DROP COLUMN IF EXISTS locked_until;
ALTER TABLE users DROP COLUMN IF EXISTS failed_login_count;
ALTER TABLE users DROP COLUMN IF EXISTS retention_until;
ALTER TABLE users DROP COLUMN IF EXISTS anonymized_at;
ALTER TABLE users DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE users DROP COLUMN IF EXISTS updated_at;
ALTER TABLE users DROP COLUMN IF EXISTS token_version;
