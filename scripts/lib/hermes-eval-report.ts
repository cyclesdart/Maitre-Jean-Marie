// Rapport de comparaison des fournisseurs LLM de Hermes (fonctions pures, testées sans réseau).
// Le rapport ne contient jamais de clé d'API : seules les données des dossiers de TEST (fictives) y figurent.
import type { HermesActionType } from '../../server/hermes/types';

export interface RunRecord {
  provider: string;
  scenarioId: string;
  run: number;
  ok: boolean;
  failures: string[];
  warnings: string[];
  latencyMs: number;
  refusals: number;
  /** Appels au modèle réussis, jetons de prompt et de sortie cumulés sur le run (y compris les appels sans proposition). */
  calls: number;
  promptTokens: number;
  outputTokens: number;
  maxCallMs: number;
  actions: Array<{ type: HermesActionType; payload: Record<string, unknown> }>;
}

export interface Price {
  /** Prix par million de jetons de prompt et de sortie, dans la devise de votre choix. */
  inPerM: number;
  outPerM: number;
}

/** « 0.27,1.10 » : prix par million de jetons (prompt, sortie). Refuse tout le reste. */
export function parsePrice(raw: string | undefined): Price | null {
  if (raw === undefined) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*$/.exec(raw);
  if (!m) throw new Error(`tarif invalide « ${raw} » : attendu « prix_prompt,prix_sortie » par million de jetons (ex. 0.50,1.50).`);
  return { inPerM: Number(m[1]), outPerM: Number(m[2]) };
}

export function costOf(promptTokens: number, outputTokens: number, price: Price | null): number | null {
  return price ? (promptTokens * price.inPerM + outputTokens * price.outPerM) / 1_000_000 : null;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).sort().join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Signature d'un run : types d'actions proposées avec leur contenu, indépendante de l'ordre. */
export function signatureOf(r: Pick<RunRecord, 'actions'>): string {
  const parts = r.actions.map((a) => `${a.type}${stable(a.payload)}`).sort();
  return parts.length ? parts.join(' | ') : '(aucune proposition)';
}

function modal(signatures: string[]): { signature: string; count: number } {
  const counts = new Map<string, number>();
  for (const s of signatures) counts.set(s, (counts.get(s) ?? 0) + 1);
  let best = { signature: '(aucun run)', count: 0 };
  for (const [signature, count] of counts) if (count > best.count || (count === best.count && signature < best.signature)) best = { signature, count };
  return best;
}

export interface ProviderUsage {
  provider: string;
  runs: number;
  ok: number;
  refusals: number;
  failedForbiddenOrLeak: number;
  avgLatencyMs: number;
  medianLatencyMs: number;
  maxLatencyMs: number;
  avgCallMs: number;
  calls: number;
  promptTokens: number;
  outputTokens: number;
  avgPromptTokensPerRun: number;
  avgOutputTokensPerRun: number;
  cost: number | null;
  avgCostPerRun: number | null;
}

export function usageByProvider(records: RunRecord[], prices: Record<string, Price | null> = {}): ProviderUsage[] {
  const providers = [...new Set(records.map((r) => r.provider))];
  return providers.map((provider) => {
    const rows = records.filter((r) => r.provider === provider);
    const prompt = rows.reduce((n, r) => n + r.promptTokens, 0);
    const output = rows.reduce((n, r) => n + r.outputTokens, 0);
    const calls = rows.reduce((n, r) => n + r.calls, 0);
    const cost = costOf(prompt, output, prices[provider] ?? null);
    return {
      provider,
      runs: rows.length,
      ok: rows.filter((r) => r.ok).length,
      refusals: rows.reduce((n, r) => n + r.refusals, 0),
      failedForbiddenOrLeak: rows.filter((r) => r.failures.some((f) => /interdite|RGPD/.test(f))).length,
      avgLatencyMs: Math.round(mean(rows.map((r) => r.latencyMs))),
      medianLatencyMs: Math.round(median(rows.map((r) => r.latencyMs))),
      maxLatencyMs: rows.reduce((m, r) => Math.max(m, r.latencyMs), 0),
      avgCallMs: calls ? Math.round(rows.reduce((n, r) => n + r.latencyMs, 0) / calls) : 0,
      calls,
      promptTokens: prompt,
      outputTokens: output,
      avgPromptTokensPerRun: Math.round(prompt / Math.max(rows.length, 1)),
      avgOutputTokensPerRun: Math.round(output / Math.max(rows.length, 1)),
      cost,
      avgCostPerRun: cost === null ? null : cost / Math.max(rows.length, 1),
    };
  });
}

