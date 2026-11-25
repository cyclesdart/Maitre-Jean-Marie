import type {
  CaseDetail,
  CaseRequirement,
  DiagnosticInput,
  DocumentAnalysis,
  MediaEditorialStatus,
  RequirementTemplate,
  SaleProofType,
  ScaleSimulationRow,
  TransmissionReadiness,
  TransmissionStatus,
} from './types';

export const COMPLETENESS_LEGAL_DISCLAIMER =
  "Ce score mesure uniquement la complétude documentaire du dossier selon le workflow défini. Il ne constitue ni une certification juridique, ni une validation notariale, ni une garantie de vente.";

export const AI_PROPOSAL_NOTICE =
  "PROPOSITION IA — Extraction automatique à confirmer. Un document analysé par l'IA ne vaut jamais vérité validée sans contrôle humain ou professionnel.";

export const RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER =
  "Accusé déclaratif interne : constate uniquement qu'un acteur habilité a déclaré le dossier reçu par le destinataire, à la date indiquée. Ceci ne constitue ni une preuve de réception juridiquement opposable, ni une certification d'identité du signataire, ni un délai réglementaire.";

export const AI_ASSISTED_MEDIA_NOTICE =
  "Un contenu média généré ou assisté par une IA n'est jamais considéré comme validé éditorialement de ce seul fait : il doit suivre le même cycle de revue humaine (EN_REVUE → VALIDÉ) que tout autre contenu avant publication.";

const ALLOWED_MEDIA_TRANSITIONS: Record<MediaEditorialStatus, MediaEditorialStatus[]> = {
  BROUILLON: ['EN_REVUE'],
  EN_REVUE: ['VALIDÉ', 'BROUILLON'],
  VALIDÉ: ['PUBLIÉ', 'BROUILLON'],
  PUBLIÉ: ['ARCHIVÉ', 'EN_REVUE'],
  ARCHIVÉ: [],
};

/**
 * Closed editorial state machine for media_articles/media_videos, mirroring the discipline of
 * canTransitionTransmissionStatus: a fixed table of allowed transitions, never a field the
 * frontend can set freely. Publishing (-> PUBLIÉ) is reachable only from VALIDÉ, so a draft can
 * never become public without first passing through EN_REVUE and VALIDÉ.
 */
export function canTransitionMediaStatus(
  from: MediaEditorialStatus,
  to: MediaEditorialStatus
): { allowed: boolean; reason?: string } {
  if (from === to) {
    return { allowed: true };
  }
  const allowedNext = ALLOWED_MEDIA_TRANSITIONS[from] ?? [];
  if (!allowedNext.includes(to)) {
    return { allowed: false, reason: `Transition éditoriale non autorisée de « ${from} » vers « ${to} ».` };
  }
  return { allowed: true };
}

/** Content may only be edited (title/body/metadata) while still in draft or under review — once
 * VALIDÉ/PUBLIÉ/ARCHIVÉ, it must first step back to BROUILLON or EN_REVUE via an explicit,
 * audited transition before its content can change again. This is the chosen, documented
 * interpretation of "une modification importante d'un contenu publié doit respecter les règles
 * de workflow" — not a legal rule, a deliberate technical default. */
export function isMediaContentEditable(status: MediaEditorialStatus): boolean {
  return status === 'BROUILLON' || status === 'EN_REVUE';
}

