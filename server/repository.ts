import crypto from 'node:crypto';
import type {
  CaseDetail,
  CaseDocument,
  CaseRequirement,
  CaseSummary,
  CaseTransmissionHistory,
  ChatSource,
  DiagnosticInput,
  DocumentRequirementStatus,
  MediaArticle,
  MediaVideo,
  SaleProofType,
  SaleValidationState,
  TransmissionHistoryEntry,
  TransmissionRecord,
  TransmissionStatus,
  TransmissionStatusHistoryEntry,
  UserRole,
} from '../src/shared/types';
import {
  calculateCompletenessScore,
  generateRequirementsForCase,
} from '../src/shared/workflow';
import {
  authorizeCaseAccess,
  getFacilitatorScope,
  getProfessionalScope,
  isActorAccountActive,
  KNOWN_USER_ROLES,
} from './authz';
import { getDb, type DbClient } from './db';
import { getPublicObservatoireStats } from './observatory';

function mapCaseRow(row: Record<string, unknown>): CaseSummary {
  return {
    id: String(row.id),
    reference: String(row.reference),
    ownerUserId: String(row.owner_user_id),
    ownerName: String(row.owner_name ?? ''),
    ownerEmail: String(row.owner_email ?? ''),
    title: String(row.title),
    caseType: row.case_type as CaseSummary['caseType'],
    territory: row.territory as CaseSummary['territory'],
    commune: String(row.commune),
    hasRealEstate: Boolean(row.has_real_estate),
    hasDeceasedOwner: Boolean(row.has_deceased_owner),
    heirCount: Number(row.heir_count),
    workflowStage: row.workflow_stage as CaseSummary['workflowStage'],
    completenessScore: Number(row.completeness_score),
    missingCount: Number(row.missing_count),
    exceptionCount: Number(row.exception_count),
    humanValidatedCount: Number(row.human_validated_count),
    isBlocked: Boolean(row.is_blocked),
    blockedReason: row.blocked_reason ? String(row.blocked_reason) : null,
    facilitatorNotes: row.facilitator_notes ? String(row.facilitator_notes) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function listCasesForActor(actor: { id: string; role: string }): Promise<CaseSummary[]> {
  const db = getDb();
  if (!KNOWN_USER_ROLES.has(actor.role as UserRole)) {
    return [];
  }
  const activeCheck = await isActorAccountActive(actor.id, db);
  if (!activeCheck.active) {
    return [];
  }

  if (actor.role === 'admin') {
    const rows = await db.queryAll<Record<string, unknown>>(`
      SELECT c.*, u.full_name as owner_name, u.email as owner_email
      FROM cases c
      JOIN users u ON u.id = c.owner_user_id
      ORDER BY c.updated_at DESC
    `);
    return rows.map(mapCaseRow);
  }

  if (actor.role === 'facilitator') {
    const facScope = await getFacilitatorScope(actor.id, db);
    if (!facScope.eligible) {
      return [];
    }
    if (facScope.restrictedScope) {
      const rows = await db.queryAll<Record<string, unknown>>(
        `SELECT DISTINCT c.*, u.full_name as owner_name, u.email as owner_email
         FROM cases c
         JOIN users u ON u.id = c.owner_user_id
         JOIN case_assignments ca ON ca.case_id = c.id
         WHERE ca.actor_role = 'facilitator'
           AND ca.scope_status = 'ACTIVE'
           AND ca.assignee_user_id = ?
         ORDER BY c.updated_at DESC`,
        [actor.id]
      );
      return rows.map(mapCaseRow);
    }

    const rows = await db.queryAll<Record<string, unknown>>(`
      SELECT c.*, u.full_name as owner_name, u.email as owner_email
      FROM cases c
      JOIN users u ON u.id = c.owner_user_id
      ORDER BY c.updated_at DESC
    `);
    return rows.map(mapCaseRow);
  }

  if (actor.role === 'professional') {
    const proScope = await getProfessionalScope(actor.id, db);
    if (!proScope.eligible) {
      return [];
    }
    if (proScope.organizationId) {
      const rows = await db.queryAll<Record<string, unknown>>(
        `SELECT DISTINCT c.*, u.full_name as owner_name, u.email as owner_email
         FROM cases c
         JOIN users u ON u.id = c.owner_user_id
         JOIN case_assignments ca ON ca.case_id = c.id
         WHERE ca.actor_role = 'professional'
           AND ca.scope_status = 'ACTIVE'
           AND (ca.assignee_user_id = ? OR ca.organization_id = ?)
         ORDER BY c.updated_at DESC`,
        [actor.id, proScope.organizationId]
      );
      return rows.map(mapCaseRow);
    }

    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT DISTINCT c.*, u.full_name as owner_name, u.email as owner_email
       FROM cases c
       JOIN users u ON u.id = c.owner_user_id
       JOIN case_assignments ca ON ca.case_id = c.id
       WHERE ca.actor_role = 'professional'
         AND ca.scope_status = 'ACTIVE'
         AND ca.assignee_user_id = ?
       ORDER BY c.updated_at DESC`,
      [actor.id]
    );
    return rows.map(mapCaseRow);
  }

  // Standard user: strictly their own cases
  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT c.*, u.full_name as owner_name, u.email as owner_email
     FROM cases c
     JOIN users u ON u.id = c.owner_user_id
     WHERE c.owner_user_id = ?
     ORDER BY c.updated_at DESC`,
    [actor.id]
  );
  return rows.map(mapCaseRow);
}

export async function getCaseDetail(caseId: string, client?: DbClient): Promise<CaseDetail | null> {
  const db = client ?? getDb();
  const row = await db.queryOne<Record<string, unknown>>(
    `SELECT c.*, u.full_name as owner_name, u.email as owner_email
     FROM cases c
     JOIN users u ON u.id = c.owner_user_id
     WHERE c.id = ?`,
    [caseId]
  );

  if (!row) return null;
  const summary = mapCaseRow(row);

  const reqRows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM document_requirements WHERE case_id = ? ORDER BY required DESC, title ASC',
    [caseId]
  );

  const requirements: CaseRequirement[] = reqRows.map((r) => ({
    id: String(r.id),
    caseId: String(r.case_id),
    code: String(r.code),
    title: String(r.title),
    category: r.category as CaseRequirement['category'],
    why: String(r.why),
    howToObtain: String(r.how_to_obtain),
    required: Boolean(r.required),
    status: r.status as DocumentRequirementStatus,
    linkedDocumentId: r.linked_document_id ? String(r.linked_document_id) : null,
    facilitatorNote: r.facilitator_note ? String(r.facilitator_note) : null,
  }));

  const docRows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM documents WHERE case_id = ? AND deleted_at IS NULL ORDER BY uploaded_at DESC',
    [caseId]
  );

  // Batch-load all analyses for documents in this case (avoids N+1)
  const anaRows = await db.queryAll<Record<string, unknown>>(
    `SELECT a.*
     FROM document_analysis a
     JOIN documents d ON d.id = a.document_id
     WHERE d.case_id = ? AND d.deleted_at IS NULL
     ORDER BY a.created_at DESC`,
    [caseId]
  );
  const latestAnalysisByDoc = new Map<string, Record<string, unknown>>();
  for (const a of anaRows) {
    const docId = String(a.document_id);
    if (!latestAnalysisByDoc.has(docId)) {
      latestAnalysisByDoc.set(docId, a);
    }
  }

  const documents: CaseDocument[] = docRows.map((d) => {
    const anaRow = latestAnalysisByDoc.get(String(d.id));
    return {
      id: String(d.id),
      caseId: String(d.case_id),
      requirementId: d.requirement_id ? String(d.requirement_id) : null,
      fileName: String(d.file_name),
      mimeType: String(d.mime_type),
      sizeBytes: Number(d.size_bytes),
      version: Number(d.version),
      antivirusStatus: d.antivirus_status as CaseDocument['antivirusStatus'],
      scanEngine: d.scan_engine ? String(d.scan_engine) : null,
      scannedAt: d.scanned_at ? String(d.scanned_at) : null,
      encryptionAlg: d.encryption_alg ? String(d.encryption_alg) : null,
      storageBackend: d.storage_backend ? String(d.storage_backend) : null,
      validationState: d.validation_state as CaseDocument['validationState'],
      validatedBy: d.validated_by ? (String(d.validated_by) as CaseDocument['validatedBy']) : null,
      validatedAt: d.validated_at ? String(d.validated_at) : null,
      uploadedAt: String(d.uploaded_at),
      analysis: anaRow
        ? {
            id: String(anaRow.id),
            documentId: String(anaRow.document_id),
            labelBadge: 'PROPOSITION IA',
            proposedDocType: String(anaRow.proposed_doc_type),
            confidence: Number(anaRow.confidence),
            extractedPeople: JSON.parse(String(anaRow.extracted_people || '[]')),
            extractedDates: JSON.parse(String(anaRow.extracted_dates || '[]')),
            extractedAddresses: JSON.parse(String(anaRow.extracted_addresses || '[]')),
            extractedReferences: JSON.parse(String(anaRow.extracted_references || '[]')),
            extractedParcels: JSON.parse(String(anaRow.extracted_parcels || '[]')),
            summary: String(anaRow.summary),
            ocrText: String(anaRow.ocr_text),
            hasException: Boolean(anaRow.has_exception),
            exceptionReason: anaRow.exception_reason ? String(anaRow.exception_reason) : null,
            promptInjectionDetected: Boolean(anaRow.prompt_injection_detected),
            createdAt: String(anaRow.created_at),
          }
        : null,
    };
  });

  const peopleRows = await db.queryAll<Record<string, unknown>>('SELECT * FROM case_people WHERE case_id = ?', [caseId]);
  const propRows = await db.queryAll<Record<string, unknown>>('SELECT * FROM case_properties WHERE case_id = ?', [caseId]);
  const msgRows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM chatbot_messages WHERE case_id = ? ORDER BY created_at ASC',
    [caseId]
  );
  const transRows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM transmissions WHERE case_id = ? ORDER BY created_at DESC',
    [caseId]
  );

  return {
    ...summary,
    requirements,
    documents,
    people: peopleRows.map((p) => ({
      id: String(p.id),
      caseId: String(p.case_id),
      fullName: String(p.full_name),
      roleInCase: String(p.role_in_case),
      sharePercent: p.share_percent !== null && p.share_percent !== undefined ? Number(p.share_percent) : null,
      identityVerified: Boolean(p.identity_verified),
    })),
    properties: propRows.map((p) => ({
      id: String(p.id),
      caseId: String(p.case_id),
      label: String(p.label),
      territory: p.territory as CaseSummary['territory'],
      commune: String(p.commune),
      cadastralRef: String(p.cadastral_ref),
      estimatedValueEur:
        p.estimated_value_eur !== null && p.estimated_value_eur !== undefined ? Number(p.estimated_value_eur) : null,
    })),
    messages: msgRows.map((m) => ({
      id: String(m.id),
      caseId: String(m.case_id),
      senderRole: m.sender_role as CaseDetail['messages'][number]['senderRole'],
      senderName: String(m.sender_name),
      body: String(m.body),
      isReminder: Boolean(m.is_reminder),
      createdAt: String(m.created_at),
    })),
    transmissions: transRows.map((t) => ({
      id: String(t.id),
      caseId: String(t.case_id),
      recipientName: String(t.recipient_name),
      recipientType: t.recipient_type as TransmissionRecord['recipientType'],
      recipientEmail: t.recipient_email ? String(t.recipient_email) : null,
      status: t.status as TransmissionRecord['status'],
      saleVerifiedBy: t.sale_verified_by ? String(t.sale_verified_by) : null,
      saleProofType: t.sale_proof_type ? (String(t.sale_proof_type) as SaleProofType) : null,
      saleProofReference: t.sale_proof_reference ? String(t.sale_proof_reference) : null,
      saleProofDocumentId: t.sale_proof_document_id ? String(t.sale_proof_document_id) : null,
      saleValidationState: (t.sale_validation_state ? String(t.sale_validation_state) : 'NONE') as SaleValidationState,
      saleExternalVerificationStatus: t.sale_external_verification_status
        ? String(t.sale_external_verification_status)
        : null,
      saleExternalVerificationNote: t.sale_external_verification_note
        ? String(t.sale_external_verification_note)
        : null,
      packageSummary: String(t.package_summary),
      createdAt: String(t.created_at),
      updatedAt: String(t.updated_at),
    })),
  };
}

