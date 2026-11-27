import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import type {
  CaseTypeCode,
  MediaArticle,
  MediaVideo,
  NotificationCategory,
  SaleProofType,
  TerritoryCode,
  TransmissionStatus,
  UserRole,
  ValidationActor,
} from '../src/shared/types';
import {
  canTransitionTransmissionStatus,
  DEFAULT_ECONOMICS_ASSUMPTIONS,
  evaluateTransmissionReadiness,
  simulateScaleEconomics,
  validateSaleProofInput,
} from '../src/shared/workflow';
import { finalizeAiQuotaReservation, releaseAiQuotaReservation, reserveAiQuotaSlot } from './aiQuota';
import { AntivirusUnavailableError, pingClamav, scanBufferWithClamav } from './antivirus';
import { authorizeCaseAccess, getFacilitatorScope, KNOWN_USER_ROLES } from './authz';
import {
  getRgpdRetentionConfig,
  isDemoAuthEnabled,
  redactStorageErrorMessage,
} from './config';
import { decryptDocumentBuffer, encryptDocumentBuffer } from './cryptoEnvelope';
import { getDb } from './db';
import { registerDossierRoutes } from './dossierRoutes';
import { registerHermesRoutes } from './hermesRoutes';
import { registerSaleTrackingRoutes } from './saleTrackingRoutes';
import { analyzeUploadedDocument, answerPatrimonialQuestion } from './gemini';
import { listCrossReferencesForCase, reconcileCaseDocuments, reviewCrossReference } from './documentReconciliation';
import { integrationRegistry } from './integrations';
import {
  createArticle,
  createVideo,
  deleteArticle,
  deleteVideo,
  getMediaEditorialHistory,
  listAllArticlesForAdmin,
  listAllVideosForAdmin,
  transitionArticleStatus,
  transitionVideoStatus,
  updateArticleMetadata,
  updateVideoMetadata,
  type MediaActor,
} from './mediaWorkflow';
import {
  buildNotificationDedupKey,
  countUnreadNotifications,
  createNotification,
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationReadState,
  type NotificationStatusFilter,
} from './notifications';
import { exportObservatoireCsv, getDetailedObservatoireStats, getPublicObservatoireStats } from './observatory';
import { runControlledOrphanCleanup } from './orphanCleanup';
import {
  createCaseFromDiagnostic,
  getCaseDetail,
  getTransmissionHistoryForCase,
  listCasesForActor,
  listMediaArticles,
  listMediaVideos,
  recomputeCaseMetrics,
  recordTransmissionStatusHistory,
  retrieveRagSources,
} from './repository';
import {
  attachOptionalAuth,
  type AuthenticatedRequest,
  hashPassword,
  isLoginLocked,
  rateLimit,
  recordFailedLoginAttempt,
  requireAuth,
  requireRole,
  resetLoginFailures,
  sanitizeContentDispositionFilename,
  signSessionToken,
  validatePasswordStrength,
  validateUploadedFileMagic,
  verifyPasswordWithUpgrade,
  writeAuditLog,
} from './security';
import {
  buildDocumentStorageKey,
  checkStorageHealth,
  generatePresignedDownloadUrl,
  getEncryptedObject,
  putEncryptedObject,
} from './storage';
import {
  compensateUploadedObject,
  enqueueStorageOperations,
  listStorageOperationsSummary,
  runStorageOutboxWorker,
  summarizeStorageOperationsByIds,
  type EnqueueStorageOperationInput,
  type StorageOperationStatus,
} from './storageOutbox';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

class TransmissionStatusConflictError extends Error {}

