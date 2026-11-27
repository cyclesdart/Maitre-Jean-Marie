import { getDb, type DbClient } from '../db';
import { writeAuditLog } from '../security';

export const HERMES_ACTOR_ROLE = 'hermes';
const KILL_SWITCH_KEY = 'kill_switch';

/** Capability names that must never exist in the tool registry. Checked by tests and at load. */
export const HERMES_FORBIDDEN_TOOL_NAMES = [
  'update_transmission_status',
  'set_transmission_status',
  'transition_transmission_status',
  'validate_sale_proof',
  'declare_sale',
  'validate_document',
  'transmit_case',
  'delete_case',
  'update_permissions',
  'disable_kill_switch',
] as const;

/**
 * Seuil sous lequel le constat LOW_COMPLETENESS est justifié (score en direct, jamais la colonne stockée).
 * 85 = la frontière de recomputeCaseMetrics : en dessous, un dossier n'atteint pas VALIDATION_HUMAINE.
 * TODO(fondateur) : valeur de départ, à confirmer.
 */
export const LOW_COMPLETENESS_THRESHOLD = 85;

/**
 * Nombre maximal de refus INVALID_INPUT tolérés par run (le modèle reçoit le message et peut se corriger).
 * Au refus suivant, le run passe en failed avec INVALID_INPUT_LIMIT_REACHED.
 */
export const INVALID_INPUT_MAX_ATTEMPTS = 3;

export interface HermesLimits {
  maxSteps: number;
  maxToolCallsPerStep: number;
  reminderMinIntervalHours: number;
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * Starting values only. The founder must set the real bounds (including the minimum delay
 * between two reminders, which also needs legal review: RGPD, harassment).
 */
export function getHermesLimits(): HermesLimits {
  return {
    maxSteps: intEnv('HERMES_MAX_STEPS', 6, 1, 20),
    maxToolCallsPerStep: intEnv('HERMES_MAX_TOOL_CALLS_PER_STEP', 4, 1, 10),
    reminderMinIntervalHours: intEnv('HERMES_REMINDER_MIN_INTERVAL_HOURS', 168, 1, 24 * 90),
  };
}

export function isHermesEnvEnabled(): boolean {
  return process.env.HERMES_ENABLED?.trim().toLowerCase() === 'true';
}

export async function isKillSwitchOn(client?: DbClient): Promise<boolean> {
  const db = client ?? getDb();
  const row = await db.queryOne<{ value: string }>('SELECT value FROM hermes_settings WHERE key = ?', [KILL_SWITCH_KEY]);
  return row?.value === 'on';
}

/** Hermes runs only if HERMES_ENABLED=true (absent = disabled) AND the DB kill switch is off. */
export async function isHermesEnabled(client?: DbClient): Promise<boolean> {
  if (!isHermesEnvEnabled()) return false;
  return !(await isKillSwitchOn(client));
}

/** Admin-only (enforced by the route). Audited, fail-closed, same transaction. */
export async function setKillSwitch(params: {
  on: boolean;
  actorUserId: string;
  actorRole: string;
  ipAddress?: string | null;
}): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO hermes_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [KILL_SWITCH_KEY, params.on ? 'on' : 'off', params.actorUserId, new Date().toISOString()]
    );
    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: params.on ? 'HERMES_KILL_SWITCH_ON' : 'HERMES_KILL_SWITCH_OFF',
      resourceType: 'hermes',
      resourceId: KILL_SWITCH_KEY,
      ipAddress: params.ipAddress ?? null,
      client: tx,
    });
  });
}
