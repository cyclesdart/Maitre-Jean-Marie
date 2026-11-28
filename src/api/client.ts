import type { PublicCertificateVerificationResult } from '../shared/outilsLogic';
import type {
  CaseDetail,
  CaseSummary,
  CaseTransmissionHistory,
  ChatResponsePayload,
  DiagnosticInput,
  MediaArticle,
  MediaEditorialHistoryEntry,
  MediaVideo,
  NotificationCategory,
  NotificationRecord,
  Proposition,
  PropositionsResponse,
  SaleProofType,
  SaleTrackingResponse,
  TerritoryCode,
  TransmissionReadiness,
  TransmissionStatus,
  UserSession,
} from '../shared/types';

const STORAGE_KEY = 'patrimoine_session_v1';

export function loadStoredSession(): UserSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as UserSession) : null;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: UserSession | null): void {
  if (!session) {
    localStorage.removeItem(STORAGE_KEY);
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Erreur serveur (${res.status})`);
  }
  return data as T;
}

/** Télécharge un PDF protégé par jeton (un lien direct ne peut pas porter l'en-tête Authorization). */
async function downloadPdf(url: string, token: string, fallbackName: string): Promise<void> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Erreur serveur (${res.status})`);
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName;
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = name;
  a.click();
  URL.revokeObjectURL(blobUrl);
}

