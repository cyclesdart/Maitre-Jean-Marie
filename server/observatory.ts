import { getObservatoryConfig } from './config';
import { getDb, type DbClient } from './db';

/**
 * LOT 7 — Observatoire du Patrimoine et du Titrement Foncier.
 *
 * Every grouped breakdown this module returns is PASSED THROUGH applyGroupThreshold() before
 * being handed to a caller — public or authenticated. This is not a k-anonymity guarantee (see
 * the limits documented in docs/OBSERVATORY_METHODOLOGY.md and the residual differencing-attack
 * risk noted there), but it is applied unconditionally and identically regardless of which route
 * calls it, so no caller can bypass it by composing filters differently.
 */

export const OBSERVATORY_METHODOLOGY_VERSION = '2026-11-24.1';

export interface GroupCount {
  label: string;
  count: number;
}

export interface ThresholdResult<T extends GroupCount> {
  visible: T[];
  redactedGroupCount: number;
  redactedDossierCount: number;
}

/**
 * Suppresses any group whose count is below the configured minimum. Redacted groups are not
 * silently dropped without a trace: the caller always learns HOW MANY groups and dossiers were
 * redacted (never which ones, never their individual counts — that would defeat the purpose),
 * so a response is never presented as exhaustive when it is not.
 */
export function applyGroupThreshold<T extends GroupCount>(rows: T[], minGroupSize: number): ThresholdResult<T> {
  const visible: T[] = [];
  let redactedGroupCount = 0;
  let redactedDossierCount = 0;
  for (const row of rows) {
    if (row.count >= minGroupSize) {
      visible.push(row);
    } else {
      redactedGroupCount += 1;
      redactedDossierCount += row.count;
    }
  }
  return { visible, redactedGroupCount, redactedDossierCount };
}

export interface ObservatoireFilters {
  territory?: string | null;
  caseType?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
}

function buildCaseFilterClause(
  filters: ObservatoireFilters,
  columnPrefix = ''
): { whereSql: string; andSql: string; params: unknown[] } {
  const p = columnPrefix;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.territory) {
    clauses.push(`${p}territory = ?`);
    params.push(filters.territory);
  }
  if (filters.caseType) {
    clauses.push(`${p}case_type = ?`);
    params.push(filters.caseType);
  }
  if (filters.dateFrom) {
    clauses.push(`${p}created_at >= ?`);
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    clauses.push(`${p}created_at <= ?`);
    params.push(filters.dateTo);
  }
  const joined = clauses.join(' AND ');
  return { whereSql: clauses.length > 0 ? `WHERE ${joined}` : '', andSql: clauses.length > 0 ? `AND ${joined}` : '', params };
}

/**
 * Public, unauthenticated statistics — same route and shape as before LOT 7, now with a
 * confidentiality threshold applied to every grouped breakdown. Deliberately does NOT add new
 * filters or new breakdowns: D8 (public vs. restricted) is not resolved, so no additional data
 * is made newly available through this public path. See getDetailedObservatoireStats() for the
 * authenticated, richer view.
 */
