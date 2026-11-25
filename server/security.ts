import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../src/shared/types';
import { KNOWN_USER_ROLES } from './authz';
import { getRuntimeEnv, isStrictSecurityEnv, resolveSessionSecret } from './config';
import { getDb, type DbClient } from './db';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    fullName: string;
    role: UserRole;
    tokenVersion: number;
  };
}

let cachedProdOrDevSecret: string | null = null;

function getActiveSessionSecret(): string {
  // In test mode, always resolve directly so test suites can swap SESSION_SECRET safely
  if (getRuntimeEnv() === 'test') {
    return resolveSessionSecret();
  }
  if (!cachedProdOrDevSecret) {
    cachedProdOrDevSecret = resolveSessionSecret();
  }
  return cachedProdOrDevSecret;
}

export function resetSessionSecretCacheForTests(): void {
  cachedProdOrDevSecret = null;
}

const WEAK_PASSWORDS = new Set([
  'password',
  'password123',
  'password1234',
  '1234567890',
  '123456789012',
  'azertyuiop',
  'azerty123456',
  'qwertyuiop',
  'motdepasse',
  'motdepasse123',
  'admin123456',
  'patrimoine123',
]);

export function validatePasswordStrength(
  password: string,
  email?: string,
  fullName?: string
): { valid: boolean; reason?: string } {
  if (!password || typeof password !== 'string') {
    return { valid: false, reason: 'Le mot de passe est obligatoire.' };
  }
  if (password.length < 10) {
    return { valid: false, reason: 'Le mot de passe doit contenir au moins 10 caractères.' };
  }
  if (password.length > 128) {
    return { valid: false, reason: 'Le mot de passe ne doit pas dépasser 128 caractères.' };
  }
  const lower = password.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    return { valid: false, reason: 'Ce mot de passe est trop courant et interdit.' };
  }

  let classes = 0;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/[0-9]/.test(password)) classes += 1;
  if (/[^A-Za-z0-9]/.test(password)) classes += 1;

  // Allow either 3+ character classes at 10+ chars OR passphrase >= 14 chars with 2+ classes
  if (classes < 3 && !(password.length >= 14 && classes >= 2)) {
    return {
      valid: false,
      reason:
        'Le mot de passe doit combiner au moins 3 catégories (majuscule, minuscule, chiffre, caractère spécial) ou être une phrase secrète d’au moins 14 caractères.',
    };
  }

  if (email) {
    const localPart = email.split('@')[0]?.trim().toLowerCase();
    if (localPart && localPart.length >= 4 && lower.includes(localPart)) {
      return { valid: false, reason: 'Le mot de passe ne doit pas contenir votre adresse email.' };
    }
  }

  if (fullName) {
    const tokens = fullName
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 4);
    if (tokens.some((t) => lower.includes(t))) {
      return { valid: false, reason: 'Le mot de passe ne doit pas contenir votre nom ou prénom.' };
    }
  }

  return { valid: true };
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456, // 19 MiB OWASP recommendation
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPasswordWithUpgrade(
  password: string,
  stored: string
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!stored || !password) {
    return { valid: false, needsRehash: false };
  }

  if (stored.startsWith('$argon2')) {
    try {
      const ok = await argon2.verify(stored, password);
      if (!ok) return { valid: false, needsRehash: false };
      const needsRehash = !stored.startsWith('$argon2id$') || argon2.needsRehash(stored, { memoryCost: 19456, timeCost: 2 });
      return { valid: true, needsRehash };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // Legacy scrypt format (<saltHex>:<derivedHex>) — verify cleanly and trigger transparent migration to Argon2id
  const parts = stored.split(':');
  if (parts.length !== 2) return { valid: false, needsRehash: false };
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return { valid: false, needsRehash: false };
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return { valid: false, needsRehash: false };
    const ok = crypto.timingSafeEqual(derived, keyBuf);
    return { valid: ok, needsRehash: ok };
  } catch {
    return { valid: false, needsRehash: false };
  }
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const res = await verifyPasswordWithUpgrade(password, stored);
  return res.valid;
}