export const api = {
  downloadDossierPdf: (caseId: string, token: string) =>
    downloadPdf(`/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/dossier.pdf`, token, 'dossier.pdf'),

  getHealth: () =>
    apiFetch<{
      ok: boolean;
      db: boolean;
      dialect: string;
      aiConfigured: boolean;
      demoModeEnabled: boolean;
    }>('/api/v1/health'),

  demoSession: (userId: string) =>
    apiFetch<UserSession>('/api/v1/users/demo-session', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),

  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    territory: string;
    consentAccepted: boolean;
  }) =>
    apiFetch<UserSession>('/api/v1/users/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    apiFetch<UserSession>('/api/v1/users/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: (token: string) =>
    apiFetch<{ ok: boolean }>('/api/v1/users/logout', { method: 'POST' }, token),

  getProfile: (token: string) =>
    apiFetch<{ user: Record<string, unknown>; profile: Record<string, unknown> | null }>(
      '/api/v1/users/me',
      {},
      token
    ),

  updateProfile: (
    payload: { fullName?: string; territory?: TerritoryCode; phone?: string; city?: string; notes?: string },
    token: string
  ) =>
    apiFetch<{
      user: Record<string, unknown>;
      profile: Record<string, unknown> | null;
      sessionUpdate: { fullName: string; territory: TerritoryCode };
    }>('/api/v1/users/me', { method: 'PATCH', body: JSON.stringify(payload) }, token),

  changePassword: (payload: { currentPassword: string; newPassword: string }, token: string) =>
    apiFetch<{ ok: boolean; token: string }>(
      '/api/v1/users/me/password',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  rgpdExport: (token: string) =>
    apiFetch<Record<string, unknown>>('/api/v1/users/me/rgpd-export', {}, token),

  requestRgpdDeletion: (token: string) =>
    apiFetch<{
      status: 'COMPLETED' | 'PARTIAL_LEGAL_HOLD' | 'PENDING_STORAGE_DELETION' | 'PHYSICAL_DELETION_FAILED';
      rgpdRequestId?: string;
      logicalErasureCompleted?: boolean;
      logicalErasureStatus?: 'COMPLETED' | 'PARTIAL_LEGAL_HOLD';
      physicalDeletionStatus?: 'COMPLETED' | 'PENDING' | 'FAILED';
      reportingDegraded?: boolean;
      physicalDeletion?: {
        status: 'COMPLETED' | 'PENDING' | 'FAILED';
        total: number;
        completed: number;
        pending: number;
        failed: number;
        operationIds: string[];
      };
      legalHoldReason?: string;
      retentionUntil?: string;
      retainedCases?: string[];
      deletedDraftDocuments?: number;
      message: string;
    }>('/api/v1/users/me', { method: 'DELETE' }, token),

  listCases: (token: string) =>
    apiFetch<{ cases: CaseSummary[] }>('/api/v1/cases', {}, token),

  getCase: (id: string, token: string) =>
    apiFetch<{ case: CaseDetail }>(`/api/v1/cases/${id}`, {}, token),

  getTransmissionReadiness: (id: string, token: string) =>
    apiFetch<{ readiness: TransmissionReadiness }>(`/api/v1/cases/${id}/transmission-readiness`, {}, token),

  getTransmissionHistory: (id: string, token: string) =>
    apiFetch<{ history: CaseTransmissionHistory }>(`/api/v1/cases/${id}/transmission-history`, {}, token),

  createCase: (input: DiagnosticInput, token: string) =>
    apiFetch<{ case: CaseDetail }>(
      '/api/v1/cases',
      { method: 'POST', body: JSON.stringify(input) },
      token
    ),

  uploadDocument: (
    params: { caseId: string; requirementId?: string | null; file: File },
    token: string
  ) => {
    const form = new FormData();
    form.append('caseId', params.caseId);
    if (params.requirementId) form.append('requirementId', params.requirementId);
    form.append('file', params.file);
    return apiFetch<{ case: CaseDetail; documentId: string; aiEngineUsed: string }>(
      '/api/v1/documents/upload',
      { method: 'POST', body: form },
      token
    );
  },

  validateDocument: (
    payload: { documentId: string; decision: 'HUMAN_VALIDATED' | 'REJECTED'; notes?: string },
    token: string
  ) =>
    apiFetch<{ case: CaseDetail }>(
      '/api/v1/facilitation/validate-document',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  sendMessage: (payload: { caseId: string; body: string }, token: string) =>
    apiFetch<{ case: CaseDetail }>(
      '/api/v1/facilitation/messages',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  getSaleTracking: (caseId: string, token: string) =>
    apiFetch<SaleTrackingResponse>(`/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/sale-tracking`, {}, token),

  initSaleTracking: (caseId: string, token: string) =>
    apiFetch<SaleTrackingResponse & { created: number }>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/sale-tracking/init`,
      { method: 'POST' },
      token
    ),

  createSaleCondition: (caseId: string, body: { kind: string; dueDate: string }, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/conditions`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  createSaleMilestone: (caseId: string, body: { kind: string; dueDate: string }, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/milestones`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  resolveSaleCondition: (caseId: string, conditionId: string, body: { status: 'FULFILLED' | 'FAILED'; resolvedAt: string }, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/conditions/${encodeURIComponent(conditionId)}/resolve`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  updateSaleConditionDates: (caseId: string, conditionId: string, body: { dueDate?: string; resolvedAt?: string }, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/conditions/${encodeURIComponent(conditionId)}/dates`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  reopenSaleCondition: (caseId: string, conditionId: string, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/conditions/${encodeURIComponent(conditionId)}/reopen`,
      { method: 'POST' },
      token
    ),

  deleteSaleCondition: (caseId: string, conditionId: string, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/conditions/${encodeURIComponent(conditionId)}`,
      { method: 'DELETE' },
      token
    ),

  reopenSaleMilestone: (caseId: string, milestoneId: string, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/milestones/${encodeURIComponent(milestoneId)}/reopen`,
      { method: 'POST' },
      token
    ),

  deleteSaleMilestone: (caseId: string, milestoneId: string, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/milestones/${encodeURIComponent(milestoneId)}`,
      { method: 'DELETE' },
      token
    ),

  completeSaleMilestone: (caseId: string, milestoneId: string, body: { doneAt: string }, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/milestones/${encodeURIComponent(milestoneId)}/complete`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  updateSaleMilestoneDates: (caseId: string, milestoneId: string, body: { dueDate?: string; doneAt?: string }, token: string) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/milestones/${encodeURIComponent(milestoneId)}/dates`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  setDiagnosticStatus: (
    caseId: string,
    diagnosticId: string,
    body: { status: 'RECEIVED' | 'REJECTED' | 'MISSING'; issuedAt?: string; validUntil?: string },
    token: string
  ) =>
    apiFetch<SaleTrackingResponse>(
      `/api/v1/facilitation/cases/${encodeURIComponent(caseId)}/diagnostics/${encodeURIComponent(diagnosticId)}/status`,
      { method: 'POST', body: JSON.stringify(body) },
      token
    ),

  listPropositions: (status: 'PROPOSED' | 'ALL', token: string) =>
    apiFetch<PropositionsResponse>(
      `/api/v1/facilitation/propositions${status === 'ALL' ? '' : `?status=${status}`}`,
      {},
      token
    ),

  decideProposition: (id: string, decision: 'approve' | 'reject', note: string, token: string) =>
    apiFetch<{ proposition: Proposition; executed?: boolean }>(
      `/api/v1/facilitation/propositions/${encodeURIComponent(id)}/${decision}`,
      { method: 'POST', body: JSON.stringify({ note: note || undefined }) },
      token
    ),

  setAutomationKillSwitch: (on: boolean, token: string) =>
    apiFetch<{ killSwitch: boolean }>(
      '/api/v1/admin/automation/kill-switch',
      { method: 'POST', body: JSON.stringify({ on }) },
      token
    ),

  sendReminder: (caseId: string, token: string) =>
    apiFetch<{ case: CaseDetail; reminderText: string }>(
      '/api/v1/facilitation/send-reminder',
      { method: 'POST', body: JSON.stringify({ caseId }) },
      token
    ),

  transmitCase: (
    payload: {
      caseId: string;
      recipientName: string;
      recipientType: 'Notaire' | 'Professionnel du patrimoine' | 'Autre professionnel compétent';
      recipientEmail?: string;
      facilitatorNotes?: string;
    },
    token: string
  ) =>
    apiFetch<{ case: CaseDetail; structuredPackage: Record<string, unknown> }>(
      '/api/v1/transmissions',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  submitSaleDeclaration: (
    transmissionId: string,
    payload: { proofType?: SaleProofType; proofReference?: string; proofDocumentId?: string; notes?: string },
    token: string
  ) =>
    apiFetch<{ case: CaseDetail; saleValidationState: string }>(
      `/api/v1/transmissions/${transmissionId}/sale-declaration`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  updateTransmissionStatus: (
    transmissionId: string,
    payload: {
      status: TransmissionStatus;
      saleVerifiedBy?: string;
      saleProofType?: SaleProofType;
      saleProofReference?: string;
      saleProofDocumentId?: string;
      notes?: string;
      /** Optional declarative note, used only when status='REÇU'. Never a legal proof of receipt. */
      receiptNote?: string;
    },
    token: string
  ) =>
    apiFetch<{ case: CaseDetail }>(
      `/api/v1/transmissions/${transmissionId}/status`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  askChatbot: (payload: { question: string; caseId?: string | null }, token?: string) =>
    apiFetch<ChatResponsePayload>(
      '/api/v1/chat/ask',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  getMedia: () =>
    apiFetch<{ articles: MediaArticle[]; videos: MediaVideo[] }>('/api/v1/media'),

  // Creates a new article as a BROUILLON (draft) — it is never public until explicitly
  // transitioned through EN_REVUE -> VALIDÉ -> PUBLIÉ via transitionArticleStatus().
  publishArticle: (
    payload: {
      title: string;
      category: MediaArticle['category'];
      excerpt: string;
      body: string;
      territoryFocus: string;
    },
    token: string
  ) =>
    apiFetch<{ article: MediaArticle; articles: MediaArticle[] }>(
      '/api/v1/media/articles',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  getAdminArticles: (token: string) =>
    apiFetch<{ articles: MediaArticle[] }>('/api/v1/admin/media/articles', {}, token),

  updateArticle: (
    id: string,
    payload: Partial<{
      title: string;
      category: MediaArticle['category'];
      excerpt: string;
      body: string;
      territoryFocus: string;
      readTimeMinutes: number;
      seoKeywords: string[];
      sourceNote: string;
      credit: string;
      licenseNote: string;
    }>,
    token: string
  ) =>
    apiFetch<{ article: MediaArticle }>(
      `/api/v1/admin/media/articles/${id}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  transitionArticleStatus: (id: string, toStatus: MediaArticle['status'], token: string, note?: string) =>
    apiFetch<{ article: MediaArticle; articles: MediaArticle[] }>(
      `/api/v1/admin/media/articles/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ toStatus, note }) },
      token
    ),

  deleteArticle: (id: string, token: string) =>
    apiFetch<{ ok: boolean; articles: MediaArticle[] }>(
      `/api/v1/admin/media/articles/${id}`,
      { method: 'DELETE' },
      token
    ),

  getArticleHistory: (id: string, token: string) =>
    apiFetch<{ history: MediaEditorialHistoryEntry[] }>(`/api/v1/admin/media/articles/${id}/history`, {}, token),

  getAdminVideos: (token: string) =>
    apiFetch<{ videos: MediaVideo[] }>('/api/v1/admin/media/videos', {}, token),

  // Write path for videos: today only an already-hosted external URL is accepted (videoUrl) — no
  // video storage provider has been decided (docs/PROJECT_OPEN_DECISIONS.md D7).
  createVideo: (
    payload: {
      title: string;
      series?: string;
      durationLabel?: string;
      thumbnailUrl?: string;
      chapters?: { time: string; label: string }[];
      transcript?: string;
      summary?: string;
      videoUrl?: string;
      relatedArticleId?: string;
      sourceNote?: string;
      credit?: string;
      licenseNote?: string;
    },
    token: string
  ) =>
    apiFetch<{ video: MediaVideo; videos: MediaVideo[] }>(
      '/api/v1/media/videos',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  updateVideo: (
    id: string,
    payload: Partial<{
      title: string;
      series: string;
      durationLabel: string;
      thumbnailUrl: string;
      chapters: { time: string; label: string }[];
      transcript: string;
      summary: string;
      videoUrl: string | null;
      relatedArticleId: string | null;
      sourceNote: string;
      credit: string;
      licenseNote: string;
    }>,
    token: string
  ) =>
    apiFetch<{ video: MediaVideo }>(
      `/api/v1/admin/media/videos/${id}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  transitionVideoStatus: (id: string, toStatus: MediaVideo['status'], token: string, note?: string) =>
    apiFetch<{ video: MediaVideo; videos: MediaVideo[] }>(
      `/api/v1/admin/media/videos/${id}/status`,
      { method: 'PATCH', body: JSON.stringify({ toStatus, note }) },
      token
    ),

  deleteVideo: (id: string, token: string) =>
    apiFetch<{ ok: boolean; videos: MediaVideo[] }>(`/api/v1/admin/media/videos/${id}`, { method: 'DELETE' }, token),

  getVideoHistory: (id: string, token: string) =>
    apiFetch<{ history: MediaEditorialHistoryEntry[] }>(`/api/v1/admin/media/videos/${id}/history`, {}, token),

  getObservatoire: () =>
    apiFetch<{
      anonymizationNotice: string;
      confidentialityNotice: string;
      methodologyVersion: string;
      calculatedAt: string;
      totalCases: number;
      averageCompletenessScore: number;
      totalDocumentsAnalyzed: number;
      averageDocsPerCase: number;
      byTerritory: { territory: string; count: number }[];
      byCaseType: { caseType: string; count: number }[];
      topMissingDocuments: { title: string; cnt: number }[];
    }>('/api/v1/analytics/observatoire'),

  // facilitator/admin only — see docs/PROJECT_OPEN_DECISIONS.md D8 for why this is not public.
  getObservatoireDetailed: (
    filters: { territory?: TerritoryCode; caseType?: string; dateFrom?: string; dateTo?: string },
    token: string
  ) => {
    const query = new URLSearchParams();
    if (filters.territory) query.set('territory', filters.territory);
    if (filters.caseType) query.set('caseType', filters.caseType);
    if (filters.dateFrom) query.set('dateFrom', filters.dateFrom);
    if (filters.dateTo) query.set('dateTo', filters.dateTo);
    const qs = query.toString();
    return apiFetch<{
      anonymizationNotice: string;
      confidentialityNotice: string;
      methodologyVersion: string;
      calculatedAt: string;
      appliedFilters: Record<string, string | null>;
      totalCases: number;
      averageCompletenessScore: number;
      totalDocumentsAnalyzed: number;
      averageDocsPerCase: number;
      byTerritory: { territory: string; count: number }[];
      byCaseType: { caseType: string; count: number }[];
      byCommune: { commune: string; count: number }[];
      byTransmissionStatus: { status: string; count: number }[];
    }>(`/api/v1/analytics/observatoire/detailed${qs ? `?${qs}` : ''}`, {}, token);
  },

  listNotifications: (
    params: { page?: number; pageSize?: number; status?: 'ALL' | 'UNREAD' | 'READ'; category?: NotificationCategory },
    token: string
  ) => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    if (params.status) query.set('status', params.status);
    if (params.category) query.set('category', params.category);
    const qs = query.toString();
    return apiFetch<{
      notifications: NotificationRecord[];
      total: number;
      unreadCount: number;
      page: number;
      pageSize: number;
    }>(`/api/v1/notifications${qs ? `?${qs}` : ''}`, {}, token);
  },

  getUnreadNotificationCount: (token: string) =>
    apiFetch<{ unreadCount: number }>('/api/v1/notifications/unread-count', {}, token),

  markNotificationRead: (id: string, token: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/notifications/${id}/read`, { method: 'PATCH' }, token),

  markNotificationUnread: (id: string, token: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/notifications/${id}/unread`, { method: 'PATCH' }, token),

  markAllNotificationsRead: (token: string) =>
    apiFetch<{ updated: number }>('/api/v1/notifications/read-all', { method: 'PATCH' }, token),

  getInternalConsole: (token: string) =>
    apiFetch<Record<string, unknown>>('/api/v1/partners/internal-console', {}, token),

  updateRemunerationConfig: (
    payload: {
      m432hzPercent: number;
      facilitatorPercent: number;
      modelName: string;
      legalValidationStatus: string;
    },
    token: string
  ) =>
    apiFetch<{ ok: boolean }>(
      '/api/v1/partners/remuneration-config',
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  verifyPublicCertificate: (code: string) =>
    apiFetch<PublicCertificateVerificationResult>(
      `/api/v1/public/certificates/verify?code=${encodeURIComponent(code)}`
    ),
};
