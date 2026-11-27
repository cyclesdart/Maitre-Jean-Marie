import { getDb } from '../../../db';
import { loadSaleTracking } from '../../../saleTracking';
import { proposeAction } from '../../queue';
import { HermesToolError, type HermesTool } from '../types';
import { conditionRefs, milestoneRefs } from './refs';

export const proposeConditionOverdue: HermesTool = {
  name: 'propose_condition_overdue',
  kind: 'propose',
  description:
    'Alerte le facilitateur sur le retard d’une condition suspensive (Cn) ou d’un jalon (Mn) dont l’état renvoyé par le serveur est OVERDUE. Informatif. Refusé si l’élément n’est pas en retard (une échéance proche DUE_SOON n’est pas un retard).',
  async run(ctx, input) {
    const ref = String(input.ref ?? '');
    const tracking = await loadSaleTracking(getDb(), ctx.caseId);
    const condition = conditionRefs(tracking).get(ref);
    const milestone = milestoneRefs(tracking).get(ref);
    if (!condition && !milestone) throw new HermesToolError('INVALID_INPUT', 'ref inconnue pour ce dossier (attendu : Cn ou Mn existant).');

    // Contrôle côté serveur : le retard est recalculé ici, jamais pris sur la parole du modèle.
    const item = condition ?? milestone!;
    if (item.state !== 'OVERDUE') {
      throw new HermesToolError('INVALID_INPUT', `${ref} refusé : l’état réel est ${item.state}, pas OVERDUE (aucun retard constaté).`);
    }

    const result = await proposeAction({
      caseId: ctx.caseId,
      actionType: 'DEADLINE_ALERT',
      payload: { itemType: condition ? 'CONDITION' : 'MILESTONE', itemId: item.id, kind: item.kind },
      model: ctx.modelName,
      usage: ctx.usage,
    });
    return { output: JSON.stringify(result), untrustedTexts: [] };
  },
};
