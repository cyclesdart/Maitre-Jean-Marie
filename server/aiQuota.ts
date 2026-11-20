import crypto from 'node:crypto';
import { getAiQuotaConfig } from './config';
import { getDb } from './db';
import { writeAuditLog } from './security';

export interface AiQuotaCheckResult {
  allowed: boolean;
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
       WHERE user_id = ? AND status = 'ALLOWED' AND created_at >= ?`,
      [params.userId, dayStart]
    );
    const monthlyRow = await db.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt
       FROM ai_usage_logs
       WHERE user_id = ? AND status = 'ALLOWED' AND created_at >= ?`,
      [params.userId, monthStart]
    );

    const dailyUsed = Number(dailyRow?.cnt ?? 0);
    const dailyTokens = Number(dailyRow?.tokens ?? 0);
    const monthlyUsed = Number(monthlyRow?.cnt ?? 0);

    if (dailyUsed >= cfg.dailyUserLimit) {
      await recordAiUsage({
        userId: params.userId,
        ip: params.ip,
        endpoint: params.endpoint,
        model: 'quota-guard',
        status: 'QUOTA_EXCEEDED',
      });
      await writeAuditLog({
        actorUserId: params.userId,
        action: 'AI_QUOTA_EXCEEDED_DAILY',
        resourceType: 'ai_quota',
        ipAddress: params.ip,
        details: { dailyUsed, dailyLimit: cfg.dailyUserLimit, endpoint: params.endpoint },
      });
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
      await recordAiUsage({
        userId: params.userId,
        ip: params.ip,
        endpoint: params.endpoint,
        model: 'quota-guard',
        status: 'QUOTA_EXCEEDED',
      });
      await writeAuditLog({
        actorUserId: params.userId,
        action: 'AI_QUOTA_EXCEEDED_MONTHLY',
        resourceType: 'ai_quota',
        ipAddress: params.ip,
        details: { monthlyUsed, monthlyLimit: cfg.monthlyUserLimit, endpoint: params.endpoint },
      });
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
      await recordAiUsage({
        userId: params.userId,
        ip: params.ip,
        endpoint: params.endpoint,
        model: 'quota-guard',
        status: 'QUOTA_EXCEEDED',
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

    return {
      allowed: true,
      dailyUsed,
      dailyLimit: cfg.dailyUserLimit,
      monthlyUsed,
      monthlyLimit: cfg.monthlyUserLimit,
    };
  }

  // Anonymous visitor (public chatbot)
  const anonRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt
     FROM ai_usage_logs
     WHERE user_id IS NULL AND ip_hash = ? AND status = 'ALLOWED' AND created_at >= ?`,
    [ipHash, dayStart]
  );
  const dailyUsed = Number(anonRow?.cnt ?? 0);
  if (dailyUsed >= cfg.dailyAnonLimit) {
    await recordAiUsage({
      userId: null,
      ip: params.ip,
      endpoint: params.endpoint,
      model: 'quota-guard',
      status: 'QUOTA_EXCEEDED',
    });
    return {
      allowed: false,
      reason: `Limite quotidienne de questions IA atteinte pour visiteur anonyme (${dailyUsed}/${cfg.dailyAnonLimit}). Connectez-vous pour continuer.`,
      retryAfterSeconds: secondsUntilNextUtcDay(),
      dailyUsed,
      dailyLimit: cfg.dailyAnonLimit,
    };
  }

  return {
    allowed: true,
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
  const promptTokens = Math.max(0, Number(params.promptTokens ?? 0));
  const outputTokens = Math.max(0, Number(params.outputTokens ?? 0));
  const totalTokens = Math.max(promptTokens + outputTokens, Number(params.totalTokens ?? 0));
  // Approximate cost estimate in EUR for cost-monitoring telemetry
  const estimatedCostEur = Number((((promptTokens * 0.15 + outputTokens * 0.6) / 1_000_000) * 0.92).toFixed(6));

  await getDb().execute(
    `INSERT INTO ai_usage_logs (id, user_id, ip_hash, case_id, endpoint, model, prompt_tokens, output_tokens, total_tokens, estimated_cost_eur, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `aiu-${crypto.randomUUID().slice(0, 8)}`,
      params.userId ?? null,
      hashIp(params.ip),
      params.caseId ?? null,
      params.endpoint,
      params.model,
      promptTokens,
      outputTokens,
      totalTokens,
      estimatedCostEur,
      params.status,
      new Date().toISOString(),
    ]
  );
}