function wrapAsyncHandler(fn: unknown): unknown {
  if (typeof fn !== 'function') return fn;
  if (fn.length >= 4) return fn; // Preserve Express error middleware (err, req, res, next)
  return function wrappedHandler(this: unknown, req: express.Request, res: express.Response, next: express.NextFunction) {
    try {
      const result = (fn as express.RequestHandler).call(this, req, res, next) as unknown;
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch(next);
      }
      return result;
    } catch (err) {
      next(err);
      return undefined;
    }
  };
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const orig = router[method].bind(router) as (...args: unknown[]) => express.Router;
    (router as unknown as Record<string, (...args: unknown[]) => express.Router>)[method] = (
      pathArg: unknown,
      ...handlers: unknown[]
    ) => orig(pathArg, ...handlers.map(wrapAsyncHandler));
  }
  router.use(express.json({ limit: '2mb' }));
  router.use(rateLimit(180, 60_000, 'api-global'));

  // Health & Dependency Readiness (no secrets exposed)
  router.get('/health', async (_req, res) => {
    const dbOk = await getDb().healthCheck();
    const [storageHealth, clamavHealth] = await Promise.all([checkStorageHealth(), pingClamav()]);
    const aiConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      db: dbOk,
      dialect: getDb().dialect,
      storage: storageHealth,
      clamav: clamavHealth,
      aiConfigured,
      demoModeEnabled: isDemoAuthEnabled(),
    });
  });

  // ---------------------------------------------------------------------------
  // 1. AUTH & RGPD (/api/v1/users)
  // ---------------------------------------------------------------------------
  router.post('/users/register', rateLimit(15, 60_000, 'auth-register'), async (req, res) => {
    try {
      const { email, password, fullName, territory, consentAccepted } = req.body ?? {};
      if (!email || !password || !fullName) {
        res.status(400).json({ error: 'Nom complet, email et mot de passe sont obligatoires.' });
        return;
      }
      if (!consentAccepted) {
        res.status(400).json({ error: 'Le consentement RGPD explicite pour le traitement préparatoire du dossier est requis.' });
        return;
      }

      const cleanEmail = String(email).trim().toLowerCase();
      const cleanName = String(fullName).trim();
      const pwdCheck = validatePasswordStrength(String(password), cleanEmail, cleanName);
      if (!pwdCheck.valid) {
        res.status(400).json({ error: pwdCheck.reason });
        return;
      }

      const db = getDb();
      const existing = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [cleanEmail]);
      if (existing) {
        res.status(409).json({ error: 'Un compte existe déjà avec cette adresse email.' });
        return;
      }

      const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
      const now = new Date().toISOString();
      const cleanTerritory = (territory || 'Guadeloupe') as TerritoryCode;
      const passwordHash = await hashPassword(String(password));

      await db.transaction(async (tx) => {
        await tx.execute(
          'INSERT INTO users (id, email, password_hash, full_name, role, territory, token_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
          [userId, cleanEmail, passwordHash, cleanName, 'user', cleanTerritory, now, now]
        );
        await tx.execute(
          'INSERT INTO profiles (user_id, preferred_territory, updated_at) VALUES (?, ?, ?)',
          [userId, cleanTerritory, now]
        );
        await tx.execute(
          'INSERT INTO consent_records (id, user_id, purpose, granted, policy_version, recorded_at) VALUES (?, ?, ?, 1, ?, ?)',
          [`cons-${crypto.randomUUID().slice(0, 8)}`, userId, 'Préparation documentaire & facilitation patrimoniale', 'v1.0-2026', now]
        );
        await writeAuditLog({
          actorUserId: userId, actorRole: 'user', action: 'USER_REGISTERED',
          resourceType: 'user', resourceId: userId, ipAddress: req.ip, client: tx,
        });
      });

      const token = signSessionToken({ id: userId, email: cleanEmail, fullName: cleanName, role: 'user', tokenVersion: 1 });
      res.status(201).json({
        id: userId,
        email: cleanEmail,
        fullName: cleanName,
        role: 'user',
        territory: cleanTerritory,
        token,
      });
    } catch (err) {
      console.error('Register error:', err);
      res.status(500).json({ error: 'Erreur lors de la création du compte.' });
    }
  });

  router.post('/users/login', rateLimit(20, 60_000, 'auth-login'), async (req, res) => {
    try {
      const { email, password } = req.body ?? {};
      if (!email || !password) {
        res.status(400).json({ error: 'Email et mot de passe requis.' });
        return;
      }
      const cleanEmail = String(email).trim().toLowerCase();
      const db = getDb();
      const user = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM users WHERE email = ? AND deleted_at IS NULL',
        [cleanEmail]
      );

      if (!user) {
        res.status(401).json({ error: 'Identifiants invalides.' });
        return;
      }

      if (user.disabled_at) {
        await writeAuditLog({
          actorUserId: String(user.id),
          actorRole: String(user.role),
          action: 'USER_LOGIN_DISABLED_BLOCKED',
          resourceType: 'user',
          resourceId: String(user.id),
          ipAddress: req.ip,
        });
        res.status(403).json({ error: 'Ce compte a été désactivé par l’administrateur.' });
        return;
      }

      if (!KNOWN_USER_ROLES.has(String(user.role) as UserRole)) {
        res.status(403).json({ error: 'Rôle utilisateur non autorisé.' });
        return;
      }

      const lockState = isLoginLocked({ locked_until: user.locked_until ? String(user.locked_until) : null });
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSec ?? 900));
        res.status(429).json({
          error: `Compte temporairement verrouillé suite à plusieurs échecs de connexion. Réessayez dans ${Math.ceil(
            (lockState.retryAfterSec ?? 900) / 60
          )} min.`,
        });
        return;
      }

      const authCheck = await verifyPasswordWithUpgrade(String(password), String(user.password_hash));
      if (!authCheck.valid) {
        const lockedNow = await recordFailedLoginAttempt(String(user.id));
        await writeAuditLog({
          actorUserId: String(user.id),
          actorRole: String(user.role),
          action: lockedNow ? 'USER_LOGIN_LOCKED' : 'USER_LOGIN_FAILED',
          resourceType: 'user',
          resourceId: String(user.id),
          ipAddress: req.ip,
        });
        if (lockedNow) {
          res.status(429).json({
            error: 'Trop de tentatives infructueuses. Compte verrouillé pendant 15 minutes.',
          });
          return;
        }
        res.status(401).json({ error: 'Identifiants invalides.' });
        return;
      }

      await resetLoginFailures(String(user.id));

      // Transparent upgrade from legacy scrypt to Argon2id
      if (authCheck.needsRehash) {
        const upgradedHash = await hashPassword(String(password));
        await db.transaction(async (tx) => {
          await tx.execute('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
            upgradedHash,
            new Date().toISOString(),
            String(user.id),
          ]);
          await writeAuditLog({
            actorUserId: String(user.id),
            actorRole: String(user.role),
            action: 'PASSWORD_REHASHED_ARGON2ID',
            resourceType: 'user',
            resourceId: String(user.id),
            ipAddress: req.ip,
            client: tx,
          });
        });
      }

      const tokenVersion = Number(user.token_version ?? 1);
      const session = {
        id: String(user.id),
        email: String(user.email),
        fullName: String(user.full_name),
        role: user.role as UserRole,
        territory: String(user.territory || 'Guadeloupe'),
        token: signSessionToken({
          id: String(user.id),
          email: String(user.email),
          fullName: String(user.full_name),
          role: user.role as UserRole,
          tokenVersion,
        }),
      };

      await writeAuditLog({
        actorUserId: session.id,
        actorRole: session.role,
        action: 'USER_LOGIN',
        resourceType: 'user',
        resourceId: session.id,
        ipAddress: req.ip,
      });

      res.json(session);
    } catch (err) {
      console.error('Login error:', err);
      res.status(500).json({ error: 'Erreur lors de la connexion.' });
    }
  });

  // Strictly locked in production and off by default unless ENABLE_DEMO_AUTH="true" in non-prod
  router.post('/users/demo-session', async (req, res) => {
    if (!isDemoAuthEnabled()) {
      await writeAuditLog({
        action: 'DEMO_SESSION_BLOCKED',
        resourceType: 'auth',
        ipAddress: req.ip,
        details: { requestedUserId: String(req.body?.userId || '') },
      });
      res.status(403).json({
        error: 'Les sessions de démonstration sont définitivement verrouillées dans cet environnement.',
      });
      return;
    }

    const { userId } = req.body ?? {};
    const target = await getDb().queryOne<Record<string, unknown>>(
      'SELECT * FROM users WHERE id = ? AND deleted_at IS NULL',
      [String(userId || 'user-nadia')]
    );
    if (!target) {
      res.status(404).json({ error: 'Profil de démonstration introuvable.' });
      return;
    }
    if (target.disabled_at || !KNOWN_USER_ROLES.has(String(target.role) as UserRole)) {
      res.status(403).json({ error: 'Ce profil de démonstration est désactivé ou non autorisé.' });
      return;
    }

    const session = {
      id: String(target.id),
      email: String(target.email),
      fullName: String(target.full_name),
      role: target.role as UserRole,
      territory: String(target.territory || 'Guadeloupe'),
      token: signSessionToken({
        id: String(target.id),
        email: String(target.email),
        fullName: String(target.full_name),
        role: target.role as UserRole,
        tokenVersion: Number(target.token_version ?? 1),
      }),
    };

    await writeAuditLog({
      actorUserId: session.id,
      actorRole: session.role,
      action: 'DEMO_SESSION_ISSUED',
      resourceType: 'auth',
      resourceId: session.id,
      ipAddress: req.ip,
    });
    res.json(session);
  });

  router.post('/users/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    await getDb().transaction(async (tx) => {
      await tx.execute('UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?', [
        new Date().toISOString(),
        req.user!.id,
      ]);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'USER_LOGOUT_TOKEN_REVOKED',
        resourceType: 'user',
        resourceId: req.user!.id,
        ipAddress: req.ip,
        client: tx,
      });
    });
    res.json({ ok: true });
  });

  router.get('/users/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = await db.queryOne<Record<string, unknown>>(
      'SELECT id, email, full_name, role, territory, phone, created_at, updated_at, anonymized_at, retention_until FROM users WHERE id = ?',
      [req.user!.id]
    );
    const profile = await db.queryOne<Record<string, unknown>>('SELECT * FROM profiles WHERE user_id = ?', [req.user!.id]);
    await writeAuditLog({
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'RGPD_ACCESS_PROFILE',
      resourceType: 'user',
      resourceId: req.user!.id,
      ipAddress: req.ip,
    });
    res.json({ user, profile });
  });

  router.patch('/users/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { fullName, territory, phone, city, notes } = req.body ?? {};
      const db = getDb();
      const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', [
        req.user!.id,
      ]);
      if (!existing) {
        res.status(404).json({ error: 'Compte introuvable.' });
        return;
      }

      const nextName = fullName !== undefined ? String(fullName).trim() : String(existing.full_name);
      if (!nextName || nextName.length < 2) {
        res.status(400).json({ error: 'Le nom complet doit contenir au moins 2 caractères.' });
        return;
      }
      const nextTerritory = territory !== undefined ? String(territory).trim() : String(existing.territory || 'Guadeloupe');
      const nextPhone = phone !== undefined ? (String(phone).trim() || null) : (existing.phone ? String(existing.phone) : null);
      const now = new Date().toISOString();

      await db.transaction(async (tx) => {
        await tx.execute('UPDATE users SET full_name = ?, territory = ?, phone = ?, updated_at = ? WHERE id = ?', [
          nextName,
          nextTerritory,
          nextPhone,
          now,
          req.user!.id,
        ]);

        const existingProfile = await tx.queryOne<{ user_id: string }>('SELECT user_id FROM profiles WHERE user_id = ?', [
          req.user!.id,
        ]);
        if (existingProfile) {
          await tx.execute(
            'UPDATE profiles SET preferred_territory = ?, city = COALESCE(?, city), notes = COALESCE(?, notes), updated_at = ? WHERE user_id = ?',
            [
              nextTerritory,
              city !== undefined ? String(city).trim() : null,
              notes !== undefined ? String(notes).trim() : null,
              now,
              req.user!.id,
            ]
          );
        } else {
          await tx.execute(
            'INSERT INTO profiles (user_id, preferred_territory, city, notes, updated_at) VALUES (?, ?, ?, ?, ?)',
            [req.user!.id, nextTerritory, city ? String(city).trim() : null, notes ? String(notes).trim() : null, now]
          );
        }

        await tx.execute(
          `INSERT INTO rgpd_requests (id, user_id, request_type, status, details_json, requested_at, processed_at)
           VALUES (?, ?, 'RECTIFICATION', 'COMPLETED', ?, ?, ?)`,
          [
            `rgpd-${crypto.randomUUID().slice(0, 8)}`,
            req.user!.id,
            JSON.stringify({ updatedFields: ['fullName', 'territory', 'phone', 'city', 'notes'].filter((k) => req.body?.[k] !== undefined) }),
            now,
            now,
          ]
        );
        await writeAuditLog({
          actorUserId: req.user!.id, actorRole: req.user!.role, action: 'RGPD_RECTIFICATION',
          resourceType: 'user', resourceId: req.user!.id, ipAddress: req.ip, client: tx,
        });
      });

      const updatedUser = await db.queryOne<Record<string, unknown>>(
        'SELECT id, email, full_name, role, territory, phone, updated_at FROM users WHERE id = ?',
        [req.user!.id]
      );
      const updatedProfile = await db.queryOne<Record<string, unknown>>('SELECT * FROM profiles WHERE user_id = ?', [
        req.user!.id,
      ]);
      res.json({
        user: updatedUser,
        profile: updatedProfile,
        sessionUpdate: {
          fullName: nextName,
          territory: nextTerritory as TerritoryCode,
        },
      });
    } catch (err) {
      console.error('RGPD rectification error:', err);
      res.status(500).json({ error: 'Erreur lors de la mise à jour du profil.' });
    }
  });

  router.post('/users/me/password', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { currentPassword, newPassword } = req.body ?? {};
      if (!currentPassword || !newPassword) {
        res.status(400).json({ error: 'Mot de passe actuel et nouveau mot de passe requis.' });
        return;
      }

      const db = getDb();
      const user = await db.queryOne<Record<string, unknown>>('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', [
        req.user!.id,
      ]);
      if (!user) {
        res.status(404).json({ error: 'Compte introuvable.' });
        return;
      }

      const currentOk = await verifyPasswordWithUpgrade(String(currentPassword), String(user.password_hash));
      if (!currentOk.valid) {
        res.status(401).json({ error: 'Mot de passe actuel incorrect.' });
        return;
      }

      const strength = validatePasswordStrength(String(newPassword), String(user.email), String(user.full_name));
      if (!strength.valid) {
        res.status(400).json({ error: strength.reason });
        return;
      }

      const newHash = await hashPassword(String(newPassword));
      const nextTv = Number(user.token_version ?? 1) + 1;
      const now = new Date().toISOString();

      await db.transaction(async (tx) => {
        await tx.execute('UPDATE users SET password_hash = ?, token_version = ?, updated_at = ? WHERE id = ?', [
          newHash,
          nextTv,
          now,
          req.user!.id,
        ]);
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'USER_PASSWORD_CHANGED',
          resourceType: 'user',
          resourceId: req.user!.id,
          ipAddress: req.ip,
          client: tx,
        });
      });

      const freshToken = signSessionToken({
        id: String(user.id),
        email: String(user.email),
        fullName: String(user.full_name),
        role: user.role as UserRole,
        tokenVersion: nextTv,
      });
      res.json({ ok: true, token: freshToken });
    } catch (err) {
      console.error('Password change error:', err);
      res.status(500).json({ error: 'Erreur lors du changement de mot de passe.' });
    }
  });

  router.get('/users/me/rgpd-export', requireAuth, async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = await db.queryOne<Record<string, unknown>>(
      'SELECT id, email, full_name, role, territory, phone, created_at, updated_at, anonymized_at, retention_until FROM users WHERE id = ?',
      [req.user!.id]
    );
    const profile = await db.queryOne<Record<string, unknown>>('SELECT * FROM profiles WHERE user_id = ?', [req.user!.id]);
    const consents = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM consent_records WHERE user_id = ? ORDER BY recorded_at DESC',
      [req.user!.id]
    );
    const ownedCases = await db.queryAll<{ id: string }>('SELECT id FROM cases WHERE owner_user_id = ?', [req.user!.id]);
    const cases: unknown[] = [];
    for (const c of ownedCases) {
      const detail = await getCaseDetail(c.id);
      if (detail) cases.push(detail);
    }

    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO rgpd_requests (id, user_id, request_type, status, details_json, requested_at, processed_at)
       VALUES (?, ?, 'EXPORT', 'COMPLETED', ?, ?, ?)`,
      [
        `rgpd-${crypto.randomUUID().slice(0, 8)}`,
        req.user!.id,
        JSON.stringify({ casesCount: cases.length }),
        now,
        now,
      ]
    );

    const rgpdHistory = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM rgpd_requests WHERE user_id = ? ORDER BY requested_at DESC',
      [req.user!.id]
    );

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'RGPD_EXPORT_REQUESTED',
      resourceType: 'user',
      resourceId: req.user!.id,
      ipAddress: req.ip,
    });

    const retentionCfg = getRgpdRetentionConfig();
    res.json({
      exportedAt: now,
      legalHoldYears: retentionCfg.legalHoldYears,
      legalHoldBasis: retentionCfg.legalHoldBasis,
      retentionPolicy: `Les dossiers non transmis peuvent être effacés immédiatement. Les dossiers déjà transmis à un officier public ou notaire font l’objet d’une conservation probatoire configurable (${retentionCfg.legalHoldYears} ans — ${retentionCfg.legalHoldBasis}) avec anonymisation du profil.`,
      user,
      profile,
      consents,
      cases,
      rgpdHistory,
    });
  });

  async function handleRgpdErasure(req: AuthenticatedRequest, res: express.Response): Promise<void> {
    try {
      const db = getDb();
      const userId = req.user!.id;
      const now = new Date();
      const nowIso = now.toISOString();

      const retentionCfg = getRgpdRetentionConfig();
      const retentionUntilIso = new Date(
        now.getTime() + retentionCfg.legalHoldYears * 365 * 24 * 3600 * 1000
      ).toISOString();
      const anonymizedEmail = `anonymized+${userId.replace(/[^a-zA-Z0-9_-]/g, '')}@rgpd.local`;
      const rgpdRequestId = `rgpd-${crypto.randomUUID().slice(0, 8)}`;

      const txOutcome = await db.transaction(async (tx) => {
        const transmittedCases = await tx.queryAll<{ id: string; reference: string }>(
          `SELECT DISTINCT c.id, c.reference
           FROM cases c
           JOIN transmissions t ON t.case_id = c.id
           WHERE c.owner_user_id = ?`,
          [userId]
        );

        const transmittedCaseIds = new Set(transmittedCases.map((c) => c.id));
        const allOwnedCases = await tx.queryAll<{ id: string }>('SELECT id FROM cases WHERE owner_user_id = ?', [userId]);
        const draftCaseIds = allOwnedCases.filter((c) => !transmittedCaseIds.has(c.id)).map((c) => c.id);

        const docsToDelete: Array<{
          id: string;
          case_id: string;
          storage_backend: string;
          storage_key: string | null;
          storage_path: string;
        }> = [];
        for (const cid of draftCaseIds) {
          const docs = await tx.queryAll<{
            id: string;
            case_id: string;
            storage_backend: string;
            storage_key: string | null;
            storage_path: string;
          }>(
            'SELECT id, case_id, storage_backend, storage_key, storage_path FROM documents WHERE case_id = ? AND deleted_at IS NULL',
            [cid]
          );
          docsToDelete.push(...docs);
        }

        // Collect all keys belonging to active/retained documents outside these draft docs (e.g. transmitted cases)
        const protectedRows = await tx.queryAll<{ storage_key: string | null; storage_path: string | null }>(
          `SELECT storage_key, storage_path
           FROM documents
           WHERE (deleted_at IS NULL OR retention_until IS NOT NULL)
             AND case_id NOT IN (${draftCaseIds.length > 0 ? draftCaseIds.map(() => '?').join(', ') : "''"})`,
          draftCaseIds
        );
        const protectedKeys = new Set<string>();
        for (const row of protectedRows) {
          if (row.storage_key) protectedKeys.add(String(row.storage_key));
          if (row.storage_path) protectedKeys.add(String(row.storage_path));
        }

        // Soft-delete draft documents and update retained documents BEFORE collecting outbox targets
        for (const d of docsToDelete) {
          await tx.execute('UPDATE documents SET deleted_at = ? WHERE id = ?', [nowIso, d.id]);
        }
        for (const cid of transmittedCases.map((c) => c.id)) {
          await tx.execute('UPDATE documents SET retention_until = ? WHERE case_id = ?', [retentionUntilIso, cid]);
        }

        const outboxInputs: EnqueueStorageOperationInput[] = [];
        for (const d of docsToDelete) {
          if (!d.storage_backend || d.storage_backend === 'seed') continue;
          const primaryKey = d.storage_key || d.storage_path;
          if (primaryKey && !protectedKeys.has(primaryKey)) {
            outboxInputs.push({
              operationType: 'DELETE_OBJECT',
              backend: d.storage_backend,
              storageKey: primaryKey,
              documentId: d.id,
              caseId: d.case_id,
              rgpdRequestId,
              reason: transmittedCases.length > 0 ? 'RGPD_ERASURE_DRAFT_DOCUMENTS' : 'RGPD_ERASURE_FULL',
              now,
            });
          }

          const versions = await tx.queryAll<{
            storage_backend: string;
            storage_key: string | null;
            storage_path: string;
          }>(
            'SELECT storage_backend, storage_key, storage_path FROM document_versions WHERE document_id = ?',
            [d.id]
          );
          for (const ver of versions) {
            if (!ver.storage_backend || ver.storage_backend === 'seed') continue;
            const verKey = ver.storage_key || ver.storage_path;
            if (verKey && !protectedKeys.has(verKey)) {
              outboxInputs.push({
                operationType: 'DELETE_OBJECT',
                backend: ver.storage_backend,
                storageKey: verKey,
                documentId: d.id,
                caseId: d.case_id,
                rgpdRequestId,
                reason: transmittedCases.length > 0 ? 'RGPD_ERASURE_DRAFT_VERSION' : 'RGPD_ERASURE_VERSION',
                now,
              });
            }
          }
        }

        const queuedOps = await enqueueStorageOperations(tx, outboxInputs);
        const initialPhysicalStatus = queuedOps.length === 0 ? 'COMPLETED' : 'PENDING';

        if (transmittedCases.length > 0) {
          const holdReason = `Conservation probatoire configurable (${retentionCfg.legalHoldYears} ans — ${retentionCfg.legalHoldBasis}) : dossier(s) transmis au professionnel (${transmittedCases
            .map((c) => c.reference)
            .join(', ')}).`;

          await tx.execute(
            `UPDATE users
             SET email = ?, full_name = 'Utilisateur anonymisé (RGPD)', phone = NULL,
                 password_hash = '!ANONYMIZED!', token_version = token_version + 1,
                 anonymized_at = ?, retention_until = ?, updated_at = ?
             WHERE id = ?`,
            [anonymizedEmail, nowIso, retentionUntilIso, nowIso, userId]
          );
          await tx.execute('UPDATE profiles SET city = NULL, notes = NULL, updated_at = ? WHERE user_id = ?', [
            nowIso,
            userId,
          ]);

          await tx.execute(
            `INSERT INTO rgpd_requests (id, user_id, request_type, status, legal_hold_reason, details_json, requested_at, processed_at)
             VALUES (?, ?, 'ERASURE', 'PARTIAL_LEGAL_HOLD', ?, ?, ?, ?)`,
            [
              rgpdRequestId,
              userId,
              holdReason,
              JSON.stringify({
                logicalErasureCompleted: true,
                logicalErasureStatus: 'PARTIAL_LEGAL_HOLD',
                physicalDeletionStatus: initialPhysicalStatus,
                retainedTransmittedCases: transmittedCases.map((c) => c.reference),
                deletedDraftDocuments: docsToDelete.length,
                storageOperationIds: queuedOps.map((o) => o.id),
                legalHoldYears: retentionCfg.legalHoldYears,
                legalHoldBasis: retentionCfg.legalHoldBasis,
                retentionUntil: retentionUntilIso,
              }),
              nowIso,
              nowIso,
            ]
          );
          await writeAuditLog({
            actorUserId: userId,
            actorRole: req.user!.role,
            action: 'RGPD_ERASURE_PARTIAL_LEGAL_HOLD',
            resourceType: 'user',
            resourceId: userId,
            ipAddress: req.ip,
            details: {
              retainedCases: transmittedCases.map((c) => c.reference),
              legalHoldYears: retentionCfg.legalHoldYears,
              retentionUntil: retentionUntilIso,
            },
            client: tx,
          });

          return {
            hasLegalHold: true,
            holdReason,
            transmittedCases,
            docsToDeleteCount: docsToDelete.length,
            queuedOps,
          };
        }

        await tx.execute(
          `UPDATE users
           SET email = ?, full_name = 'Compte supprimé (RGPD)', phone = NULL,
               password_hash = '!DELETED!', token_version = token_version + 1,
               deleted_at = ?, anonymized_at = ?, updated_at = ?
           WHERE id = ?`,
          [anonymizedEmail, nowIso, nowIso, nowIso, userId]
        );
        await tx.execute('DELETE FROM profiles WHERE user_id = ?', [userId]);
        await tx.execute(
          `INSERT INTO rgpd_requests (id, user_id, request_type, status, details_json, requested_at, processed_at)
           VALUES (?, ?, 'ERASURE', 'COMPLETED', ?, ?, ?)`,
          [
            rgpdRequestId,
            userId,
            JSON.stringify({
              logicalErasureCompleted: true,
              logicalErasureStatus: 'COMPLETED',
              physicalDeletionStatus: initialPhysicalStatus,
              deletedDocuments: docsToDelete.length,
              storageOperationIds: queuedOps.map((o) => o.id),
            }),
            nowIso,
            nowIso,
          ]
        );
        await writeAuditLog({
          actorUserId: userId,
          actorRole: req.user!.role,
          action: 'RGPD_ERASURE_COMPLETED',
          resourceType: 'user',
          resourceId: userId,
          ipAddress: req.ip,
          details: { deletedDocuments: docsToDelete.length },
          client: tx,
        });

        return {
          hasLegalHold: false,
          holdReason: undefined as string | undefined,
          transmittedCases,
          docsToDeleteCount: docsToDelete.length,
          queuedOps,
        };
      });

      const opIds = txOutcome.queuedOps.map((o) => o.id);

      // -----------------------------------------------------------------------
      // POST-COMMIT PHASE. db.transaction() above only resolves after a
      // successful COMMIT, so txOutcome is already durably persisted (logical
      // erasure, legal-hold/rgpd_requests row, outbox enqueue, atomic audit
      // entry with client: tx). Nothing below this line may ever be reported
      // to the caller as if that mutation had failed: a failure here is a
      // physical-flush or reporting degradation, never a transactional
      // rollback. Each step is isolated so one failing step cannot mask the
      // already-committed outcome or the others.
      // -----------------------------------------------------------------------
      let reportingDegraded = false;

      if (opIds.length > 0) {
        try {
          // Attempt synchronous flush outside any SQL transaction; errors stay durably in storage_operations
          await runStorageOutboxWorker({
            db,
            operationIds: opIds,
            actorUserId: userId,
            maxBatches: 1,
            batchSize: Math.max(25, opIds.length),
          });
        } catch (flushErr) {
          reportingDegraded = true;
          console.error(
            'RGPD erasure: post-commit storage outbox flush failed (logical erasure already committed):',
            redactStorageErrorMessage(flushErr)
          );
        }
      }

      let physicalSummary: Awaited<ReturnType<typeof summarizeStorageOperationsByIds>>;
      try {
        physicalSummary = await summarizeStorageOperationsByIds(db, opIds);
      } catch (summaryErr) {
        reportingDegraded = true;
        console.error(
          'RGPD erasure: post-commit storage operations summary failed (logical erasure already committed):',
          redactStorageErrorMessage(summaryErr)
        );
        physicalSummary = {
          status: 'PENDING',
          total: opIds.length,
          completed: 0,
          pending: opIds.length,
          failed: 0,
          operations: [],
        };
      }

      const physicalDeletionStatus = physicalSummary.status;
      const logicalErasureStatus = txOutcome.hasLegalHold ? 'PARTIAL_LEGAL_HOLD' : 'COMPLETED';
      const overallStatus = txOutcome.hasLegalHold
        ? 'PARTIAL_LEGAL_HOLD'
        : physicalDeletionStatus === 'COMPLETED'
        ? 'COMPLETED'
        : physicalDeletionStatus === 'FAILED'
        ? 'PHYSICAL_DELETION_FAILED'
        : 'PENDING_STORAGE_DELETION';

      if (opIds.length > 0) {
        try {
          await db.execute(
            `UPDATE rgpd_requests
             SET status = ?,
                 details_json = ?,
                 processed_at = ?
             WHERE id = ?`,
            [
              logicalErasureStatus,
              JSON.stringify({
                logicalErasureCompleted: true,
                logicalErasureStatus,
                physicalDeletionStatus,
                retainedTransmittedCases: txOutcome.transmittedCases.map((c) => c.reference),
                deletedDocuments: txOutcome.docsToDeleteCount,
                storageOperationIds: opIds,
                physicalDeletionCounts: {
                  total: physicalSummary.total,
                  completed: physicalSummary.completed,
                  pending: physicalSummary.pending,
                  failed: physicalSummary.failed,
                },
                ...(txOutcome.hasLegalHold
                  ? {
                      legalHoldYears: retentionCfg.legalHoldYears,
                      legalHoldBasis: retentionCfg.legalHoldBasis,
                      retentionUntil: retentionUntilIso,
                    }
                  : {}),
              }),
              new Date().toISOString(),
              rgpdRequestId,
            ]
          );
        } catch (reportingUpdateErr) {
          // Do NOT fabricate a different persisted state here: the transactional rgpd_requests
          // row (inserted inside db.transaction above, atomic with the mutation) stands as-is.
          // Only flag that this best-effort reporting refresh did not land.
          reportingDegraded = true;
          console.error(
            'RGPD erasure: post-commit rgpd_requests reporting update failed (logical erasure already committed):',
            redactStorageErrorMessage(reportingUpdateErr)
          );
        }
      }

      // Informational summary entry only: the atomic, rollback-guaranteed audit trail for the
      // mutation itself was already written with client: tx inside the transaction above (see
      // the writeAuditLog calls above, using the default critical=true, which DO throw and roll
      // back the transaction on failure). THIS entry is written after that commit, so its own
      // failure can no longer protect anything by throwing — there is nothing left to roll back.
      // We deliberately keep writeAuditLog's default critical=true contract (it still throws
      // AUDIT_LOG_FAILURE and logs to console on failure, exactly as for every other caller) but
      // catch that failure locally instead of letting it escalate to the handler's outer catch,
      // which would otherwise produce a misleading HTTP 500 for a mutation that already
      // succeeded. The failure is surfaced explicitly via `reportingDegraded` in the response.
      try {
        await writeAuditLog({
          actorUserId: userId,
          actorRole: req.user!.role,
          action: txOutcome.hasLegalHold
            ? 'RGPD_ERASURE_PARTIAL_LEGAL_HOLD'
            : physicalDeletionStatus === 'COMPLETED'
            ? 'RGPD_ERASURE_COMPLETED'
            : 'RGPD_ERASURE_LOGICAL_COMPLETED_PHYSICAL_PENDING',
          resourceType: 'user',
          resourceId: userId,
          ipAddress: req.ip,
          details: {
            rgpdRequestId,
            logicalErasureStatus,
            physicalDeletionStatus,
            reportingDegradedBeforeThisEntry: reportingDegraded,
            retainedCases: txOutcome.transmittedCases.map((c) => c.reference),
            deletedDocuments: txOutcome.docsToDeleteCount,
            storageOperationIds: opIds,
            physicalCounts: {
              total: physicalSummary.total,
              completed: physicalSummary.completed,
              pending: physicalSummary.pending,
              failed: physicalSummary.failed,
            },
            ...(txOutcome.hasLegalHold
              ? { legalHoldYears: retentionCfg.legalHoldYears, retentionUntil: retentionUntilIso }
              : {}),
          },
        });
      } catch (summaryAuditErr) {
        reportingDegraded = true;
        console.error(
          'RGPD erasure: post-commit summary audit write failed (logical erasure already committed):',
          redactStorageErrorMessage(summaryAuditErr)
        );
      }

      const httpStatus = physicalDeletionStatus === 'COMPLETED' && !reportingDegraded ? 200 : 202;
      const reportingSuffix = reportingDegraded
        ? ' Le suivi technique de cette opération a rencontré une erreur après validation ; l’effacement demandé a néanmoins été appliqué et reste suivi pour reprise.'
        : '';
      if (txOutcome.hasLegalHold) {
        const msgSuffix =
          physicalDeletionStatus === 'COMPLETED'
            ? 'Les pièces brouillons ont été effacées du stockage.'
            : physicalDeletionStatus === 'FAILED'
            ? 'La suppression physique des pièces brouillons est en échec et placée en reprise technique.'
            : 'La suppression physique des pièces brouillons est planifiée dans la file de traitement.';
        res.status(httpStatus).json({
          status: overallStatus,
          rgpdRequestId,
          logicalErasureCompleted: true,
          logicalErasureStatus,
          physicalDeletionStatus,
          reportingDegraded,
          physicalDeletion: {
            status: physicalDeletionStatus,
            total: physicalSummary.total,
            completed: physicalSummary.completed,
            pending: physicalSummary.pending,
            failed: physicalSummary.failed,
            operationIds: opIds,
          },
          legalHoldReason: txOutcome.holdReason,
          legalHoldYears: retentionCfg.legalHoldYears,
          legalHoldBasis: retentionCfg.legalHoldBasis,
          retentionUntil: retentionUntilIso,
          retainedCases: txOutcome.transmittedCases.map((c) => c.reference),
          deletedDraftDocuments: txOutcome.docsToDeleteCount,
          message: `Profil anonymisé et session révoquée. Les dossiers déjà transmis restent archivés sous base légale configurable. ${msgSuffix}${reportingSuffix}`,
        });
        return;
      }

      const fullMsg =
        physicalDeletionStatus === 'COMPLETED'
          ? 'Compte supprimé/anonymisé, pièces brouillons effacées du stockage et session révoquée.'
          : physicalDeletionStatus === 'FAILED'
          ? 'Effacement logique et révocation de session effectués. La suppression physique dans le stockage a échoué et reste suivie pour intervention.'
          : 'Effacement logique et révocation de session effectués. La suppression physique dans le stockage est en attente de reprise asynchrone.';

      res.status(httpStatus).json({
        status: overallStatus,
        rgpdRequestId,
        logicalErasureCompleted: true,
        logicalErasureStatus,
        physicalDeletionStatus,
        reportingDegraded,
        physicalDeletion: {
          status: physicalDeletionStatus,
          total: physicalSummary.total,
          completed: physicalSummary.completed,
          pending: physicalSummary.pending,
          failed: physicalSummary.failed,
          operationIds: opIds,
        },
        deletedDocuments: txOutcome.docsToDeleteCount,
        message: `${fullMsg}${reportingSuffix}`,
      });
    } catch (err) {
      console.error('RGPD erasure error:', err);
      res.status(500).json({ error: 'Erreur lors de la demande d’effacement RGPD.' });
    }
  }

  router.delete('/users/me', requireAuth, handleRgpdErasure);
  router.post('/users/me/rgpd-delete', requireAuth, handleRgpdErasure);

  // ---------------------------------------------------------------------------
  // 2. CASES & DIAGNOSTIC (/api/v1/cases)
  // ---------------------------------------------------------------------------
  router.get('/cases', requireAuth, async (req: AuthenticatedRequest, res) => {
    const cases = await listCasesForActor(req.user!);
    res.json({ cases });
  });

  router.post('/cases', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { title, caseType, territory, commune, hasRealEstate, hasDeceasedOwner, heirCount, estimatedValueEur, summary } = req.body ?? {};
    if (!title || !caseType || !territory) {
      res.status(400).json({ error: 'Titre, type de dossier et territoire sont obligatoires.' });
      return;
    }
    const created = await createCaseFromDiagnostic(req.user!.id, req.user!.fullName, {
      title: String(title),
      caseType,
      territory,
      commune: String(commune || territory),
      hasRealEstate: Boolean(hasRealEstate),
      hasDeceasedOwner: Boolean(hasDeceasedOwner),
      heirCount: Number(heirCount || 1),
      estimatedValueEur: estimatedValueEur ? Number(estimatedValueEur) : undefined,
      summary: String(summary || ''),
    }, async (tx, caseId) => {
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'CASE_CREATED',
        resourceType: 'case',
        resourceId: caseId,
        ipAddress: req.ip,
        client: tx,
      });
    });
    res.status(201).json({ case: created });
  });

  router.get('/cases/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const detail = await getCaseDetail(String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'read',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé à ce dossier.' });
      return;
    }
    res.json({ case: detail });
  });

  router.get('/cases/:id/transmission-readiness', requireAuth, async (req: AuthenticatedRequest, res) => {
    const detail = await getCaseDetail(String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'read',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }
    res.json({ readiness: evaluateTransmissionReadiness(detail) });
  });

  // Consultation sécurisée de l'historique des transmissions d'un dossier (LOT 3) : tentatives
  // bloquées pré-transmission +, pour chaque transmission réelle, sa timeline fusionnée
  // (transitions de statut + preuve de vente). Même contrôle d'accès que les autres lectures de
  // dossier — aucune donnée n'est exposée à un acteur non autorisé sur ce dossier.
  router.get('/cases/:id/transmission-history', requireAuth, async (req: AuthenticatedRequest, res) => {
    const detail = await getCaseDetail(String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'read',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }
    res.json({ history: await getTransmissionHistoryForCase(detail.id) });
  });

  // ---------------------------------------------------------------------------
  // 3. REQUIREMENTS, DOCUMENTS, ENCRYPTED STORAGE & ANTIVIRUS
  // ---------------------------------------------------------------------------
  router.get('/requirements/:caseId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const detail = await getCaseDetail(String(req.params.caseId));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'read',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }
    res.json({ requirements: detail.requirements });
  });

  router.post(
    '/documents/upload',
    requireAuth,
    rateLimit(30, 60_000, 'doc-upload'),
    upload.single('file'),
    async (req: AuthenticatedRequest, res) => {
      let storedObject: { backend: string; key: string } | null = null;
      let reservedQuotaId: string | undefined;
      let docId: string | undefined;
      let caseId = '';
      try {
        caseId = String(req.body?.caseId || '');
        const requirementId = req.body?.requirementId ? String(req.body.requirementId).trim() : null;
        const file = req.file;

        if (!caseId || !file) {
          res.status(400).json({ error: 'Identifiant du dossier et fichier PDF requis.' });
          return;
        }

        const detail = await getCaseDetail(caseId);
        if (!detail) {
          res.status(404).json({ error: 'Dossier introuvable.' });
          return;
        }
        const authz = await authorizeCaseAccess({
          actor: req.user!,
          caseId: detail.id,
          ownerUserId: detail.ownerUserId,
          action: 'upload',
        });
        if (!authz.allowed) {
          res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
          return;
        }

        // S2-BIS: Validate requirementId strictly belongs to this case BEFORE ClamAV / storage / AI
        if (requirementId) {
          const targetReq = detail.requirements.find((r) => r.id === requirementId);
          if (!targetReq) {
            await writeAuditLog({
              actorUserId: req.user!.id,
              actorRole: req.user!.role,
              action: 'CROSS_CASE_REQUIREMENT_BLOCKED',
              resourceType: 'document_requirement',
              resourceId: requirementId,
              ipAddress: req.ip,
              details: { targetCaseId: caseId },
            });
            res.status(400).json({ error: 'Pièce requise introuvable dans ce dossier.' });
            return;
          }
          if (targetReq.status === 'HUMAN_VALIDATED') {
            res.status(409).json({
              error: 'Cette pièce requise est déjà validée humainement et ne peut pas être écrasée directement.',
            });
            return;
          }
        }

        const magic = validateUploadedFileMagic(file.buffer, file.mimetype, file.originalname);
        if (!magic.valid) {
          res.status(400).json({ error: magic.reason || 'Fichier rejeté par les contrôles de sécurité.' });
          return;
        }

        // 1. REAL ANTIVIRUS SCAN (FAIL-CLOSED BEFORE ANY STORAGE OR AI CALL)
        let scanResult;
        try {
          scanResult = await scanBufferWithClamav(file.buffer);
        } catch (avErr) {
          if (avErr instanceof AntivirusUnavailableError) {
            await writeAuditLog({
              actorUserId: req.user!.id,
              actorRole: req.user!.role,
              action: 'DOCUMENT_UPLOAD_BLOCKED_AV_UNAVAILABLE',
              resourceType: 'document',
              ipAddress: req.ip,
              details: { caseId, fileName: file.originalname, reason: avErr.message },
            });
            res.status(503).json({ error: avErr.message });
            return;
          }
          throw avErr;
        }

        if (!scanResult.clean || scanResult.infected) {
          await writeAuditLog({
            actorUserId: req.user!.id,
            actorRole: req.user!.role,
            action: 'DOCUMENT_QUARANTINED_INFECTED',
            resourceType: 'document',
            ipAddress: req.ip,
            details: { caseId, fileName: file.originalname, signature: scanResult.signature, engine: scanResult.engine },
          });
          res.status(422).json({
            error: `Fichier bloqué par l’antivirus (${scanResult.signature || 'menace détectée'}). Aucun fichier infecté n’est conservé.`,
          });
          return;
        }

        // 2. ATOMIC AI QUOTA SLOT RESERVATION BEFORE CALLING GEMINI
        const quota = await reserveAiQuotaSlot({
          userId: req.user!.id,
          ip: req.ip,
          caseId,
          endpoint: '/documents/upload',
        });
        if (!quota.allowed) {
          if (quota.retryAfterSeconds) {
            res.setHeader('Retry-After', String(quota.retryAfterSeconds));
          }
          res.status(429).json({ error: quota.reason });
          return;
        }
        reservedQuotaId = quota.reservationId;

        // 3. AI ANALYSIS BEFORE PHYSICAL OBJECT UPLOAD (avoids writing unlinked objects on AI failure)
        const existingDocNames = detail.documents.map((d) => d.fileName);
        const aiResult = await analyzeUploadedDocument({
          fileBuffer: file.buffer,
          mimeType: file.mimetype,
          fileName: file.originalname,
          existingDocNames,
        });

        if (reservedQuotaId) {
          await finalizeAiQuotaReservation({
            reservationId: reservedQuotaId,
            model: aiResult.aiEngineUsed,
            promptTokens: aiResult.usageMetadata.promptTokens,
            outputTokens: aiResult.usageMetadata.outputTokens,
            totalTokens: aiResult.usageMetadata.totalTokens,
          });
          reservedQuotaId = undefined;
        }

        // 4. ENVELOPE ENCRYPTION (AES-256-GCM) & PRIVATE OBJECT STORAGE (strictly outside SQL tx)
        docId = `doc-${crypto.randomUUID().slice(0, 8)}`;
        const storageKey = buildDocumentStorageKey(caseId, docId, file.originalname);
        const envelope = encryptDocumentBuffer(file.buffer, { caseId, documentId: docId });
        storedObject = await putEncryptedObject(storageKey, envelope.ciphertext, {
          caseId,
          documentId: docId,
          sha256: envelope.sha256,
          keyId: envelope.keyId,
        });

        const validationState = aiResult.hasException ? 'EXCEPTION_REVIEW' : 'AI_PROPOSED';
        const now = new Date().toISOString();

        const db = getDb();
        await db.transaction(async (tx) => {
          let matchedReqId = requirementId;
          if (!matchedReqId) {
            const lowerType = aiResult.proposedDocType.toLowerCase();
            const candidate = detail.requirements.find(
              (r) =>
                r.status === 'MISSING' &&
                (r.title.toLowerCase().includes(lowerType) ||
                  (lowerType.includes('propriété') && r.code === 'titre_propriete') ||
                  (lowerType.includes('décès') && r.code === 'acte_deces') ||
                  (lowerType.includes('identité') && r.code.includes('identite')) ||
                  (lowerType.includes('cadastr') && r.code === 'extrait_cadastral') ||
                  (lowerType.includes('notoriété') && r.code === 'acte_notoriete'))
            );
            if (candidate) matchedReqId = candidate.id;
          }

          if (matchedReqId) {
            const reqRow = await tx.queryOne<{ id: string; status: string }>(
              'SELECT id, status FROM document_requirements WHERE id = ? AND case_id = ?',
              [matchedReqId, caseId]
            );
            if (!reqRow) {
              throw new Error('CROSS_CASE_REQUIREMENT_VIOLATION: pièce requise hors du dossier cible.');
            }
            if (reqRow.status === 'HUMAN_VALIDATED') {
              matchedReqId = null;
            }
          }

          await tx.execute(
            `INSERT INTO documents (
               id, case_id, requirement_id, file_name, storage_path, storage_backend, storage_key,
               sha256_hash, encryption_alg, encryption_key_id, encrypted_dek, encryption_iv, encryption_auth_tag,
               mime_type, size_bytes, version, antivirus_status, scan_engine, scan_result, scanned_at,
               validation_state, uploaded_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'CLEAN', ?, ?, ?, ?, ?)`,
            [
              docId,
              caseId,
              matchedReqId,
              file.originalname,
              storedObject!.key,
              storedObject!.backend,
              storedObject!.key,
              envelope.sha256,
              envelope.alg,
              envelope.keyId,
              envelope.encryptedDek,
              envelope.iv,
              envelope.authTag,
              file.mimetype,
              file.size,
              scanResult.engine,
              scanResult.rawResponse,
              scanResult.scannedAt,
              validationState,
              now,
            ]
          );

          await tx.execute(
            `INSERT INTO document_versions (
               id, document_id, version_number, storage_path, storage_backend, storage_key, sha256_hash, encryption_key_id, size_bytes, created_at
             ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
            [
              `ver-${crypto.randomUUID().slice(0, 8)}`,
              docId,
              storedObject!.key,
              storedObject!.backend,
              storedObject!.key,
              envelope.sha256,
              envelope.keyId,
              file.size,
              now,
            ]
          );

          await tx.execute(
            `INSERT INTO document_analysis (
               id, document_id, label_badge, proposed_doc_type, confidence,
               extracted_people, extracted_dates, extracted_addresses, extracted_references, extracted_parcels,
               summary, ocr_text, has_exception, exception_reason, prompt_injection_detected, created_at
             ) VALUES (?, ?, 'PROPOSITION IA', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              `ana-${crypto.randomUUID().slice(0, 8)}`,
              docId,
              aiResult.proposedDocType,
              aiResult.confidence,
              JSON.stringify(aiResult.extractedPeople),
              JSON.stringify(aiResult.extractedDates),
              JSON.stringify(aiResult.extractedAddresses),
              JSON.stringify(aiResult.extractedReferences),
              JSON.stringify(aiResult.extractedParcels),
              aiResult.summary,
              aiResult.ocrText,
              aiResult.hasException ? 1 : 0,
              aiResult.exceptionReason,
              aiResult.promptInjectionDetected ? 1 : 0,
              now,
            ]
          );

          if (matchedReqId) {
            const reqUpdate = await tx.execute(
              'UPDATE document_requirements SET status = ?, linked_document_id = ? WHERE id = ? AND case_id = ?',
              [validationState, docId, matchedReqId, caseId]
            );
            if (reqUpdate.rowCount !== 1) {
              throw new Error('CROSS_CASE_REQUIREMENT_VIOLATION: échec mise à jour pièce requise dans le dossier.');
            }
          }

          await tx.execute(
            'INSERT INTO analytics_events (id, event_type, actor_user_id, case_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [
              `ev-${crypto.randomUUID().slice(0, 8)}`,
              'DOCUMENT_UPLOADED',
              req.user!.id,
              caseId,
              JSON.stringify({ proposedDocType: aiResult.proposedDocType, hasException: aiResult.hasException }),
              now,
            ]
          );

          await recomputeCaseMetrics(caseId, tx);

          await writeAuditLog({
            actorUserId: req.user!.id,
            actorRole: req.user!.role,
            action: 'DOCUMENT_UPLOADED_AND_ANALYZED',
            resourceType: 'document',
            resourceId: docId,
            ipAddress: req.ip,
            details: {
              aiEngineUsed: aiResult.aiEngineUsed,
              hasException: aiResult.hasException,
              storageBackend: storedObject!.backend,
              scanEngine: scanResult.engine,
              encryptionKeyId: envelope.keyId,
            },
            client: tx,
          });
        });

        const updatedCase = await getCaseDetail(caseId);

        res.status(201).json({
          case: updatedCase,
          documentId: docId,
          aiEngineUsed: aiResult.aiEngineUsed,
          storageBackend: storedObject.backend,
          scanEngine: scanResult.engine,
        });
      } catch (err) {
        if (reservedQuotaId) {
          await releaseAiQuotaReservation(reservedQuotaId).catch(() => undefined);
        }
        if (storedObject) {
          await compensateUploadedObject({
            db: getDb(),
            backend: storedObject.backend,
            key: storedObject.key,
            caseId: caseId || null,
            documentId: docId ?? null,
            reason: 'UPLOAD_FAILED_AFTER_PUT',
            actorUserId: req.user?.id ?? null,
          }).catch((compErr) => console.error('Upload compensation failed:', redactStorageErrorMessage(compErr)));
        }
        console.error('Upload error:', redactStorageErrorMessage(err));
        res.status(500).json({ error: redactStorageErrorMessage(err) || "Erreur lors de l'analyse du document." });
      }
    }
  );

  router.get('/documents/:id/preview', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const doc = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL',
        [String(req.params.id)]
      );
      if (!doc) {
        res.status(404).json({ error: 'Document introuvable.' });
        return;
      }

      const c = await getCaseDetail(String(doc.case_id));
      if (!c) {
        res.status(404).json({ error: 'Dossier associé introuvable.' });
        return;
      }
      const authz = await authorizeCaseAccess({
        actor: req.user!,
        caseId: c.id,
        ownerUserId: c.ownerUserId,
        action: 'read',
      });
      if (!authz.allowed) {
        res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
        return;
      }

      if (doc.antivirus_status !== 'CLEAN') {
        res.status(403).json({ error: 'Accès bloqué : ce document n’a pas validé le contrôle antivirus.' });
        return;
      }

      const backend = String(doc.storage_backend || 'local');
      const storageKey = doc.storage_key ? String(doc.storage_key) : String(doc.storage_path);
      const safeDownloadName = sanitizeContentDispositionFilename(String(doc.file_name));

      if (backend === 's3' && req.query.mode === 'presigned') {
        const presignedUrl = await generatePresignedDownloadUrl(storageKey, 120);
        if (presignedUrl) {
          res.json({ presignedUrl, expiresInSeconds: 120, encryptedAtRest: Boolean(doc.encryption_alg) });
          return;
        }
      }

      if (backend === 's3' || backend === 'local-encrypted') {
        const ciphertext = await getEncryptedObject(backend, storageKey);
        const plaintext =
          doc.encryption_alg === 'aes-256-gcm' && doc.encrypted_dek && doc.encryption_iv && doc.encryption_auth_tag
            ? decryptDocumentBuffer(ciphertext, {
                caseId: String(doc.case_id),
                documentId: String(doc.id),
                keyId: String(doc.encryption_key_id),
                encryptedDek: String(doc.encrypted_dek),
                iv: String(doc.encryption_iv),
                authTag: String(doc.encryption_auth_tag),
              })
            : ciphertext;

        res.setHeader('Content-Type', String(doc.mime_type));
        res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(plaintext);
        return;
      }

      // Legacy pre-migration unencrypted file on local disk (if present)
      const legacyPath = String(doc.storage_path);
      if (backend === 'local' && fs.existsSync(legacyPath)) {
        res.setHeader('Content-Type', String(doc.mime_type));
        res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        fs.createReadStream(legacyPath).pipe(res);
        return;
      }

      // Seeded reference document preview
      const ana = await db.queryOne<Record<string, unknown>>(
        'SELECT ocr_text, summary FROM document_analysis WHERE document_id = ?',
        [String(doc.id)]
      );
      res.json({
        fileName: doc.file_name,
        previewText: ana ? `${ana.summary}\n\n${ana.ocr_text}` : 'Document archivé.',
      });
    } catch (err) {
      console.error('Preview error:', err);
      res.status(500).json({ error: 'Impossible de lire ou déchiffrer le document demandé.' });
    }
  });

  router.get('/analysis/exceptions', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    if (req.user!.role === 'facilitator') {
      const facScope = await getFacilitatorScope(req.user!.id, db);
      if (!facScope.eligible) {
        res.status(403).json({ error: facScope.reason || 'Facilitateur non habilité.' });
        return;
      }
      if (facScope.restrictedScope) {
        const rows = await db.queryAll<Record<string, unknown>>(
          `SELECT DISTINCT d.id as document_id, d.case_id, d.file_name, d.uploaded_at,
                  c.reference as case_reference, c.title as case_title, c.territory,
                  a.proposed_doc_type, a.confidence, a.exception_reason, a.prompt_injection_detected, a.summary
           FROM documents d
           JOIN cases c ON c.id = d.case_id
           JOIN case_assignments ca ON ca.case_id = c.id
           JOIN document_analysis a ON a.document_id = d.id
           WHERE d.deleted_at IS NULL
             AND (d.validation_state = 'EXCEPTION_REVIEW' OR a.has_exception = 1)
             AND ca.actor_role = 'facilitator'
             AND ca.scope_status = 'ACTIVE'
             AND ca.assignee_user_id = ?
           ORDER BY d.uploaded_at DESC`,
          [req.user!.id]
        );
        res.json({ exceptions: rows });
        return;
      }
    }

    const rows = await db.queryAll<Record<string, unknown>>(`
      SELECT d.id as document_id, d.case_id, d.file_name, d.uploaded_at,
             c.reference as case_reference, c.title as case_title, c.territory,
             a.proposed_doc_type, a.confidence, a.exception_reason, a.prompt_injection_detected, a.summary
      FROM documents d
      JOIN cases c ON c.id = d.case_id
      JOIN document_analysis a ON a.document_id = d.id
      WHERE d.deleted_at IS NULL AND (d.validation_state = 'EXCEPTION_REVIEW' OR a.has_exception = 1)
      ORDER BY d.uploaded_at DESC
    `);
    res.json({ exceptions: rows });
  });

  // Cross-document reconciliation (LOT 4): compares already-extracted structured fields across
  // a case's documents. Never re-invokes Gemini, never resolves a divergence automatically —
  // facilitator/admin only, same access discipline as /analysis/exceptions.
  router.post(
    '/cases/:id/documents/reconcile',
    requireRole('facilitator', 'admin'),
    async (req: AuthenticatedRequest, res) => {
      const detail = await getCaseDetail(String(req.params.id));
      if (!detail) {
        res.status(404).json({ error: 'Dossier introuvable.' });
        return;
      }
      const authz = await authorizeCaseAccess({
        actor: req.user!,
        caseId: detail.id,
        ownerUserId: detail.ownerUserId,
        action: 'validate_document',
      });
      if (!authz.allowed) {
        res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
        return;
      }
      const result = await reconcileCaseDocuments(detail.id);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'DOCUMENT_RECONCILIATION_RUN',
        resourceType: 'case',
        resourceId: detail.id,
        ipAddress: req.ip,
        details: { analysisRunId: result.analysisRunId, findingsCreated: result.findingsCreated },
      });
      res.json({ ...result, crossReferences: await listCrossReferencesForCase(detail.id) });
    }
  );

  router.get(
    '/cases/:id/documents/cross-references',
    requireRole('facilitator', 'admin'),
    async (req: AuthenticatedRequest, res) => {
      const detail = await getCaseDetail(String(req.params.id));
      if (!detail) {
        res.status(404).json({ error: 'Dossier introuvable.' });
        return;
      }
      const authz = await authorizeCaseAccess({
        actor: req.user!,
        caseId: detail.id,
        ownerUserId: detail.ownerUserId,
        action: 'validate_document',
      });
      if (!authz.allowed) {
        res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
        return;
      }
      res.json({ crossReferences: await listCrossReferencesForCase(detail.id) });
    }
  );

  router.patch(
    '/cases/:id/documents/cross-references/:refId/review',
    requireRole('facilitator', 'admin'),
    async (req: AuthenticatedRequest, res) => {
      const { reviewStatus, note } = req.body ?? {};
      if (!['CONFIRME', 'REJETE', 'RESOLU'].includes(String(reviewStatus))) {
        res.status(400).json({ error: "reviewStatus doit être 'CONFIRME', 'REJETE' ou 'RESOLU'." });
        return;
      }
      const detail = await getCaseDetail(String(req.params.id));
      if (!detail) {
        res.status(404).json({ error: 'Dossier introuvable.' });
        return;
      }
      const authz = await authorizeCaseAccess({
        actor: req.user!,
        caseId: detail.id,
        ownerUserId: detail.ownerUserId,
        action: 'validate_document',
      });
      if (!authz.allowed) {
        res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
        return;
      }
      const { found } = await reviewCrossReference({
        id: String(req.params.refId),
        caseId: detail.id,
        reviewStatus: reviewStatus as 'CONFIRME' | 'REJETE' | 'RESOLU',
        reviewedBy: req.user!.fullName,
        reviewNote: note ? String(note) : null,
      });
      if (!found) {
        res.status(404).json({ error: 'Élément de rapprochement introuvable dans ce dossier.' });
        return;
      }
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'DOCUMENT_CROSS_REFERENCE_REVIEWED',
        resourceType: 'document_cross_reference',
        resourceId: String(req.params.refId),
        ipAddress: req.ip,
        details: { reviewStatus },
      });
      res.json({ crossReferences: await listCrossReferencesForCase(detail.id) });
    }
  );

  // ---------------------------------------------------------------------------
  // 4. FACILITATION (Maître Jean-Marie & M432Hz Multi-Actor Validation)
  // ---------------------------------------------------------------------------
  router.post('/facilitation/validate-document', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const { documentId, decision, notes } = req.body ?? {};
    if (!documentId || !['HUMAN_VALIDATED', 'REJECTED'].includes(String(decision))) {
      res.status(400).json({ error: 'documentId et decision (HUMAN_VALIDATED ou REJECTED) requis.' });
      return;
    }

    const db = getDb();
    const doc = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL',
      [String(documentId)]
    );
    if (!doc) {
      res.status(404).json({ error: 'Document introuvable.' });
      return;
    }

    const caseDetail = await getCaseDetail(String(doc.case_id));
    if (!caseDetail) {
      res.status(404).json({ error: 'Dossier associé introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: caseDetail.id,
      ownerUserId: caseDetail.ownerUserId,
      action: 'validate_document',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    if (decision === 'HUMAN_VALIDATED' && doc.antivirus_status !== 'CLEAN') {
      res.status(422).json({ error: 'Impossible de valider un document dont le contrôle antivirus n’est pas sain.' });
      return;
    }

    const actorType: ValidationActor = req.user!.role === 'admin' ? 'M432HZ_SUPPORT' : 'MAITRE_JEAN_MARIE';
    const now = new Date().toISOString();
    const docCaseId = String(doc.case_id);

    await db.transaction(async (tx) => {
      const docUpd = await tx.execute(
        'UPDATE documents SET validation_state = ?, validated_by = ?, validated_at = ? WHERE id = ? AND case_id = ?',
        [decision, actorType, now, String(documentId), docCaseId]
      );
      if (docUpd.rowCount !== 1) {
        throw new Error('Intégrité validation compromise : document introuvable dans le dossier attendu.');
      }

      if (decision === 'HUMAN_VALIDATED') {
        await tx.execute('UPDATE document_analysis SET has_exception = 0, exception_reason = NULL WHERE document_id = ?', [
          String(documentId),
        ]);
      }

      if (doc.requirement_id) {
        const reqUpd = await tx.execute(
          'UPDATE document_requirements SET status = ?, facilitator_note = ? WHERE id = ? AND case_id = ?',
          [decision, notes ? String(notes) : null, String(doc.requirement_id), docCaseId]
        );
        if (reqUpd.rowCount !== 1) {
          throw new Error('CROSS_CASE_REQUIREMENT_VIOLATION: la pièce requise liée n’appartient pas au même dossier.');
        }
      }

      await tx.execute(
        'INSERT INTO validations (id, case_id, document_id, actor_type, actor_name, decision, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [
          `val-${crypto.randomUUID().slice(0, 8)}`,
          docCaseId,
          String(documentId),
          actorType,
          req.user!.fullName,
          String(decision),
          notes ? String(notes) : null,
          now,
        ]
      );

      await recomputeCaseMetrics(docCaseId, tx);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: `DOCUMENT_${decision}`,
        resourceType: 'document',
        resourceId: String(documentId),
        ipAddress: req.ip,
        details: { caseId: docCaseId },
        client: tx,
      });
    });

    res.json({ case: await getCaseDetail(docCaseId) });
  });

  router.post('/facilitation/messages', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { caseId, body, isReminder } = req.body ?? {};
    if (!caseId || !body) {
      res.status(400).json({ error: 'caseId et message requis.' });
      return;
    }
    const detail = await getCaseDetail(String(caseId));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'message',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    const db = getDb();
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      let conv = await tx.queryOne<{ id: string }>('SELECT id FROM chatbot_conversations WHERE case_id = ? LIMIT 1', [
        String(caseId),
      ]);
      if (!conv) {
        const convId = `conv-${crypto.randomUUID().slice(0, 8)}`;
        await tx.execute('INSERT INTO chatbot_conversations (id, user_id, case_id, created_at) VALUES (?, ?, ?, ?)', [
          convId, detail.ownerUserId, String(caseId), now,
        ]);
        conv = { id: convId };
      }
      const msgId = `msg-${crypto.randomUUID().slice(0, 8)}`;
      await tx.execute(
        'INSERT INTO chatbot_messages (id, conversation_id, case_id, sender_role, sender_name, body, is_reminder, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [msgId, conv.id, String(caseId), req.user!.role, req.user!.fullName, String(body).trim(), isReminder ? 1 : 0, now]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'CASE_MESSAGE_SENT',
        resourceType: 'case',
        resourceId: detail.id,
        ipAddress: req.ip,
        details: { messageId: msgId, isReminder: Boolean(isReminder) },
        client: tx,
      });
    });
    res.status(201).json({ case: await getCaseDetail(String(caseId)) });
  });

  router.post('/facilitation/send-reminder', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const { caseId } = req.body ?? {};
    const detail = await getCaseDetail(String(caseId));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'send_reminder',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    const missingTitles = detail.requirements
      .filter((r) => r.status === 'MISSING' || r.status === 'REJECTED')
      .map((r) => r.title);
    const reminderText =
      missingTitles.length > 0
        ? `Relance automatique : Votre dossier est actuellement complet à ${detail.completenessScore} %. Il manque encore ${missingTitles.length} document(s) : ${missingTitles.join(', ')}.`
        : `Relance automatique : Votre dossier est complet à ${detail.completenessScore} % et en cours de contrôle final par Maître Jean-Marie.`;

    const db = getDb();
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      let conv = await tx.queryOne<{ id: string }>('SELECT id FROM chatbot_conversations WHERE case_id = ? LIMIT 1', [
        detail.id,
      ]);
      if (!conv) {
        const convId = `conv-${crypto.randomUUID().slice(0, 8)}`;
        await tx.execute('INSERT INTO chatbot_conversations (id, user_id, case_id, created_at) VALUES (?, ?, ?, ?)', [
          convId, detail.ownerUserId, detail.id, now,
        ]);
        conv = { id: convId };
      }
      await tx.execute(
        'INSERT INTO chatbot_messages (id, conversation_id, case_id, sender_role, sender_name, body, is_reminder, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
        [`msg-${crypto.randomUUID().slice(0, 8)}`, conv.id, detail.id, 'system', 'Relance automatique', reminderText, now]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'FACILITATION_REMINDER_SENT',
        resourceType: 'case',
        resourceId: detail.id,
        ipAddress: req.ip,
        details: { missingCount: missingTitles.length },
        client: tx,
      });
    });
    res.json({ case: await getCaseDetail(detail.id), reminderText });
  });

  // ---------------------------------------------------------------------------
  // 5. TRANSMISSIONS (BLOCKING ENFORCEMENT) & VENTE RÉALISÉE PROOF LIFECYCLE
  // ---------------------------------------------------------------------------
  router.post('/transmissions', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const { caseId, recipientName, recipientType, recipientEmail, facilitatorNotes } = req.body ?? {};
    if (!caseId || !recipientName || !recipientType) {
      res.status(400).json({ error: 'Dossier, nom et type de professionnel destinataire requis.' });
      return;
    }
    const detail = await getCaseDetail(String(caseId));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'transmit',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    const db = getDb();
    const now = new Date().toISOString();
    const readiness = evaluateTransmissionReadiness(detail);

    await db.execute(
      `INSERT INTO transmission_attempts (id, case_id, actor_user_id, allowed, rejection_reasons_json, completeness_score, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        `tat-${crypto.randomUUID().slice(0, 8)}`,
        detail.id,
        req.user!.id,
        readiness.ready ? 1 : 0,
        readiness.ready ? null : JSON.stringify(readiness.reasons),
        detail.completenessScore,
        now,
      ]
    );

    if (!readiness.ready) {
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'TRANSMISSION_BLOCKED_INCOMPLETE',
        resourceType: 'case',
        resourceId: detail.id,
        ipAddress: req.ip,
        details: { reasons: readiness.reasons, completenessScore: detail.completenessScore },
      });
      // Best-effort internal notification to the dossier owner — never throws, never blocks the response.
      await createNotification({
        userId: detail.ownerUserId,
        category: 'TRANSMISSION',
        eventType: 'TRANSMISSION_BLOCKED_INCOMPLETE',
        title: 'Transmission refusée : dossier incomplet',
        body: `Votre dossier ${detail.reference} ne peut pas encore être transmis (${detail.completenessScore} % complet) : ${readiness.reasons[0]}`,
        caseId: detail.id,
        referenceType: 'case',
        referenceId: detail.id,
        dedupKey: buildNotificationDedupKey([
          'TRANSMISSION_BLOCKED_INCOMPLETE',
          detail.id,
          detail.completenessScore,
          readiness.reasons.join(';'),
        ]),
      });
      res.status(422).json({
        error: `Transmission refusée : le dossier est incomplet ou non validé (${readiness.reasons[0]})`,
        reasons: readiness.reasons,
        readiness,
      });
      return;
    }

    const transId = `trans-${crypto.randomUUID().slice(0, 8)}`;
    const structuredPackage = {
      exportedAt: now,
      facilitator: 'Maître Jean-Marie — Facilitateur Patrimonial',
      technicalOperator: 'M432Hz',
      disclaimer:
        'Dossier structuré préparatoire. La transmission ne vaut pas acceptation automatique par le notaire ni validation juridique définitive.',
      case: {
        reference: detail.reference,
        title: detail.title,
        caseType: detail.caseType,
        territory: detail.territory,
        commune: detail.commune,
        completenessScore: detail.completenessScore,
      },
      people: detail.people,
      properties: detail.properties,
      checklist: detail.requirements.map((r) => ({ title: r.title, status: r.status, required: r.required })),
      documents: detail.documents.map((d) => ({
        fileName: d.fileName,
        validationState: d.validationState,
        validatedBy: d.validatedBy,
        aiSummary: d.analysis?.summary,
      })),
      missingElements: [],
      facilitatorNotes: facilitatorNotes || detail.facilitatorNotes || '',
    };

    const summary = `Dossier ${detail.reference} (${detail.completenessScore} % complet, 100 % validé) transmis à ${recipientName} (${recipientType}). ${detail.documents.length} document(s) joint(s).`;

    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO transmissions (
           id, case_id, recipient_name, recipient_type, recipient_email, status, sale_validation_state,
           package_summary, package_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'TRANSMIS', 'NONE', ?, ?, ?, ?)`,
        [
          transId,
          detail.id,
          String(recipientName),
          String(recipientType),
          recipientEmail ? String(recipientEmail) : null,
          summary,
          JSON.stringify(structuredPackage),
          now,
          now,
        ]
      );

      if (facilitatorNotes) {
        await tx.execute('UPDATE cases SET facilitator_notes = ? WHERE id = ?', [String(facilitatorNotes), detail.id]);
      }
      await recomputeCaseMetrics(detail.id, tx);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'CASE_TRANSMITTED',
        resourceType: 'transmission',
        resourceId: transId,
        ipAddress: req.ip,
        client: tx,
      });
      await recordTransmissionStatusHistory(
        {
          transmissionId: transId,
          fromStatus: null,
          toStatus: 'TRANSMIS',
          outcome: 'APPLIED',
          actorUserId: req.user!.id,
          actorName: req.user!.fullName,
          actorRole: req.user!.role,
          notificationEventType: 'TRANSMISSION_STATUS_UPDATED',
        },
        tx
      );
      // Best-effort: createNotification() never throws, so a failure here cannot roll back
      // the transmission that was just committed above.
      await createNotification(
        {
          userId: detail.ownerUserId,
          category: 'TRANSMISSION',
          eventType: 'TRANSMISSION_STATUS_UPDATED',
          title: 'Votre dossier a été transmis',
          body: `Votre dossier ${detail.reference} a été transmis à ${recipientName} (${recipientType}).`,
          caseId: detail.id,
          referenceType: 'transmission',
          referenceId: transId,
          dedupKey: buildNotificationDedupKey(['TRANSMISSION_STATUS_UPDATED', transId, 'TRANSMIS']),
        },
        tx
      );
    });

    res.status(201).json({ case: await getCaseDetail(detail.id), structuredPackage });
  });

  // Step 1 of Sale Proof lifecycle: User or Facilitator can declare / attach structured proof without prematurely marking VENTE RÉALISÉE
  router.post('/transmissions/:id/sale-declaration', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { proofType, proofReference, proofDocumentId, notes, externalVerificationNote } = req.body ?? {};
    const db = getDb();
    const trans = await db.queryOne<Record<string, unknown>>('SELECT * FROM transmissions WHERE id = ?', [
      String(req.params.id),
    ]);
    if (!trans) {
      res.status(404).json({ error: 'Transmission introuvable.' });
      return;
    }
    const detail = await getCaseDetail(String(trans.case_id));
    if (!detail) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: detail.id,
      ownerUserId: detail.ownerUserId,
      action: 'sale_declaration',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    let proofDocValid = false;
    if (proofDocumentId) {
      const proofDoc = await db.queryOne<Record<string, unknown>>(
        'SELECT id, case_id, antivirus_status, validation_state, deleted_at FROM documents WHERE id = ?',
        [String(proofDocumentId)]
      );
      if (!proofDoc || proofDoc.deleted_at || String(proofDoc.case_id) !== String(trans.case_id)) {
        res.status(400).json({ error: 'Document justificatif introuvable dans ce dossier.' });
        return;
      }
      if (proofDoc.antivirus_status !== 'CLEAN') {
        res.status(422).json({ error: 'Le document justificatif n’a pas passé le contrôle antivirus.' });
        return;
      }
      proofDocValid = proofDoc.validation_state === 'HUMAN_VALIDATED';
    }

    const proofCheck = validateSaleProofInput({
      proofType: proofType ? String(proofType) : null,
      proofReference: proofReference ? String(proofReference) : null,
      proofDocumentValid: proofDocValid,
      externalVerificationNote: externalVerificationNote ? String(externalVerificationNote) : null,
    });

    // S5: Text/regex declaration without HUMAN_VALIDATED proof document stays strictly at DECLARED
    const stage = proofCheck.valid ? 'JUSTIFIED' : 'DECLARED';
    const verificationStatus = proofCheck.valid
      ? 'DOCUMENT_JUSTIFIED_PENDING_VALIDATION'
      : 'DECLARED_UNVERIFIED';
    const now = new Date().toISOString();

    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE transmissions
         SET sale_proof_type = COALESCE(?, sale_proof_type),
             sale_proof_reference = COALESCE(?, sale_proof_reference),
             sale_proof_document_id = COALESCE(?, sale_proof_document_id),
             sale_declared_at = ?,
             sale_declared_by = ?,
             sale_validation_state = CASE WHEN sale_validation_state = 'VALIDATED' THEN 'VALIDATED' ELSE ? END,
             sale_external_verification_status = CASE WHEN sale_validation_state = 'VALIDATED' THEN sale_external_verification_status ELSE ? END,
             sale_external_verification_note = COALESCE(?, sale_external_verification_note),
             updated_at = ?
         WHERE id = ?`,
        [
          proofType ? String(proofType) : null,
          proofReference ? String(proofReference).trim() : null,
          proofDocumentId ? String(proofDocumentId) : null,
          now,
          req.user!.fullName,
          stage,
          verificationStatus,
          externalVerificationNote ? String(externalVerificationNote).trim() : null,
          now,
          String(req.params.id),
        ]
      );

      await tx.execute(
        `INSERT INTO sale_proof_history (
           id, transmission_id, stage, actor_user_id, actor_name, proof_type, proof_reference, proof_document_id, notes, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `sph-${crypto.randomUUID().slice(0, 8)}`,
          String(req.params.id),
          stage,
          req.user!.id,
          req.user!.fullName,
          proofType ? String(proofType) : null,
          proofReference ? String(proofReference).trim() : null,
          proofDocumentId ? String(proofDocumentId) : null,
          notes ? String(notes) : null,
          now,
        ]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: `SALE_PROOF_${stage}`,
        resourceType: 'transmission',
        resourceId: String(req.params.id),
        ipAddress: req.ip,
        details: { proofType: proofType || null, hasProofDoc: Boolean(proofDocumentId), proofDocValid },
        client: tx,
      });
      await createNotification(
        {
          userId: detail.ownerUserId,
          category: 'SALE_PROOF',
          eventType: `SALE_PROOF_${stage}`,
          title: stage === 'JUSTIFIED' ? 'Justificatif de vente validé' : 'Déclaration de vente enregistrée',
          body:
            stage === 'JUSTIFIED'
              ? `Le justificatif de vente de votre dossier ${detail.reference} a été rattaché et est en attente de validation finale.`
              : `Une déclaration de vente a été enregistrée pour votre dossier ${detail.reference}, en attente de justificatif validé.`,
          caseId: detail.id,
          referenceType: 'transmission',
          referenceId: String(req.params.id),
          dedupKey: buildNotificationDedupKey([
            'SALE_PROOF',
            String(req.params.id),
            stage,
            proofType || '',
            proofReference ? String(proofReference).trim() : '',
          ]),
        },
        tx
      );
    });

    res.json({
      case: await getCaseDetail(String(trans.case_id)),
      saleValidationState: stage,
    });
  });

  // Step 2: Facilitator/Admin status transition with mandatory verifiable sale proof for VENTE RÉALISÉE
  router.patch('/transmissions/:id/status', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const {
      status,
      saleVerifiedBy,
      saleProofType,
      saleProofReference,
      saleProofDocumentId,
      notes,
      externalVerificationNote,
      receiptNote,
    } = req.body ?? {};
    const db = getDb();
    const trans = await db.queryOne<Record<string, unknown>>('SELECT * FROM transmissions WHERE id = ?', [
      String(req.params.id),
    ]);
    if (!trans) {
      res.status(404).json({ error: 'Transmission introuvable.' });
      return;
    }

    const caseDetail = await getCaseDetail(String(trans.case_id));
    if (!caseDetail) {
      res.status(404).json({ error: 'Dossier associé introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId: caseDetail.id,
      ownerUserId: caseDetail.ownerUserId,
      action: 'update_transmission_status',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    const nextStatus = status as TransmissionStatus;
    const effectiveProofType = (saleProofType ?? trans.sale_proof_type) as SaleProofType | null;
    const effectiveProofRef = String(saleProofReference ?? saleVerifiedBy ?? trans.sale_proof_reference ?? '').trim();
    const effectiveProofDocId = (saleProofDocumentId ?? trans.sale_proof_document_id) as string | null;
    const effectiveVerificationNote = String(
      externalVerificationNote ?? notes ?? trans.sale_external_verification_note ?? ''
    ).trim();

    let proofDocValid = false;
    if (effectiveProofDocId) {
      const proofDoc = await db.queryOne<Record<string, unknown>>(
        'SELECT id, case_id, antivirus_status, validation_state, deleted_at FROM documents WHERE id = ?',
        [String(effectiveProofDocId)]
      );
      if (
        proofDoc &&
        !proofDoc.deleted_at &&
        String(proofDoc.case_id) === String(trans.case_id) &&
        proofDoc.antivirus_status === 'CLEAN' &&
        proofDoc.validation_state === 'HUMAN_VALIDATED'
      ) {
        proofDocValid = true;
      }
    }

    let reliableSaleConfirmed = false;
    let rejectionReason: string | undefined;
    if (nextStatus === 'VENTE RÉALISÉE') {
      const checkProof = validateSaleProofInput({
        proofType: effectiveProofType,
        proofReference: effectiveProofRef,
        proofDocumentValid: proofDocValid,
        externalVerificationNote: effectiveVerificationNote || null,
      });
      reliableSaleConfirmed = checkProof.valid;
      rejectionReason = checkProof.reason;
    }

    const transition = canTransitionTransmissionStatus(trans.status as TransmissionStatus, nextStatus, {
      hasReliableSaleConfirmation: reliableSaleConfirmed,
    });

    // A resend/replay to the SAME status (same-state "transition", explicitly allowed as a no-op
    // by canTransitionTransmissionStatus) must not re-run the mutation, audit log, history entry
    // or notification a second time — otherwise an accidental duplicate PATCH (client retry, or
    // two concurrent identical calls that both read the pre-transition state) would silently
    // multiply side effects on an already-settled decision. This changes no validation rule and
    // no permission check: the transition is still exactly as allowed/rejected as before.
    if (trans.status === nextStatus) {
      res.json({ case: await getCaseDetail(String(trans.case_id)) });
      return;
    }

    if (!transition.allowed) {
      if (nextStatus === 'VENTE RÉALISÉE') {
        await db.execute(
          `INSERT INTO sale_proof_history (
             id, transmission_id, stage, actor_user_id, actor_name, proof_type, proof_reference, proof_document_id, notes, created_at
           ) VALUES (?, ?, 'REJECTED', ?, ?, ?, ?, ?, ?, ?)`,
          [
            `sph-${crypto.randomUUID().slice(0, 8)}`,
            String(req.params.id),
            req.user!.id,
            req.user!.fullName,
            effectiveProofType || null,
            effectiveProofRef || null,
            proofDocValid ? effectiveProofDocId : null,
            rejectionReason || transition.reason || 'Preuve non recevable.',
            new Date().toISOString(),
          ]
        );
        await createNotification({
          userId: caseDetail.ownerUserId,
          category: 'SALE_PROOF',
          eventType: 'SALE_PROOF_REJECTED',
          title: 'Validation de vente refusée',
          body: `La validation de « VENTE RÉALISÉE » pour votre dossier ${caseDetail.reference} a été refusée : ${
            rejectionReason || transition.reason || 'preuve non recevable.'
          }`,
          caseId: caseDetail.id,
          referenceType: 'transmission',
          referenceId: String(req.params.id),
          dedupKey: buildNotificationDedupKey([
            'SALE_PROOF_REJECTED',
            String(req.params.id),
            rejectionReason || transition.reason || '',
          ]),
        });
      }
      // Full audit trail: EVERY rejected transition attempt is recorded here (not just
      // VENTE RÉALISÉE), unlike notifications, which deduplicate for UX. Best-effort: a
      // failure here must not hide the 422 the caller already needs to see.
      await recordTransmissionStatusHistory({
        transmissionId: String(req.params.id),
        fromStatus: trans.status as TransmissionStatus,
        toStatus: nextStatus,
        outcome: 'REJECTED',
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        actorRole: req.user!.role,
        reason: rejectionReason || transition.reason || null,
        notificationEventType: nextStatus === 'VENTE RÉALISÉE' ? 'SALE_PROOF_REJECTED' : null,
      });
      res.status(422).json({ error: rejectionReason || transition.reason });
      return;
    }

    const now = new Date().toISOString();
    const expectedStatus = String(trans.status);
    const txOutcome = await db.transaction(async (tx): Promise<'APPLIED'> => {
      // Compare-and-set on the status read above: a concurrent transition that committed first
      // makes this UPDATE match 0 rows, and the whole transaction (audit, history, notification)
      // is rolled back instead of overwriting it.
      let casResult: { rowCount: number };
      if (nextStatus === 'VENTE RÉALISÉE') {
        casResult = await tx.execute(
          `UPDATE transmissions
           SET status = ?,
               sale_verified_by = ?,
               sale_proof_type = ?,
               sale_proof_reference = ?,
               sale_proof_document_id = ?,
               sale_validation_state = 'VALIDATED',
               sale_validated_at = ?,
               sale_validated_by = ?,
               sale_external_verification_status = 'VERIFIED_DOCUMENT_AND_REFERENCE',
               sale_external_verification_note = COALESCE(?, sale_external_verification_note),
               updated_at = ?
           WHERE id = ? AND status = ?`,
          [
            nextStatus,
            effectiveProofRef || req.user!.fullName,
            effectiveProofType,
            effectiveProofRef || null,
            effectiveProofDocId || null,
            now,
            req.user!.fullName,
            effectiveVerificationNote || 'Attestation/pièce validée humainement et référence contrôlée.',
            now,
            String(req.params.id),
            expectedStatus,
          ]
        );
        if (casResult.rowCount === 0) throw new TransmissionStatusConflictError();

        await tx.execute(
          `INSERT INTO sale_proof_history (
             id, transmission_id, stage, actor_user_id, actor_name, proof_type, proof_reference, proof_document_id, notes, created_at
           ) VALUES (?, ?, 'VALIDATED', ?, ?, ?, ?, ?, ?, ?)`,
          [
            `sph-${crypto.randomUUID().slice(0, 8)}`,
            String(req.params.id),
            req.user!.id,
            req.user!.fullName,
            effectiveProofType,
            effectiveProofRef || null,
            effectiveProofDocId || null,
            notes ? String(notes) : 'Vente validée sur justificatif vérifié et document validé humainement.',
            now,
          ]
        );
      } else {
        casResult = await tx.execute('UPDATE transmissions SET status = ?, updated_at = ? WHERE id = ? AND status = ?', [
          nextStatus,
          now,
          String(req.params.id),
          expectedStatus,
        ]);
        if (casResult.rowCount === 0) throw new TransmissionStatusConflictError();
      }
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: nextStatus === 'VENTE RÉALISÉE' ? 'SALE_VALIDATED' : 'TRANSMISSION_STATUS_UPDATED',
        resourceType: 'transmission',
        resourceId: String(req.params.id),
        ipAddress: req.ip,
        details: {
          from: trans.status,
          to: nextStatus,
          saleProofType: nextStatus === 'VENTE RÉALISÉE' ? effectiveProofType : undefined,
        },
        client: tx,
      });
      await recordTransmissionStatusHistory(
        {
          transmissionId: String(req.params.id),
          fromStatus: trans.status as TransmissionStatus,
          toStatus: nextStatus,
          outcome: 'APPLIED',
          actorUserId: req.user!.id,
          actorName: req.user!.fullName,
          actorRole: req.user!.role,
          reason: nextStatus === 'VENTE RÉALISÉE' ? (notes ? String(notes) : null) : null,
          // Formalizes ONLY the declarative acknowledgement of TRANSMIS -> REÇU: who stated it,
          // when, and an optional free-text note. NEVER a legal proof of receipt — see
          // RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER (src/shared/workflow.ts) and D1 in
          // PROJECT_OPEN_DECISIONS.md, which this does not resolve.
          isReceiptAcknowledgement: nextStatus === 'REÇU',
          receiptNote: nextStatus === 'REÇU' && receiptNote ? String(receiptNote).trim() : null,
          notificationEventType: nextStatus === 'VENTE RÉALISÉE' ? 'SALE_VALIDATED' : 'TRANSMISSION_STATUS_UPDATED',
        },
        tx
      );
      // Notification reflects a transition ALREADY committed above by canTransitionTransmissionStatus
      // + validateSaleProofInput — it never itself causes or anticipates the VENTE RÉALISÉE state.
      await createNotification(
        {
          userId: caseDetail.ownerUserId,
          category: nextStatus === 'VENTE RÉALISÉE' ? 'SALE_PROOF' : 'TRANSMISSION',
          eventType: nextStatus === 'VENTE RÉALISÉE' ? 'SALE_VALIDATED' : 'TRANSMISSION_STATUS_UPDATED',
          title:
            nextStatus === 'VENTE RÉALISÉE'
              ? 'Vente validée'
              : `Suivi de transmission mis à jour : ${nextStatus}`,
          body:
            nextStatus === 'VENTE RÉALISÉE'
              ? `La vente de votre dossier ${caseDetail.reference} a été validée par ${req.user!.fullName}.`
              : `Le suivi de la transmission de votre dossier ${caseDetail.reference} est passé au statut « ${nextStatus} ».`,
          caseId: caseDetail.id,
          referenceType: 'transmission',
          referenceId: String(req.params.id),
          dedupKey: buildNotificationDedupKey([
            'TRANSMISSION_STATUS_UPDATED',
            String(req.params.id),
            String(trans.status),
            nextStatus,
          ]),
        },
        tx
      );
      return 'APPLIED';
    }).catch((err: unknown) => {
      if (err instanceof TransmissionStatusConflictError) return 'CONFLICT' as const;
      throw err;
    });

    if (txOutcome === 'CONFLICT') {
      const current = await db.queryOne<{ status: string }>('SELECT status FROM transmissions WHERE id = ?', [
        String(req.params.id),
      ]);
      // An identical concurrent request already applied this exact transition: same no-op
      // answer as the sequential replay above, with no duplicated side effect.
      if (current?.status === nextStatus) {
        res.json({ case: await getCaseDetail(String(trans.case_id)) });
        return;
      }
      res.status(409).json({
        error: `Le statut de cette transmission a été modifié entre-temps (statut actuel : « ${
          current?.status ?? 'inconnu'
        } »). Rechargez le dossier avant de réessayer.`,
      });
      return;
    }

    res.json({ case: await getCaseDetail(String(trans.case_id)) });
  });

  // ---------------------------------------------------------------------------
  // 6. CHATBOT RAG WITH ATOMIC AI QUOTAS (/api/v1/chat)
  // ---------------------------------------------------------------------------
  router.post('/chat/ask', attachOptionalAuth, rateLimit(30, 60_000, 'chat-ask'), async (req: AuthenticatedRequest, res) => {
    let reservedQuotaId: string | undefined;
    try {
      const { question, caseId } = req.body ?? {};
      if (!question || !String(question).trim()) {
        res.status(400).json({ error: 'Veuillez saisir une question.' });
        return;
      }

      const quota = await reserveAiQuotaSlot({
        userId: req.user?.id ?? null,
        ip: req.ip,
        caseId: caseId ? String(caseId) : null,
        endpoint: '/chat/ask',
      });
      if (!quota.allowed) {
        if (quota.retryAfterSeconds) {
          res.setHeader('Retry-After', String(quota.retryAfterSeconds));
        }
        res.status(429).json({ error: quota.reason });
        return;
      }
      reservedQuotaId = quota.reservationId;

      const { sources, authorizedCaseSummary } = await retrieveRagSources({
        query: String(question),
        actor: req.user ?? null,
        caseId: caseId ? String(caseId) : null,
      });

      const result = await answerPatrimonialQuestion({
        question: String(question),
        isAuthenticated: Boolean(req.user),
        userRole: req.user?.role,
        authorizedCaseSummary,
        sources,
      });

      if (reservedQuotaId) {
        await finalizeAiQuotaReservation({
          reservationId: reservedQuotaId,
          model: result.aiEngineUsed,
          promptTokens: result.usageMetadata.promptTokens,
          outputTokens: result.usageMetadata.outputTokens,
          totalTokens: result.usageMetadata.totalTokens,
        });
        reservedQuotaId = undefined;
      }

      res.json({
        answer: result.answer,
        sources,
        requiresHumanEscalation: result.requiresHumanEscalation,
        guardTriggered: result.guardTriggered,
      });
    } catch (err) {
      if (reservedQuotaId) {
        await releaseAiQuotaReservation(reservedQuotaId).catch(() => undefined);
      }
      console.error('Chatbot error:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur du service assistant IA.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 7. MÉDIA M432Hz (/api/v1/media) — workflow éditorial LOT 6
  // Public : uniquement le contenu au statut PUBLIÉ. Toute création/modification est admin-only ;
  // la publication n'est jamais un simple champ envoyé par le client, toujours une transition
  // validée côté serveur par canTransitionMediaStatus(). authorId/editorId/validatedBy ne sont
  // JAMAIS acceptés depuis le client — toujours dérivés de req.user! côté serveur.
  // ---------------------------------------------------------------------------
  router.get('/media', async (_req, res) => {
    const [articles, videos] = await Promise.all([listMediaArticles(), listMediaVideos()]);
    res.json({ articles, videos });
  });

  function actorFromReq(req: AuthenticatedRequest): MediaActor {
    return { id: req.user!.id, fullName: req.user!.fullName, role: req.user!.role };
  }

  // --- Articles (admin) ---
  router.get('/admin/media/articles', requireRole('admin'), async (_req, res) => {
    res.json({ articles: await listAllArticlesForAdmin() });
  });

  // Every mutating media route wraps its workflow call AND its writeAuditLog call in the SAME
  // transaction: writeAuditLog's default critical=true throws and rolls back on failure (LOT S5
  // fail-closed discipline), so without this, an audit outage would leave an already-committed
  // article/video with no audit trail. See SEC-S5.2 in tests/security.test.ts.
  router.post('/media/articles', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { title, category, excerpt, body, territoryFocus, readTimeMinutes, seoKeywords, sourceNote, credit, licenseNote } =
      req.body ?? {};
    if (!title || !category || !body) {
      res.status(400).json({ error: 'Titre, catégorie et contenu requis.' });
      return;
    }
    let article!: MediaArticle;
    await getDb().transaction(async (tx) => {
      article = await createArticle(
        {
          title: String(title),
          category: category as MediaArticle['category'],
          excerpt: excerpt ? String(excerpt) : null,
          body: String(body),
          territoryFocus: territoryFocus ? String(territoryFocus) : null,
          readTimeMinutes: readTimeMinutes ? Number(readTimeMinutes) : null,
          seoKeywords: Array.isArray(seoKeywords) ? seoKeywords.map(String) : null,
          sourceNote: sourceNote ? String(sourceNote) : null,
          credit: credit ? String(credit) : null,
          licenseNote: licenseNote ? String(licenseNote) : null,
        },
        actorFromReq(req),
        tx
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'MEDIA_ARTICLE_CREATED',
        resourceType: 'media_article',
        resourceId: article.id,
        ipAddress: req.ip,
        client: tx,
      });
    });
    res.status(201).json({ article, articles: await listAllArticlesForAdmin() });
  });

  router.patch('/admin/media/articles/:id', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { status, authorId, validatedBy, ...rest } = req.body ?? {};
    if (status !== undefined) {
      res.status(400).json({ error: 'Le statut éditorial se modifie uniquement via /admin/media/articles/:id/status.' });
      return;
    }
    void authorId;
    void validatedBy; // never accepted from the client — ignored even if sent
    let result!: Awaited<ReturnType<typeof updateArticleMetadata>>;
    await getDb().transaction(async (tx) => {
      result = await updateArticleMetadata(String(req.params.id), rest, tx);
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_ARTICLE_UPDATED',
          resourceType: 'media_article',
          resourceId: String(req.params.id),
          ipAddress: req.ip,
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(result.reason?.includes('introuvable') ? 404 : 409).json({ error: result.reason });
      return;
    }
    res.json({ article: result.article });
  });

  router.patch('/admin/media/articles/:id/status', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { toStatus, note } = req.body ?? {};
    if (!toStatus) {
      res.status(400).json({ error: 'toStatus requis.' });
      return;
    }
    let result!: Awaited<ReturnType<typeof transitionArticleStatus>>;
    await getDb().transaction(async (tx) => {
      result = await transitionArticleStatus(
        String(req.params.id),
        toStatus as MediaArticle['status'],
        actorFromReq(req),
        note ? String(note) : null,
        tx
      );
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_ARTICLE_STATUS_CHANGED',
          resourceType: 'media_article',
          resourceId: String(req.params.id),
          ipAddress: req.ip,
          details: { toStatus },
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    res.json({ article: result.article, articles: await listMediaArticles() });
  });

  router.delete('/admin/media/articles/:id', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    let result!: Awaited<ReturnType<typeof deleteArticle>>;
    await getDb().transaction(async (tx) => {
      result = await deleteArticle(String(req.params.id), tx);
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_ARTICLE_DELETED',
          resourceType: 'media_article',
          resourceId: String(req.params.id),
          ipAddress: req.ip,
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    res.json({ ok: true, articles: await listAllArticlesForAdmin() });
  });

  router.get('/admin/media/articles/:id/history', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    res.json({ history: await getMediaEditorialHistory('ARTICLE', String(req.params.id)) });
  });

  // --- Videos (admin) — write path previously absent entirely ---
  router.get('/admin/media/videos', requireRole('admin'), async (_req, res) => {
    res.json({ videos: await listAllVideosForAdmin() });
  });

  router.post('/media/videos', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { title, series, durationLabel, thumbnailUrl, chapters, transcript, summary, videoUrl, relatedArticleId, sourceNote, credit, licenseNote } =
      req.body ?? {};
    if (!title) {
      res.status(400).json({ error: 'Titre requis.' });
      return;
    }
    let result!: Awaited<ReturnType<typeof createVideo>>;
    await getDb().transaction(async (tx) => {
      result = await createVideo(
        {
          title: String(title),
          series: series ? String(series) : null,
          durationLabel: durationLabel ? String(durationLabel) : null,
          thumbnailUrl: thumbnailUrl ? String(thumbnailUrl) : null,
          chapters: Array.isArray(chapters) ? chapters : null,
          transcript: transcript ? String(transcript) : null,
          summary: summary ? String(summary) : null,
          videoUrl: videoUrl ? String(videoUrl) : null,
          relatedArticleId: relatedArticleId ? String(relatedArticleId) : null,
          sourceNote: sourceNote ? String(sourceNote) : null,
          credit: credit ? String(credit) : null,
          licenseNote: licenseNote ? String(licenseNote) : null,
        },
        actorFromReq(req),
        tx
      );
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_VIDEO_CREATED',
          resourceType: 'media_video',
          resourceId: result.video!.id,
          ipAddress: req.ip,
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(400).json({ error: result.reason });
      return;
    }
    res.status(201).json({ video: result.video, videos: await listAllVideosForAdmin() });
  });

  router.patch('/admin/media/videos/:id', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { status, authorId, validatedBy, ...rest } = req.body ?? {};
    if (status !== undefined) {
      res.status(400).json({ error: 'Le statut éditorial se modifie uniquement via /admin/media/videos/:id/status.' });
      return;
    }
    void authorId;
    void validatedBy;
    let result!: Awaited<ReturnType<typeof updateVideoMetadata>>;
    await getDb().transaction(async (tx) => {
      result = await updateVideoMetadata(String(req.params.id), rest, tx);
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_VIDEO_UPDATED',
          resourceType: 'media_video',
          resourceId: String(req.params.id),
          ipAddress: req.ip,
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(result.reason?.includes('introuvable') ? 404 : 409).json({ error: result.reason });
      return;
    }
    res.json({ video: result.video });
  });

  router.patch('/admin/media/videos/:id/status', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { toStatus, note } = req.body ?? {};
    if (!toStatus) {
      res.status(400).json({ error: 'toStatus requis.' });
      return;
    }
    let result!: Awaited<ReturnType<typeof transitionVideoStatus>>;
    await getDb().transaction(async (tx) => {
      result = await transitionVideoStatus(
        String(req.params.id),
        toStatus as MediaVideo['status'],
        actorFromReq(req),
        note ? String(note) : null,
        tx
      );
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_VIDEO_STATUS_CHANGED',
          resourceType: 'media_video',
          resourceId: String(req.params.id),
          ipAddress: req.ip,
          details: { toStatus },
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    res.json({ video: result.video, videos: await listMediaVideos() });
  });

  router.delete('/admin/media/videos/:id', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    let result!: Awaited<ReturnType<typeof deleteVideo>>;
    await getDb().transaction(async (tx) => {
      result = await deleteVideo(String(req.params.id), tx);
      if (result.ok) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          action: 'MEDIA_VIDEO_DELETED',
          resourceType: 'media_video',
          resourceId: String(req.params.id),
          ipAddress: req.ip,
          client: tx,
        });
      }
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    res.json({ ok: true, videos: await listAllVideosForAdmin() });
  });

  router.get('/admin/media/videos/:id/history', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    res.json({ history: await getMediaEditorialHistory('VIDEO', String(req.params.id)) });
  });

  // ---------------------------------------------------------------------------
  // 8. ANALYTICS & OBSERVATOIRE (/api/v1/analytics) — LOT 7
  //
  // D8 (docs/PROJECT_OPEN_DECISIONS.md) — public vs. restreint — N'EST PAS TRANCHÉE ICI :
  // /analytics/observatoire reste public et inchangé en accès, seulement protégé par un seuil de
  // confidentialité appliqué à chaque répartition groupée (voir server/observatory.ts). Toute
  // capacité NOUVELLE (filtres, export, répartitions supplémentaires) est volontairement réservée
  // à facilitator/admin, pour ne jamais rendre de nouvelle donnée publique tant que D8 est ouverte.
  // ---------------------------------------------------------------------------
  const TERRITORY_VALUES = new Set<TerritoryCode>(['Guadeloupe', 'Martinique', 'France métropolitaine', 'Autre']);
  const CASE_TYPE_VALUES = new Set<CaseTypeCode>(['indivision', 'succession', 'vente', 'transmission', 'patrimoine']);

  function parseObservatoireFilters(
    req: AuthenticatedRequest
  ): { ok: true; filters: { territory?: string; caseType?: string; dateFrom?: string; dateTo?: string } } | { ok: false; error: string } {
    const { territory, caseType, dateFrom, dateTo } = req.query;
    const filters: { territory?: string; caseType?: string; dateFrom?: string; dateTo?: string } = {};
    if (territory !== undefined) {
      if (!TERRITORY_VALUES.has(String(territory) as TerritoryCode)) {
        return { ok: false, error: `territory invalide. Valeurs acceptées : ${Array.from(TERRITORY_VALUES).join(', ')}.` };
      }
      filters.territory = String(territory);
    }
    if (caseType !== undefined) {
      if (!CASE_TYPE_VALUES.has(String(caseType) as CaseTypeCode)) {
        return { ok: false, error: `caseType invalide. Valeurs acceptées : ${Array.from(CASE_TYPE_VALUES).join(', ')}.` };
      }
      filters.caseType = String(caseType);
    }
    for (const [key, raw] of [['dateFrom', dateFrom] as const, ['dateTo', dateTo] as const]) {
      if (raw === undefined) continue;
      const parsed = new Date(String(raw));
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false, error: `${key} doit être une date ISO-8601 valide.` };
      }
      filters[key] = parsed.toISOString();
    }
    return { ok: true, filters };
  }

  router.get('/analytics/observatoire', async (_req, res) => {
    res.json(await getPublicObservatoireStats());
  });

  router.get(
    '/analytics/observatoire/detailed',
    requireRole('facilitator', 'admin'),
    rateLimit(30, 60_000, 'observatoire-detailed'),
    async (req: AuthenticatedRequest, res) => {
      const parsed = parseObservatoireFilters(req);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const stats = await getDetailedObservatoireStats(parsed.filters);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'OBSERVATORY_DETAILED_VIEWED',
        resourceType: 'observatory',
        ipAddress: req.ip,
        details: { filters: parsed.filters },
        critical: false,
      });
      res.json(stats);
    }
  );

  router.get(
    '/analytics/observatoire/export.csv',
    requireRole('facilitator', 'admin'),
    rateLimit(10, 60_000, 'observatoire-export'),
    async (req: AuthenticatedRequest, res) => {
      const parsed = parseObservatoireFilters(req);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const csv = await exportObservatoireCsv(parsed.filters);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'OBSERVATORY_EXPORT',
        resourceType: 'observatory',
        ipAddress: req.ip,
        details: { filters: parsed.filters },
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="observatoire.csv"');
      res.send(csv);
    }
  );

  // ---------------------------------------------------------------------------
  // 9. ADMIN CASE ASSIGNMENTS, USER LIFECYCLE, ORPHAN CLEANUP & INTERNAL CONSOLE
  // ---------------------------------------------------------------------------
  router.post('/admin/case-assignments', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { caseId, assigneeUserId, organizationId, actorRole, scopeStatus } = req.body ?? {};
    const cleanActorRole = String(actorRole || '');
    const cleanStatus = String(scopeStatus || 'ACTIVE');

    if (!caseId || (!assigneeUserId && !organizationId)) {
      res.status(400).json({ error: 'caseId et assigneeUserId ou organizationId requis.' });
      return;
    }
    if (!['facilitator', 'professional'].includes(cleanActorRole)) {
      res.status(400).json({ error: 'actorRole doit être "facilitator" ou "professional".' });
      return;
    }
    if (!['ACTIVE', 'REVOKED'].includes(cleanStatus)) {
      res.status(400).json({ error: 'scopeStatus doit être "ACTIVE" ou "REVOKED".' });
      return;
    }

    const db = getDb();
    const existingCase = await db.queryOne<{ id: string }>('SELECT id FROM cases WHERE id = ?', [String(caseId)]);
    if (!existingCase) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }

    const now = new Date().toISOString();
    const assignmentId = `asgn-${crypto.randomUUID().slice(0, 8)}`;

    await db.transaction(async (tx) => {
      if (cleanStatus === 'REVOKED') {
        await tx.execute(
          `UPDATE case_assignments
           SET scope_status = 'REVOKED', revoked_at = ?
           WHERE case_id = ?
             AND actor_role = ?
             AND ((assignee_user_id IS NOT NULL AND assignee_user_id = ?) OR (organization_id IS NOT NULL AND organization_id = ?))`,
          [
            now,
            String(caseId),
            cleanActorRole,
            assigneeUserId ? String(assigneeUserId) : '__none__',
            organizationId ? String(organizationId) : '__none__',
          ]
        );
      } else {
        await tx.execute(
          `INSERT INTO case_assignments (id, case_id, assignee_user_id, organization_id, actor_role, scope_status, granted_by, created_at)
           VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [
            assignmentId,
            String(caseId),
            assigneeUserId ? String(assigneeUserId) : null,
            organizationId ? String(organizationId) : null,
            cleanActorRole,
            req.user!.id,
            now,
          ]
        );
      }
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: cleanStatus === 'REVOKED' ? 'CASE_ASSIGNMENT_REVOKED' : 'CASE_ASSIGNMENT_GRANTED',
        resourceType: 'case_assignment',
        resourceId: String(caseId),
        ipAddress: req.ip,
        details: {
          assigneeUserId: assigneeUserId || null,
          organizationId: organizationId || null,
          actorRole: cleanActorRole,
        },
        client: tx,
      });
    });

    res.status(201).json({ ok: true, id: assignmentId, scopeStatus: cleanStatus });
  });

  router.post('/admin/users/:id/disable', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const targetId = String(req.params.id);
    if (targetId === req.user!.id) {
      res.status(400).json({ error: 'Impossible de désactiver votre propre session administrateur active.' });
      return;
    }
    const reason = req.body?.reason ? String(req.body.reason).trim() : 'Désactivation administrative.';
    const now = new Date().toISOString();
    const rowCount = await getDb().transaction(async (tx) => {
      const upd = await tx.execute(
        'UPDATE users SET disabled_at = ?, disabled_reason = ?, token_version = token_version + 1, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [now, reason, now, targetId]
      );
      if (upd.rowCount === 0) {
        return 0;
      }
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'USER_DISABLED',
        resourceType: 'user',
        resourceId: targetId,
        ipAddress: req.ip,
        details: { reason },
        client: tx,
      });
      return upd.rowCount;
    });
    if (rowCount === 0) {
      res.status(404).json({ error: 'Utilisateur introuvable.' });
      return;
    }

    res.json({ ok: true, userId: targetId, disabledAt: now });
  });

  router.post('/admin/users/:id/enable', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const targetId = String(req.params.id);
    const now = new Date().toISOString();
    const rowCount = await getDb().transaction(async (tx) => {
      const upd = await tx.execute(
        'UPDATE users SET disabled_at = NULL, disabled_reason = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [now, targetId]
      );
      if (upd.rowCount === 0) return 0;
      await writeAuditLog({
        actorUserId: req.user!.id, actorRole: req.user!.role, action: 'USER_ENABLED',
        resourceType: 'user', resourceId: targetId, ipAddress: req.ip, client: tx,
      });
      return upd.rowCount;
    });
    if (rowCount === 0) {
      res.status(404).json({ error: 'Utilisateur introuvable.' });
      return;
    }

    res.json({ ok: true, userId: targetId });
  });

  router.post('/admin/storage/cleanup-orphans', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const report = await runControlledOrphanCleanup({
      dryRun: Boolean(req.body?.dryRun),
      graceHours: req.body?.graceHours !== undefined ? Number(req.body.graceHours) : undefined,
      actorUserId: req.user!.id,
    });
    res.json({ report });
  });

  router.get('/admin/storage/operations', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const rawStatus = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    if (rawStatus && !['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(rawStatus)) {
      res.status(400).json({ error: 'Statut outbox invalide (PENDING, PROCESSING, COMPLETED, FAILED).' });
      return;
    }
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const summary = await listStorageOperationsSummary(getDb(), {
      status: rawStatus as StorageOperationStatus | undefined,
      limit: Number.isFinite(rawLimit) ? rawLimit : undefined,
    });
    res.json(summary);
  });

  router.post('/admin/storage/process-outbox', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const body = req.body ?? {};
    const report = await runStorageOutboxWorker({
      db: getDb(),
      batchSize: body.batchSize !== undefined ? Number(body.batchSize) : undefined,
      maxBatches: body.maxBatches !== undefined ? Number(body.maxBatches) : undefined,
      dryRun: Boolean(body.dryRun),
      operationIds: Array.isArray(body.operationIds) ? body.operationIds.map(String) : undefined,
      actorUserId: req.user!.id,
    });
    res.json({ report });
  });

  // ---------------------------------------------------------------------------
  // LOT 8 — integration connector status (observability only; no real external connector is
  // activated yet — see docs/LOT8_IMPLEMENTATION_REPORT.md). Never returns secret values.
  // ---------------------------------------------------------------------------
  router.get(
    '/integrations/status',
    requireRole('admin'),
    rateLimit(30, 60_000, 'integrations-status'),
    async (req: AuthenticatedRequest, res) => {
      const snapshot = await integrationRegistry.statusSnapshot();
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'INTEGRATION_STATUS_VIEWED',
        resourceType: 'integration',
        ipAddress: req.ip,
        critical: false,
      });
      res.json({ integrations: snapshot });
    }
  );

  router.get('/partners/internal-console', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const [remunConfig, financialEvents, allocations, partnerships, auditLogs, proAccounts, aiUsageSummary] = await Promise.all([
      db.queryOne<Record<string, unknown>>('SELECT * FROM remuneration_config LIMIT 1'),
      db.queryAll<Record<string, unknown>>('SELECT * FROM financial_events ORDER BY recorded_at DESC'),
      db.queryAll<Record<string, unknown>>('SELECT * FROM revenue_allocations'),
      db.queryAll<Record<string, unknown>>('SELECT * FROM partnerships ORDER BY created_at DESC'),
      db.queryAll<Record<string, unknown>>('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 25'),
      db.queryAll<Record<string, unknown>>('SELECT * FROM professional_accounts'),
      db.queryOne<{ calls: number; tokens: number; cost_eur: number }>(
        "SELECT COUNT(*) as calls, COALESCE(SUM(total_tokens), 0) as tokens, COALESCE(SUM(estimated_cost_eur), 0) as cost_eur FROM ai_usage_logs WHERE status = 'ALLOWED'"
      ),
    ]);

    const totalCasesRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM cases');
    const totalDocsRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM documents WHERE deleted_at IS NULL');
    const transmittedRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(DISTINCT case_id) as cnt FROM transmissions');

    const totalCases = Number(totalCasesRow?.cnt ?? 0);
    const totalDocs = Number(totalDocsRow?.cnt ?? 0);
    const transmittedCases = Number(transmittedRow?.cnt ?? 0);

    const potentialGrossEur = financialEvents
      .filter((e) => e.status === 'POTENTIEL')
      .reduce((sum, e) => sum + Number(e.gross_amount_eur), 0);
    const realizedGrossEur = financialEvents
      .filter((e) => e.status === 'RÉALISÉ')
      .reduce((sum, e) => sum + Number(e.gross_amount_eur), 0);

    const simulation = simulateScaleEconomics([1000, 10000, 50000, 100000, 500000], {
      ...DEFAULT_ECONOMICS_ASSUMPTIONS,
      m432hzSharePercent: Number(remunConfig?.m432hz_percent ?? 50),
    });

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'INTERNAL_FINANCE_VIEWED',
      resourceType: 'finance',
      ipAddress: req.ip,
    });

    res.json({
      remunerationConfig: remunConfig,
      financialEvents: financialEvents.map((ev) => ({
        ...ev,
        allocations: allocations.filter((a) => a.financial_event_id === ev.id),
      })),
      partnerships,
      proAccounts,
      auditLogs,
      aiUsageSummary: {
        allowedCalls: Number(aiUsageSummary?.calls ?? 0),
        totalTokens: Number(aiUsageSummary?.tokens ?? 0),
        estimatedCostEur: Number(aiUsageSummary?.cost_eur ?? 0),
      },
      unitEconomics: {
        dossiersActifs: totalCases,
        documentsParDossier: totalCases > 0 ? Number((totalDocs / totalCases).toFixed(1)) : 0,
        dossiersTransmis: transmittedCases,
        tauxTransmissionPercent: totalCases > 0 ? Math.round((transmittedCases / totalCases) * 100) : 0,
        cacEstimeEur: 38,
        ltvHypothetiqueEur: 145,
        coutMoyenDossierEur: 3.84,
        coutIaMoyenEur: 0.42,
        coutStockageMoyenEur: 0.14,
        coutChatbotMoyenEur: 0.09,
        coutVocalEstimeEur: 0.35,
        revenuPotentielEur: potentialGrossEur,
        revenuRealiseEur: realizedGrossEur,
      },
      scaleSimulation: simulation,
    });
  });

  router.patch('/partners/remuneration-config', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const { m432hzPercent, facilitatorPercent, modelName, legalValidationStatus } = req.body ?? {};
    const m432 = Number(m432hzPercent);
    const fac = Number(facilitatorPercent);
    if (!Number.isFinite(m432) || !Number.isFinite(fac) || Math.abs(m432 + fac - 100) > 0.01) {
      res.status(400).json({ error: 'La somme M432Hz % + Maître Jean-Marie % doit être égale à 100 %.' });
      return;
    }
    await getDb().transaction(async (tx) => {
      await tx.execute(
        `UPDATE remuneration_config
         SET m432hz_percent = ?, facilitator_percent = ?, model_name = ?, legal_validation_status = ?, updated_at = ?
         WHERE id = 'remun-default'`,
        [
          m432,
          fac,
          String(modelName || 'Modèle interne configurable'),
          String(legalValidationStatus || 'À VALIDER JURIDIQUEMENT'),
          new Date().toISOString(),
        ]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'REMUNERATION_CONFIG_UPDATED',
        resourceType: 'finance',
        details: { m432hzPercent: m432, facilitatorPercent: fac },
        ipAddress: req.ip,
        client: tx,
      });
    });

    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // 10. INTERNAL NOTIFICATIONS (/api/v1/notifications) — LOT 5 socle
  // In-app only (no email/SMS/push). Strictly scoped to req.user!.id, which is the ONLY
  // source of recipient identity — never a client-supplied id/param.
  // ---------------------------------------------------------------------------
  router.get('/notifications', requireAuth, async (req: AuthenticatedRequest, res) => {
    const rawStatus = String(req.query.status ?? 'ALL').toUpperCase();
    const status: NotificationStatusFilter = ['ALL', 'UNREAD', 'READ'].includes(rawStatus)
      ? (rawStatus as NotificationStatusFilter)
      : 'ALL';
    const rawCategory = req.query.category ? String(req.query.category).toUpperCase() : undefined;
    const category: NotificationCategory | undefined = (['TRANSMISSION', 'SALE_PROOF', 'SYSTEM'] as const).includes(
      rawCategory as NotificationCategory
    )
      ? (rawCategory as NotificationCategory)
      : undefined;
    const page = Number.parseInt(String(req.query.page ?? '1'), 10);
    const pageSize = Number.parseInt(String(req.query.pageSize ?? '20'), 10);

    const result = await listNotificationsForUser({
      userId: req.user!.id,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 20,
      status,
      category,
    });
    res.json(result);
  });

  router.get('/notifications/unread-count', requireAuth, async (req: AuthenticatedRequest, res) => {
    const unreadCount = await countUnreadNotifications(req.user!.id);
    res.json({ unreadCount });
  });

  router.patch('/notifications/read-all', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { updated } = await markAllNotificationsRead(req.user!.id);
    res.json({ updated });
  });

  router.patch('/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { found } = await markNotificationReadState({ id: String(req.params.id), userId: req.user!.id, read: true });
    if (!found) {
      res.status(404).json({ error: 'Notification introuvable.' });
      return;
    }
    res.json({ ok: true });
  });

  router.patch('/notifications/:id/unread', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { found } = await markNotificationReadState({ id: String(req.params.id), userId: req.user!.id, read: false });
    if (!found) {
      res.status(404).json({ error: 'Notification introuvable.' });
      return;
    }
    res.json({ ok: true });
  });

  registerHermesRoutes(router);
  registerSaleTrackingRoutes(router);
  registerDossierRoutes(router);

  // Explicit JSON 404 for unknown API paths
  router.use((_req, res) => {
    res.status(404).json({ error: 'Route API introuvable.' });
  });

  // Fail-closed JSON error handler for async route rejections (e.g., AUDIT_LOG_FAILURE)
  router.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled API route error:', err);
    if (res.headersSent) return;
    const message = err instanceof Error ? err.message : 'Erreur interne du serveur.';
    res.status(500).json({ error: message });
  });

  return router;
}
