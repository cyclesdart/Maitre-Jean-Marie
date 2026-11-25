-- Migration 010 (PostgreSQL): Lot 4 — Cross-document reconciliation findings
--
-- Stores the output of comparing already-extracted structured fields (document_analysis.extracted_*)
-- across the documents of a single case. This NEVER re-invokes Gemini and NEVER silently resolves
-- a contradiction: each row records both/all conflicting values with full provenance, and a
-- separate human review workflow (review_status) tracks whether a facilitator/admin has looked at
-- it — it never edits the underlying document_analysis rows.
--
-- One row per (case_id, field_type, cluster_key): a reconciliation run deletes and recomputes only
-- the still-unreviewed ('DETECTE') rows for a case; any row a human has already progressed
-- (A_VERIFIER/CONFIRME/REJETE/RESOLU) is left untouched by later runs (ON CONFLICT DO NOTHING).
--
-- values_json holds the full provenance array (documentId, fileName, rawValue, confidence,
-- aiEngineUsed, analyzedAt) for every contributing document. This is NOT a cross-case integrity
-- boundary enforced by the database (unlike documents/requirements/sale_proof_history, which have
-- dedicated composite FKs/triggers): the document ids embedded here are never supplied by a client,
-- always computed server-side strictly scoped to this case_id — see server/documentReconciliation.ts.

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
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  analysis_run_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_doc_cross_ref_cluster
  ON document_cross_references(case_id, field_type, cluster_key);

CREATE INDEX IF NOT EXISTS idx_doc_cross_ref_case_status
  ON document_cross_references(case_id, review_status);

-- Apply least-privilege & RLS lockdown immediately to the new table (same pattern as 006/008/009)
REVOKE ALL ON TABLE public.document_cross_references FROM PUBLIC;
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.document_cross_references FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
ALTER TABLE public.document_cross_references ENABLE ROW LEVEL SECURITY;
