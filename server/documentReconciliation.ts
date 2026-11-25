import crypto from 'node:crypto';
import { getDb, type DbClient } from './db';

/**
 * LOT 4 — Cross-document reconciliation.
 *
 * Compares values ALREADY extracted by Gemini/the local fallback (document_analysis.extracted_*)
 * across the documents of one case. This module NEVER calls Gemini again and NEVER decides which
 * of two conflicting values is correct — it only detects and records the comparison, with full
 * provenance, for human review. See docs/LOT4_AI_DOCUMENTARY_SPECIFICATIONS.md §2.1 and
 * docs/LOT4_IMPLEMENTATION_REPORT.md for the design rationale.
 */

export type CrossReferenceFieldType = 'PERSON' | 'DATE' | 'ADDRESS' | 'REFERENCE' | 'PARCEL';
export type CrossReferenceFindingType = 'CONCORDANCE' | 'DIVERGENCE' | 'ABSENCE' | 'AMBIGUOUS' | 'UNVERIFIED';
export type CrossReferenceReviewStatus = 'DETECTE' | 'A_VERIFIER' | 'CONFIRME' | 'REJETE' | 'RESOLU';

const LOW_CONFIDENCE_THRESHOLD = 0.65; // same threshold already used by detectDocumentExceptions

export interface ProvenanceEntry {
  documentId: string;
  fileName: string;
  rawValue: string;
  confidence: number;
  aiEngineUsed: string;
  analyzedAt: string;
}

export interface CrossReferenceFinding {
  id: string;
  caseId: string;
  fieldType: CrossReferenceFieldType;
  findingType: CrossReferenceFindingType;
  reviewStatus: CrossReferenceReviewStatus;
  clusterKey: string;
  values: ProvenanceEntry[];
  summary: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  analysisRunId: string;
  createdAt: string;
}

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Extracts a stable "same entity" key from a free-text parcel/cadastral reference string, e.g.
 * "Section AB n° 412" and "AB 123 — 850 m²" both key on their section+number, independently of any
 * trailing qualifier (surface, description) that may differ between documents. Falls back to a
 * plain normalization when no recognizable cadastral pattern is found, so unrelated free text
 * never gets grouped together by accident.
 */
function extractParcelKey(raw: string): string {
  const m = raw.match(/([A-Za-z]{1,3})\s*n?°?\s*(\d+)/i);
  if (m) return `${m[1].toLowerCase()}${m[2]}`;
  return normalize(raw);
}

function clusterKeyFor(fieldType: CrossReferenceFieldType, rawValue: string): string {
  return fieldType === 'PARCEL' ? extractParcelKey(rawValue) : normalize(rawValue);
}

const FIELD_COLUMN: Record<CrossReferenceFieldType, string> = {
  PERSON: 'extracted_people',
  DATE: 'extracted_dates',
  ADDRESS: 'extracted_addresses',
  REFERENCE: 'extracted_references',
  PARCEL: 'extracted_parcels',
};

interface DocumentAnalysisRow {
  document_id: string;
  file_name: string;
  confidence: number;
  extracted_people: string;
  extracted_dates: string;
  extracted_addresses: string;
  extracted_references: string;
  extracted_parcels: string;
  created_at: string;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)).filter((v) => v.trim().length > 0) : [];
  } catch {
    return [];
  }
}

/**
 * Recomputes the cross-document reconciliation for one case and persists the findings.
 *
 * Idempotent and safe to replay: only findings still at review_status='DETECTE' (i.e. nobody has
 * looked at them yet) are deleted and regenerated on each run. Any finding a human has already
 * progressed (A_VERIFIER/CONFIRME/REJETE/RESOLU) is left completely untouched — a later run that
 * still detects the same cluster skips it (ON CONFLICT DO NOTHING on (case_id, field_type,
 * cluster_key)), so human review work is never discarded or silently overwritten.
 *
 * Pure local computation on already-extracted fields — makes no Gemini call, so it is safe to run
 * on demand without the cost/latency concerns of a fresh document analysis.
 */
