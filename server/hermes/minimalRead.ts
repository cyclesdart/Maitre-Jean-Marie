// Lecture MINIMALE du dossier pour Hermes (décision D17).
//
// Le worker Hermes tourne sur un VPS hors de l'application. Il ne doit lire que les colonnes dont les
// outils ont besoin : jamais le texte OCR des pièces, les noms, les messages des héritiers, les noms de
// fichiers, les destinataires de transmission, ni les notes libres du facilitateur. Ces colonnes sont
// aussi les SEULES sur lesquelles le rôle PostgreSQL `hermes_worker` a un droit SELECT
// (deploy/ovh/hermes_worker_role.sql et hermes_worker_minimal_read.sql) : un test vérifie que cette liste
// et les GRANT sont strictement identiques.
//
// getHermesCaseDetail renvoie un CaseDetail pour que les outils restent inchangés ; chaque champ non lu
// reçoit une valeur neutre (vide, 0, null), sauf title, ownerName et commune : NOT_READ, non vide, pour que
// le contrôle « informations indispensables » de evaluateTransmissionReadiness ne bloque pas à tort.
// Conséquence documentée : ce contrôle précis (intitulé, demandeur, commune renseignés) ne peut pas échouer
// côté worker ; il reste appliqué par l'application lors de la génération du dossier, où l'humain décide.
import type { CaseDetail, CaseDocument, CaseRequirement, DocumentRequirementStatus } from '../../src/shared/types';
import { getDb, type DbClient } from '../db';

/** Colonnes lues, par table. Toute colonne absente de cette liste est illisible pour le worker. */
export const HERMES_READ_COLUMNS = {
  cases: ['id', 'case_type', 'territory', 'has_real_estate', 'workflow_stage', 'completeness_score', 'exception_count', 'is_blocked', 'created_at', 'updated_at'],
  document_requirements: ['id', 'case_id', 'code', 'title', 'category', 'required', 'status'],
  documents: ['id', 'case_id', 'requirement_id', 'validation_state', 'antivirus_status', 'uploaded_at', 'validated_at', 'deleted_at'],
  document_analysis: ['id', 'document_id', 'proposed_doc_type', 'prompt_injection_detected', 'created_at'],
  case_people: ['id', 'case_id', 'role_in_case', 'identity_verified'],
  case_properties: ['id', 'case_id'],
  chatbot_messages: ['id', 'case_id', 'is_reminder', 'created_at'],
  transmissions: ['id', 'case_id', 'status', 'created_at'],
} as const;

export type HermesReadTable = keyof typeof HERMES_READ_COLUMNS;

/** Valeur non vide mise à la place des champs identifiants non lus qui doivent rester « renseignés ». */
export const NOT_READ = '[non lu]';

const cols = (table: HermesReadTable, alias = ''): string => HERMES_READ_COLUMNS[table].map((c) => `${alias}${c}`).join(', ');

