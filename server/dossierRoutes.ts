import type express from 'express';
import { authorizeCaseAccess } from './authz';
import { getDb } from './db';
import { buildDossierManifest, renderDossierPdf, sha256Hex } from './dossierPdf';
import { requireRole, writeAuditLog, type AuthenticatedRequest } from './security';

export function registerDossierRoutes(router: express.Router): void {
  router.get('/facilitation/cases/:id/dossier.pdf', requireRole('facilitator', 'admin'), async (req: AuthenticatedRequest, res) => {
    const caseId = String(req.params.id);
    const owner = await getDb().queryOne<{ owner_user_id: string }>('SELECT owner_user_id FROM cases WHERE id = ?', [caseId]);
    if (!owner) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const authz = await authorizeCaseAccess({
      actor: req.user!,
      caseId,
      ownerUserId: owner.owner_user_id,
      action: 'transmit',
    });
    if (!authz.allowed) {
      res.status(authz.status).json({ error: authz.reason || 'Accès refusé.' });
      return;
    }

    const manifest = await buildDossierManifest(caseId);
    if (!manifest) {
      res.status(404).json({ error: 'Dossier introuvable.' });
      return;
    }
    const pdf = await renderDossierPdf(manifest);

    // Audit critique AVANT l'envoi : si la journalisation échoue, aucun PDF n'est livré.
    await writeAuditLog({
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'DOSSIER_PDF_GENERATED',
      resourceType: 'case',
      resourceId: caseId,
      ipAddress: req.ip,
      details: { pdfSha256: sha256Hex(pdf), pieces: manifest.pieces.length, ready: manifest.ready },
    });

    const safeRef = manifest.reference.replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="dossier-${safeRef}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(Buffer.from(pdf));
  });
}