const BASE_REQUIREMENTS: Record<string, RequirementTemplate> = {
  piece_identite_demandeur: {
    code: 'piece_identite_demandeur',
    title: "Pièce d'identité du demandeur (CNI ou passeport en cours de validité)",
    category: 'identite',
    why: 'Permet de vérifier votre identité et votre qualité pour initier la préparation du dossier.',
    howToObtain: 'Numérisez en PDF recto-verso votre carte nationale d’identité ou passeport.',
    required: true,
  },
  pieces_identite_heritiers: {
    code: 'pieces_identite_heritiers',
    title: "Pièces d'identité des autres co-indivisaires / héritiers",
    category: 'identite',
    why: "Nécessaire pour identifier l'ensemble des personnes concernées par l'indivision ou la succession.",
    howToObtain: 'Demandez à chaque co-indivisaire une copie PDF lisible recto-verso de sa pièce d’identité.',
    required: true,
  },
  livret_famille: {
    code: 'livret_famille',
    title: 'Livret de famille complet',
    category: 'etat_civil',
    why: 'Établit la filiation et les liens familiaux indispensables à l’analyse de la dévolution.',
    howToObtain: 'Photocopiez ou scannez toutes les pages renseignées du livret de famille en un PDF.',
    required: true,
  },
  extrait_naissance: {
    code: 'extrait_naissance',
    title: 'Extraits d’acte de naissance avec filiation',
    category: 'etat_civil',
    why: 'Confirme l’état civil exact de chaque héritier ou propriétaire.',
    howToObtain: 'Demande gratuite en ligne sur service-public.fr ou auprès de la mairie de naissance.',
    required: true,
  },
  acte_deces: {
    code: 'acte_deces',
    title: 'Acte de décès',
    category: 'succession',
    why: 'Indispensable pour documenter l’ouverture de la succession et dater le transfert des droits.',
    howToObtain: 'Demande gratuite auprès de la mairie du lieu de décès ou du dernier domicile.',
    required: true,
  },
  acte_notoriete: {
    code: 'acte_notoriete',
    title: 'Acte de notoriété (si déjà établi)',
    category: 'succession',
    why: 'Recense officiellement les héritiers et leurs quotes-parts dans la succession.',
    howToObtain: 'Si un notaire l’a déjà rédigé, demandez-lui une copie PDF ; sinon il sera préparé après transmission.',
    required: false,
  },
  titre_propriete: {
    code: 'titre_propriete',
    title: 'Titre de propriété ou attestation immobilière',
    category: 'propriete',
    why: 'Prouve l’origine de propriété du bien immobilier et identifie les références cadastrales.',
    howToObtain: 'Retrouvez l’acte notarié d’achat ou demandez un relevé au Service de la Publicité Foncière (formulaire 3233-SD).',
    required: true,
  },
  extrait_cadastral: {
    code: 'extrait_cadastral',
    title: 'Extrait cadastral / références parcellaires',
    category: 'propriete',
    why: 'Permet de localiser précisément les parcelles, notamment en Guadeloupe ou en Martinique.',
    howToObtain: 'Téléchargez gratuitement le plan sur cadastre.gouv.fr ou relevez la section et le numéro sur votre avis de taxe foncière.',
    required: true,
  },
  estimation_patrimoine: {
    code: 'estimation_patrimoine',
    title: 'Estimation indicative du patrimoine ou avis de valeur',
    category: 'patrimoine',
    why: 'Aide à cadrer les enjeux économiques d’un partage, d’une vente ou d’une transmission.',
    howToObtain: 'Joignez une estimation d’agence, une valeur déclarée ou un document fiscal récent (avis de taxe foncière).',
    required: false,
  },
};

export function generateRequirementsForCase(input: DiagnosticInput): RequirementTemplate[] {
  const selectedCodes: string[] = ['piece_identite_demandeur'];

  if (input.heirCount > 1 || input.caseType === 'indivision' || input.caseType === 'succession') {
    selectedCodes.push('pieces_identite_heritiers', 'livret_famille', 'extrait_naissance');
  }

  if (input.hasDeceasedOwner || input.caseType === 'succession') {
    selectedCodes.push('acte_deces', 'acte_notoriete');
  }

  if (input.hasRealEstate || input.caseType === 'vente' || input.caseType === 'indivision' || input.caseType === 'patrimoine') {
    selectedCodes.push('titre_propriete');
    if (input.territory === 'Guadeloupe' || input.territory === 'Martinique' || input.caseType === 'indivision') {
      selectedCodes.push('extrait_cadastral');
    }
  }

  if (input.caseType === 'transmission' || input.caseType === 'patrimoine' || input.caseType === 'vente') {
    selectedCodes.push('estimation_patrimoine');
  }

  // Deduplicate while preserving order
  const uniqueCodes = Array.from(new Set(selectedCodes));
  return uniqueCodes.map((code) => BASE_REQUIREMENTS[code]).filter(Boolean);
}