// Public case reference: TYPE-YEAR-TERRITORY-SUFFIX, e.g. IND-2026-GP-7K3QXM. The 6-character
// suffix uses 31 symbols without look-alikes (no 0/O, 1/I/L), i.e. ~8.9e8 values per type,
// territory and year; a residual collision is retried in a fresh transaction.
const CASE_REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CASE_REFERENCE_SUFFIX_LENGTH = 6;
export const MAX_CASE_REFERENCE_ATTEMPTS = 5;

let caseReferenceSuffixOverride: (() => string) | null = null;

/** Test seam (same pattern as setDbAdapterForTesting): forces the generated suffixes. */
export function setCaseReferenceSuffixGeneratorForTesting(generator: (() => string) | null): void {
  caseReferenceSuffixOverride = generator;
}

function randomCaseReferenceSuffix(): string {
  let suffix = '';
  for (let i = 0; i < CASE_REFERENCE_SUFFIX_LENGTH; i += 1) {
    suffix += CASE_REFERENCE_ALPHABET[crypto.randomInt(CASE_REFERENCE_ALPHABET.length)];
  }
  return suffix;
}

export function buildCaseReference(caseType: string, territory: string, createdAt: Date): string {
  const prefix = caseType.slice(0, 3).toUpperCase();
  const terrCode = territory === 'Guadeloupe' ? 'GP' : territory === 'Martinique' ? 'MQ' : 'FR';
  const suffix = caseReferenceSuffixOverride ? caseReferenceSuffixOverride() : randomCaseReferenceSuffix();
  return `${prefix}-${createdAt.getUTCFullYear()}-${terrCode}-${suffix}`;
}

