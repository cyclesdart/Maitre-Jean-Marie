export type UserRole = 'user' | 'facilitator' | 'admin' | 'professional';

export type CaseTypeCode = 'indivision' | 'succession' | 'vente' | 'transmission' | 'patrimoine';

export type TerritoryCode = 'Guadeloupe' | 'Martinique' | 'France métropolitaine' | 'Autre';

export type TransmissionStatus =
  | 'PRÉPARATION'
  | 'PRÊT'
  | 'TRANSMIS'
  | 'REÇU'
  | 'EN TRAITEMENT'
  | 'DEMANDE COMPLÉMENTAIRE'
  | 'ÉVOLUTION DU DOSSIER'
  | 'VENTE RÉALISÉE';

export type DocumentRequirementStatus =
  | 'MISSING'
  | 'UPLOADED'
  | 'AI_PROPOSED'
  | 'EXCEPTION_REVIEW'
  | 'HUMAN_VALIDATED'
  | 'REJECTED';

export type ValidationActor = 'MAITRE_JEAN_MARIE' | 'M432HZ_SUPPORT';

export type SaleProofType =
  | 'ATTESTATION_NOTARIALE'
  | 'ACTE_AUTHENTIQUE_REF'
  | 'COMPROMIS_SIGNE_REITERATION'
  | 'RELEVE_SPF';

export type SaleValidationState = 'NONE' | 'DECLARED' | 'JUSTIFIED' | 'VALIDATED';

export type RgpdRequestType = 'ACCESS' | 'EXPORT' | 'RECTIFICATION' | 'ERASURE';

export type FeatureTruthStatus =
  | 'FUNCTIONNEL'
  | 'PRÉPARÉ POUR EXTENSION'
  | 'À DÉVELOPPER'
  | 'À VALIDER';

export interface UserSession {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  territory?: TerritoryCode;
  token: string;
}

export interface DiagnosticInput {
  title: string;
  caseType: CaseTypeCode;
  territory: TerritoryCode;
  commune: string;
  hasRealEstate: boolean;
  hasDeceasedOwner: boolean;
  heirCount: number;
  estimatedValueEur?: number;
  summary: string;
}

export interface RequirementTemplate {
  code: string;
  title: string;
  category: 'identite' | 'etat_civil' | 'propriete' | 'patrimoine' | 'succession';
  why: string;
  howToObtain: string;
  required: boolean;
}

export interface CaseRequirement extends RequirementTemplate {
  id: string;
  caseId: string;
  status: DocumentRequirementStatus;
  linkedDocumentId?: string | null;
  facilitatorNote?: string | null;
}

export interface DocumentAnalysis {
  id: string;
  documentId: string;
  labelBadge: 'PROPOSITION IA';
  proposedDocType: string;
  confidence: number;
  extractedPeople: string[];
  extractedDates: string[];
  extractedAddresses: string[];
  extractedReferences: string[];
  extractedParcels: string[];
  summary: string;
  ocrText: string;
  hasException: boolean;
  exceptionReason?: string | null;
  promptInjectionDetected: boolean;
  createdAt: string;
}

export interface CaseDocument {
  id: string;
  caseId: string;
  requirementId?: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  antivirusStatus: 'CLEAN' | 'QUARANTINED' | 'INFECTED';
  scanEngine?: string | null;
  scannedAt?: string | null;
  encryptionAlg?: string | null;
  storageBackend?: string | null;
  validationState: 'PENDING_AI' | 'AI_PROPOSED' | 'EXCEPTION_REVIEW' | 'HUMAN_VALIDATED' | 'REJECTED';
  validatedBy?: ValidationActor | null;
  validatedAt?: string | null;
  uploadedAt: string;
  analysis?: DocumentAnalysis | null;
}

export interface CasePerson {
  id: string;
  caseId: string;
  fullName: string;
  roleInCase: string;
  sharePercent?: number | null;
  identityVerified: boolean;
}

export interface CaseProperty {
  id: string;
  caseId: string;
  label: string;
  territory: TerritoryCode;
  commune: string;
  cadastralRef: string;
  estimatedValueEur?: number | null;
}

export interface CaseMessage {
  id: string;
  caseId: string;
  senderRole: UserRole | 'system';
  senderName: string;
  body: string;
  isReminder: boolean;
  createdAt: string;
}

