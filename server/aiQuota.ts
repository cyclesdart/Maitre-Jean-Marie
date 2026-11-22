import crypto from 'node:crypto';
import { getAiQuotaConfig } from './config';
import { getDb, type DbClient } from './db';
import { writeAuditLog } from './security';

export interface AiQuotaCheckResult {
  allowed: boolean;
  reservationId?: string;
  reason?: string;
  retryAfterSeconds?: number;
  dailyUsed: number;
  dailyLimit: number;
  monthlyUsed?: number;
  monthlyLimit?: number;
}

function hashIp(ip: string | undefined | null): string {
  const raw = ip || 'unknown';
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

function getUtcDayStartIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)).toISOString();
}

function getUtcMonthStartIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)).toISOString();
}

function secondsUntilNextUtcDay(): number {
  const now = new Date();
  const nextDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0));
  return Math.max(60, Math.ceil((nextDay.getTime() - now.getTime()) / 1000));
}

function computeEstimatedCostEur(promptTokens: number, outputTokens: number): number {
  return Number((((promptTokens * 0.15 + outputTokens * 0.6) / 1_000_000) * 0.92).toFixed(6));
}

async function insertQuotaUsageRow(
  db: DbClient,
  params: {
    id?: string;
    userId?: string | null;
    ipHash: string;
    caseId?: string | null;
    endpoint: string;
    model: string;
    promptTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    status: 'ALLOWED' | 'QUOTA_EXCEEDED' | 'ERROR';
    reservationState: 'RESERVED' | 'COMMITTED' | 'RELEASED';
  }
): Promise<string> {
  const id = params.id || `aiu-${crypto.randomUUID().slice(0, 8)}`;
  const promptTokens = Math.max(0, Number(params.promptTokens ?? 0));
  const outputTokens = Math.max(0, Number(params.outputTokens ?? 0));
  const totalTokens = Math.max(promptTokens + outputTokens, Number(params.totalTokens ?? 0));
  const estimatedCostEur = computeEstimatedCostEur(promptTokens, outputTokens);

  await db.execute(
    `INSERT INTO ai_usage_logs (
       id, user_id, ip_hash, case_id, endpoint, model,
       prompt_tokens, output_tokens, total_tokens, estimated_cost_eur,
       status, reservation_state, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.userId ?? null,
      params.ipHash,
      params.caseId ?? null,
      params.endpoint,
      params.model,
      promptTokens,
      outputTokens,
      totalTokens,
      estimatedCostEur,
      params.status,
      params.reservationState,
      new Date().toISOString(),
    ]
  );
  return id;
}

/**
 * Atomic, concurrency-safe quota check + slot reservation (S5).
 * Prevents TOCTOU race conditions under parallel Promise.all() bursts.
 */
export async function reserveAiQuotaSlot(params: {
  userId?: string | null;
  ip?: string | null;
  caseId?: string | null;
  endpoint: string;
}): Promise<AiQuotaCheckResult> {
  const cfg = getAiQuotaConfig();
  const db = getDb();
  const dayStart = getUtcDayStartIso();
  const monthStart = getUtcMonthStartIso();
  const ipHash = hashIp(params.ip);
  const lockKey = params.userId ? `aiq:u:${params.userId}` : `aiq:ip:${ipHash}`;

  let rejectedAuditAction: 'AI_QUOTA_EXCEEDED_DAILY' | 'AI_QUOTA_EXCEEDED_MONTHLY' | null = null;
  let rejectedDetails: Record<string, unknown> | undefined;

  const result = await db.transaction<AiQuotaCheckResult>(async (tx) => {
    if (tx.dialect === 'postgres') {
      await tx.execute('SELECT pg_advisory_xact_lock(hashtext(?))', [lockKey]);
    }

    if (params.userId) {
      const dailyRow = await tx.queryOne<{ cnt: number; tokens: number }>(
        `SELECT COUNT(*) as cnt, COALESCE(SUM(total_tokens), 0) as tokens
         FROM ai_usage_logs
         WHERE user_id = ?
           AND status = 'ALLOWED'
           AND reservation_state IN ('RESERVED', 'COMMITTED')
           AND created_at >= ?`,
        [params.userId, dayStart]
      );
      const monthlyRow = await tx.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) as cnt
         FROM ai_usage_logs
         WHERE user_id = ?
           AND status = 'ALLOWED'
           AND reservation_state IN ('RESERVED', 'COMMITTED')
           AND created_at >= ?`,
        [params.userId, monthStart]
      );

      const dailyUsed = Number(dailyRow?.cnt ?? 0);
      const dailyTokens = Number(dailyRow?.tokens ?? 0);
      const monthlyUsed = Number(monthlyRow?.cnt ?? 0);

      if (dailyUsed >= cfg.dailyUserLimit) {
        await insertQuotaUsageRow(tx, {
          userId: params.userId,
          ipHash,
          caseId: params.caseId,
          endpoint: params.endpoint,
          model: 'quota-guard',
          status: 'QUOTA_EXCEEDED',
          reservationState: 'RELEASED',
        });
        rejectedAuditAction = 'AI_QUOTA_EXCEEDED_DAILY';
        rejectedDetails = { dailyUsed, dailyLimit: cfg.dailyUserLimit, endpoint: params.endpoint };
        return {
          allowed: false,
          reason: `Quota IA quotidien atteint (${dailyUsed}/${cfg.dailyUserLimit} requêtes). Réessayez demain.`,
          retryAfterSeconds: secondsUntilNextUtcDay(),
          dailyUsed,
          dailyLimit: cfg.dailyUserLimit,
          monthlyUsed,
          monthlyLimit: cfg.monthlyUserLimit,
        };
      }

      if (monthlyUsed >= cfg.monthlyUserLimit) {
        await insertQuotaUsageRow(tx, {
          userId: params.userId,
          ipHash,
          caseId: params.caseId,
          endpoint: params.endpoint,
          model: 'quota-guard',
          status: 'QUOTA_EXCEEDED',
          reservationState: 'RELEASED',
        });
        rejectedAuditAction = 'AI_QUOTA_EXCEEDED_MONTHLY';
        rejectedDetails = { monthlyUsed, monthlyLimit: cfg.monthlyUserLimit, endpoint: params.endpoint };
        return {
          allowed: false,
          reason: `Quota IA mensuel atteint (${monthlyUsed}/${cfg.monthlyUserLimit} requêtes).`,
          retryAfterSeconds: 86400,
          dailyUsed,
          dailyLimit: cfg.dailyUserLimit,
          monthlyUsed,
          monthlyLimit: cfg.monthlyUserLimit,
        };
      }

      if (dailyTokens >= cfg.dailyUserTokenCap) {
        await insertQuotaUsageRow(tx, {
          userId: params.userId,
          ipHash,
          caseId: params.caseId,
          endpoint: params.endpoint,
          model: 'quota-guard',
          status: 'QUOTA_EXCEEDED',
          reservationState: 'RELEASED',
        });
        return {
          allowed: false,
          reason: `Plafond quotidien de jetons IA atteint (${dailyTokens}/${cfg.dailyUserTokenCap}).`,
          retryAfterSeconds: secondsUntilNextUtcDay(),
          dailyUsed,
          dailyLimit: cfg.dailyUserLimit,
          monthlyUsed,
          monthlyLimit: cfg.monthlyUserLimit,
        };
      }

      const reservationId = await insertQuotaUsageRow(tx, {
        userId: params.userId,
        ipHash,
        caseId: params.caseId,
        endpoint: params.endpoint,
        model: 'reserved-pending',
        status: 'ALLOWED',
        reservationState: 'RESERVED',
      });

      return {
        allowed: true,
        reservationId,
        dailyUsed: dailyUsed + 1,
        dailyLimit: cfg.dailyUserLimit,
        monthlyUsed: monthlyUsed + 1,
        monthlyLimit: cfg.monthlyUserLimit,
      };
    }

    // Anonymous visitor (public chatbot)
    const anonRow = await tx.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt
       FROM ai_usage_logs
       WHERE user_id IS NULL
         AND ip_hash = ?
         AND status = 'ALLOWED'
         AND reservation_state IN ('RESERVED', 'COMMITTED')
         AND created_at >= ?`,
      [ipHash, dayStart]
    );
    const dailyUsed = Number(anonRow?.cnt ?? 0);
    if (dailyUsed >= cfg.dailyAnonLimit) {
      await insertQuotaUsageRow(tx, {
        userId: null,
        ipHash,
        caseId: params.caseId,
        endpoint: params.endpoint,
        model: 'quota-guard',
        status: 'QUOTA_EXCEEDED',
        reservationState: 'RELEASED',
      });
      return {
        allowed: false,
        reason: `Limite quotidienne de questions IA atteinte pour visiteur anonyme (${dailyUsed}/${cfg.dailyAnonLimit}). Connectez-vous pour continuer.`,
        retryAfterSeconds: secondsUntilNextUtcDay(),
        dailyUsed,
        dailyLimit: cfg.dailyAnonLimit,
      };
    }

    const reservationId = await insertQuotaUsageRow(tx, {
      userId: null,
      ipHash,
      caseId: params.caseId,
      endpoint: params.endpoint,
      model: 'reserved-pending',
      status: 'ALLOWED',
      reservationState: 'RESERVED',
    });

    return {
      allowed: true,
      reservationId,
      dailyUsed: dailyUsed + 1,
      dailyLimit: cfg.dailyAnonLimit,
    };
  });

  if (rejectedAuditAction) {
    await writeAuditLog({
      actorUserId: params.userId ?? null,
      action: rejectedAuditAction,
      resourceType: 'ai_quota',
      ipAddress: params.ip,
      details: rejectedDetails,
      critical: false,
    });
  }

  return result;
}

export async function finalizeAiQuotaReservation(params: {
  reservationId: string;
  model: string;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}): Promise<void> {
  const promptTokens = Math.max(0, Number(params.promptTokens ?? 0));
  const outputTokens = Math.max(0, Number(params.outputTokens ?? 0));
  const totalTokens = Math.max(promptTokens + outputTokens, Number(params.totalTokens ?? 0));
  const estimatedCostEur = computeEstimatedCostEur(promptTokens, outputTokens);

  await getDb().execute(
    `UPDATE ai_usage_logs
     SET model = ?,
         prompt_tokens = ?,
         output_tokens = ?,
         total_tokens = ?,
         estimated_cost_eur = ?,
         status = 'ALLOWED',
         reservation_state = 'COMMITTED'
     WHERE id = ?`,
    [params.model, promptTokens, outputTokens, totalTokens, estimatedCostEur, params.reservationId]
  );
}

export async function releaseAiQuotaReservation(reservationId: string, model = 'error-released'): Promise<void> {
  await getDb().execute(
    `UPDATE ai_usage_logs
     SET model = ?,
         status = 'ERROR',
         reservation_state = 'RELEASED'
     WHERE id = ?`,
    [model, reservationId]
  );
}

export async function checkAiQuota(params: {
  userId?: string | null;
  ip?: string | null;
  endpoint: string;
}): Promise<AiQuotaCheckResult> {
  const cfg = getAiQuotaConfig();
  const db = getDb();
  const dayStart = getUtcDayStartIso();
  const monthStart = getUtcMonthStartIso();
  const ipHash = hashIp(params.ip);

  if (params.userId) {
    const dailyRow = await db.queryOne<{ cnt: number; tokens: number }>(
      `SELECT COUNT(*) as cnt, COALESCE(SUM(total_tokens), 0) as tokens
       FROM ai_usage_logs
       WHERE user_id = ? AND status = 'ALLOWED' AND reservation_state IN ('RESERVED', 'COMMITTED') AND created_at >= ?`,
      [params.userId, dayStart]
    );
    const monthlyRow = await db.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt
       FROM ai_usage_logs
       WHERE user_id = ? AND status = 'ALLOWED' AND reservation_state IN ('RESERVED', 'COMMITTED') AND created_at >= ?`,
      [params.userId, monthStart]
    );
    const dailyUsed = Number(dailyRow?.cnt ?? 0);
    const dailyTokens = Number(dailyRow?.tokens ?? 0);
    const monthlyUsed = Number(monthlyRow?.cnt ?? 0);
    if (dailyUsed >= cfg.dailyUserLimit || monthlyUsed >= cfg.monthlyUserLimit || dailyTokens >= cfg.dailyUserTokenCap) {
      return {
        allowed: false,
        reason: 'Quota IA atteint.',
        retryAfterSeconds: secondsUntilNextUtcDay(),
        dailyUsed,
        dailyLimit: cfg.dailyUserLimit,
        monthlyUsed,
        monthlyLimit: cfg.monthlyUserLimit,
      };
    }
    return {
      allowed: true,
      dailyUsed,
      dailyLimit: cfg.dailyUserLimit,
      monthlyUsed,
      monthlyLimit: cfg.monthlyUserLimit,
    };
  }

  const anonRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt
     FROM ai_usage_logs
     WHERE user_id IS NULL AND ip_hash = ? AND status = 'ALLOWED' AND reservation_state IN ('RESERVED', 'COMMITTED') AND created_at >= ?`,
    [ipHash, dayStart]
  );
  const dailyUsed = Number(anonRow?.cnt ?? 0);
  return {
    allowed: dailyUsed < cfg.dailyAnonLimit,
    dailyUsed,
    dailyLimit: cfg.dailyAnonLimit,
  };
}

export async function recordAiUsage(params: {
  userId?: string | null;
  ip?: string | null;
  caseId?: string | null;
  endpoint: string;
  model: string;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  status: 'ALLOWED' | 'QUOTA_EXCEEDED' | 'ERROR';
}): Promise<void> {
  await insertQuotaUsageRow(getDb(), {
    userId: params.userId,
    ipHash: hashIp(params.ip),
    caseId: params.caseId,
    endpoint: params.endpoint,
    model: params.model,
    promptTokens: params.promptTokens,
    outputTokens: params.outputTokens,
    totalTokens: params.totalTokens,
    status: params.status,
    reservationState: params.status === 'ALLOWED' ? 'COMMITTED' : 'RELEASED',
  });
}