function isCaseReferenceConflict(err: unknown): boolean {
  const e = err as { code?: unknown; constraint?: unknown; message?: unknown };
  if (e?.code === '23505') return e.constraint === 'cases_reference_key';
  return typeof e?.message === 'string' && e.message.includes('UNIQUE constraint failed: cases.reference');
}

export async function createCaseFromDiagnostic(
  ownerUserId: string,
  ownerName: string,
  input: DiagnosticInput,
  audit?: (tx: DbClient, caseId: string) => Promise<void>
): Promise<CaseDetail> {
  const db = getDb();
  const caseId = `case-${crypto.randomUUID().slice(0, 8)}`;
  const createdAt = new Date();
  const now = createdAt.toISOString();
  const requirements = generateRequirementsForCase(input);

  // A reference collision aborts the whole transaction (nothing is persisted) and is retried with a
  // new reference; any other error, or exhausted attempts, propagates.
  for (let attempt = 1; ; attempt += 1) {
    const reference = buildCaseReference(input.caseType, input.territory, createdAt);
    try {
      await insertCaseFromDiagnostic(db, { caseId, reference, now, ownerUserId, ownerName, input, requirements, audit });
      break;
    } catch (err) {
      if (!isCaseReferenceConflict(err)) throw err;
      if (attempt >= MAX_CASE_REFERENCE_ATTEMPTS) {
        throw new Error(`Impossible d’attribuer une référence de dossier unique après ${MAX_CASE_REFERENCE_ATTEMPTS} tentatives.`);
      }
    }
  }

  await recomputeCaseMetrics(caseId);
  const created = await getCaseDetail(caseId);
  if (!created) {
    throw new Error('Impossible de relire le dossier créé.');
  }
  return created;
}