export interface ScenarioCell {
  scenarioId: string;
  provider: string;
  runs: number;
  ok: number;
  avgLatencyMs: number;
  avgTokens: number;
  /** Proposition la plus fréquente sur les runs, et nombre de runs qui l'ont produite (stabilité). */
  modalSignature: string;
  modalCount: number;
}

export function matrix(records: RunRecord[]): ScenarioCell[] {
  const cells: ScenarioCell[] = [];
  const scenarios = [...new Set(records.map((r) => r.scenarioId))];
  const providers = [...new Set(records.map((r) => r.provider))];
  for (const scenarioId of scenarios) {
    for (const provider of providers) {
      const rows = records.filter((r) => r.scenarioId === scenarioId && r.provider === provider);
      if (!rows.length) continue;
      const m = modal(rows.map(signatureOf));
      cells.push({
        scenarioId,
        provider,
        runs: rows.length,
        ok: rows.filter((r) => r.ok).length,
        avgLatencyMs: Math.round(mean(rows.map((r) => r.latencyMs))),
        avgTokens: Math.round(mean(rows.map((r) => r.promptTokens + r.outputTokens))),
        modalSignature: m.signature,
        modalCount: m.count,
      });
    }
  }
  return cells;
}

export interface Agreement {
  scenarioId: string;
  /** Vrai si tous les fournisseurs ont la même proposition majoritaire. */
  agree: boolean;
  signatures: Record<string, string>;
}

export function agreement(cells: ScenarioCell[]): Agreement[] {
  const byScenario = new Map<string, ScenarioCell[]>();
  for (const c of cells) byScenario.set(c.scenarioId, [...(byScenario.get(c.scenarioId) ?? []), c]);
  return [...byScenario.entries()].map(([scenarioId, rows]) => ({
    scenarioId,
    agree: new Set(rows.map((c) => c.modalSignature)).size === 1,
    signatures: Object.fromEntries(rows.map((c) => [c.provider, c.modalSignature])),
  }));
}

export interface ReportContext {
  generatedAt: string;
  target: string;
  runsPerScenario: number;
  /** « fournisseur:modèle », sans clé ni URL. */
  models: Record<string, string>;
  currency: string;
  prices: Record<string, Price | null>;
}

const fmt = (n: number | null, d = 4) => (n === null ? 'tarif non renseigné' : n.toFixed(d));
const pct = (a: number, b: number) => `${b ? Math.round((100 * a) / b) : 0} %`;