export interface TransmissionRecord {
  id: string;
  caseId: string;
  recipientName: string;
  recipientType: 'Notaire' | 'Professionnel du patrimoine' | 'Autre professionnel compétent';
  recipientEmail?: string | null;
  status: TransmissionStatus;
  saleVerifiedBy?: string | null;
  saleProofType?: SaleProofType | null;
  saleProofReference?: string | null;
  saleProofDocumentId?: string | null;
  saleValidationState?: SaleValidationState;
  saleExternalVerificationStatus?: string | null;
  saleExternalVerificationNote?: string | null;
  packageSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface TransmissionAttemptRecord {
  id: string;
  caseId: string;
  actorUserId: string;
  allowed: boolean;
  rejectionReasons: string[];
  completenessScore: number;
  createdAt: string;
}

export interface TransmissionStatusHistoryEntry {
  id: string;
  transmissionId: string;
  kind: 'STATUS_TRANSITION' | 'SALE_PROOF';
  fromStatus?: TransmissionStatus | null;
  toStatus?: TransmissionStatus | null;
  stage?: 'DECLARED' | 'JUSTIFIED' | 'VALIDATED' | 'REJECTED' | null;
  outcome: 'APPLIED' | 'REJECTED';
  actorName: string;
  actorRole: string;
  reason?: string | null;
  proofType?: SaleProofType | null;
  proofReference?: string | null;
  proofDocument?: { id: string; fileName: string } | null;
  isReceiptAcknowledgement: boolean;
  receiptNote?: string | null;
  notificationEventType?: string | null;
  createdAt: string;
}

export interface TransmissionHistoryEntry {
  transmission: Pick<TransmissionRecord, 'id' | 'recipientName' | 'recipientType' | 'status' | 'createdAt' | 'updatedAt'>;
  timeline: TransmissionStatusHistoryEntry[];
}

export interface CaseTransmissionHistory {
  caseId: string;
  attempts: TransmissionAttemptRecord[];
  transmissions: TransmissionHistoryEntry[];
}

export interface CaseSummary {
  id: string;
  reference: string;
  ownerUserId: string;
  ownerName: string;
  ownerEmail: string;
  title: string;
  caseType: CaseTypeCode;
  territory: TerritoryCode;
  commune: string;
  hasRealEstate: boolean;
  hasDeceasedOwner: boolean;
  heirCount: number;
  workflowStage:
    | 'IDENTIFICATION'
    | 'COLLECTE'
    | 'ANALYSE_IA'
    | 'A_COMPLETER'
    | 'VALIDATION_HUMAINE'
    | 'DOSSIER_PRET'
    | 'TRANSMIS'
    | 'SUIVI';
  completenessScore: number;
  missingCount: number;
  exceptionCount: number;
  humanValidatedCount: number;
  isBlocked: boolean;
  blockedReason?: string | null;
  facilitatorNotes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CaseDetail extends CaseSummary {
  requirements: CaseRequirement[];
  documents: CaseDocument[];
  people: CasePerson[];
  properties: CaseProperty[];
  messages: CaseMessage[];
  transmissions: TransmissionRecord[];
}

export interface TransmissionReadiness {
  ready: boolean;
  reasons: string[];
  requiredTotal: number;
  requiredValidated: number;
  missingOrUnvalidatedTitles: string[];
}

export type MediaEditorialStatus = 'BROUILLON' | 'EN_REVUE' | 'VALIDÉ' | 'PUBLIÉ' | 'ARCHIVÉ';

export interface MediaProvenance {
  authorUserId?: string | null;
  sourceNote?: string | null;
  credit?: string | null;
  licenseNote?: string | null;
}

export interface MediaEditorialMeta extends MediaProvenance {
  status: MediaEditorialStatus;
  createdAt: string;
  updatedAt: string;
  unpublishedAt?: string | null;
  validatedBy?: string | null;
  validatedAt?: string | null;
}

export interface MediaArticle extends MediaEditorialMeta {
  id: string;
  slug: string;
  title: string;
  category: 'Actualités' | 'Interviews' | 'Cas concrets' | 'Guides' | 'Questions fréquentes';
  excerpt: string;
  body: string;
  territoryFocus: string;
  readTimeMinutes: number;
  imageUrl: string;
  seoKeywords: string[];
  publishedAt: string | null;
}

export interface MediaVideo extends MediaEditorialMeta {
  id: string;
  title: string;
  series: string;
  durationLabel: string;
  thumbnailUrl: string;
  chapters: { time: string; label: string }[];
  transcript: string;
  summary: string;
  publishedAt: string | null;
  sourceType: 'EXTERNAL_URL' | 'INTERNAL_STORAGE';
  videoUrl?: string | null;
  storageBackend?: string | null;
  storageKey?: string | null;
  relatedArticleId?: string | null;
}

export interface MediaEditorialHistoryEntry {
  id: string;
  contentType: 'ARTICLE' | 'VIDEO';
  contentId: string;
  fromStatus: MediaEditorialStatus | null;
  toStatus: MediaEditorialStatus;
  outcome: 'APPLIED' | 'REJECTED';
  actorName: string;
  actorRole: string;
  note?: string | null;
  createdAt: string;
}

export interface ChatSource {
  sourceType: 'FAQ' | 'ARTICLE' | 'VIDEO_TRANSCRIPT' | 'DOSSIER' | 'PROCEDURE';
  title: string;
  excerpt: string;
}

export interface ChatResponsePayload {
  answer: string;
  sources: ChatSource[];
  requiresHumanEscalation: boolean;
  guardTriggered: boolean;
}

export type NotificationCategory = 'TRANSMISSION' | 'SALE_PROOF' | 'SYSTEM';

export interface NotificationRecord {
  id: string;
  category: NotificationCategory;
  eventType: string;
  title: string;
  body: string;
  caseId?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  readAt?: string | null;
  createdAt: string;
}

export interface ScaleSimulationRow {
  dossierVolume: number;
  infraCostEur: number;
  storageCostEur: number;
  aiCostEur: number;
  supportCostEur: number;
  totalCostEur: number;
  costPerDossierEur: number;
  hypotheticalRevenueEur: number;
  marginEur: number;
  marginPercent: number;
}


export type PropositionType = 'REMINDER' | 'CHECKLIST_REVIEW' | 'DOCUMENT_FLAG' | 'READY_FOR_INSTRUCTION' | 'BLOCKER_FLAG' | 'DIAGNOSTIC_ALERT' | 'DEADLINE_ALERT';
export type PropositionStatus = 'PROPOSED' | 'APPROVED' | 'EXECUTED' | 'REJECTED' | 'FAILED';

export interface Proposition {
  id: string;
  caseId: string;
  actionType: PropositionType;
  payload: Record<string, unknown>;
  status: PropositionStatus;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executedAt: string | null;
  error: string | null;
}

export interface PropositionsResponse {
  propositions: Proposition[];
  enabled: boolean;
  killSwitch: boolean;
}

export type DiagnosticKind = 'DPE' | 'AMIANTE' | 'PLOMB' | 'ELECTRICITE' | 'GAZ' | 'TERMITES' | 'ERP';

export interface SaleTrackingDiagnostic {
  id: string;
  propertyId: string;
  kind: DiagnosticKind;
  status: 'MISSING' | 'RECEIVED' | 'REJECTED';
  issuedAt: string | null;
  validUntil: string | null;
  /** Calculé par le serveur. */
  state: 'OK' | 'EXPIRED' | 'MISSING' | 'REJECTED';
}

export interface SaleTrackingCondition {
  id: string;
  kind: 'PRET' | 'PURGE_PREEMPTION' | 'URBANISME' | 'AUTRE';
  status: 'PENDING' | 'FULFILLED' | 'WAIVED' | 'FAILED';
  dueDate: string;
  resolvedAt: string | null;
  /** Calculé par le serveur. */
  state: 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK' | 'DONE' | 'CLOSED' | 'FAILED';
  daysOverdue: number;
  daysUntilDue: number;
}

export interface SaleTrackingMilestone {
  id: string;
  kind: 'COMPROMIS' | 'SIGNATURE_ACTE';
  dueDate: string;
  doneAt: string | null;
  state: 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK' | 'DONE' | 'CLOSED' | 'FAILED';
  daysOverdue: number;
  daysUntilDue: number;
}

export interface SaleTrackingResponse {
  today: string;
  properties?: Array<{ id: string; label: string }>;
  diagnostics: SaleTrackingDiagnostic[];
  conditions: SaleTrackingCondition[];
  milestones: SaleTrackingMilestone[];
}