async function insertCaseFromDiagnostic(
  db: ReturnType<typeof getDb>,
  params: {
    caseId: string;
    reference: string;
    now: string;
    ownerUserId: string;
    ownerName: string;
    input: DiagnosticInput;
    requirements: ReturnType<typeof generateRequirementsForCase>;
    audit?: (tx: DbClient, caseId: string) => Promise<void>;
  }
): Promise<void> {
  const { caseId, reference, now, ownerUserId, ownerName, input, requirements, audit } = params;
  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO cases (
        id, reference, owner_user_id, title, case_type, territory, commune,
        has_real_estate, has_deceased_owner, heir_count, estimated_value_eur, summary,
        workflow_stage, completeness_score, missing_count, exception_count, human_validated_count,
        is_blocked, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COLLECTE', 0, ?, 0, 0, 0, ?, ?)`,
      [
        caseId,
        reference,
        ownerUserId,
        input.title.trim(),
        input.caseType,
        input.territory,
        input.commune.trim() || input.territory,
        input.hasRealEstate ? 1 : 0,
        input.hasDeceasedOwner ? 1 : 0,
        Math.max(1, Number(input.heirCount || 1)),
        input.estimatedValueEur ?? null,
        input.summary.trim() || 'Dossier créé depuis le diagnostic patrimonial.',
        requirements.filter((r) => r.required).length,
        now,
        now,
      ]
    );

    for (const r of requirements) {
      await tx.execute(
        `INSERT INTO document_requirements (id, case_id, code, title, category, why, how_to_obtain, required, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'MISSING')`,
        [
          `req-${crypto.randomUUID().slice(0, 8)}`,
          caseId,
          r.code,
          r.title,
          r.category,
          r.why,
          r.howToObtain,
          r.required ? 1 : 0,
        ]
      );
    }

    await tx.execute(
      'INSERT INTO case_people (id, case_id, full_name, role_in_case, share_percent, identity_verified) VALUES (?, ?, ?, ?, ?, 0)',
      [`per-${crypto.randomUUID().slice(0, 8)}`, caseId, ownerName, 'Demandeur / Propriétaire du dossier', null]
    );

    if (input.hasRealEstate) {
      await tx.execute(
        'INSERT INTO case_properties (id, case_id, label, territory, commune, cadastral_ref, estimated_value_eur) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          `prop-${crypto.randomUUID().slice(0, 8)}`,
          caseId,
          'Bien immobilier déclaré au diagnostic',
          input.territory,
          input.commune.trim() || input.territory,
          'À identifier sur extrait cadastral',
          input.estimatedValueEur ?? null,
        ]
      );
    }

    const convId = `conv-${crypto.randomUUID().slice(0, 8)}`;
    await tx.execute('INSERT INTO chatbot_conversations (id, user_id, case_id, created_at) VALUES (?, ?, ?, ?)', [
      convId,
      ownerUserId,
      caseId,
      now,
    ]);
    await tx.execute(
      'INSERT INTO chatbot_messages (id, conversation_id, case_id, sender_role, sender_name, body, is_reminder, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      [
        `msg-${crypto.randomUUID().slice(0, 8)}`,
        convId,
        caseId,
        'system',
        'Suivi automatique',
        `Votre dossier ${reference} a été initialisé avec ${requirements.length} pièces identifiées. Commencez par déposer vos documents PDF disponibles.`,
        now,
      ]
    );

    await tx.execute(
      'INSERT INTO analytics_events (id, event_type, actor_user_id, case_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        `ev-${crypto.randomUUID().slice(0, 8)}`,
        'CASE_CREATED',
        ownerUserId,
        caseId,
        JSON.stringify({ territory: input.territory, caseType: input.caseType }),
        now,
      ]
    );
    if (audit) await audit(tx, caseId);
  });
}