export async function getPublicObservatoireStats(client?: DbClient) {
  const db = client ?? getDb();
  const { minGroupSize } = getObservatoryConfig();

  const cases = await db.queryAll<{ territory: string; case_type: string; completeness_score: number }>(
    'SELECT territory, case_type, completeness_score FROM cases'
  );

  const byTerritoryRows = await db.queryAll<{ label: string; count: number }>(
    'SELECT territory as label, COUNT(*) as count FROM cases GROUP BY territory ORDER BY count DESC'
  );
  const byCaseTypeRows = await db.queryAll<{ label: string; count: number }>(
    'SELECT case_type as label, COUNT(*) as count FROM cases GROUP BY case_type ORDER BY count DESC'
  );
  const missingRows = await db.queryAll<{ label: string; count: number }>(
    `SELECT title as label, COUNT(*) as count
     FROM document_requirements
     WHERE status IN ('MISSING', 'REJECTED')
     GROUP BY code, title
     ORDER BY count DESC
     LIMIT 6`
  );

  const docRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM documents WHERE deleted_at IS NULL');
  const docCount = Number(docRow?.cnt ?? 0);
  const totalScore = cases.reduce((sum, c) => sum + Number(c.completeness_score), 0);

  const byTerritory = applyGroupThreshold(
    byTerritoryRows.map((r) => ({ label: r.label, count: Number(r.count) })),
    minGroupSize
  );
  const byCaseType = applyGroupThreshold(
    byCaseTypeRows.map((r) => ({ label: r.label, count: Number(r.count) })),
    minGroupSize
  );
  const topMissingDocuments = applyGroupThreshold(
    missingRows.map((r) => ({ label: r.label, count: Number(r.count) })),
    minGroupSize
  );

  return {
    anonymizationNotice:
      'Données strictement agrégées et anonymisées à des fins d’intelligence territoriale et de suivi qualité. Aucune donnée personnelle brute n’est exposée ni vendue.',
    confidentialityNotice:
      redactionNotice(minGroupSize, [byTerritory, byCaseType, topMissingDocuments]) ||
      `Aucun groupe n'a été masqué pour cette consultation (seuil de confidentialité : ${minGroupSize} dossiers minimum).`,
    methodologyVersion: OBSERVATORY_METHODOLOGY_VERSION,
    calculatedAt: new Date().toISOString(),
    totalCases: cases.length,
    averageCompletenessScore: cases.length > 0 ? Math.round(totalScore / cases.length) : 0,
    totalDocumentsAnalyzed: docCount,
    averageDocsPerCase: cases.length > 0 ? Number((docCount / cases.length).toFixed(1)) : 0,
    byTerritory: byTerritory.visible.map((r) => ({ territory: r.label, count: r.count })),
    byCaseType: byCaseType.visible.map((r) => ({ caseType: r.label, count: r.count })),
    topMissingDocuments: topMissingDocuments.visible.map((r) => ({ title: r.label, cnt: r.count })),
  };
}

function redactionNotice(minGroupSize: number, results: ThresholdResult<GroupCount>[]): string | null {
  const totalGroups = results.reduce((s, r) => s + r.redactedGroupCount, 0);
  if (totalGroups === 0) return null;
  const totalDossiers = results.reduce((s, r) => s + r.redactedDossierCount, 0);
  return `${totalGroups} groupe(s) représentant ${totalDossiers} dossier(s) au total ont été masqués car ils comptaient individuellement moins de ${minGroupSize} dossiers (seuil de confidentialité). Ces chiffres ne sont donc pas exhaustifs.`;
}

/**
 * Authenticated, filterable, richer view — facilitator/admin only (see server/routes.ts). Adds
 * breakdowns (commune, transmission status) and server-side filters that are deliberately NOT
 * exposed on the public endpoint while D8 remains open: being authenticated does not relax the
 * same confidentiality threshold applied above, it only grants access to a finer-grained,
 * audited view of it.
 */