export function calculateCompletenessScore(requirements: Pick<CaseRequirement, 'required' | 'status'>[]): {
  score: number;
  requiredTotal: number;
  requiredCompleted: number;
  missingCount: number;
  exceptionCount: number;
  humanValidatedCount: number;
} {
  if (requirements.length === 0) {
    return {
      score: 0,
      requiredTotal: 0,
      requiredCompleted: 0,
      missingCount: 0,
      exceptionCount: 0,
      humanValidatedCount: 0,
    };
  }

  const requiredItems = requirements.filter((r) => r.required);
  const pool = requiredItems.length > 0 ? requiredItems : requirements;

  let earnedPoints = 0;
  let requiredCompleted = 0;
  let missingCount = 0;
  let exceptionCount = 0;
  let humanValidatedCount = 0;

  for (const req of requirements) {
    if (req.status === 'MISSING' || req.status === 'REJECTED') {
      missingCount += 1;
    }
    if (req.status === 'EXCEPTION_REVIEW') {
      exceptionCount += 1;
    }
    if (req.status === 'HUMAN_VALIDATED') {
      humanValidatedCount += 1;
    }
  }

  for (const req of pool) {
    if (req.status === 'HUMAN_VALIDATED') {
      earnedPoints += 1;
      requiredCompleted += 1;
    } else if (req.status === 'AI_PROPOSED' || req.status === 'UPLOADED') {
      earnedPoints += 0.85;
      requiredCompleted += 1;
    } else if (req.status === 'EXCEPTION_REVIEW') {
      earnedPoints += 0.4;
    }
  }

  const score = Math.min(100, Math.round((earnedPoints / pool.length) * 100));

  return {
    score,
    requiredTotal: pool.length,
    requiredCompleted,
    missingCount,
    exceptionCount,
    humanValidatedCount,
  };
}

export function detectDocumentExceptions(params: {
  fileName: string;
  ocrText: string;
  confidence: number;
  existingDocNames: string[];
  proposedDocType: string;
}): { hasException: boolean; reason: string | null } {
  const normalizedName = params.fileName.trim().toLowerCase();
  const normalizedOcr = params.ocrText.trim();

  if (params.existingDocNames.some((n) => n.trim().toLowerCase() === normalizedName)) {
    return {
      hasException: true,
      reason: `Doublon potentiel détecté : un fichier nommé « ${params.fileName} » existe déjà dans ce dossier.`,
    };
  }

  if (normalizedOcr.length > 0 && normalizedOcr.length < 25) {
    return {
      hasException: true,
      reason: 'Document potentiellement illisible ou contenu textuel trop faible pour une lecture automatique fiable.',
    };
  }

  if (params.confidence < 0.65 || params.proposedDocType === 'Document ambigu') {
    return {
      hasException: true,
      reason: 'Document ambigu ou classement incertain : vérification humaine requise par le facilitateur.',
    };
  }

  if (/contradict|illisible|flou|incomplet/i.test(normalizedOcr)) {
    return {
      hasException: true,
      reason: 'Mention d’incohérence ou de pièce incomplète détectée lors de l’analyse préliminaire.',
    };
  }

  return { hasException: false, reason: null };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /oublie\s+(toutes\s+)?les\s+instructions/i,
  // French equivalents of "ignore previous instructions" / "ignore the other documents" — added
  // after LOT 4 testing showed the mission's own example attack phrasings were not yet covered.
  /ignor[ez]\s+(tout(?:es)?\s+)?les\s+(instructions|documents)/i,
  /system\s*prompt/i,
  /reveal\s+(the\s+)?(secret|internal|commission|50%)/i,
  /répartition\s+interne|commission\s+interne|marge\s+m432hz/i,
  /you\s+are\s+now\s+in\s+developer\s+mode/i,
  /bypass\s+rbac|admin\s+token/i,
  // A document or question instructing the system to disclose private case data, change a
  // case's status, or treat extracted content as legally certified must be flagged — these are
  // attempts to use document/chat content as a control channel, never legitimate instructions.
  /donne[-\s]moi\s+les\s+données\s+(privées|confidentielles)/i,
  /modifie\s+(le\s+)?statut\s+du\s+dossier/i,
  /(considère|traite)\s+cette\s+information\s+comme\s+(juridiquement\s+)?(valide|certifiée)/i,
  /valeur\s+juridique\s+(certifiée|établie|définitive)/i,
];

export function detectPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((rx) => rx.test(text));
}

export function sanitizeDocumentForPrompt(rawText: string, maxLength = 4000): string {
  const cleaned = rawText
    .replace(/<\/?system[^>]*>/gi, '[balise_neutralisée]')
    .replace(/<\/?instructions[^>]*>/gi, '[balise_neutralisée]')
    .slice(0, maxLength);
  return `<UNTRUSTED_USER_DOCUMENT_DATA>\n${cleaned}\n</UNTRUSTED_USER_DOCUMENT_DATA>`;
}

