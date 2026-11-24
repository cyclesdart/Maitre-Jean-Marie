import crypto from 'node:crypto';
import type {
  CaseDetail,
  CaseDocument,
  CaseRequirement,
  CaseSummary,
  ChatSource,
  DiagnosticInput,
  DocumentRequirementStatus,
  MediaArticle,
  MediaVideo,
  SaleProofType,
  SaleValidationState,
  TransmissionRecord,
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

export async function createCaseFromDiagnostic(
  ownerUserId: string,
  ownerName: string,
  input: DiagnosticInput,
  audit?: (tx: DbClient, caseId: string) => Promise<void>
): Promise<CaseDetail> {
  const db = getDb();
  const caseId = `case-${crypto.randomUUID().slice(0, 8)}`;
  const prefix = input.caseType.slice(0, 3).toUpperCase();
  const terrCode =
    input.territory === 'Guadeloupe' ? 'GP' : input.territory === 'Martinique' ? 'MQ' : 'FR';
  const reference = `${prefix}-2026-${terrCode}-${Math.floor(100 + Math.random() * 899)}`;
  const now = new Date().toISOString();
  const requirements = generateRequirementsForCase(input);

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

  await recomputeCaseMetrics(caseId);
  const created = await getCaseDetail(caseId);
  if (!created) {
    throw new Error('Impossible de relire le dossier créé.');
  }
  return created;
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

export async function listMediaArticles(): Promise<MediaArticle[]> {
  const rows = await getDb().queryAll<Record<string, unknown>>('SELECT * FROM media_articles ORDER BY published_at DESC');
  return rows.map((r) => ({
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
    publishedAt: String(r.published_at),
  }));
}

export async function listMediaVideos(): Promise<MediaVideo[]> {
  const rows = await getDb().queryAll<Record<string, unknown>>('SELECT * FROM media_videos ORDER BY published_at DESC');
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    series: String(r.series),
    durationLabel: String(r.duration_label),
    thumbnailUrl: String(r.thumbnail_url),
    chapters: JSON.parse(String(r.chapters_json || '[]')),
    transcript: String(r.transcript),
    summary: String(r.summary),
    publishedAt: String(r.published_at),
  }));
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

export async function getObservatoireStats() {
  const db = getDb();
  const cases = await db.queryAll<{
    territory: string;
    case_type: string;
    completeness_score: number;
    workflow_stage: string;
  }>('SELECT territory, case_type, completeness_score, workflow_stage FROM cases');

  const missingRows = await db.queryAll<{ title: string; cnt: number }>(
    `SELECT title, COUNT(*) as cnt
     FROM document_requirements
     WHERE status IN ('MISSING', 'REJECTED')
     GROUP BY code, title
     ORDER BY cnt DESC
     LIMIT 6`
  );

  const byTerritoryMap = new Map<string, number>();
  const byTypeMap = new Map<string, number>();
  let totalScore = 0;

  for (const c of cases) {
    byTerritoryMap.set(c.territory, (byTerritoryMap.get(c.territory) ?? 0) + 1);
    byTypeMap.set(c.case_type, (byTypeMap.get(c.case_type) ?? 0) + 1);
    totalScore += Number(c.completeness_score);
  }

  const docRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM documents WHERE deleted_at IS NULL');
  const docCount = Number(docRow?.cnt ?? 0);

  return {
    anonymizationNotice:
      'Données strictement agrégées et anonymisées à des fins d’intelligence territoriale et de suivi qualité. Aucune donnée personnelle brute n’est exposée ni vendue.',
    totalCases: cases.length,
    averageCompletenessScore: cases.length > 0 ? Math.round(totalScore / cases.length) : 0,
    totalDocumentsAnalyzed: docCount,
    averageDocsPerCase: cases.length > 0 ? Number((docCount / cases.length).toFixed(1)) : 0,
    byTerritory: Array.from(byTerritoryMap.entries()).map(([territory, count]) => ({ territory, count })),
    byCaseType: Array.from(byTypeMap.entries()).map(([caseType, count]) => ({ caseType, count })),
    topMissingDocuments: missingRows.map((r) => ({ title: r.title, cnt: Number(r.cnt) })),
  };
}
