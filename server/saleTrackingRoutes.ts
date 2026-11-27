import crypto from 'node:crypto';
import type express from 'express';
import { authorizeCaseAccess, type CaseAction } from './authz';
import { getDb } from './db';
import { isIsoDate, loadSaleTracking, STANDARD_DIAGNOSTICS } from './saleTracking';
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
    if (status !== 'RECEIVED' && status !== 'REJECTED') {
      res.status(400).json({ error: 'status doit valoir RECEIVED ou REJECTED.' });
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
        details: { diagnosticId: id, status },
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
}