export async function getDetailedObservatoireStats(filters: ObservatoireFilters, client?: DbClient) {
  const db = client ?? getDb();
  const { minGroupSize } = getObservatoryConfig();
  const { whereSql, params } = buildCaseFilterClause(filters);
  const { andSql: prefixedAndSql, params: prefixedParams } = buildCaseFilterClause(filters, 'c.');

  const cases = await db.queryAll<{ territory: string; case_type: string; commune: string; completeness_score: number }>(
    `SELECT territory, case_type, commune, completeness_score FROM cases ${whereSql}`,
    params
  );

  const byTerritoryRows = await db.queryAll<{ label: string; count: number }>(
    `SELECT territory as label, COUNT(*) as count FROM cases ${whereSql} GROUP BY territory ORDER BY count DESC`,
    params
  );
  const byCaseTypeRows = await db.queryAll<{ label: string; count: number }>(
    `SELECT case_type as label, COUNT(*) as count FROM cases ${whereSql} GROUP BY case_type ORDER BY count DESC`,
    params
  );
  const byCommuneRows = await db.queryAll<{ label: string; count: number }>(
    `SELECT commune as label, COUNT(*) as count FROM cases ${whereSql} GROUP BY commune ORDER BY count DESC`,
    params
  );

  // transmissions has no territory/case_type/created_at columns of its own — the same filters
  // are applied consistently by joining through cases.
  const byTransmissionStatusRows = await db.queryAll<{ label: string; count: number }>(
    `SELECT t.status as label, COUNT(*) as count
     FROM transmissions t
     JOIN cases c ON c.id = t.case_id
     WHERE 1=1 ${prefixedAndSql}
     GROUP BY t.status
     ORDER BY count DESC`,
    prefixedParams
  );

  const docRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM documents d JOIN cases c ON c.id = d.case_id WHERE d.deleted_at IS NULL ${prefixedAndSql}`,
    prefixedParams
  );
  const docCount = Number(docRow?.cnt ?? 0);
  const totalScore = cases.reduce((sum, c) => sum + Number(c.completeness_score), 0);

  const byTerritory = applyGroupThreshold(byTerritoryRows.map((r) => ({ label: r.label, count: Number(r.count) })), minGroupSize);
  const byCaseType = applyGroupThreshold(byCaseTypeRows.map((r) => ({ label: r.label, count: Number(r.count) })), minGroupSize);
  const byCommune = applyGroupThreshold(byCommuneRows.map((r) => ({ label: r.label, count: Number(r.count) })), minGroupSize);
  const byTransmissionStatus = applyGroupThreshold(
    byTransmissionStatusRows.map((r) => ({ label: r.label, count: Number(r.count) })),
    minGroupSize
  );

  return {
    anonymizationNotice:
      'Données strictement agrégées et anonymisées à des fins d’intelligence territoriale et de suivi qualité. Aucune donnée personnelle brute n’est exposée ni vendue.',
    confidentialityNotice:
      redactionNotice(minGroupSize, [byTerritory, byCaseType, byCommune, byTransmissionStatus]) ||
      `Aucun groupe n'a été masqué pour cette consultation (seuil de confidentialité : ${minGroupSize} dossiers minimum).`,
    methodologyVersion: OBSERVATORY_METHODOLOGY_VERSION,
    calculatedAt: new Date().toISOString(),
    appliedFilters: {
      territory: filters.territory ?? null,
      caseType: filters.caseType ?? null,
      dateFrom: filters.dateFrom ?? null,
      dateTo: filters.dateTo ?? null,
    },
    totalCases: cases.length,
    averageCompletenessScore: cases.length > 0 ? Math.round(totalScore / cases.length) : 0,
    totalDocumentsAnalyzed: docCount,
    averageDocsPerCase: cases.length > 0 ? Number((docCount / cases.length).toFixed(1)) : 0,
    byTerritory: byTerritory.visible.map((r) => ({ territory: r.label, count: r.count })),
    byCaseType: byCaseType.visible.map((r) => ({ caseType: r.label, count: r.count })),
    byCommune: byCommune.visible.map((r) => ({ commune: r.label, count: r.count })),
    byTransmissionStatus: byTransmissionStatus.visible.map((r) => ({ status: r.label, count: r.count })),
  };
}

/**
 * Builds a CSV export from the SAME detailed, threshold-protected aggregates — never a raw
 * per-dossier dump. A caller who cannot see an individual dossier in the API can never obtain it
 * through this export, because the export is built from the identical aggregated object the
 * detailed endpoint returns.
 */
export async function exportObservatoireCsv(filters: ObservatoireFilters, client?: DbClient): Promise<string> {
  const stats = await getDetailedObservatoireStats(filters, client);
  const lines: string[] = [];
  lines.push('section,label,count');
  for (const r of stats.byTerritory) lines.push(`territoire,"${r.territory}",${r.count}`);
  for (const r of stats.byCaseType) lines.push(`type_dossier,"${r.caseType}",${r.count}`);
  for (const r of stats.byCommune) lines.push(`commune,"${r.commune}",${r.count}`);
  for (const r of stats.byTransmissionStatus) lines.push(`statut_transmission,"${r.status}",${r.count}`);
  lines.push('');
  lines.push(`# Dossiers totaux (filtres appliqués),${stats.totalCases}`);
  lines.push(`# ${stats.confidentialityNotice.replace(/\n/g, ' ')}`);
  lines.push(`# Méthodologie : ${stats.methodologyVersion} — calculé le ${stats.calculatedAt}`);
  return lines.join('\n');
}
