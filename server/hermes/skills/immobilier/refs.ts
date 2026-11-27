import type { CaseDetail } from '../../../../src/shared/types';
import type { SaleTracking } from '../../../saleTracking';

/** Bn -> id du bien (index dans detail.properties). Aucun libellé ni référence cadastrale exposés. */
export function propertyRefs(detail: CaseDetail): Map<string, string> {
  return new Map(detail.properties.map((p, i) => [`B${i + 1}`, p.id]));
}

/** Cn -> condition, Mn -> jalon (index dans l'ordre d'échéance renvoyé par loadSaleTracking). */
export function conditionRefs(tracking: SaleTracking): Map<string, SaleTracking['conditions'][number]> {
  return new Map(tracking.conditions.map((c, i) => [`C${i + 1}`, c]));
}

export function milestoneRefs(tracking: SaleTracking): Map<string, SaleTracking['milestones'][number]> {
  return new Map(tracking.milestones.map((m, i) => [`M${i + 1}`, m]));
}