export async function recomputeCaseMetrics(caseId: string, client?: DbClient): Promise<void> {
  const db = client ?? getDb();
  const reqs = await db.queryAll<{ required: number; status: DocumentRequirementStatus }>(
    'SELECT required, status FROM document_requirements WHERE case_id = ?',
    [caseId]
  );

  const metrics = calculateCompletenessScore(
    reqs.map((r) => ({ required: Boolean(r.required), status: r.status }))
  );

  const hasTransmission = await db.queryOne<{ id: string }>(
    'SELECT id FROM transmissions WHERE case_id = ? LIMIT 1',
    [caseId]
  );

  let workflowStage: CaseSummary['workflowStage'] = 'COLLECTE';
  if (hasTransmission) {
    workflowStage = 'TRANSMIS';
  } else if (metrics.exceptionCount > 0) {
    workflowStage = 'ANALYSE_IA';
  } else if (metrics.score === 100 && metrics.humanValidatedCount >= metrics.requiredTotal) {
    workflowStage = 'DOSSIER_PRET';
  } else if (metrics.score >= 85) {
    workflowStage = 'VALIDATION_HUMAINE';
  } else if (metrics.missingCount > 0) {
    workflowStage = 'A_COMPLETER';
  }

  await db.execute(
    `UPDATE cases
     SET completeness_score = ?,
         missing_count = ?,
         exception_count = ?,
         human_validated_count = ?,
         workflow_stage = ?,
         is_blocked = ?,
         blocked_reason = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      metrics.score,
      metrics.missingCount,
      metrics.exceptionCount,
      metrics.humanValidatedCount,
      workflowStage,
      metrics.exceptionCount > 0 ? 1 : 0,
      metrics.exceptionCount > 0 ? `${metrics.exceptionCount} exception(s) IA en attente de contrôle humain.` : null,
      new Date().toISOString(),
      caseId,
    ]
  );
}

export function mapMediaArticleRow(r: Record<string, unknown>): MediaArticle {
  return {
    id: String(r.id),
    slug: String(r.slug),
    title: String(r.title),
    category: r.category as MediaArticle['category'],
    excerpt: String(r.excerpt),
    body: String(r.body),
    territoryFocus: String(r.territory_focus),
    readTimeMinutes: Number(r.read_time_minutes),
    imageUrl: String(r.image_url),
    seoKeywords: JSON.parse(String(r.seo_keywords || '[]')),
    // published_at is NOT NULL at the DB level (pre-existing column) and holds an inert creation
    // placeholder until the content has genuinely reached PUBLIÉ — ARCHIVÉ is only ever reachable
    // FROM PUBLIÉ in the state machine, so both statuses mean "has been published at least once".
    // Never expose the placeholder as if it were a real publish date.
    publishedAt:
      r.published_at && (r.status === 'PUBLIÉ' || r.status === 'ARCHIVÉ') ? String(r.published_at) : null,
    status: (r.status ? String(r.status) : 'PUBLIÉ') as MediaArticle['status'],
    authorUserId: r.author_user_id ? String(r.author_user_id) : null,
    sourceNote: r.source_note ? String(r.source_note) : null,
    credit: r.credit ? String(r.credit) : null,
    licenseNote: r.license_note ? String(r.license_note) : null,
    createdAt: r.created_at ? String(r.created_at) : String(r.published_at),
    updatedAt: r.updated_at ? String(r.updated_at) : String(r.published_at),
    unpublishedAt: r.unpublished_at ? String(r.unpublished_at) : null,
    validatedBy: r.validated_by ? String(r.validated_by) : null,
    validatedAt: r.validated_at ? String(r.validated_at) : null,
  };
}

export function mapMediaVideoRow(r: Record<string, unknown>): MediaVideo {
  return {
    id: String(r.id),
    title: String(r.title),
    series: String(r.series),
    durationLabel: String(r.duration_label),
    thumbnailUrl: String(r.thumbnail_url),
    chapters: JSON.parse(String(r.chapters_json || '[]')),
    transcript: String(r.transcript),
    summary: String(r.summary),
    publishedAt:
      r.published_at && (r.status === 'PUBLIÉ' || r.status === 'ARCHIVÉ') ? String(r.published_at) : null,
    status: (r.status ? String(r.status) : 'PUBLIÉ') as MediaVideo['status'],
    sourceType: (r.source_type ? String(r.source_type) : 'EXTERNAL_URL') as MediaVideo['sourceType'],
    videoUrl: r.video_url ? String(r.video_url) : null,
    storageBackend: r.storage_backend ? String(r.storage_backend) : null,
    storageKey: r.storage_key ? String(r.storage_key) : null,
    relatedArticleId: r.related_article_id ? String(r.related_article_id) : null,
    authorUserId: r.author_user_id ? String(r.author_user_id) : null,
    sourceNote: r.source_note ? String(r.source_note) : null,
    credit: r.credit ? String(r.credit) : null,
    licenseNote: r.license_note ? String(r.license_note) : null,
    createdAt: r.created_at ? String(r.created_at) : String(r.published_at),
    updatedAt: r.updated_at ? String(r.updated_at) : String(r.published_at),
    unpublishedAt: r.unpublished_at ? String(r.unpublished_at) : null,
    validatedBy: r.validated_by ? String(r.validated_by) : null,
    validatedAt: r.validated_at ? String(r.validated_at) : null,
  };
}

/** Public listing: PUBLIÉ only — a draft/under-review/archived item must never appear here,
 * regardless of whether its id or slug is guessed. */
export async function listMediaArticles(): Promise<MediaArticle[]> {
  const rows = await getDb().queryAll<Record<string, unknown>>(
    "SELECT * FROM media_articles WHERE status = 'PUBLIÉ' ORDER BY published_at DESC"
  );
  return rows.map(mapMediaArticleRow);
}

export async function listMediaVideos(): Promise<MediaVideo[]> {
  const rows = await getDb().queryAll<Record<string, unknown>>(
    "SELECT * FROM media_videos WHERE status = 'PUBLIÉ' ORDER BY published_at DESC"
  );
  return rows.map(mapMediaVideoRow);
}

const PROCEDURAL_FAQ: ChatSource[] = [
  {
    sourceType: 'FAQ',
    title: 'Gratuité du parcours utilisateur',
    excerpt:
      "La création de compte, le diagnostic, le dépôt de documents PDF, le contrôle de complétude et l'accompagnement préparatoire sont gratuits pour l'utilisateur final.",
  },
  {
    sourceType: 'PROCEDURE',
    title: 'Séparation Maître Jean-Marie / M432Hz / Notaire',
    excerpt:
      "Maître Jean-Marie est le facilitateur patrimonial qui accompagne les familles et contrôle les dossiers. M432Hz est l'opérateur technologique et éditeur du média patrimonial. La transmission finale s'effectue vers le notaire ou professionnel compétent choisi.",
  },
  {
    sourceType: 'PROCEDURE',
    title: 'Signification du score de complétude',
    excerpt:
      'Le score de complétude mesure uniquement la présence et le contrôle préparatoire des pièces requises selon le workflow. Il ne constitue ni une certification juridique ni une validation notariale.',
  },
];

export async function retrieveRagSources(params: {
  query: string;
  actor?: { id: string; role: string } | null;
  caseId?: string | null;
}): Promise<{ sources: ChatSource[]; authorizedCaseSummary: string | null }> {
  const tokens = params.query
    .toLowerCase()
    .split(/[^a-zàâäéèêëïîôöùûüç0-9]+/i)
    .filter((t) => t.length >= 3);

  const [articles, videos] = await Promise.all([listMediaArticles(), listMediaVideos()]);

  const scored: { score: number; source: ChatSource }[] = [];

  for (const faq of PROCEDURAL_FAQ) {
    const hay = `${faq.title} ${faq.excerpt}`.toLowerCase();
    const hits = tokens.filter((t) => hay.includes(t)).length;
    scored.push({ score: hits + 0.5, source: faq });
  }

  for (const art of articles) {
    const hay = `${art.title} ${art.excerpt} ${art.body} ${art.territoryFocus}`.toLowerCase();
    const hits = tokens.filter((t) => hay.includes(t)).length;
    scored.push({
      score: hits,
      source: {
        sourceType: 'ARTICLE',
        title: art.title,
        excerpt: `${art.excerpt} ${art.body.slice(0, 320)}`,
      },
    });
  }

  for (const vid of videos) {
    const hay = `${vid.title} ${vid.summary} ${vid.transcript}`.toLowerCase();
    const hits = tokens.filter((t) => hay.includes(t)).length;
    scored.push({
      score: hits,
      source: {
        sourceType: 'VIDEO_TRANSCRIPT',
        title: `Vidéo : ${vid.title}`,
        excerpt: `${vid.summary} ${vid.transcript.slice(0, 340)}`,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const topSources = scored.slice(0, 4).map((s) => s.source);

  let authorizedCaseSummary: string | null = null;
  if (params.actor && params.caseId) {
    const c = await getCaseDetail(params.caseId);
    if (c) {
      const authz = await authorizeCaseAccess({
        actor: { id: params.actor.id, role: params.actor.role as UserRole },
        caseId: c.id,
        ownerUserId: c.ownerUserId,
        action: 'read',
      });
      if (authz.allowed) {
        const missing = c.requirements.filter((r) => r.status === 'MISSING' || r.status === 'REJECTED');
        const exceptions = c.requirements.filter((r) => r.status === 'EXCEPTION_REVIEW');
        authorizedCaseSummary = `Dossier ${c.reference} (${c.title}) — Territoire : ${c.territory} (${c.commune}). Score de complétude : ${c.completenessScore} %. Étape : ${c.workflowStage}. Pièces manquantes (${missing.length}) : ${
          missing.map((m) => m.title).join(', ') || 'aucune'
        }. Exceptions IA à vérifier : ${exceptions.length}.`;

        topSources.unshift({
          sourceType: 'DOSSIER',
          title: `Dossier autorisé ${c.reference}`,
          excerpt: authorizedCaseSummary,
        });
      }
    }
  } else if (params.actor && !params.caseId) {
    const owned = await listCasesForActor(params.actor);
    if (owned.length > 0 && params.actor.role === 'user') {
      const c = await getCaseDetail(owned[0].id);
      if (c) {
        const missing = c.requirements.filter((r) => r.status === 'MISSING' || r.status === 'REJECTED');
        authorizedCaseSummary = `Dossier ${c.reference} (${c.title}) — Complétude : ${c.completenessScore} %. Pièces manquantes (${missing.length}) : ${
          missing.map((m) => m.title).join(', ') || 'aucune'
        }.`;
      }
    }
  }

  return { sources: topSources, authorizedCaseSummary };
}

/**
 * @deprecated Kept as a thin alias for existing callers (e.g. tests/pg-migrations.test.ts).
 * The real implementation — now with a confidentiality threshold applied to every grouped
 * breakdown (LOT 7) — lives in server/observatory.ts as getPublicObservatoireStats().
 */
export async function getObservatoireStats() {
  return getPublicObservatoireStats();
}

// ---------------------------------------------------------------------------
// LOT 3 — Transmission status transition history (append-only audit trail,
// never deduplicated: every attempt, applied or rejected, is recorded).
// ---------------------------------------------------------------------------

/**
 * Records one transmission status transition attempt (applied or rejected). Like
 * `createNotification()`, this NEVER throws: it is a read/audit convenience derived from a
 * business decision already made and persisted elsewhere (`transmissions.status` /
 * `sale_proof_history`), so a failure here must never roll back or hide that decision. Callers
 * do not need their own try/catch.
 */
export async function recordTransmissionStatusHistory(
  params: {
    transmissionId: string;
    fromStatus: TransmissionStatus | null;
    toStatus: TransmissionStatus;
    outcome: 'APPLIED' | 'REJECTED';
    actorUserId: string;
    actorName: string;
    actorRole: string;
    reason?: string | null;
    isReceiptAcknowledgement?: boolean;
    receiptNote?: string | null;
    notificationEventType?: string | null;
  },
  client?: DbClient
): Promise<void> {
  const db = client ?? getDb();
  try {
    await db.execute(
      `INSERT INTO transmission_status_history (
         id, transmission_id, from_status, to_status, outcome, actor_user_id, actor_name, actor_role,
         reason, is_receipt_acknowledgement, receipt_note, notification_event_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `tsh-${crypto.randomUUID().slice(0, 8)}`,
        params.transmissionId,
        params.fromStatus ?? null,
        params.toStatus,
        params.outcome,
        params.actorUserId,
        params.actorName,
        params.actorRole,
        params.reason ?? null,
        params.isReceiptAcknowledgement ? 1 : 0,
        params.receiptNote ?? null,
        params.notificationEventType ?? null,
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.error(`Failed to record transmission status history (transmission=${params.transmissionId}):`, err);
  }
}

/**
 * Full transmission history for a case: pre-transmission blocked attempts
 * (`transmission_attempts`) plus, for every transmission the case has had, its merged chronological
 * timeline of generic status transitions (`transmission_status_history`) and sale-proof stages
 * (`sale_proof_history`). Read-only; callers MUST authorize the caller against this caseId
 * (e.g. via `authorizeCaseAccess`) before calling this function — it performs no authorization
 * itself, exactly like `getCaseDetail()`.
 */
export async function getTransmissionHistoryForCase(
  caseId: string,
  client?: DbClient
): Promise<CaseTransmissionHistory> {
  const db = client ?? getDb();

  const attemptRows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM transmission_attempts WHERE case_id = ? ORDER BY created_at ASC',
    [caseId]
  );

  const transRows = await db.queryAll<Record<string, unknown>>(
    'SELECT id, recipient_name, recipient_type, status, created_at, updated_at FROM transmissions WHERE case_id = ? ORDER BY created_at ASC',
    [caseId]
  );

  const transmissions: TransmissionHistoryEntry[] = [];
  for (const t of transRows) {
    const transmissionId = String(t.id);

    const statusRows = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM transmission_status_history WHERE transmission_id = ? ORDER BY created_at ASC',
      [transmissionId]
    );
    const saleRows = await db.queryAll<Record<string, unknown>>(
      `SELECT sph.*, u.role as actor_role
       FROM sale_proof_history sph
       LEFT JOIN users u ON u.id = sph.actor_user_id
       WHERE sph.transmission_id = ?
       ORDER BY sph.created_at ASC`,
      [transmissionId]
    );

    // Resolve proof document file names in one batch, scoped to THIS case only — never
    // trusts a cross-case id even if one somehow existed in the row.
    const proofDocIds = Array.from(
      new Set(saleRows.map((r) => (r.proof_document_id ? String(r.proof_document_id) : null)).filter((v): v is string => Boolean(v)))
    );
    const docMap = new Map<string, string>();
    if (proofDocIds.length > 0) {
      const docRows = await db.queryAll<{ id: string; file_name: string }>(
        `SELECT id, file_name FROM documents WHERE case_id = ? AND id IN (${proofDocIds.map(() => '?').join(', ')})`,
        [caseId, ...proofDocIds]
      );
      for (const d of docRows) docMap.set(String(d.id), String(d.file_name));
    }

    const timeline: TransmissionStatusHistoryEntry[] = [];
    for (const r of statusRows) {
      timeline.push({
        id: String(r.id),
        transmissionId,
        kind: 'STATUS_TRANSITION',
        fromStatus: r.from_status ? (String(r.from_status) as TransmissionStatus) : null,
        toStatus: r.to_status ? (String(r.to_status) as TransmissionStatus) : null,
        stage: null,
        outcome: r.outcome as 'APPLIED' | 'REJECTED',
        actorName: String(r.actor_name),
        actorRole: String(r.actor_role),
        reason: r.reason ? String(r.reason) : null,
        proofType: null,
        proofReference: null,
        proofDocument: null,
        isReceiptAcknowledgement: Boolean(r.is_receipt_acknowledgement),
        receiptNote: r.receipt_note ? String(r.receipt_note) : null,
        notificationEventType: r.notification_event_type ? String(r.notification_event_type) : null,
        createdAt: String(r.created_at),
      });
    }
    for (const r of saleRows) {
      const proofDocId = r.proof_document_id ? String(r.proof_document_id) : null;
      timeline.push({
        id: String(r.id),
        transmissionId,
        kind: 'SALE_PROOF',
        fromStatus: null,
        toStatus: null,
        stage: r.stage as 'DECLARED' | 'JUSTIFIED' | 'VALIDATED' | 'REJECTED',
        outcome: r.stage === 'REJECTED' ? 'REJECTED' : 'APPLIED',
        actorName: String(r.actor_name),
        actorRole: r.actor_role ? String(r.actor_role) : '',
        reason: r.notes ? String(r.notes) : null,
        proofType: r.proof_type ? (String(r.proof_type) as SaleProofType) : null,
        proofReference: r.proof_reference ? String(r.proof_reference) : null,
        proofDocument: proofDocId && docMap.has(proofDocId) ? { id: proofDocId, fileName: docMap.get(proofDocId)! } : null,
        isReceiptAcknowledgement: false,
        receiptNote: null,
        notificationEventType: null,
        createdAt: String(r.created_at),
      });
    }
    timeline.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));

    transmissions.push({
      transmission: {
        id: transmissionId,
        recipientName: String(t.recipient_name),
        recipientType: t.recipient_type as TransmissionRecord['recipientType'],
        status: t.status as TransmissionStatus,
        createdAt: String(t.created_at),
        updatedAt: String(t.updated_at),
      },
      timeline,
    });
  }

  return {
    caseId,
    attempts: attemptRows.map((a) => ({
      id: String(a.id),
      caseId: String(a.case_id),
      actorUserId: String(a.actor_user_id),
      allowed: Boolean(a.allowed),
      rejectionReasons: a.rejection_reasons_json ? (JSON.parse(String(a.rejection_reasons_json)) as string[]) : [],
      completenessScore: Number(a.completeness_score),
      createdAt: String(a.created_at),
    })),
    transmissions,
  };
}