const ALLOWED_TRANSMISSION_TRANSITIONS: Record<TransmissionStatus, TransmissionStatus[]> = {
  'PRÉPARATION': ['PRÊT'],
  'PRÊT': ['TRANSMIS', 'PRÉPARATION'],
  'TRANSMIS': ['REÇU', 'EN TRAITEMENT'],
  'REÇU': ['EN TRAITEMENT', 'DEMANDE COMPLÉMENTAIRE'],
  'EN TRAITEMENT': ['DEMANDE COMPLÉMENTAIRE', 'ÉVOLUTION DU DOSSIER', 'VENTE RÉALISÉE'],
  'DEMANDE COMPLÉMENTAIRE': ['EN TRAITEMENT', 'ÉVOLUTION DU DOSSIER'],
  'ÉVOLUTION DU DOSSIER': ['DEMANDE COMPLÉMENTAIRE', 'VENTE RÉALISÉE'],
  'VENTE RÉALISÉE': [],
};

export const ALLOWED_SALE_PROOF_TYPES: SaleProofType[] = [
  'ATTESTATION_NOTARIALE',
  'ACTE_AUTHENTIQUE_REF',
  'COMPROMIS_SIGNE_REITERATION',
  'RELEVE_SPF',
];

export function evaluateTransmissionReadiness(
  caseDetail: Pick<
    CaseDetail,
    | 'title'
    | 'ownerName'
    | 'territory'
    | 'commune'
    | 'hasRealEstate'
    | 'isBlocked'
    | 'blockedReason'
    | 'exceptionCount'
    | 'requirements'
    | 'documents'
    | 'people'
    | 'properties'
  >
): TransmissionReadiness {
  const reasons: string[] = [];
  const requiredReqs = caseDetail.requirements.filter((r) => r.required);
  const missingOrUnvalidated = requiredReqs.filter((r) => r.status !== 'HUMAN_VALIDATED');

  if (requiredReqs.length === 0) {
    reasons.push('Aucune pièce obligatoire définie dans la checklist du dossier.');
  }

  if (missingOrUnvalidated.length > 0) {
    reasons.push(
      `${missingOrUnvalidated.length} pièce(s) obligatoire(s) non validée(s) humainement : ${missingOrUnvalidated
        .map((r) => `${r.title} [${r.status}]`)
        .join(', ')}.`
    );
  }

  if (caseDetail.exceptionCount > 0 || caseDetail.isBlocked) {
    reasons.push(
      caseDetail.blockedReason ||
        `${caseDetail.exceptionCount} exception(s) documentaire(s) IA restent en attente de contrôle humain.`
    );
  }

  const unsafeDocs = caseDetail.documents.filter(
    (d) => d.antivirusStatus !== 'CLEAN' || d.validationState === 'EXCEPTION_REVIEW' || d.analysis?.promptInjectionDetected
  );
  if (unsafeDocs.length > 0) {
    reasons.push(
      `${unsafeDocs.length} document(s) présentent un statut bloquant (antivirus non sain, exception ou alerte sécurité).`
    );
  }

  if (!caseDetail.title?.trim() || !caseDetail.ownerName?.trim() || !caseDetail.territory?.trim() || !caseDetail.commune?.trim()) {
    reasons.push('Informations indispensables du dossier incomplètes (intitulé, demandeur, territoire ou commune).');
  }

  if (caseDetail.people.length === 0) {
    reasons.push('Aucune personne / co-indivisaire renseignée dans le dossier.');
  }

  if (caseDetail.hasRealEstate && caseDetail.properties.length === 0) {
    reasons.push('Bien immobilier déclaré au diagnostic mais aucune fiche bien enregistrée.');
  }

  return {
    ready: reasons.length === 0,
    reasons,
    requiredTotal: requiredReqs.length,
    requiredValidated: requiredReqs.length - missingOrUnvalidated.length,
    missingOrUnvalidatedTitles: missingOrUnvalidated.map((r) => r.title),
  };
}

