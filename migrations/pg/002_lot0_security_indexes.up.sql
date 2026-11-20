-- Migration 002: LOT 0 Security, Storage Encryption, Antivirus, RGPD, Sale Proof, AI Quotas, and Performance Indexes

-- 1. Users: token revocation, brute-force protection, RGPD erasure/retention
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- 2. Documents: S3 object storage, AES-256-GCM envelope encryption, real AV scan metadata, RGPD soft-delete/retention
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'local';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_key TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS sha256_hash TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS encryption_alg TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS encryption_key_id TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS encrypted_dek TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS encryption_iv TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS encryption_auth_tag TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS scan_engine TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS scan_result TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'local';
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS storage_key TEXT;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS sha256_hash TEXT;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS encryption_key_id TEXT;

-- 3. Transmissions: structured sale proof lifecycle (DECLARED -> JUSTIFIED -> VALIDATED)
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_proof_type TEXT;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_proof_reference TEXT;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_proof_document_id TEXT;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_declared_at TIMESTAMPTZ;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_declared_by TEXT;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_validated_at TIMESTAMPTZ;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_validated_by TEXT;
ALTER TABLE transmissions ADD COLUMN IF NOT EXISTS sale_validation_state TEXT NOT NULL DEFAULT 'NONE';

-- 4. AI Quotas & Token Consumption Logs
CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  ip_hash TEXT,
  case_id TEXT,
  endpoint TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_eur DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('ALLOWED', 'QUOTA_EXCEEDED', 'ERROR')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. RGPD Requests & Legal Hold Tracking
CREATE TABLE IF NOT EXISTS rgpd_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  request_type TEXT NOT NULL CHECK(request_type IN ('ACCESS', 'EXPORT', 'RECTIFICATION', 'ERASURE')),
  status TEXT NOT NULL CHECK(status IN ('COMPLETED', 'PARTIAL_LEGAL_HOLD', 'REJECTED')),
  legal_hold_reason TEXT,
  details_json TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

-- 6. Controlled Orphan File Cleanup Candidates
CREATE TABLE IF NOT EXISTS orphan_file_candidates (
  id TEXT PRIMARY KEY,
  storage_backend TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  grace_until TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PENDING', 'RESTORED', 'DELETED')),
  deleted_at TIMESTAMPTZ
);

-- 7. Transmission Attempts Audit & Blocking History
CREATE TABLE IF NOT EXISTS transmission_attempts (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL,
  allowed INTEGER NOT NULL,
  rejection_reasons_json TEXT,
  completeness_score INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Sale Proof History (Declared vs Justified vs Validated)
CREATE TABLE IF NOT EXISTS sale_proof_history (
  id TEXT PRIMARY KEY,
  transmission_id TEXT NOT NULL REFERENCES transmissions(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK(stage IN ('DECLARED', 'JUSTIFIED', 'VALIDATED', 'REJECTED')),
  actor_user_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  proof_type TEXT,
  proof_reference TEXT,
  proof_document_id TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Performance & Relational Indexes (no redundant indexes on UNIQUE/PK columns)
CREATE INDEX IF NOT EXISTS idx_cases_owner_updated ON cases(owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cases_stage_territory ON cases(workflow_stage, territory);
CREATE INDEX IF NOT EXISTS idx_case_people_case ON case_people(case_id);
CREATE INDEX IF NOT EXISTS idx_case_properties_case ON case_properties(case_id);
CREATE INDEX IF NOT EXISTS idx_doc_req_case_status ON document_requirements(case_id, status);
CREATE INDEX IF NOT EXISTS idx_documents_case_uploaded ON documents(case_id, uploaded_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_req ON documents(requirement_id);
CREATE INDEX IF NOT EXISTS idx_documents_storage_key ON documents(storage_key);
CREATE INDEX IF NOT EXISTS idx_doc_versions_doc ON document_versions(document_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_doc_analysis_doc ON document_analysis(document_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_validations_case_doc ON validations(case_id, document_id);
CREATE INDEX IF NOT EXISTS idx_transmissions_case_created ON transmissions(case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chatbot_conv_user_case ON chatbot_conversations(user_id, case_id);
CREATE INDEX IF NOT EXISTS idx_chatbot_msg_case_created ON chatbot_messages(case_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_actor ON audit_logs(created_at DESC, actor_user_id);
CREATE INDEX IF NOT EXISTS idx_analytics_events_case_type ON analytics_events(case_id, event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consent_records_user ON consent_records(user_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_financial_events_case ON financial_events(case_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created ON ai_usage_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_ip_created ON ai_usage_logs(ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rgpd_requests_user ON rgpd_requests(user_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_orphan_candidates_status_grace ON orphan_file_candidates(status, grace_until);
CREATE INDEX IF NOT EXISTS idx_transmission_attempts_case ON transmission_attempts(case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_proof_history_trans ON sale_proof_history(transmission_id, created_at DESC);
