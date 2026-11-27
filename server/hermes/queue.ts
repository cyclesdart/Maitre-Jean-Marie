import crypto from 'node:crypto';
import { authorizeCaseAccess, type AuthzActor, type CaseAction } from '../authz';
import { getDb, type DbClient } from '../db';
import { writeAuditLog } from '../security';
import { getHermesLimits, HERMES_ACTOR_ROLE, isHermesEnabled } from './policy';
import {
  canTransitionHermesAction,
  type HermesAction,
  type HermesActionStatus,
  type HermesActionType,
  type HermesUsage,
} from './types';

export class HermesError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = 'HermesError';
  }
}

const LOCK_TTL_MS = 10 * 60_000;

function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapRow(row: Record<string, unknown>): HermesAction {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(String(row.payload_json ?? '{}')) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    actionType: row.action_type as HermesActionType,
    payload,
    status: row.status as HermesActionStatus,
    idempotencyKey: String(row.idempotency_key),
    proposedBy: String(row.proposed_by),
    proposedAt: toIso(row.proposed_at) ?? '',
    decidedBy: row.decided_by ? String(row.decided_by) : null,
    decidedAt: toIso(row.decided_at),
    decisionNote: row.decision_note ? String(row.decision_note) : null,
    executedAt: toIso(row.executed_at),
    error: row.error ? String(row.error) : null,
    model: row.model ? String(row.model) : null,
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Deterministic: same case + type + payload inside the same time window => same key. */
export function buildIdempotencyKey(caseId: string, actionType: HermesActionType, payload: unknown, bucket: number): string {
  return crypto
    .createHash('sha256')
    .update(`${caseId}|${actionType}|${stableStringify(payload)}|${bucket}`)
    .digest('hex');
}

// ---------------------------------------------------------------------------------------
// Per-case lock: one runner per case at a time. Stored in hermes_settings ('lock:<caseId>').
// ---------------------------------------------------------------------------------------

export async function acquireCaseLock(caseId: string, runner: string, client?: DbClient): Promise<boolean> {
  const db = client ?? getDb();
  const now = Date.now();
  const res = await db.execute(
    `INSERT INTO hermes_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
     WHERE hermes_settings.updated_at < ?`,
    [`lock:${caseId}`, 'locked', runner, new Date(now).toISOString(), new Date(now - LOCK_TTL_MS).toISOString()]
  );
  return res.rowCount > 0;
}

export async function releaseCaseLock(caseId: string, runner: string, client?: DbClient): Promise<void> {
  const db = client ?? getDb();
  await db.execute('DELETE FROM hermes_settings WHERE key = ? AND updated_by = ?', [`lock:${caseId}`, runner]);
}

// ---------------------------------------------------------------------------------------
// Propose (Hermes side). Writes PROPOSED rows only.
// ---------------------------------------------------------------------------------------

export interface ProposeInput {
  caseId: string;
  actionType: HermesActionType;
  payload: Record<string, unknown>;
  model: string;
  usage?: HermesUsage;
}

export interface ProposeResult {
  id: string | null;
  created: boolean;
  reason?: 'DUPLICATE_KEY' | 'OPEN_PROPOSAL_EXISTS' | 'RECENTLY_EXECUTED' | 'RECENTLY_REJECTED';
}

export async function proposeAction(input: ProposeInput, client?: DbClient): Promise<ProposeResult> {
  const db = client ?? getDb();
  const limits = getHermesLimits();
  const windowHours =
    input.actionType === 'REMINDER' || input.actionType === 'READY_FOR_INSTRUCTION' ? limits.reminderMinIntervalHours : 24;
  const bucket = Math.floor(Date.now() / (windowHours * 3_600_000));
  const key = buildIdempotencyKey(input.caseId, input.actionType, input.payload, bucket);

  return db.transaction(async (tx) => {
    // Reminder de-duplication: no new reminder while one is open, or one executed recently.
    if (input.actionType === 'REMINDER') {
      const open = await tx.queryOne<{ id: string }>(
        `SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'REMINDER' AND status IN ('PROPOSED', 'APPROVED') LIMIT 1`,
        [input.caseId]
      );
      if (open) return { id: null, created: false, reason: 'OPEN_PROPOSAL_EXISTS' as const };
      const since = new Date(Date.now() - limits.reminderMinIntervalHours * 3_600_000).toISOString();
      const recent = await tx.queryOne<{ id: string }>(
        `SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'REMINDER' AND status = 'EXECUTED' AND executed_at >= ? LIMIT 1`,
        [input.caseId, since]
      );
      if (recent) return { id: null, created: false, reason: 'RECENTLY_EXECUTED' as const };
    }

    // « Dossier prêt » : une seule proposition par dossier tant que la précédente n'est ni approuvée
    // ni rejetée. Une proposition déjà traitée (exécutée ou rejetée) bloque une nouvelle pendant le
    // même délai que les relances (HERMES_REMINDER_MIN_INTERVAL_HOURS), pour ne pas relancer le
    // facilitateur en boucle.
    if (input.actionType === 'READY_FOR_INSTRUCTION') {
      const open = await tx.queryOne<{ id: string }>(
        `SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'READY_FOR_INSTRUCTION' AND status IN ('PROPOSED', 'APPROVED') LIMIT 1`,
        [input.caseId]
      );
      if (open) return { id: null, created: false, reason: 'OPEN_PROPOSAL_EXISTS' as const };
      const since = new Date(Date.now() - limits.reminderMinIntervalHours * 3_600_000).toISOString();
      const executed = await tx.queryOne<{ id: string }>(
        `SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'READY_FOR_INSTRUCTION' AND status = 'EXECUTED' AND executed_at >= ? LIMIT 1`,
        [input.caseId, since]
      );
      if (executed) return { id: null, created: false, reason: 'RECENTLY_EXECUTED' as const };
      const rejected = await tx.queryOne<{ id: string }>(
        `SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = 'READY_FOR_INSTRUCTION' AND status = 'REJECTED' AND decided_at >= ? LIMIT 1`,
        [input.caseId, since]
      );
      if (rejected) return { id: null, created: false, reason: 'RECENTLY_REJECTED' as const };
    }

    // Blocage et alertes immobilières : une seule proposition ouverte par type et par payload.
    if (input.actionType === 'BLOCKER_FLAG' || input.actionType === 'DIAGNOSTIC_ALERT' || input.actionType === 'DEADLINE_ALERT') {
      const open = await tx.queryOne<{ id: string }>(
        `SELECT id FROM hermes_actions WHERE case_id = ? AND action_type = ? AND status IN ('PROPOSED', 'APPROVED') AND payload_json = ? LIMIT 1`,
        [input.caseId, input.actionType, JSON.stringify(input.payload)]
      );
      if (open) return { id: null, created: false, reason: 'OPEN_PROPOSAL_EXISTS' as const };
    }

    const id = `hact-${crypto.randomUUID().slice(0, 12)}`;
    const res = await tx.execute(
      `INSERT INTO hermes_actions (id, case_id, action_type, payload_json, status, idempotency_key, proposed_by, proposed_at, model, prompt_tokens, output_tokens)
       VALUES (?, ?, ?, ?, 'PROPOSED', ?, ?, ?, ?, ?, ?)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        id,
        input.caseId,
        input.actionType,
        JSON.stringify(input.payload),
        key,
        HERMES_ACTOR_ROLE,
        new Date().toISOString(),
        input.model,
        input.usage?.promptTokens ?? null,
        input.usage?.outputTokens ?? null,
      ]
    );
    if (res.rowCount === 0) return { id: null, created: false, reason: 'DUPLICATE_KEY' as const };
    // Audit in the same transaction, fail-closed: if the audit write fails, no proposal exists.
    await writeAuditLog({
      actorUserId: null,
      actorRole: HERMES_ACTOR_ROLE,
      action: 'HERMES_ACTION_PROPOSED',
      resourceType: 'hermes_action',
      resourceId: id,
      details: { caseId: input.caseId, actionType: input.actionType, model: input.model },
      client: tx,
    });
    return { id, created: true };
  });
}

// ---------------------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------------------

export async function getHermesAction(id: string, client?: DbClient): Promise<HermesAction | null> {
  const db = client ?? getDb();
  const row = await db.queryOne<Record<string, unknown>>('SELECT * FROM hermes_actions WHERE id = ?', [id]);
  return row ? mapRow(row) : null;
}

export async function listHermesActions(
  params: { status?: HermesActionStatus; caseId?: string; limit?: number } = {},
  client?: DbClient
): Promise<HermesAction[]> {
  const db = client ?? getDb();
  const where: string[] = [];
  const args: unknown[] = [];
  if (params.status) {
    where.push('status = ?');
    args.push(params.status);
  }
  if (params.caseId) {
    where.push('case_id = ?');
    args.push(params.caseId);
  }
  const limit = Math.min(200, Math.max(1, Math.trunc(params.limit ?? 50)));
  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT * FROM hermes_actions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY proposed_at DESC LIMIT ${limit}`,
    args
  );
  return rows.map(mapRow);
}

// ---------------------------------------------------------------------------------------
// Human decisions
// ---------------------------------------------------------------------------------------

function authzActionFor(type: HermesActionType): CaseAction {
  return type === 'REMINDER' ? 'send_reminder' : 'validate_document';
}

async function authorizeHuman(actor: AuthzActor, action: HermesAction): Promise<void> {
  if (actor.role !== 'facilitator' && actor.role !== 'admin') {
    throw new HermesError('FORBIDDEN', 'Action réservée au facilitateur ou à l’administrateur.', 403);
  }
  const db = getDb();
  const c = await db.queryOne<{ owner_user_id: string }>('SELECT owner_user_id FROM cases WHERE id = ?', [action.caseId]);
  if (!c) throw new HermesError('CASE_NOT_FOUND', 'Dossier introuvable.', 404);
  const decision = await authorizeCaseAccess({
    actor,
    caseId: action.caseId,
    ownerUserId: c.owner_user_id,
    action: authzActionFor(action.actionType),
  });
  if (!decision.allowed) throw new HermesError('FORBIDDEN', decision.reason || 'Accès refusé.', decision.status);
}

export async function decideAction(params: {
  id: string;
  decision: 'approve' | 'reject';
  actor: AuthzActor;
  note?: string | null;
  ipAddress?: string | null;
}): Promise<HermesAction> {
  const action = await getHermesAction(params.id);
  if (!action) throw new HermesError('NOT_FOUND', 'Action Hermes introuvable.', 404);
  await authorizeHuman(params.actor, action);

  const target: HermesActionStatus = params.decision === 'approve' ? 'APPROVED' : 'REJECTED';
  if (!canTransitionHermesAction(action.status, target)) {
    throw new HermesError('INVALID_TRANSITION', `Transition ${action.status} → ${target} refusée.`, 409);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const res = await tx.execute(
      `UPDATE hermes_actions SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = ?`,
      [target, params.actor.id, new Date().toISOString(), params.note?.slice(0, 500) ?? null, action.id, action.status]
    );
    if (res.rowCount === 0) throw new HermesError('CONFLICT', 'Action déjà traitée.', 409);
    await writeAuditLog({
      actorUserId: params.actor.id,
      actorRole: params.actor.role,
      action: target === 'APPROVED' ? 'HERMES_ACTION_APPROVED' : 'HERMES_ACTION_REJECTED',
      resourceType: 'hermes_action',
      resourceId: action.id,
      ipAddress: params.ipAddress ?? null,
      details: { caseId: action.caseId, actionType: action.actionType },
      client: tx,
    });
  });
  return (await getHermesAction(action.id))!;
}

// ---------------------------------------------------------------------------------------
// Execution (after human approval). Fixed templates only: never model-written free text.
// ---------------------------------------------------------------------------------------

async function buildReminderText(tx: DbClient, action: HermesAction): Promise<string | null> {
  const codes = Array.isArray(action.payload.requirementCodes) ? (action.payload.requirementCodes as unknown[]).map(String) : [];
  const rows = await tx.queryAll<{ code: string; title: string; status: string }>(
    'SELECT code, title, status FROM document_requirements WHERE case_id = ?',
    [action.caseId]
  );
  const rejectedOnly = action.payload.template === 'REJECTED_DOC';
  const stillMissing = rows.filter(
    (r) => codes.includes(r.code) && (rejectedOnly ? r.status === 'REJECTED' : r.status === 'MISSING' || r.status === 'REJECTED')
  );
  if (stillMissing.length === 0) return null;
  const titles = stillMissing.map((r) => r.title).join(', ');
  if (rejectedOnly) {
    return `Rappel : ${stillMissing.length} document(s) ont été refusés et doivent être de nouveau transmis : ${titles}.`;
  }
  return `Rappel : il manque encore ${stillMissing.length} document(s) pour finaliser votre dossier : ${titles}.`;
}

export async function executeAction(params: {
  id: string;
  actor: AuthzActor;
  ipAddress?: string | null;
}): Promise<HermesAction> {
  const action = await getHermesAction(params.id);
  if (!action) throw new HermesError('NOT_FOUND', 'Action Hermes introuvable.', 404);
  await authorizeHuman(params.actor, action);
  if (action.status !== 'APPROVED') {
    throw new HermesError('NOT_APPROVED', 'Seule une action approuvée peut être exécutée.', 409);
  }
  if (!(await isHermesEnabled())) {
    throw new HermesError('HERMES_DISABLED', 'Hermes est désactivé : l’action approuvée reste en attente.', 409);
  }

  const db = getDb();
  try {
    await db.transaction(async (tx) => {
      if (action.actionType === 'REMINDER') {
        const text = await buildReminderText(tx, action);
        if (!text) throw new HermesError('NOTHING_TO_REMIND', 'Plus aucune pièce manquante : relance inutile.', 409);
        const c = await tx.queryOne<{ owner_user_id: string }>('SELECT owner_user_id FROM cases WHERE id = ?', [action.caseId]);
        const now = new Date().toISOString();
        let conv = await tx.queryOne<{ id: string }>('SELECT id FROM chatbot_conversations WHERE case_id = ? LIMIT 1', [action.caseId]);
        if (!conv) {
          const convId = `conv-${crypto.randomUUID().slice(0, 8)}`;
          await tx.execute('INSERT INTO chatbot_conversations (id, user_id, case_id, created_at) VALUES (?, ?, ?, ?)', [
            convId,
            c!.owner_user_id,
            action.caseId,
            now,
          ]);
          conv = { id: convId };
        }
        await tx.execute(
          'INSERT INTO chatbot_messages (id, conversation_id, case_id, sender_role, sender_name, body, is_reminder, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
          [`msg-${crypto.randomUUID().slice(0, 8)}`, conv.id, action.caseId, 'system', 'Relance', text, now]
        );
      }
      // CHECKLIST_REVIEW, DOCUMENT_FLAG and READY_FOR_INSTRUCTION are informational: approving
      // acknowledges them. They change no case state: validate-document, the transmission status
      // and the PDF visa all stay separate human actions.
      const res = await tx.execute(`UPDATE hermes_actions SET status = 'EXECUTED', executed_at = ?, error = NULL WHERE id = ? AND status = 'APPROVED'`, [
        new Date().toISOString(),
        action.id,
      ]);
      if (res.rowCount === 0) throw new HermesError('CONFLICT', 'Action déjà traitée.', 409);
      await writeAuditLog({
        actorUserId: params.actor.id,
        actorRole: params.actor.role,
        action: 'HERMES_ACTION_EXECUTED',
        resourceType: 'hermes_action',
        resourceId: action.id,
        ipAddress: params.ipAddress ?? null,
        details: { caseId: action.caseId, actionType: action.actionType },
        client: tx,
      });
    });
  } catch (err) {
    if (err instanceof HermesError && err.code === 'CONFLICT') throw err;
    const message = err instanceof Error ? err.message.slice(0, 300) : 'Erreur inconnue';
    await db.execute(`UPDATE hermes_actions SET status = 'FAILED', error = ? WHERE id = ? AND status = 'APPROVED'`, [message, action.id]);
    await writeAuditLog({
      actorUserId: params.actor.id,
      actorRole: params.actor.role,
      action: 'HERMES_ACTION_FAILED',
      resourceType: 'hermes_action',
      resourceId: action.id,
      details: { caseId: action.caseId, actionType: action.actionType, code: err instanceof HermesError ? err.code : 'ERROR' },
    });
    if (err instanceof HermesError) throw err;
    throw new HermesError('EXECUTION_FAILED', message, 500);
  }
  return (await getHermesAction(action.id))!;
}