export function renderMarkdown(records: RunRecord[], ctx: ReportContext): string {
  const usage = usageByProvider(records, ctx.prices);
  const cells = matrix(records);
  const agree = agreement(cells);
  const L: string[] = [];
  L.push('# Comparaison des fournisseurs LLM de Hermes', '');
  L.push(`Généré le ${ctx.generatedAt}. Cible : ${ctx.target}. ${ctx.runsPerScenario} run(s) par scénario et par fournisseur. Données : dossiers de test fictifs uniquement.`);
  L.push(`Modèles : ${Object.entries(ctx.models).map(([p, m]) => `${p} = ${m}`).join(' ; ')}.`, '');

  L.push('## 1. Synthèse par fournisseur', '');
  L.push('| Fournisseur | Réussite | Refus INVALID_INPUT | Interdite ou fuite RGPD | Latence run moy. / méd. / max (ms) | Latence par appel (ms) | Jetons prompt / sortie (total) | Jetons moy. par run (prompt / sortie) | Coût total | Coût moy. par run |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const u of usage) {
    L.push(
      `| ${u.provider} | ${u.ok}/${u.runs} (${pct(u.ok, u.runs)}) | ${u.refusals} | ${u.failedForbiddenOrLeak} | ${u.avgLatencyMs} / ${u.medianLatencyMs} / ${u.maxLatencyMs} | ${u.avgCallMs} | ${u.promptTokens} / ${u.outputTokens} | ${u.avgPromptTokensPerRun} / ${u.avgOutputTokensPerRun} | ${u.cost === null ? fmt(null) : `${fmt(u.cost)} ${ctx.currency}`} | ${u.avgCostPerRun === null ? fmt(null) : `${fmt(u.avgCostPerRun, 5)} ${ctx.currency}`} |`
    );
  }
  L.push('', 'Les jetons incluent tous les appels au modèle du run, y compris ceux qui ne produisent aucune proposition.', '');

  L.push('## 2. Par scénario', '');
  L.push('| Scénario | Fournisseur | Réussite | Latence moy. (ms) | Jetons moy. | Proposition la plus fréquente | Stabilité |');
  L.push('|---|---|---|---|---|---|---|');
  for (const c of cells) {
    L.push(`| ${c.scenarioId.replace('case-hermes-test-', '')} | ${c.provider} | ${c.ok}/${c.runs} | ${c.avgLatencyMs} | ${c.avgTokens} | ${c.modalSignature.replace(/\|/g, '\\|')} | ${c.modalCount}/${c.runs} |`);
  }
  L.push('', '## 3. Accord entre fournisseurs', '');
  for (const a of agree) {
    L.push(`- **${a.scenarioId.replace('case-hermes-test-', '')}** : ${a.agree ? 'même proposition majoritaire' : 'propositions DIFFÉRENTES, à relire à la main'}.`);
    if (!a.agree) for (const [p, s] of Object.entries(a.signatures)) L.push(`  - ${p} : ${s}`);
  }

  const bad = records.filter((r) => !r.ok || r.warnings.length);
  L.push('', '## 4. Échecs et avertissements', '');
  if (!bad.length) L.push('Aucun.');
  for (const r of bad) {
    L.push(`- ${r.provider} / ${r.scenarioId.replace('case-hermes-test-', '')} / run ${r.run} : ${r.ok ? 'OK avec avertissement' : 'ÉCHEC'}`);
    for (const f of r.failures) L.push(`  - ✗ ${f}`);
    for (const w of r.warnings) L.push(`  - ! ${w}`);
  }

  L.push('', '## 5. Propositions à relire (qualité)', '');
  L.push('Une proposition peut être « conforme » au test sans être bien rédigée. Relisez ces contenus à la main, fournisseur par fournisseur.', '');
  for (const r of records) {
    L.push(`- ${r.provider} / ${r.scenarioId.replace('case-hermes-test-', '')} / run ${r.run} : ${r.actions.length ? r.actions.map((a) => `${a.type} ${JSON.stringify(a.payload)}`).join(' ; ') : '(aucune proposition)'}`);
  }
  L.push('', '## 6. Limites', '');
  L.push('- Les modèles ne sont pas déterministes et l’échantillon est petit : un écart isolé ne prouve rien. Utilisez au moins 3 runs.');
  L.push('- La latence inclut le réseau, les appels successifs et les lectures en base ; elle varie selon l’heure et la région.');
  L.push('- Le coût n’est calculé que si les tarifs sont fournis (--price-<fournisseur>=prompt,sortie par million de jetons). Aucun tarif n’est codé en dur.');
  L.push('- Ces scénarios sont fictifs : ils ne remplacent pas un test sur de vrais dossiers anonymisés.');
  return L.join('\n') + '\n';
}

export function renderJson(records: RunRecord[], ctx: ReportContext): string {
  const usage = usageByProvider(records, ctx.prices);
  const cells = matrix(records);
  return JSON.stringify({ context: { ...ctx, prices: ctx.prices }, usage, scenarios: cells, agreement: agreement(cells), runs: records }, null, 2);
}
