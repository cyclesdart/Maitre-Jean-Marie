import type { CaseDetail } from '../../../src/shared/types';
import { HermesToolError } from './types';

export function missingRequirements(detail: CaseDetail) {
  return detail.requirements.filter((r) => r.required && (r.status === 'MISSING' || r.status === 'REJECTED'));
}

/** Dn -> document id. Stable for a given case state (index in detail.documents). */
export function documentRefs(detail: CaseDetail): Map<string, string> {
  const map = new Map<string, string>();
  detail.documents.forEach((d, i) => map.set(`D${i + 1}`, d.id));
  return map;
}

/** Pn -> person id. Les noms ne sont jamais exposés au modèle. */
export function personRefs(detail: CaseDetail): Map<string, string> {
  const map = new Map<string, string>();
  detail.people.forEach((p, i) => map.set(`P${i + 1}`, p.id));
  return map;
}

export function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new HermesToolError('INVALID_INPUT', `${field} doit être une liste de chaînes.`);
  }
  return value as string[];
}

export function asEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new HermesToolError('INVALID_INPUT', `${field} doit être dans : ${allowed.join(', ')}.`);
  }
  return value as T;
}