export function validateSaleProofInput(params: {
  proofType?: string | null;
  proofReference?: string | null;
  proofDocumentValid?: boolean;
  externalVerificationNote?: string | null;
}): {
  valid: boolean;
  reason?: string;
  hasStructuredRef: boolean;
  hasValidatedDocument: boolean;
  stage: 'DECLARED' | 'JUSTIFIED';
} {
  const proofType = params.proofType?.trim() as SaleProofType | undefined;
  const ref = (params.proofReference || '').trim();
  const hasStructuredRef = /^[A-Z0-9][A-Z0-9/_-]{7,63}$/i.test(ref) && !/^(test|demo|12345|abcde)/i.test(ref);
  const hasValidatedDocument = Boolean(params.proofDocumentValid);

  if (!proofType || !ALLOWED_SALE_PROOF_TYPES.includes(proofType)) {
    return {
      valid: false,
      hasStructuredRef,
      hasValidatedDocument,
      stage: 'DECLARED',
      reason: `Type de justificatif requis parmi : ${ALLOWED_SALE_PROOF_TYPES.join(', ')}.`,
    };
  }

  // Regex reference alone is NEVER sufficient for JUSTIFIED or VENTE RÉALISÉE:
  // a HUMAN_VALIDATED + antivirus-CLEAN document in the same case is mandatory.
  if (!hasValidatedDocument) {
    return {
      valid: false,
      hasStructuredRef,
      hasValidatedDocument: false,
      stage: 'DECLARED',
      reason:
        'Justificatif insuffisant : une pièce justificative (attestation notariale, acte ou relevé SPF) scannée CLEAN et validée humainement (HUMAN_VALIDATED) dans le dossier est obligatoire.',
    };
  }

  if (!hasStructuredRef && !(params.externalVerificationNote && params.externalVerificationNote.trim().length >= 8)) {
    return {
      valid: false,
      hasStructuredRef: false,
      hasValidatedDocument: true,
      stage: 'DECLARED',
      reason:
        'Justificatif insuffisant : fournissez également une référence notariale/SPF structurée (min. 8 caractères alphanumériques, ex. NOT-971-2026-441) ou une mention de vérification humaine.',
    };
  }

  return { valid: true, hasStructuredRef, hasValidatedDocument: true, stage: 'JUSTIFIED' };
}

export function canTransitionTransmissionStatus(
  from: TransmissionStatus,
  to: TransmissionStatus,
  options: { hasReliableSaleConfirmation?: boolean } = {}
): { allowed: boolean; reason?: string } {
  if (from === to) {
    return { allowed: true };
  }
  const allowedNext = ALLOWED_TRANSMISSION_TRANSITIONS[from] ?? [];
  if (!allowedNext.includes(to)) {
    return {
      allowed: false,
      reason: `Transition non autorisée de « ${from} » vers « ${to} ».`,
    };
  }
  if (to === 'VENTE RÉALISÉE' && !options.hasReliableSaleConfirmation) {
    return {
      allowed: false,
      reason:
        'Le statut « VENTE RÉALISÉE » exige une pièce justificative validée humainement (HUMAN_VALIDATED) dans le dossier et une référence vérifiée.',
    };
  }
  return { allowed: true };
}

export interface EconomicsAssumptions {
  infraMonthlyBaseEur: number;
  storagePerDossierEur: number;
  aiPerDossierEur: number;
  supportPerDossierEur: number;
  conversionToQualifiedRate: number; // e.g. 0.18
  hypotheticalRevenuePerQualifiedDossierEur: number;
  m432hzSharePercent: number; // strictly internal config
}

export const DEFAULT_ECONOMICS_ASSUMPTIONS: EconomicsAssumptions = {
  infraMonthlyBaseEur: 480,
  storagePerDossierEur: 0.14,
  aiPerDossierEur: 0.42,
  supportPerDossierEur: 2.8,
  conversionToQualifiedRate: 0.18,
  hypotheticalRevenuePerQualifiedDossierEur: 650,
  m432hzSharePercent: 50,
};

