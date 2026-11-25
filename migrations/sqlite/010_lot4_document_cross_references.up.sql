-- Migration 010 (SQLite): Lot 4 — Cross-document reconciliation findings
--
-- See migrations/pg/010_lot4_document_cross_references.up.sql for the full rationale.

CREATE TABLE IF NOT EXISTS document_cross_references (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  field_type TEXT NOT NULL CHECK(field_type IN ('PERSON', 'DATE', 'ADDRESS', 'REFERENCE', 'PARCEL')),
  finding_type TEXT NOT NULL CHECK(finding_type IN ('CONCORDANCE', 'DIVERGENCE', 'ABSENCE', 'AMBIGUOUS', 'UNVERIFIED')),
  review_status TEXT NOT NULL DEFAULT 'DETECTE' CHECK(review_status IN ('DETECTE', 'A_VERIFIER', 'CONFIRME', 'REJETE', 'RESOLU')),
  cluster_key TEXT NOT NULL,
  values_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  analysis_run_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_cross_ref_cluster
  ON document_cross_references(case_id, field_type, cluster_key);

CREATE INDEX IF NOT EXISTS idx_doc_cross_ref_case_status
  ON document_cross_references(case_id, review_status);
