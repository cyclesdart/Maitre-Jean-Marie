import { proposeAction } from '../../queue';
import { asEnum, documentRefs, personRefs } from '../common';
import { HermesToolError, type HermesTool } from '../types';

/** TODO(juriste) : liste validée par le fondateur, à relire par le juriste. */
export const BLOCKER_REASONS = ['HEIR_UNREACHABLE', 'CONFLICTING_DOCS', 'EXCEPTION_UNRESOLVED', 'MISSING_IDENTITY'] as const;

export const proposeBlockerFlag: HermesTool = {
  name: 'propose_blocker_flag',
  kind: 'propose',
  description:
    'Signale un blocage au facilitateur (motif dans une liste fermée, référence optionnelle Dn pour une pièce ou Pn pour une personne). Informatif : ne modifie ni le dossier ni les pièces. Refusé si les faits observés ne justifient pas le motif.',
  async run(ctx, input, detail) {
    const reason = asEnum(input.reason, BLOCKER_REASONS, 'reason');
    const payload: Record<string, unknown> = { reason };

    if (input.ref !== undefined && input.ref !== null && input.ref !== '') {
      const ref = String(input.ref);
      const documentId = documentRefs(detail).get(ref);
      const personId = personRefs(detail).get(ref);
      if (!documentId && !personId) throw new HermesToolError('INVALID_INPUT', 'ref inconnue pour ce dossier (attendu : Dn ou Pn existant).');
      if (documentId) payload.documentId = documentId;
      if (personId) payload.personId = personId;
    }

    // Contrôles côté serveur : le modèle ne peut pas déclarer un blocage sans fondement observable.
    if (reason === 'EXCEPTION_UNRESOLVED') {
      const pending = detail.exceptionCount > 0 || detail.documents.some((d) => d.validationState === 'EXCEPTION_REVIEW');
      if (!pending) throw new HermesToolError('INVALID_INPUT', 'Aucune exception en attente : motif refusé.');
    }
    if (reason === 'MISSING_IDENTITY') {
      const identityGap =
        detail.people.some((p) => !p.identityVerified) ||
        detail.requirements.some((r) => r.category === 'identite' && r.required && (r.status === 'MISSING' || r.status === 'REJECTED'));
      if (!identityGap) throw new HermesToolError('INVALID_INPUT', 'Aucun manque d’identité constaté : motif refusé.');
    }
    if (reason === 'CONFLICTING_DOCS' && !payload.documentId) {
      throw new HermesToolError('INVALID_INPUT', 'CONFLICTING_DOCS exige ref = une pièce (Dn).');
    }
    if (reason === 'HEIR_UNREACHABLE' && !payload.personId) {
      throw new HermesToolError('INVALID_INPUT', 'HEIR_UNREACHABLE exige ref = une personne (Pn).');
    }

    const result = await proposeAction({
      caseId: ctx.caseId,
      actionType: 'BLOCKER_FLAG',
      payload,
      model: ctx.modelName,
      usage: ctx.usage,
    });
    return { output: JSON.stringify(result), untrustedTexts: [] };
  },
};
