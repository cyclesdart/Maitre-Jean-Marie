// Suivi immobilier d'une vente : diagnostics, conditions suspensives, jalons.
// Les états (expiré, en retard, échéance proche) sont TOUS calculés ici, côté serveur : ni l'écran ni
// le modèle ne calculent de date. Même module pour l'API facilitateur et pour les outils Hermes.
import type { DbClient } from './db';

export const DIAGNOSTIC_KINDS = ['DPE', 'AMIANTE', 'PLOMB', 'ELECTRICITE', 'GAZ', 'TERMITES', 'ERP'] as const;
export const DIAGNOSTIC_STATUSES = ['MISSING', 'RECEIVED', 'REJECTED'] as const;
export const CONDITION_KINDS = ['PRET', 'PURGE_PREEMPTION', 'URBANISME', 'AUTRE'] as const;
export const CONDITION_STATUSES = ['PENDING', 'FULFILLED', 'WAIVED', 'FAILED'] as const;
export const MILESTONE_KINDS = ['COMPROMIS', 'SIGNATURE_ACTE'] as const;

export type DiagnosticKind = (typeof DIAGNOSTIC_KINDS)[number];
export type DiagnosticStatus = (typeof DIAGNOSTIC_STATUSES)[number];
export type ConditionKind = (typeof CONDITION_KINDS)[number];
export type ConditionStatus = (typeof CONDITION_STATUSES)[number];
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];

/**
 * Liste standard des diagnostics d'une vente en France métropolitaine, exigés pour chaque bien.
 * TODO(juriste) : adapter aux DOM-TOM (termites, ERP, etc.) et à l'applicabilité réelle par bien
 * (année de construction, installations gaz ou électricité, zone) : non modélisée ici.
 */
export const STANDARD_DIAGNOSTICS: readonly DiagnosticKind[] = DIAGNOSTIC_KINDS;

/** Une échéance est « proche » à moins de ce nombre de jours (jour de l'échéance inclus). */
export const DUE_SOON_DAYS = 7;

/** Diagnostic reçu : validité calculée. EXPIRED = reçu mais valid_until dépassée. */
export type DiagnosticState = 'OK' | 'EXPIRED' | 'MISSING' | 'REJECTED';
export type DueState = 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK' | 'DONE' | 'CLOSED' | 'FAILED';

/** Date du jour au format ISO « AAAA-MM-JJ » (UTC). */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Écart en jours entre deux dates ISO « AAAA-MM-JJ » (UTC) : positif si `to` est après `from`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

/** Bornes d'une échéance saisie : écarte les fautes de frappe grossières (année 0202 ou 20260). */
export const DUE_DATE_MIN = '2000-01-01';
export const DUE_DATE_MAX = '2100-12-31';

/** Date ISO valide et dans les bornes de saisie. Une date passée reste autorisée (régularisation). */
export function isAcceptableDueDate(value: unknown): value is string {
  return isIsoDate(value) && value >= DUE_DATE_MIN && value <= DUE_DATE_MAX;
}

/**
 * Une date de réalisation ne peut pas être dans le futur. Tolérance d'un jour : le jour « aujourd'hui »
 * saisi par un facilitateur en avance sur l'UTC (France, entre 00 h et 02 h) peut déjà être le lendemain en UTC.
 */
export function isNotInFuture(value: string, today: string = todayIso()): boolean {
  return daysBetween(today, value) <= 1;
}

export function diagnosticState(status: DiagnosticStatus, validUntil: string | null, today: string): DiagnosticState {
  if (status === 'MISSING') return 'MISSING';
  if (status === 'REJECTED') return 'REJECTED';
  return validUntil && validUntil < today ? 'EXPIRED' : 'OK';
}

/** État d'une échéance. `closed` : condition remplie ou levée, ou jalon réalisé. */
export function dueState(dueDate: string, today: string): { state: 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK'; daysOverdue: number; daysUntilDue: number } {
  const diff = daysBetween(today, dueDate); // > 0 : à venir ; < 0 : dépassée
  if (diff < 0) return { state: 'OVERDUE', daysOverdue: -diff, daysUntilDue: 0 };
  return { state: diff <= DUE_SOON_DAYS ? 'DUE_SOON' : 'ON_TRACK', daysOverdue: 0, daysUntilDue: diff };
}