export async function reconcileCaseDocuments(
  caseId: string,
  client?: DbClient
): Promise<{ analysisRunId: string; findingsCreated: number }> {
  const db = client ?? getDb();
  const analysisRunId = `run-${crypto.randomUUID().slice(0, 8)}`;

  const rows = await db.queryAll<DocumentAnalysisRow>(
    `SELECT d.id as document_id, d.file_name, a.confidence, a.extracted_people, a.extracted_dates,
            a.extracted_addresses, a.extracted_references, a.extracted_parcels, a.created_at
     FROM documents d
     JOIN document_analysis a ON a.document_id = d.id
     WHERE d.case_id = ? AND d.deleted_at IS NULL
     ORDER BY a.created_at ASC`,
    [caseId]
  );

  const caseRow = await db.queryOne<{ has_real_estate: number }>('SELECT has_real_estate FROM cases WHERE id = ?', [
    caseId,
  ]);
  const hasRealEstate = Boolean(caseRow?.has_real_estate);

  let findingsCreated = 0;

  return db.transaction(async (tx) => {
    // Only unreviewed (DETECTE) findings are safe to discard and regenerate.
    await tx.execute("DELETE FROM document_cross_references WHERE case_id = ? AND review_status = 'DETECTE'", [
      caseId,
    ]);

    for (const fieldType of Object.keys(FIELD_COLUMN) as CrossReferenceFieldType[]) {
      const clusters = new Map<string, ProvenanceEntry[]>();

      for (const row of rows) {
        const values = parseJsonArray(row[FIELD_COLUMN[fieldType] as keyof DocumentAnalysisRow] as string);
        for (const rawValue of values) {
          const key = clusterKeyFor(fieldType, rawValue);
          const entry: ProvenanceEntry = {
            documentId: row.document_id,
            fileName: row.file_name,
            rawValue,
            confidence: Number(row.confidence),
            aiEngineUsed: 'document_analysis', // the stored analysis does not retain which engine produced it per-row beyond this table
            analyzedAt: row.created_at,
          };
          const existing = clusters.get(key);
          if (existing) existing.push(entry);
          else clusters.set(key, [entry]);
        }
      }

      for (const [clusterKey, entries] of clusters) {
        const distinctDocIds = new Set(entries.map((e) => e.documentId));
        const distinctFullValues = new Set(entries.map((e) => normalize(e.rawValue)));
        const minConfidence = Math.min(...entries.map((e) => e.confidence));

        let findingType: CrossReferenceFindingType;
        let reviewStatus: CrossReferenceReviewStatus;
        let summary: string;

        if (distinctDocIds.size >= 2 && distinctFullValues.size > 1) {
          findingType = 'DIVERGENCE';
          reviewStatus = 'A_VERIFIER';
          summary = `${entries.length} documents mentionnent des valeurs différentes pour un même élément (${fieldType}) : ${Array.from(
            distinctFullValues
          )
            .map((v) => `« ${v} »`)
            .join(' vs ')}. Aucune valeur n'a été retenue automatiquement — vérification humaine requise.`;
        } else if (distinctDocIds.size >= 2) {
          findingType = 'CONCORDANCE';
          reviewStatus = 'DETECTE';
          summary = `${distinctDocIds.size} documents confirment la même information (${fieldType}) : « ${entries[0].rawValue} ».`;
        } else if (minConfidence < LOW_CONFIDENCE_THRESHOLD) {
          findingType = 'AMBIGUOUS';
          reviewStatus = 'A_VERIFIER';
          summary = `Valeur extraite (${fieldType}) avec une confiance faible (${minConfidence.toFixed(
            2
          )}) et aucune corroboration dans un autre document : « ${entries[0].rawValue} ». Vérification humaine requise.`;
        } else {
          findingType = 'UNVERIFIED';
          reviewStatus = 'DETECTE';
          summary = `Valeur extraite (${fieldType}) par un seul document, non corroborée ailleurs dans le dossier : « ${entries[0].rawValue} ».`;
        }

        const res = await tx.execute(
          `INSERT INTO document_cross_references (
             id, case_id, field_type, finding_type, review_status, cluster_key, values_json, summary,
             analysis_run_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (case_id, field_type, cluster_key) DO NOTHING`,
          [
            `dcr-${crypto.randomUUID().slice(0, 8)}`,
            caseId,
            fieldType,
            findingType,
            reviewStatus,
            clusterKey,
            JSON.stringify(entries),
            summary,
            analysisRunId,
            new Date().toISOString(),
          ]
        );
        findingsCreated += res.rowCount;
      }

      // Absence: only meaningful for PARCEL on a real-estate case, and only when NO document in
      // the case extracted any parcel reference at all.
      if (fieldType === 'PARCEL' && hasRealEstate && clusters.size === 0 && rows.length > 0) {
        const res = await tx.execute(
          `INSERT INTO document_cross_references (
             id, case_id, field_type, finding_type, review_status, cluster_key, values_json, summary,
             analysis_run_id, created_at
           ) VALUES (?, ?, 'PARCEL', 'ABSENCE', 'A_VERIFIER', '__ABSENCE__', '[]', ?, ?, ?)
           ON CONFLICT (case_id, field_type, cluster_key) DO NOTHING`,
          [
            `dcr-${crypto.randomUUID().slice(0, 8)}`,
            caseId,
            "Aucune référence de parcelle n'a été extraite dans les documents analysés de ce dossier, alors que le dossier est signalé comme concernant un bien immobilier. Vérification humaine requise.",
            analysisRunId,
            new Date().toISOString(),
          ]
        );
        findingsCreated += res.rowCount;
      }
    }

    return { analysisRunId, findingsCreated };
  });
}

