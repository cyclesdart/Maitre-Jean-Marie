import type express from 'express';
import { authorizeCaseAccess } from './authz';
import { getDb } from './db';
import { decideAction, executeAction, getHermesAction, HermesError, listHermesActions } from './hermes/queue';
import { isHermesEnabled, isKillSwitchOn, setKillSwitch } from './hermes/policy';
import type { HermesActionStatus } from './hermes/types';
import { requireRole, type AuthenticatedRequest } from './security';

const STATUSES: readonly HermesActionStatus[] = ['PROPOSED', 'APPROVED', 'EXECUTED', 'REJECTED', 'FAILED'];

function sendHermesError(res: express.Response, err: unknown): void {
  if (err instanceof HermesError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  throw err;
}

/**
 * Facilitator console endpoints. Internal names only: no mention of the agent in any
 * user-facing string. Mounted by createApiRouter before the JSON 404 handler.
 */
export function registerHermesRoutes(router: express.Router): void {
  router.get('/facilitation/propositions', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const status = STATUSES.find((s) => s === req.query.status);
    const rows = await listHermesActions({ status, caseId: typeof req.query.caseId === 'string' ? req.query.caseId : undefined });
    const db = getDb();
    const visible = [];
    for (const row of rows) {
      const c = await db.queryOne<{ owner_user_id: string }>('SELECT owner_user_id FROM cases WHERE id = ?', [row.caseId]);
      if (!c) continue;
      const authz = await authorizeCaseAccess({ actor: req.user!, caseId: row.caseId, ownerUserId: c.owner_user_id, action: 'read' });
      if (authz.allowed) visible.push(row);
    }
    res.json({
      propositions: visible,
      enabled: await isHermesEnabled(),
      killSwitch: await isKillSwitchOn(),
    });
  });

  router.post('/facilitation/propositions/:id/approve', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id);
      await decideAction({ id, decision: 'approve', actor: req.user!, note: req.body?.note, ipAddress: req.ip });
      let executed = false;
      try {
        await executeAction({ id, actor: req.user!, ipAddress: req.ip });
        executed = true;
      } catch (err) {
        // Approval is kept even if execution is deferred (e.g. disabled) or fails.
        if (!(err instanceof HermesError)) throw err;
      }
      res.json({ proposition: await getHermesAction(id), executed });
    } catch (err) {
      sendHermesError(res, err);
    }
  });

  router.post('/facilitation/propositions/:id/reject', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    try {
      const proposition = await decideAction({
        id: String(req.params.id),
        decision: 'reject',
        actor: req.user!,
        note: req.body?.note,
        ipAddress: req.ip,
      });
      res.json({ proposition });
    } catch (err) {
      sendHermesError(res, err);
    }
  });

  router.post('/admin/automation/kill-switch', requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const on = req.body?.on === true;
    await setKillSwitch({ on, actorUserId: req.user!.id, actorRole: req.user!.role, ipAddress: req.ip });
    res.json({ killSwitch: await isKillSwitchOn() });
  });
}