export interface DiagnosticView {
  id: string;
  propertyId: string;
  kind: DiagnosticKind;
  status: DiagnosticStatus;
  issuedAt: string | null;
  validUntil: string | null;
  state: DiagnosticState;
}

export interface ConditionView {
  id: string;
  kind: ConditionKind;
  status: ConditionStatus;
  dueDate: string;
  /** Date de clôture (levée ou échouée), null tant que la condition est en cours. */
  resolvedAt: string | null;
  state: DueState;
  daysOverdue: number;
  daysUntilDue: number;
}

export interface MilestoneView {
  id: string;
  kind: MilestoneKind;
  dueDate: string;
  doneAt: string | null;
  state: DueState;
  daysOverdue: number;
  daysUntilDue: number;
}

export interface SaleTracking {
  today: string;
  diagnostics: DiagnosticView[];
  conditions: ConditionView[];
  milestones: MilestoneView[];
}

function text(v: unknown): string | null {
  return v === null || v === undefined || v === '' ? null : String(v).slice(0, 10);
}

export function conditionView(
  row: { id: string; kind: ConditionKind; status: ConditionStatus; due_date: string; resolved_at?: string | null },
  today: string
): ConditionView {
  const base = { id: row.id, kind: row.kind, status: row.status, dueDate: row.due_date, resolvedAt: text(row.resolved_at) };
  // Une condition clôturée (levée, renoncée ou échouée) n'est jamais « en retard » : aucune alerte de retard.
  if (row.status === 'FAILED') return { ...base, state: 'FAILED', daysOverdue: 0, daysUntilDue: 0 };
  if (row.status !== 'PENDING') return { ...base, state: 'CLOSED', daysOverdue: 0, daysUntilDue: 0 };
  return { ...base, ...dueState(row.due_date, today) };
}

export function milestoneView(row: { id: string; kind: MilestoneKind; due_date: string; done_at: string | null }, today: string): MilestoneView {
  const doneAt = text(row.done_at);
  if (doneAt) return { id: row.id, kind: row.kind, dueDate: row.due_date, doneAt, state: 'DONE', daysOverdue: 0, daysUntilDue: 0 };
  return { id: row.id, kind: row.kind, dueDate: row.due_date, doneAt: null, ...dueState(row.due_date, today) };
}

/** Lecture seule, strictement limitée au dossier demandé. `today` injectable pour les tests. */
export async function loadSaleTracking(db: DbClient, caseId: string, today: string = todayIso()): Promise<SaleTracking> {
  const diagRows = await db.queryAll<Record<string, unknown>>(
    'SELECT id, property_id, kind, status, issued_at, valid_until FROM property_diagnostics WHERE case_id = ? ORDER BY property_id, kind',
    [caseId]
  );
  const condRows = await db.queryAll<Record<string, unknown>>(
    'SELECT id, kind, status, due_date, resolved_at FROM sale_conditions WHERE case_id = ? ORDER BY due_date, id',
    [caseId]
  );
  const mileRows = await db.queryAll<Record<string, unknown>>(
    'SELECT id, kind, due_date, done_at FROM sale_milestones WHERE case_id = ? ORDER BY due_date, id',
    [caseId]
  );
  return {
    today,
    diagnostics: diagRows.map((r) => {
      const status = String(r.status) as DiagnosticStatus;
      const validUntil = text(r.valid_until);
      return {
        id: String(r.id),
        propertyId: String(r.property_id),
        kind: String(r.kind) as DiagnosticKind,
        status,
        issuedAt: text(r.issued_at),
        validUntil,
        state: diagnosticState(status, validUntil, today),
      };
    }),
    conditions: condRows.map((r) =>
      conditionView(
        { id: String(r.id), kind: String(r.kind) as ConditionKind, status: String(r.status) as ConditionStatus, due_date: String(r.due_date).slice(0, 10), resolved_at: text(r.resolved_at) },
        today
      )
    ),
    milestones: mileRows.map((r) =>
      milestoneView({ id: String(r.id), kind: String(r.kind) as MilestoneKind, due_date: String(r.due_date).slice(0, 10), done_at: text(r.done_at) }, today)
    ),
  };
}
