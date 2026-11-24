import type {
  CaseDetail,
  CaseSummary,
  ChatResponsePayload,
  DiagnosticInput,
  MediaArticle,
  MediaVideo,
  SaleProofType,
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

export const api = {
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
    apiFetch<{ articles: MediaArticle[] }>(
      '/api/v1/media/articles',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  getObservatoire: () =>
    apiFetch<{
      anonymizationNotice: string;
      totalCases: number;
      averageCompletenessScore: number;
      totalDocumentsAnalyzed: number;
      averageDocsPerCase: number;
      byTerritory: { territory: string; count: number }[];
      byCaseType: { caseType: string; count: number }[];
      topMissingDocuments: { title: string; cnt: number }[];
    }>('/api/v1/analytics/observatoire'),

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
};