/** Horodatage ISO : PostgreSQL renvoie des objets Date pour TIMESTAMPTZ, SQLite du texte. */
function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function getHermesCaseDetail(caseId: string, client?: DbClient): Promise<CaseDetail | null> {
  const db = client ?? getDb();
  const row = await db.queryOne<Record<string, unknown>>(`SELECT ${cols('cases')} FROM cases WHERE id = ?`, [caseId]);
  if (!row) return null;

  const reqRows = await db.queryAll<Record<string, unknown>>(
    `SELECT ${cols('document_requirements')} FROM document_requirements WHERE case_id = ? ORDER BY required DESC, title ASC`,
    [caseId]
  );
  const requirements: CaseRequirement[] = reqRows.map((r) => ({
    id: String(r.id),
    caseId: String(r.case_id),
    code: String(r.code),
    title: String(r.title),
    category: r.category as CaseRequirement['category'],
    why: '',
    howToObtain: '',
    required: Boolean(r.required),
    status: r.status as DocumentRequirementStatus,
    linkedDocumentId: null,
    facilitatorNote: null,
  }));

  // Ordre déterministe (le tri sur uploaded_at seul laisse les égalités à l'appréciation du moteur) :
  // les références Dn doivent être stables d'un appel à l'autre.
  const docRows = await db.queryAll<Record<string, unknown>>(
    `SELECT ${cols('documents')} FROM documents WHERE case_id = ? AND deleted_at IS NULL ORDER BY uploaded_at DESC, id ASC`,
    [caseId]
  );
  const anaRows = await db.queryAll<Record<string, unknown>>(
    `SELECT ${cols('document_analysis', 'a.')}
     FROM document_analysis a
     JOIN documents d ON d.id = a.document_id
     WHERE d.case_id = ? AND d.deleted_at IS NULL
     ORDER BY a.created_at DESC, a.id ASC`,
    [caseId]
  );
  const latestAnalysis = new Map<string, Record<string, unknown>>();
  for (const a of anaRows) if (!latestAnalysis.has(String(a.document_id))) latestAnalysis.set(String(a.document_id), a);

  const documents: CaseDocument[] = docRows.map((d) => {
    const a = latestAnalysis.get(String(d.id));
    return {
      id: String(d.id),
      caseId: String(d.case_id),
      requirementId: d.requirement_id ? String(d.requirement_id) : null,
      fileName: '',
      mimeType: '',
      sizeBytes: 0,
      version: 1,
      antivirusStatus: d.antivirus_status as CaseDocument['antivirusStatus'],
      validationState: d.validation_state as CaseDocument['validationState'],
      validatedAt: d.validated_at ? iso(d.validated_at) : null,
      uploadedAt: iso(d.uploaded_at),
      analysis: a
        ? {
            id: String(a.id),
            documentId: String(a.document_id),
            labelBadge: 'PROPOSITION IA',
            proposedDocType: String(a.proposed_doc_type),
            confidence: 0,
            extractedPeople: [],
            extractedDates: [],
            extractedAddresses: [],
            extractedReferences: [],
            extractedParcels: [],
            summary: '',
            ocrText: '',
            hasException: false,
            exceptionReason: null,
            promptInjectionDetected: Boolean(a.prompt_injection_detected),
            createdAt: iso(a.created_at),
          }
        : null,
    } as CaseDocument;
  });

  const peopleRows = await db.queryAll<Record<string, unknown>>(`SELECT ${cols('case_people')} FROM case_people WHERE case_id = ? ORDER BY id ASC`, [caseId]);
  const propRows = await db.queryAll<Record<string, unknown>>(`SELECT ${cols('case_properties')} FROM case_properties WHERE case_id = ? ORDER BY id ASC`, [caseId]);
  // Seules les relances comptent pour la chronologie (fait et date) ; le corps d'un message n'est jamais lu.
  const msgRows = await db.queryAll<Record<string, unknown>>(
    `SELECT ${cols('chatbot_messages')} FROM chatbot_messages WHERE case_id = ? AND is_reminder = 1 ORDER BY created_at ASC, id ASC`,
    [caseId]
  );
  const transRows = await db.queryAll<Record<string, unknown>>(
    `SELECT ${cols('transmissions')} FROM transmissions WHERE case_id = ? ORDER BY created_at DESC, id ASC`,
    [caseId]
  );

  const missingCount = requirements.filter((r) => r.status === 'MISSING' || r.status === 'REJECTED').length;
  const humanValidatedCount = requirements.filter((r) => r.status === 'HUMAN_VALIDATED').length;

  return {
    id: String(row.id),
    reference: '',
    ownerUserId: '',
    ownerName: NOT_READ,
    ownerEmail: '',
    title: NOT_READ,
    caseType: row.case_type as CaseDetail['caseType'],
    territory: row.territory as CaseDetail['territory'],
    commune: NOT_READ,
    hasRealEstate: Boolean(row.has_real_estate),
    hasDeceasedOwner: false,
    heirCount: 0,
    workflowStage: row.workflow_stage as CaseDetail['workflowStage'],
    completenessScore: Number(row.completeness_score),
    missingCount,
    exceptionCount: Number(row.exception_count),
    humanValidatedCount,
    isBlocked: Boolean(row.is_blocked),
    blockedReason: null,
    facilitatorNotes: null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    requirements,
    documents,
    people: peopleRows.map((p) => ({
      id: String(p.id),
      caseId: String(p.case_id),
      fullName: '',
      roleInCase: String(p.role_in_case),
      sharePercent: null,
      identityVerified: Boolean(p.identity_verified),
    })),
    properties: propRows.map((p) => ({
      id: String(p.id),
      caseId: String(p.case_id),
      label: '',
      territory: row.territory as CaseDetail['territory'],
      commune: '',
      cadastralRef: '',
      estimatedValueEur: null,
    })),
    messages: msgRows.map((m) => ({
      id: String(m.id),
      caseId: String(m.case_id),
      senderRole: 'system',
      senderName: '',
      body: '',
      isReminder: Boolean(m.is_reminder),
      createdAt: iso(m.created_at),
    })),
    transmissions: transRows.map((t) => ({
      id: String(t.id),
      caseId: String(t.case_id),
      recipientName: '',
      recipientType: 'Autre professionnel compétent',
      recipientEmail: null,
      status: t.status as CaseDetail['transmissions'][number]['status'],
      saleVerifiedBy: null,
      saleProofType: null,
      saleProofReference: null,
      saleProofDocumentId: null,
      saleValidationState: 'NONE',
      saleExternalVerificationStatus: null,
      saleExternalVerificationNote: null,
      packageSummary: '',
      createdAt: iso(t.created_at),
      updatedAt: iso(t.created_at),
    })),
  };
}
