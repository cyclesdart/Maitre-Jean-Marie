import { getDb } from '../../../db';
import { loadSaleTracking } from '../../../saleTracking';
import type { HermesTool } from '../types';
import { conditionRefs, milestoneRefs } from './refs';

export const getSaleConditions: HermesTool = {
  name: 'get_sale_conditions',
  kind: 'read',
  description:
    'Conditions suspensives de la vente (C1, C2…) : type, statut, échéance et état calculé par le serveur (OVERDUE, DUE_SOON, ON_TRACK, CLOSED, FAILED), jours de retard. Ne calcule jamais une date toi-même.',
  async run(ctx) {
    const tracking = await loadSaleTracking(getDb(), ctx.caseId);
    const conditions = [...conditionRefs(tracking).entries()].map(([ref, c]) => ({
      ref,
      kind: c.kind,
      status: c.status,
      dueDate: c.dueDate,
      state: c.state,
      daysOverdue: c.daysOverdue,
      daysUntilDue: c.daysUntilDue,
    }));
    return { output: JSON.stringify({ today: tracking.today, conditions }), untrustedTexts: [] };
  },
};

export const getSaleMilestones: HermesTool = {
  name: 'get_sale_milestones',
  kind: 'read',
  description:
    'Jalons de la vente (M1, M2…) : compromis, signature de l’acte. Échéance, date de réalisation et état calculé par le serveur (DONE, OVERDUE, DUE_SOON, ON_TRACK), jours de retard.',
  async run(ctx) {
    const tracking = await loadSaleTracking(getDb(), ctx.caseId);
    const milestones = [...milestoneRefs(tracking).entries()].map(([ref, m]) => ({
      ref,
      kind: m.kind,
      dueDate: m.dueDate,
      doneAt: m.doneAt,
      state: m.state,
      daysOverdue: m.daysOverdue,
      daysUntilDue: m.daysUntilDue,
    }));
    return { output: JSON.stringify({ today: tracking.today, milestones }), untrustedTexts: [] };
  },
};
