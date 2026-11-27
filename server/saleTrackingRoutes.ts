import crypto from 'node:crypto';
import type express from 'express';
import { authorizeCaseAccess, type CaseAction } from './authz';
import { getDb } from './db';
import {
  CONDITION_KINDS,
  DUE_DATE_MAX,
  DUE_DATE_MIN,
  isAcceptableDueDate,
  isIsoDate,
  isNotInFuture,
  loadSaleTracking,
  MILESTONE_KINDS,
  STANDARD_DIAGNOSTICS,
} from './saleTracking';
import { requireRole, writeAuditLog, type AuthenticatedRequest } from './security';

/**
 * Suivi immobilier d'une vente, côté facilitateur. Saisie humaine uniquement : Hermes n'écrit jamais
 * dans ces tables. Les états (retard, expiration) sont calculés par loadSaleTracking, pas par l'écran.
 */
async function loadVenteCase(req: AuthenticatedRequest, res: express.Response, action: CaseAction): Promise<{ id: string } | null> {
  const caseId = String(req.params.caseId);
  const row = await getDb().queryOne<{ id: string; owner_user_id: string; case_type: string }>(
    'SELECT id, owner_user_id, case_type FROM cases WHERE id = ?',
    [caseId]
  );
  if (!row) {
    res.status(404).json({ error: 'Dossier introuvable.' });
    return null;
  }
  const authz = await authorizeCaseAccess({ actor: req.user!, caseId, ownerUserId: row.owner_user_id, action });
  if (!authz.allowed) {
    res.status(authz.status).json({ error: authz.reason });
    return null;
  }
  if (row.case_type !== 'vente') {
    res.status(409).json({ error: 'Le suivi immobilier est réservé aux dossiers de type vente.' });
    return null;
  }
  return { id: row.id };
}

