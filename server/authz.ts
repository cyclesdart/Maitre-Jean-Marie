import type { UserRole } from '../src/shared/types';
import { getDb, type DbClient } from './db';

export const KNOWN_USER_ROLES = new Set<UserRole>(['user', 'facilitator', 'admin', 'professional']);

export type CaseAction =
  | 'read'
  | 'upload'
  | 'message'
  | 'sale_declaration'
  | 'validate_document'
  | 'transmit'
  | 'update_transmission_status'
  | 'send_reminder'
  | 'manage_assignments';

export interface AuthzActor {
  id: string;
  role: UserRole;
  fullName?: string;
}

export interface AuthzDecision {
  allowed: boolean;
  status: number;
  reason?: string;
}

export async function isActorAccountActive(actorId: string, client?: DbClient): Promise<{ active: boolean; role?: string; reason?: string }> {
  const db = client ?? getDb();
  const row = await db.queryOne<{
    id: string;
    role: string;
    deleted_at: string | null;
    disabled_at: string | null;
  }>('SELECT id, role, deleted_at, disabled_at FROM users WHERE id = ?', [actorId]);

  if (!row || row.deleted_at) {
    return { active: false, reason: 'Compte introuvable ou supprimé.' };
  }
  if (row.disabled_at) {
    return { active: false, reason: 'Compte désactivé.' };
  }
  if (!KNOWN_USER_ROLES.has(row.role as UserRole)) {
    return { active: false, reason: 'Rôle utilisateur inconnu ou non autorisé.' };
  }
  return { active: true, role: row.role };
}

export async function getFacilitatorScope(
  userId: string,
  client?: DbClient
): Promise<{ eligible: boolean; restrictedScope: boolean; reason?: string }> {
  const db = client ?? getDb();
  const fac = await db.queryOne<{ id: string; active: number; restricted_scope?: number }>(
    'SELECT id, active, restricted_scope FROM facilitators WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!fac) {
    return { eligible: false, restrictedScope: true, reason: 'Profil facilitateur introuvable.' };
  }
  if (Number(fac.active) !== 1) {
    return { eligible: false, restrictedScope: true, reason: 'Compte facilitateur inactif ou suspendu.' };
  }
  return { eligible: true, restrictedScope: Number(fac.restricted_scope ?? 0) === 1 };
}

export async function getProfessionalScope(
  userId: string,
  client?: DbClient
): Promise<{ eligible: boolean; organizationId: string | null; reason?: string }> {
  const db = client ?? getDb();
  const pro = await db.queryOne<{ id: string; organization_id: string | null; access_active?: number }>(
    'SELECT id, organization_id, access_active FROM professional_accounts WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!pro) {
    return { eligible: false, organizationId: null, reason: 'Compte professionnel non enregistré.' };
  }
  if (Number(pro.access_active ?? 1) !== 1) {
    return { eligible: false, organizationId: null, reason: 'Accès professionnel désactivé.' };
  }
  return {
    eligible: true,
    organizationId: pro.organization_id ? String(pro.organization_id) : null,
  };
}

export async function hasActiveCaseAssignment(params: {
  caseId: string;
  userId: string;
  actorRole: 'facilitator' | 'professional';
  organizationId?: string | null;
  client?: DbClient;
}): Promise<boolean> {
  const db = params.client ?? getDb();
  if (params.organizationId) {
    const row = await db.queryOne<{ id: string }>(
      `SELECT id FROM case_assignments
       WHERE case_id = ?
         AND actor_role = ?
         AND scope_status = 'ACTIVE'
         AND (assignee_user_id = ? OR organization_id = ?)
       LIMIT 1`,
      [params.caseId, params.actorRole, params.userId, params.organizationId]
    );
    return Boolean(row);
  }

  const row = await db.queryOne<{ id: string }>(
    `SELECT id FROM case_assignments
     WHERE case_id = ?
       AND actor_role = ?
       AND scope_status = 'ACTIVE'
       AND assignee_user_id = ?
     LIMIT 1`,
    [params.caseId, params.actorRole, params.userId]
  );
  return Boolean(row);
}

export async function authorizeCaseAccess(params: {
  actor: AuthzActor;
  caseId: string;
  ownerUserId: string;
  action: CaseAction;
  client?: DbClient;
}): Promise<AuthzDecision> {
  const { actor, caseId, ownerUserId, action, client } = params;

  if (!actor || !actor.id || !KNOWN_USER_ROLES.has(actor.role)) {
    return { allowed: false, status: 403, reason: 'Accès refusé : rôle non reconnu.' };
  }

  const activeCheck = await isActorAccountActive(actor.id, client);
  if (!activeCheck.active) {
    return { allowed: false, status: 403, reason: activeCheck.reason || 'Compte inactif ou supprimé.' };
  }

  if (actor.role === 'admin') {
    return { allowed: true, status: 200 };
  }

  if (actor.role === 'user') {
    if (ownerUserId !== actor.id) {
      return { allowed: false, status: 403, reason: 'Accès refusé à un dossier tiers.' };
    }
    const userAllowedActions: CaseAction[] = ['read', 'upload', 'message', 'sale_declaration'];
    if (!userAllowedActions.includes(action)) {
      return { allowed: false, status: 403, reason: 'Action réservée au facilitateur ou à l’administrateur.' };
    }
    return { allowed: true, status: 200 };
  }

  if (actor.role === 'facilitator') {
    if (action === 'manage_assignments') {
      return { allowed: false, status: 403, reason: 'Gestion des affectations réservée à l’administrateur.' };
    }
    const facScope = await getFacilitatorScope(actor.id, client);
    if (!facScope.eligible) {
      return { allowed: false, status: 403, reason: facScope.reason || 'Facilitateur non habilité.' };
    }
    if (facScope.restrictedScope) {
      const assigned = await hasActiveCaseAssignment({
        caseId,
        userId: actor.id,
        actorRole: 'facilitator',
        client,
      });
      if (!assigned) {
        return { allowed: false, status: 403, reason: 'Accès refusé : dossier hors périmètre d’affectation.' };
      }
    }
    return { allowed: true, status: 200 };
  }

  if (actor.role === 'professional') {
    const proAllowedActions: CaseAction[] = ['read', 'message'];
    if (!proAllowedActions.includes(action)) {
      return {
        allowed: false,
        status: 403,
        reason: 'Action non autorisée pour le rôle professionnel sur ce dossier.',
      };
    }
    const proScope = await getProfessionalScope(actor.id, client);
    if (!proScope.eligible) {
      return { allowed: false, status: 403, reason: proScope.reason || 'Compte professionnel inactif.' };
    }
    const assigned = await hasActiveCaseAssignment({
      caseId,
      userId: actor.id,
      actorRole: 'professional',
      organizationId: proScope.organizationId,
      client,
    });
    if (!assigned) {
      return {
        allowed: false,
        status: 403,
        reason: 'Accès refusé : ce dossier n’est pas affecté à votre compte ou office professionnel.',
      };
    }
    return { allowed: true, status: 200 };
  }

  return { allowed: false, status: 403, reason: 'Accès refusé.' };
}