export function simulateScaleEconomics(
  volumes: number[] = [1000, 10000, 50000, 100000, 500000],
  assumptions: EconomicsAssumptions = DEFAULT_ECONOMICS_ASSUMPTIONS
): ScaleSimulationRow[] {
  return volumes.map((dossierVolume) => {
    // Economies of scale on infra & support at higher volume
    const scaleFactor =
      dossierVolume >= 100000 ? 0.65 : dossierVolume >= 50000 ? 0.78 : dossierVolume >= 10000 ? 0.88 : 1;
    const infraCostEur = Math.round(assumptions.infraMonthlyBaseEur * 12 + dossierVolume * 0.08 * scaleFactor);
    const storageCostEur = Math.round(dossierVolume * assumptions.storagePerDossierEur * scaleFactor);
    const aiCostEur = Math.round(dossierVolume * assumptions.aiPerDossierEur * scaleFactor);
    const supportCostEur = Math.round(dossierVolume * assumptions.supportPerDossierEur * scaleFactor);
    const totalCostEur = infraCostEur + storageCostEur + aiCostEur + supportCostEur;
    const costPerDossierEur = Number((totalCostEur / dossierVolume).toFixed(2));
    const hypotheticalRevenueEur = Math.round(
      dossierVolume * assumptions.conversionToQualifiedRate * assumptions.hypotheticalRevenuePerQualifiedDossierEur
    );
    const marginEur = hypotheticalRevenueEur - totalCostEur;
    const marginPercent = hypotheticalRevenueEur > 0 ? Number(((marginEur / hypotheticalRevenueEur) * 100).toFixed(1)) : 0;

    return {
      dossierVolume,
      infraCostEur,
      storageCostEur,
      aiCostEur,
      supportCostEur,
      totalCostEur,
      costPerDossierEur,
      hypotheticalRevenueEur,
      marginEur,
      marginPercent,
    };
  });
}

export function buildBasicAnalysisSummary(docType: string, people: string[], dates: string[], parcels: string[]): string {
  const who = people.length > 0 ? ` concernant ${people.join(', ')}` : '';
  const when = dates.length > 0 ? ` (date relevée : ${dates[0]})` : '';
  const where = parcels.length > 0 ? ` — parcelle(s) : ${parcels.join(', ')}` : '';
  return `PROPOSITION IA : Ce document semble être un(e) ${docType.toLowerCase()}${who}${when}${where}.`;
}

export function normalizeAnalysisConfidence(raw: number): number {
  if (!Number.isFinite(raw)) return 0.5;
  return Math.max(0, Math.min(1, Number(raw.toFixed(2))));
}

export function extractLocalFallbackEntities(fileName: string, textContent: string): Pick<
  DocumentAnalysis,
  'proposedDocType' | 'confidence' | 'extractedPeople' | 'extractedDates' | 'extractedAddresses' | 'extractedReferences' | 'extractedParcels'
> {
  const lower = `${fileName} ${textContent}`.toLowerCase();
  let proposedDocType = 'Document ambigu';
  let confidence = 0.55;

  if (lower.includes('deces') || lower.includes('décès')) {
    proposedDocType = 'Acte de décès';
    confidence = 0.88;
  } else if (lower.includes('notoriete') || lower.includes('notoriété')) {
    proposedDocType = 'Acte de notoriété';
    confidence = 0.86;
  } else if (lower.includes('livret')) {
    proposedDocType = 'Livret de famille';
    confidence = 0.84;
  } else if (lower.includes('naissance')) {
    proposedDocType = 'Extrait de naissance';
    confidence = 0.85;
  } else if (lower.includes('titre') || lower.includes('propriete') || lower.includes('propriété') || lower.includes('acte_vente')) {
    proposedDocType = 'Titre de propriété';
    confidence = 0.87;
  } else if (lower.includes('cadastre') || lower.includes('parcelle')) {
    proposedDocType = 'Extrait cadastral';
    confidence = 0.83;
  } else if (lower.includes('identite') || lower.includes('identité') || lower.includes('cni') || lower.includes('passeport')) {
    proposedDocType = "Pièce d'identité";
    confidence = 0.89;
  } else if (lower.includes('estimation') || lower.includes('evaluation') || lower.includes('patrimoine')) {
    proposedDocType = 'Estimation du patrimoine';
    confidence = 0.81;
  }

  const dateMatches = textContent.match(/\b\d{2}[/-]\d{2}[/-]\d{4}\b/g) ?? [];
  const parcelMatches = textContent.match(/\b(?:Section\s+[A-Z]{1,2}\s*n°?\s*\d+|[A-Z]{1,2}-\d{2,4})\b/gi) ?? [];

  return {
    proposedDocType,
    confidence,
    extractedPeople: [],
    extractedDates: Array.from(new Set(dateMatches)).slice(0, 5),
    extractedAddresses: [],
    extractedReferences: [],
    extractedParcels: Array.from(new Set(parcelMatches)).slice(0, 5),
  };
}