export function registerSaleTrackingRoutes(router: express.Router): void {
  router.get('/facilitation/cases/:caseId/sale-tracking', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'read');
    if (!c) return;
    const db = getDb();
    const properties = await db.queryAll<{ id: string; label: string }>('SELECT id, label FROM case_properties WHERE case_id = ? ORDER BY id', [c.id]);
    res.json({ ...(await loadSaleTracking(db, c.id)), properties });
  });

  // Crée les diagnostics standard manquants de chaque bien (idempotent : rien n'est écrasé).
  router.post('/facilitation/cases/:caseId/sale-tracking/init', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const db = getDb();
    let created = 0;
    await db.transaction(async (tx) => {
      const props = await tx.queryAll<{ id: string }>('SELECT id FROM case_properties WHERE case_id = ?', [c.id]);
      const now = new Date().toISOString();
      for (const p of props) {
        for (const kind of STANDARD_DIAGNOSTICS) {
          const r = await tx.execute(
            `INSERT INTO property_diagnostics (id, case_id, property_id, kind, status, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'MISSING', ?, ?, ?) ON CONFLICT (property_id, kind) DO NOTHING`,
            [`diag-${crypto.randomUUID().slice(0, 12)}`, c.id, p.id, kind, req.user!.id, now, now]
          );
          created += r.rowCount ?? 0;
        }
      }
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_TRACKING_INITIALIZED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { created },
        client: tx,
      });
    });
    res.json({ created, ...(await loadSaleTracking(db, c.id)) });
  });

  router.post('/facilitation/cases/:caseId/diagnostics/:id/status', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const status = req.body?.status;
    // MISSING : remet le diagnostic à « manquant » (marqué reçu ou refusé par erreur) ; les dates sont effacées.
    if (status !== 'RECEIVED' && status !== 'REJECTED' && status !== 'MISSING') {
      res.status(400).json({ error: 'status doit valoir RECEIVED, REJECTED ou MISSING.' });
      return;
    }
    const issuedAt = status === 'RECEIVED' && req.body?.issuedAt ? req.body.issuedAt : null;
    const validUntil = status === 'RECEIVED' && req.body?.validUntil ? req.body.validUntil : null;
    if ((issuedAt !== null && !isIsoDate(issuedAt)) || (validUntil !== null && !isIsoDate(validUntil))) {
      res.status(400).json({ error: 'Les dates doivent être au format AAAA-MM-JJ.' });
      return;
    }
    if (issuedAt && validUntil && validUntil < issuedAt) {
      res.status(400).json({ error: 'La date de validité précède la date d’émission.' });
      return;
    }
    const db = getDb();
    const id = String(req.params.id);
    const ok = await db.transaction(async (tx) => {
      const before = await tx.queryOne<{ status: string }>('SELECT status FROM property_diagnostics WHERE id = ? AND case_id = ?', [id, c.id]);
      if (!before) return false;
      const r = await tx.execute(
        'UPDATE property_diagnostics SET status = ?, issued_at = ?, valid_until = ?, updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ?',
        [status, issuedAt, validUntil, req.user!.id, new Date().toISOString(), id, c.id]
      );
      if (r.rowCount === 0) return false;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'DIAGNOSTIC_STATUS_UPDATED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { diagnosticId: id, status, previousStatus: before.status },
        client: tx,
      });
      return true;
    });
    if (!ok) {
      res.status(404).json({ error: 'Diagnostic introuvable pour ce dossier.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Création d'une condition suspensive (type et échéance saisis par le facilitateur). Les états
  // (en retard, échéance proche) restent calculés par loadSaleTracking, jamais envoyés par l'écran.
  router.post('/facilitation/cases/:caseId/conditions', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const kind = req.body?.kind;
    const dueDate = req.body?.dueDate;
    if (typeof kind !== 'string' || !(CONDITION_KINDS as readonly string[]).includes(kind)) {
      res.status(400).json({ error: `kind doit être dans : ${CONDITION_KINDS.join(', ')}.` });
      return;
    }
    if (!isAcceptableDueDate(dueDate)) {
      res.status(400).json({ error: `dueDate doit être une date AAAA-MM-JJ valide entre ${DUE_DATE_MIN} et ${DUE_DATE_MAX}.` });
      return;
    }
    const db = getDb();
    const id = `cond-${crypto.randomUUID().slice(0, 12)}`;
    const created = await db.transaction(async (tx) => {
      // Protection contre le double envoi : même type, même échéance, condition encore en cours.
      const dup = await tx.queryOne<{ id: string }>(
        `SELECT id FROM sale_conditions WHERE case_id = ? AND kind = ? AND due_date = ? AND status = 'PENDING' LIMIT 1`,
        [c.id, kind, dueDate]
      );
      if (dup) return false;
      const now = new Date().toISOString();
      await tx.execute(
        `INSERT INTO sale_conditions (id, case_id, kind, status, due_date, updated_by, created_at, updated_at) VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
        [id, c.id, kind, dueDate, req.user!.id, now, now]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_CONDITION_CREATED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { conditionId: id, kind, dueDate },
        client: tx,
      });
      return true;
    });
    if (!created) {
      res.status(409).json({ error: 'Une condition du même type avec la même échéance est déjà en cours.' });
      return;
    }
    res.status(201).json(await loadSaleTracking(db, c.id));
  });

  // Création d'un jalon (un seul par type et par dossier : contrainte d'unicité de la migration 015).
  router.post('/facilitation/cases/:caseId/milestones', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const kind = req.body?.kind;
    const dueDate = req.body?.dueDate;
    if (typeof kind !== 'string' || !(MILESTONE_KINDS as readonly string[]).includes(kind)) {
      res.status(400).json({ error: `kind doit être dans : ${MILESTONE_KINDS.join(', ')}.` });
      return;
    }
    if (!isAcceptableDueDate(dueDate)) {
      res.status(400).json({ error: `dueDate doit être une date AAAA-MM-JJ valide entre ${DUE_DATE_MIN} et ${DUE_DATE_MAX}.` });
      return;
    }
    const db = getDb();
    const id = `mile-${crypto.randomUUID().slice(0, 12)}`;
    const created = await db.transaction(async (tx) => {
      const r = await tx.execute(
        `INSERT INTO sale_milestones (id, case_id, kind, due_date, done_at, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?) ON CONFLICT (case_id, kind) DO NOTHING`,
        [id, c.id, kind, dueDate, req.user!.id, new Date().toISOString(), new Date().toISOString()]
      );
      if (r.rowCount === 0) return false;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_MILESTONE_CREATED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { milestoneId: id, kind, dueDate },
        client: tx,
      });
      return true;
    });
    if (!created) {
      res.status(409).json({ error: 'Ce jalon est déjà enregistré pour ce dossier.' });
      return;
    }
    res.status(201).json(await loadSaleTracking(db, c.id));
  });

  // ---- Clôture et correction des conditions suspensives et des jalons ----
  // Une condition clôturée (levée ou échouée) et un jalon réalisé ne sont plus « en retard » : le serveur
  // les exclut du calcul des retards, donc des alertes Hermes (propose_condition_overdue les refuse).

  const dateError = (field: string) => `${field} doit être une date AAAA-MM-JJ valide entre ${DUE_DATE_MIN} et ${DUE_DATE_MAX}.`;
  const futureError = (field: string) => `${field} ne peut pas être dans le futur.`;

  // Marquer une condition levée (FULFILLED) ou échouée (FAILED), avec sa date de réalisation.
  router.post('/facilitation/cases/:caseId/conditions/:id/resolve', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const status = req.body?.status;
    const resolvedAt = req.body?.resolvedAt;
    if (status !== 'FULFILLED' && status !== 'FAILED') {
      res.status(400).json({ error: 'status doit valoir FULFILLED (levée) ou FAILED (échouée).' });
      return;
    }
    if (!isAcceptableDueDate(resolvedAt)) {
      res.status(400).json({ error: dateError('resolvedAt') });
      return;
    }
    if (!isNotInFuture(resolvedAt)) {
      res.status(400).json({ error: futureError('resolvedAt') });
      return;
    }
    const db = getDb();
    const id = String(req.params.id);
    const outcome = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; status: string }>('SELECT kind, status FROM sale_conditions WHERE id = ? AND case_id = ?', [id, c.id]);
      if (!row) return 'NOT_FOUND' as const;
      if (row.status !== 'PENDING') return 'CLOSED' as const;
      const r = await tx.execute(
        `UPDATE sale_conditions SET status = ?, resolved_at = ?, updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ? AND status = 'PENDING'`,
        [status, resolvedAt, req.user!.id, new Date().toISOString(), id, c.id]
      );
      if (r.rowCount === 0) return 'CLOSED' as const;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_CONDITION_RESOLVED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { conditionId: id, kind: row.kind, status, resolvedAt },
        client: tx,
      });
      return 'OK' as const;
    });
    if (outcome === 'NOT_FOUND') {
      res.status(404).json({ error: 'Condition introuvable pour ce dossier.' });
      return;
    }
    if (outcome === 'CLOSED') {
      res.status(409).json({ error: 'Cette condition est déjà clôturée.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Corriger l'échéance d'une condition, et/ou sa date de clôture si elle est clôturée.
  router.post('/facilitation/cases/:caseId/conditions/:id/dates', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const dueDate = req.body?.dueDate ?? null;
    const resolvedAt = req.body?.resolvedAt ?? null;
    if (dueDate === null && resolvedAt === null) {
      res.status(400).json({ error: 'Renseignez dueDate et/ou resolvedAt.' });
      return;
    }
    if (dueDate !== null && !isAcceptableDueDate(dueDate)) {
      res.status(400).json({ error: dateError('dueDate') });
      return;
    }
    if (resolvedAt !== null && !isAcceptableDueDate(resolvedAt)) {
      res.status(400).json({ error: dateError('resolvedAt') });
      return;
    }
    if (resolvedAt !== null && !isNotInFuture(resolvedAt)) {
      res.status(400).json({ error: futureError('resolvedAt') });
      return;
    }
    const db = getDb();
    const id = String(req.params.id);
    const outcome = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; status: string; due_date: string; resolved_at: string | null }>(
        'SELECT kind, status, due_date, resolved_at FROM sale_conditions WHERE id = ? AND case_id = ?',
        [id, c.id]
      );
      if (!row) return 'NOT_FOUND' as const;
      if (resolvedAt !== null && row.status === 'PENDING') return 'NOT_CLOSED' as const;
      await tx.execute(
        'UPDATE sale_conditions SET due_date = COALESCE(?, due_date), resolved_at = COALESCE(?, resolved_at), updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ?',
        [dueDate, resolvedAt, req.user!.id, new Date().toISOString(), id, c.id]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_CONDITION_DATES_UPDATED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: {
          conditionId: id,
          kind: row.kind,
          before: { dueDate: String(row.due_date).slice(0, 10), resolvedAt: row.resolved_at ? String(row.resolved_at).slice(0, 10) : null },
          after: { dueDate: dueDate ?? String(row.due_date).slice(0, 10), resolvedAt: resolvedAt ?? (row.resolved_at ? String(row.resolved_at).slice(0, 10) : null) },
        },
        client: tx,
      });
      return 'OK' as const;
    });
    if (outcome === 'NOT_FOUND') {
      res.status(404).json({ error: 'Condition introuvable pour ce dossier.' });
      return;
    }
    if (outcome === 'NOT_CLOSED') {
      res.status(409).json({ error: 'Cette condition n’est pas clôturée : il n’y a pas de date de clôture à corriger.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Marquer un jalon réalisé, avec sa date effective.
  router.post('/facilitation/cases/:caseId/milestones/:id/complete', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const doneAt = req.body?.doneAt;
    if (!isAcceptableDueDate(doneAt)) {
      res.status(400).json({ error: dateError('doneAt') });
      return;
    }
    if (!isNotInFuture(doneAt)) {
      res.status(400).json({ error: futureError('doneAt') });
      return;
    }
    const db = getDb();
    const id = String(req.params.id);
    const outcome = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; done_at: string | null }>('SELECT kind, done_at FROM sale_milestones WHERE id = ? AND case_id = ?', [id, c.id]);
      if (!row) return 'NOT_FOUND' as const;
      if (row.done_at) return 'DONE' as const;
      const r = await tx.execute(
        'UPDATE sale_milestones SET done_at = ?, updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ? AND done_at IS NULL',
        [doneAt, req.user!.id, new Date().toISOString(), id, c.id]
      );
      if (r.rowCount === 0) return 'DONE' as const;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_MILESTONE_COMPLETED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { milestoneId: id, kind: row.kind, doneAt },
        client: tx,
      });
      return 'OK' as const;
    });
    if (outcome === 'NOT_FOUND') {
      res.status(404).json({ error: 'Jalon introuvable pour ce dossier.' });
      return;
    }
    if (outcome === 'DONE') {
      res.status(409).json({ error: 'Ce jalon est déjà réalisé.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Corriger l'échéance d'un jalon, et/ou sa date de réalisation s'il est réalisé.
  router.post('/facilitation/cases/:caseId/milestones/:id/dates', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const dueDate = req.body?.dueDate ?? null;
    const doneAt = req.body?.doneAt ?? null;
    if (dueDate === null && doneAt === null) {
      res.status(400).json({ error: 'Renseignez dueDate et/ou doneAt.' });
      return;
    }
    if (dueDate !== null && !isAcceptableDueDate(dueDate)) {
      res.status(400).json({ error: dateError('dueDate') });
      return;
    }
    if (doneAt !== null && !isAcceptableDueDate(doneAt)) {
      res.status(400).json({ error: dateError('doneAt') });
      return;
    }
    if (doneAt !== null && !isNotInFuture(doneAt)) {
      res.status(400).json({ error: futureError('doneAt') });
      return;
    }
    const db = getDb();
    const id = String(req.params.id);
    const outcome = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; due_date: string; done_at: string | null }>(
        'SELECT kind, due_date, done_at FROM sale_milestones WHERE id = ? AND case_id = ?',
        [id, c.id]
      );
      if (!row) return 'NOT_FOUND' as const;
      if (doneAt !== null && !row.done_at) return 'NOT_DONE' as const;
      await tx.execute(
        'UPDATE sale_milestones SET due_date = COALESCE(?, due_date), done_at = COALESCE(?, done_at), updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ?',
        [dueDate, doneAt, req.user!.id, new Date().toISOString(), id, c.id]
      );
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_MILESTONE_DATES_UPDATED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: {
          milestoneId: id,
          kind: row.kind,
          before: { dueDate: String(row.due_date).slice(0, 10), doneAt: row.done_at ? String(row.done_at).slice(0, 10) : null },
          after: { dueDate: dueDate ?? String(row.due_date).slice(0, 10), doneAt: doneAt ?? (row.done_at ? String(row.done_at).slice(0, 10) : null) },
        },
        client: tx,
      });
      return 'OK' as const;
    });
    if (outcome === 'NOT_FOUND') {
      res.status(404).json({ error: 'Jalon introuvable pour ce dossier.' });
      return;
    }
    if (outcome === 'NOT_DONE') {
      res.status(409).json({ error: 'Ce jalon n’est pas réalisé : il n’y a pas de date de réalisation à corriger.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // ---- Corrections de saisie : rouvrir une clôture, supprimer une saisie erronée ----
  // Rouvrir ne rétablit pas les alertes passées : si l'élément est de nouveau en retard, Hermes le
  // repérera à sa prochaine passe. Supprimer est définitif ; une copie des valeurs va au journal d'audit.

  // Rouvrir une condition clôturée (levée, renoncée ou échouée) : retour à « en cours », date de clôture effacée.
  router.post('/facilitation/cases/:caseId/conditions/:id/reopen', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const db = getDb();
    const id = String(req.params.id);
    const outcome = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; status: string; resolved_at: string | null }>('SELECT kind, status, resolved_at FROM sale_conditions WHERE id = ? AND case_id = ?', [id, c.id]);
      if (!row) return 'NOT_FOUND' as const;
      if (row.status === 'PENDING') return 'OPEN' as const;
      const r = await tx.execute(
        `UPDATE sale_conditions SET status = 'PENDING', resolved_at = NULL, updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ? AND status <> 'PENDING'`,
        [req.user!.id, new Date().toISOString(), id, c.id]
      );
      if (r.rowCount === 0) return 'OPEN' as const;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_CONDITION_REOPENED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { conditionId: id, kind: row.kind, previousStatus: row.status, previousResolvedAt: row.resolved_at ? String(row.resolved_at).slice(0, 10) : null },
        client: tx,
      });
      return 'OK' as const;
    });
    if (outcome === 'NOT_FOUND') {
      res.status(404).json({ error: 'Condition introuvable pour ce dossier.' });
      return;
    }
    if (outcome === 'OPEN') {
      res.status(409).json({ error: 'Cette condition est déjà en cours : il n’y a rien à rouvrir.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Rouvrir un jalon réalisé : retour à « non réalisé », date de réalisation effacée.
  router.post('/facilitation/cases/:caseId/milestones/:id/reopen', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const db = getDb();
    const id = String(req.params.id);
    const outcome = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; done_at: string | null }>('SELECT kind, done_at FROM sale_milestones WHERE id = ? AND case_id = ?', [id, c.id]);
      if (!row) return 'NOT_FOUND' as const;
      if (!row.done_at) return 'OPEN' as const;
      const r = await tx.execute(
        'UPDATE sale_milestones SET done_at = NULL, updated_by = ?, updated_at = ? WHERE id = ? AND case_id = ? AND done_at IS NOT NULL',
        [req.user!.id, new Date().toISOString(), id, c.id]
      );
      if (r.rowCount === 0) return 'OPEN' as const;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_MILESTONE_REOPENED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { milestoneId: id, kind: row.kind, previousDoneAt: String(row.done_at).slice(0, 10) },
        client: tx,
      });
      return 'OK' as const;
    });
    if (outcome === 'NOT_FOUND') {
      res.status(404).json({ error: 'Jalon introuvable pour ce dossier.' });
      return;
    }
    if (outcome === 'OPEN') {
      res.status(409).json({ error: 'Ce jalon n’est pas réalisé : il n’y a rien à rouvrir.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Supprimer une condition saisie par erreur (définitif ; valeurs conservées dans le journal d'audit).
  router.delete('/facilitation/cases/:caseId/conditions/:id', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const db = getDb();
    const id = String(req.params.id);
    const found = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; status: string; due_date: string; resolved_at: string | null }>(
        'SELECT kind, status, due_date, resolved_at FROM sale_conditions WHERE id = ? AND case_id = ?',
        [id, c.id]
      );
      if (!row) return false;
      const r = await tx.execute('DELETE FROM sale_conditions WHERE id = ? AND case_id = ?', [id, c.id]);
      if (r.rowCount === 0) return false;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_CONDITION_DELETED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { conditionId: id, kind: row.kind, status: row.status, dueDate: String(row.due_date).slice(0, 10), resolvedAt: row.resolved_at ? String(row.resolved_at).slice(0, 10) : null },
        client: tx,
      });
      return true;
    });
    if (!found) {
      res.status(404).json({ error: 'Condition introuvable pour ce dossier.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });

  // Supprimer un jalon saisi par erreur (définitif ; valeurs conservées dans le journal d'audit).
  router.delete('/facilitation/cases/:caseId/milestones/:id', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const c = await loadVenteCase(req, res, 'validate_document');
    if (!c) return;
    const db = getDb();
    const id = String(req.params.id);
    const found = await db.transaction(async (tx) => {
      const row = await tx.queryOne<{ kind: string; due_date: string; done_at: string | null }>('SELECT kind, due_date, done_at FROM sale_milestones WHERE id = ? AND case_id = ?', [id, c.id]);
      if (!row) return false;
      const r = await tx.execute('DELETE FROM sale_milestones WHERE id = ? AND case_id = ?', [id, c.id]);
      if (r.rowCount === 0) return false;
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorRole: req.user!.role,
        action: 'SALE_MILESTONE_DELETED',
        resourceType: 'case',
        resourceId: c.id,
        ipAddress: req.ip,
        details: { milestoneId: id, kind: row.kind, dueDate: String(row.due_date).slice(0, 10), doneAt: row.done_at ? String(row.done_at).slice(0, 10) : null },
        client: tx,
      });
      return true;
    });
    if (!found) {
      res.status(404).json({ error: 'Jalon introuvable pour ce dossier.' });
      return;
    }
    res.json(await loadSaleTracking(db, c.id));
  });
}