function mapRow(row: Record<string, unknown>): CrossReferenceFinding {
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    fieldType: row.field_type as CrossReferenceFieldType,
    findingType: row.finding_type as CrossReferenceFindingType,
    reviewStatus: row.review_status as CrossReferenceReviewStatus,
    clusterKey: String(row.cluster_key),
    values: JSON.parse(String(row.values_json)) as ProvenanceEntry[],
    summary: String(row.summary),
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    reviewNote: row.review_note ? String(row.review_note) : null,
    analysisRunId: String(row.analysis_run_id),
    createdAt: String(row.created_at),
  };
}

export async function listCrossReferencesForCase(caseId: string, client?: DbClient): Promise<CrossReferenceFinding[]> {
  const db = client ?? getDb();
  const rows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM document_cross_references WHERE case_id = ? ORDER BY created_at ASC',
    [caseId]
  );
  return rows.map(mapRow);
}

/**
 * Records a human review decision on a finding. This NEVER edits document_analysis or the
 * underlying documents — it only annotates the finding itself (reviewer, timestamp, optional
 * note) and moves its review_status. It can never set a finding to CONCORDANCE/DIVERGENCE/etc.
 * (the A-E classification is always recomputed from the data, never chosen by a human override),
 * and it can never resolve WHICH of two conflicting values is correct.
 */
export async function reviewCrossReference(
  params: {
    id: string;
    caseId: string;
    reviewStatus: 'CONFIRME' | 'REJETE' | 'RESOLU';
    reviewedBy: string;
    reviewNote?: string | null;
  },
  client?: DbClient
): Promise<{ found: boolean }> {
  const db = client ?? getDb();
  const now = new Date().toISOString();
  const res = await db.execute(
    `UPDATE document_cross_references
     SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?
     WHERE id = ? AND case_id = ?`,
    [params.reviewStatus, params.reviewedBy, now, params.reviewNote ?? null, params.id, params.caseId]
  );
  return { found: res.rowCount > 0 };
}