export function signSessionToken(payload: {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  tokenVersion?: number;
}): string {
  const secret = getActiveSessionSecret();
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 7; // 7 days
  const tv = Number(payload.tokenVersion ?? 1);
  const body = Buffer.from(
    JSON.stringify({
      id: payload.id,
      email: payload.email,
      fullName: payload.fullName,
      role: payload.role,
      tv,
      exp,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(
  token: string
): { id: string; email: string; fullName: string; role: UserRole; tokenVersion: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const secret = getActiveSessionSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    if (!parsed.id || !parsed.role) return null;
    return {
      id: String(parsed.id),
      email: String(parsed.email),
      fullName: String(parsed.fullName),
      role: parsed.role as UserRole,
      tokenVersion: Number(parsed.tv ?? 1),
    };
  } catch {
    return null;
  }
}

async function resolveVerifiedUserFromRequest(req: AuthenticatedRequest): Promise<AuthenticatedRequest['user'] | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const verified = verifySessionToken(token);
  if (!verified) return null;

  const dbUser = await getDb().queryOne<{
    id: string;
    email: string;
    full_name: string;
    role: string;
    token_version: number;
    deleted_at: string | null;
    disabled_at: string | null;
  }>('SELECT id, email, full_name, role, token_version, deleted_at, disabled_at FROM users WHERE id = ?', [verified.id]);

  if (!dbUser || dbUser.deleted_at || dbUser.disabled_at) {
    return null;
  }
  if (!KNOWN_USER_ROLES.has(dbUser.role as UserRole)) {
    return null;
  }
  if (Number(dbUser.token_version ?? 1) !== verified.tokenVersion) {
    return null;
  }

  return {
    id: String(dbUser.id),
    email: String(dbUser.email),
    fullName: String(dbUser.full_name),
    role: dbUser.role as UserRole,
    tokenVersion: Number(dbUser.token_version ?? 1),
  };
}

export async function attachOptionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await resolveVerifiedUserFromRequest(req);
    if (user) {
      req.user = user;
    }
  } catch {
    // Non-fatal on optional auth endpoints
  }
  next();
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await resolveVerifiedUserFromRequest(req);
    if (!user) {
      res.status(401).json({ error: 'Authentification requise ou session expirée.' });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    console.error('Auth verification error:', err);
    res.status(500).json({ error: 'Erreur lors de la vérification de session.' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    await requireAuth(req, res, () => {
      if (!req.user || !KNOWN_USER_ROLES.has(req.user.role) || !roles.includes(req.user.role)) {
        res.status(403).json({
          error: 'Accès refusé : droits insuffisants pour cette opération.',
        });
        return;
      }
      next();
    });
  };
}

// Brute-force login lockout (5 failed attempts -> 15 min lock)
export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

export function isLoginLocked(user: { locked_until?: string | null }): { locked: boolean; retryAfterSec?: number } {
  if (!user.locked_until) return { locked: false };
  const lockMs = new Date(user.locked_until).getTime();
  if (!Number.isFinite(lockMs) || lockMs <= Date.now()) {
    return { locked: false };
  }
  return { locked: true, retryAfterSec: Math.ceil((lockMs - Date.now()) / 1000) };
}

/**
 * Increments the failure counter in a single statement so concurrent failed attempts can never
 * read the same old count and overwrite each other's increment. Returns true only for the
 * attempt whose increment reached the threshold (or any later one while the count stays >= max).
 */
export async function recordFailedLoginAttempt(userId: string): Promise<boolean> {
  const lockedUntil = new Date(Date.now() + LOGIN_LOCKOUT_MS).toISOString();
  const db = getDb();
  // PostgreSQL resolves a CASE whose branches are all untyped (? / NULL) as text, which cannot be
  // assigned to the TIMESTAMPTZ column without an explicit cast.
  const lockParam = db.dialect === 'postgres' ? 'CAST(? AS TIMESTAMPTZ)' : '?';
  const row = await db.queryOne<{ failed_login_count: number }>(
    `UPDATE users
     SET failed_login_count = COALESCE(failed_login_count, 0) + 1,
         locked_until = CASE WHEN COALESCE(failed_login_count, 0) + 1 >= ? THEN ${lockParam} ELSE NULL END,
         updated_at = ?
     WHERE id = ?
     RETURNING failed_login_count`,
    [MAX_FAILED_LOGIN_ATTEMPTS, lockedUntil, new Date().toISOString(), userId]
  );
  return Number(row?.failed_login_count ?? 0) >= MAX_FAILED_LOGIN_ATTEMPTS;
}

export async function resetLoginFailures(userId: string): Promise<void> {
  await getDb().execute(
    'UPDATE users SET failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
    [new Date().toISOString(), userId]
  );
}

// Distributed database-backed rate limiter (with synchronous test epoch isolation)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
let rateLimitTestEpoch = 0;

function checkInMemoryRateLimit(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now > v.resetAt) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true };
  }
  if (bucket.count >= maxRequests) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  bucket.count += 1;
  return { allowed: true };
}

