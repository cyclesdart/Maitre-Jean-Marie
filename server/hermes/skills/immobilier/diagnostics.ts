import { getDb } from '../../../db';
import { DIAGNOSTIC_KINDS, loadSaleTracking } from '../../../saleTracking';
import { proposeAction } from '../../queue';
import { asEnum } from '../common';
import { HermesToolError, type HermesTool } from '../types';
import { propertyRefs } from './refs';

const ALERT_REASONS = ['MISSING', 'REJECTED', 'EXPIRED'] as const;

export const getDiagnosticsStatus: HermesTool = {
  name: 'get_diagnostics_status',
  kind: 'read',
  description:
    'Diagnostics immobiliers par bien (B1, B2…) : type, statut et état calculé par le serveur (OK, MISSING, REJECTED, EXPIRED), date de validité. Aucun libellé de bien.',
  async run(ctx, _input, detail) {
    const tracking = await loadSaleTracking(getDb(), ctx.caseId);
    const refs = propertyRefs(detail);
    const properties = [...refs.entries()].map(([ref, propertyId]) => ({
      ref,
      diagnostics: tracking.diagnostics
        .filter((d) => d.propertyId === propertyId)
        .map((d) => ({ kind: d.kind, status: d.status, state: d.state, validUntil: d.validUntil })),
    }));
    const count = (state: string) => tracking.diagnostics.filter((d) => d.state === state).length;
    return {
      output: JSON.stringify({
        today: tracking.today,
        properties,
        summary: { ok: count('OK'), missing: count('MISSING'), rejected: count('REJECTED'), expired: count('EXPIRED') },
      }),
      untrustedTexts: [],
    };
  },
};

export const proposeDiagnosticMissing: HermesTool = {
  name: 'propose_diagnostic_missing',
  kind: 'propose',
  description:
    'Signale au facilitateur un diagnostic manquant, refusé ou expiré (propertyRef Bn, kind, reason = l’état réel renvoyé par get_diagnostics_status). Informatif. Refusé si l’état réel ne correspond pas au motif.',
  async run(ctx, input, detail) {
    const kind = asEnum(input.kind, DIAGNOSTIC_KINDS, 'kind');
    const reason = asEnum(input.reason, ALERT_REASONS, 'reason');
    const propertyId = propertyRefs(detail).get(String(input.propertyRef ?? ''));
    if (!propertyId) throw new HermesToolError('INVALID_INPUT', 'propertyRef inconnue pour ce dossier (attendu : Bn existant).');

    // Contrôle côté serveur : le motif doit être l'état réel du diagnostic suivi.
    const tracking = await loadSaleTracking(getDb(), ctx.caseId);
    const row = tracking.diagnostics.find((d) => d.propertyId === propertyId && d.kind === kind);
    if (!row) throw new HermesToolError('INVALID_INPUT', `Aucun suivi du diagnostic ${kind} pour ce bien : alerte refusée.`);
    if (row.state !== reason) {
      throw new HermesToolError(
        'INVALID_INPUT',
        `${reason} refusé pour ${kind} : l’état réel est ${row.state}${row.state === 'OK' ? ' (aucune alerte justifiée)' : ''}.`
      );
    }

    const result = await proposeAction({
      caseId: ctx.caseId,
      actionType: 'DIAGNOSTIC_ALERT',
      payload: { diagnosticId: row.id, propertyId, kind, reason },
      model: ctx.modelName,
      usage: ctx.usage,
    });
    return { output: JSON.stringify(result), untrustedTexts: [] };
  },
};