export function rateLimit(maxRequests: number, windowMs: number, scopeKey = 'global') {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const nextResetIso = new Date(now + windowMs).toISOString();
    const epochSuffix = getRuntimeEnv() === 'test' ? `:e${rateLimitTestEpoch}` : '';
    const key = `${req.ip || 'local'}:${scopeKey}:${req.baseUrl}${epochSuffix}`;

    try {
      const db = getDb();
      const decision = await db.transaction(async (tx) => {
        if (tx.dialect === 'postgres') {
          await tx.execute('SELECT pg_advisory_xact_lock(hashtext(?))', [`rl:${key}`]);
        }

        const existing = await tx.queryOne<{ window_reset_at: string; hit_count: number }>(
          'SELECT window_reset_at, hit_count FROM rate_limit_buckets WHERE bucket_key = ?',
          [key]
        );

        if (!existing || new Date(existing.window_reset_at).getTime() <= now) {
          await tx.execute(
            `INSERT INTO rate_limit_buckets (bucket_key, window_reset_at, hit_count, updated_at)
             VALUES (?, ?, 1, ?)
             ON CONFLICT (bucket_key) DO UPDATE SET
               window_reset_at = EXCLUDED.window_reset_at,
               hit_count = 1,
               updated_at = EXCLUDED.updated_at`,
            [key, nextResetIso, nowIso]
          );
          return { allowed: true as const };
        }

        const hits = Number(existing.hit_count ?? 0);
        if (hits >= maxRequests) {
          const resetMs = new Date(existing.window_reset_at).getTime();
          return {
            allowed: false as const,
            retryAfterSec: Math.max(1, Math.ceil((resetMs - now) / 1000)),
          };
        }

        await tx.execute('UPDATE rate_limit_buckets SET hit_count = hit_count + 1, updated_at = ? WHERE bucket_key = ?', [
          nowIso,
          key,
        ]);
        return { allowed: true as const };
      });

      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSec));
        res.status(429).json({ error: 'Trop de requêtes. Veuillez patienter avant de réessayer.' });
        return;
      }
      next();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingTable = /no such table|does not exist|relation .* does not exist/i.test(msg);
      if (missingTable && !isStrictSecurityEnv()) {
        const memDecision = checkInMemoryRateLimit(key, maxRequests, windowMs);
        if (!memDecision.allowed) {
          res.setHeader('Retry-After', String(memDecision.retryAfterSec ?? 1));
          res.status(429).json({ error: 'Trop de requêtes. Veuillez patienter avant de réessayer.' });
          return;
        }
        next();
        return;
      }
      console.error('Rate limit storage error:', err);
      res.status(503).json({ error: 'Service de limitation de débit indisponible.' });
    }
  };
}

export async function clearRateLimitBucketsForTests(): Promise<void> {
  rateBuckets.clear();
  rateLimitTestEpoch += 1;
  try {
    await getDb().execute('DELETE FROM rate_limit_buckets');
  } catch {
    // Ignore when called before test DB schema initialization
  }
}

export function sanitizeContentDispositionFilename(rawName: string): string {
  const cleaned = rawName
    .replace(/[\r\n"\\\/]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .trim();
  return cleaned.slice(0, 120) || 'document.pdf';
}

export function validateUploadedFileMagic(buffer: Buffer, mimeType: string, originalName: string): { valid: boolean; reason?: string } {
  if (buffer.length === 0) {
    return { valid: false, reason: 'Fichier vide rejeté.' };
  }
  if (buffer.length > 15 * 1024 * 1024) {
    return { valid: false, reason: 'Fichier supérieur à la limite de 15 Mo.' };
  }

  const lowerName = originalName.toLowerCase();
  const isPdf = mimeType === 'application/pdf' || lowerName.endsWith('.pdf');
  const isPng = mimeType === 'image/png' || lowerName.endsWith('.png');
  const isJpg = mimeType === 'image/jpeg' || lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg');

  if (!isPdf && !isPng && !isJpg) {
    return { valid: false, reason: 'Format non autorisé. Déposez un document PDF (ou image JPG/PNG).' };
  }

  if (isPdf) {
    const header = buffer.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      return { valid: false, reason: 'Signature PDF invalide (en-tête %PDF- manquant).' };
    }
  } else if (isPng) {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    if (!buffer.subarray(0, 4).equals(pngSig)) {
      return { valid: false, reason: 'Signature PNG invalide.' };
    }
  } else if (isJpg) {
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8) {
      return { valid: false, reason: 'Signature JPEG invalide.' };
    }
  }

  return { valid: true };
}

export async function writeAuditLog(params: {
  actorUserId?: string | null;
  actorRole?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  details?: Record<string, unknown>;
  critical?: boolean;
  client?: DbClient;
}): Promise<void> {
  const isCritical = params.critical !== false;
  const targetDb = params.client ?? getDb();
  try {
    await targetDb.execute(
      'INSERT INTO audit_logs (id, actor_user_id, actor_role, action, resource_type, resource_id, ip_address, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        `aud-${crypto.randomUUID().slice(0, 8)}`,
        params.actorUserId ?? null,
        params.actorRole ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? null,
        params.ipAddress ?? null,
        params.details ? JSON.stringify(params.details) : null,
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.error('Failed to write audit log:', err);
    if (isCritical) {
      throw new Error(
        `AUDIT_LOG_FAILURE: impossible de journaliser l'opération critique ${params.action} (${err instanceof Error ? err.message : 'erreur DB'}).`
      );
    }
  }
}
