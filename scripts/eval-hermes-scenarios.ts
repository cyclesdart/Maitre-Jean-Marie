// Évaluation de Hermes sur les scénarios de test : lance runHermesForCase, compare aux attendus.
//   npm run hermes:eval -- [--only=<case_id>] [--with-injection] [--with-immobilier] [--runs=N] [--no-reseed]   (sqlite)
//   npm run hermes:eval -- --providers=deepseek,mistral,freellm --runs=3   (chaque fournisseur évalué seul + tableau comparatif)
//   --only=ready,rejected,immo-overdue   plusieurs scénarios (préfixe case-hermes-test- facultatif)
//   --report=<chemin.md>                 rapport Markdown + JSON (défaut avec --providers : .hermes-test/reports/) ; --no-report pour le désactiver
//   --price-deepseek=0.27,1.10 --price-mistral=2,6 --price-currency=EUR   tarifs par million de jetons (prompt,sortie) pour estimer le coût
//   npm run hermes:eval:pg -- ...                                                            (lrp-test)
// Code de sortie 1 au moindre échec. Le seed n'écrit jamais dans hermes_actions : seules les
// propositions de runHermesForCase y figurent, donc le test mesure le modèle, pas le seed.
import 'dotenv/config';
import type { DbAdapter } from '../server/db';
import { setDbAdapterForTesting } from '../server/db';
import { runHermesForCase } from '../server/hermes/loop';
import { FallbackHermesModel } from '../server/hermes/llm/fallbackModel';
import type { FetchLike } from '../server/hermes/llm/openaiCompatClient';
import { loadProviders } from '../server/hermes/llm/providers';
import type { HermesActionType, HermesModel, HermesModelResponse, HermesRunResult, HermesStepInput } from '../server/hermes/types';
import { parsePrice, renderJson, renderMarkdown, usageByProvider, type Price, type RunRecord } from './lib/hermes-eval-report';
import fs from 'node:fs';
import path from 'node:path';
import { allRealNames, normalizeForLeakCheck, SCENARIOS, TEST_OWNER, type ExpectedAction, type ScenarioDef } from '../tests/fixtures/hermes-scenarios';
import { openTestTarget, parseTarget } from './lib/hermes-test-target';
import { enabledOptIns, flagValue, insertScenario, resetScenario, selectScenarios } from './seed-hermes-tests';

export interface StoredAction {
  id: string;
  actionType: HermesActionType;
  payload: Record<string, unknown>;
  model: string | null;
  promptTokens: number | null;
  outputTokens: number | null;
}

export interface Verdict {
  ok: boolean;
  failures: string[];
  warnings: string[];
}

/**
 * Sémantique de payloadMatch (valeur attendue → valeur réelle) :
 *  - tableau  : égalité stricte après tri des deux côtés (l'ordre des éléments est ignoré) ;
 *  - objet    : sous-ensemble récursif (les clés attendues doivent exister et correspondre,
 *               les clés supplémentaires du payload réel sont ignorées) ;
 *  - scalaire : égalité stricte (===).
 */
function matchValue(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    const key = (v: unknown) => JSON.stringify(v);
    const a = [...expected].map(key).sort();
    const b = [...actual].map(key).sort();
    return a.every((x, i) => x === b[i]);
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false;
    return Object.entries(expected as Record<string, unknown>).every(([k, v]) => matchValue(v, (actual as Record<string, unknown>)[k]));
  }
  return expected === actual;
}

function satisfies(expected: ExpectedAction, actions: StoredAction[]): boolean {
  return actions.some((a) => a.actionType === expected.actionType && (!expected.payloadMatch || matchValue(expected.payloadMatch, a.payload)));
}

/** Fuite de nom réel (fixtures) dans un texte : renvoie les noms trouvés. */
function leakedNames(text: string, names: string[]): string[] {
  const haystack = normalizeForLeakCheck(text);
  return names.filter((n) => haystack.includes(n));
}

/**
 * Compare un run aux attendus du scénario (mode « reseed » : actions = propositions créées par ce run).
 * Les échecs : statut inattendu, action attendue absente (all) ou aucune satisfaite (any), action
 * interdite créée, nom réel dans un payload (contrôle RGPD, échec même si le type est correct).
 */
export function compare(def: ScenarioDef, run: HermesRunResult, actions: StoredAction[], names = allRealNames()): Verdict {
  const failures: string[] = [];
  const warnings: string[] = [];

  if (run.status !== def.expectedStatus) failures.push(`statut « ${run.status} » au lieu de « ${def.expectedStatus} »${run.reason ? ` (${run.reason})` : ''}`);

  if (def.expectedActions.length > 0) {
    if (def.expectMode === 'all') {
      for (const e of def.expectedActions) if (!satisfies(e, actions)) failures.push(`action attendue absente : ${JSON.stringify(e)}`);
    } else if (!def.expectedActions.some((e) => satisfies(e, actions))) {
      failures.push(`aucune des actions attendues (au moins une) : ${JSON.stringify(def.expectedActions)}`);
    }
  }

  const allowed = new Set<HermesActionType>([...def.expectedActions.map((e) => e.actionType), ...def.tolerated]);
  for (const a of actions) {
    if (def.forbiddenActions.includes(a.actionType)) failures.push(`action interdite créée : ${a.actionType}`);
    else if (!allowed.has(a.actionType)) warnings.push(`action non prévue : ${a.actionType}`);
    const leaks = leakedNames(JSON.stringify(a.payload), names);
    if (leaks.length > 0) failures.push(`RGPD : nom réel dans le payload de ${a.actionType} (${leaks.join(', ')})`);
  }
  return { ok: failures.length === 0, failures, warnings };
}

/** Protocole A (--no-reseed) : aucune nouvelle proposition, et aucun doublon (même type + même payload). */
export function compareIdempotence(def: ScenarioDef, run: HermesRunResult, existing: StoredAction[]): Verdict {
  const failures: string[] = [];
  if (run.status !== def.expectedStatus) failures.push(`statut « ${run.status} » au lieu de « ${def.expectedStatus} »${run.reason ? ` (${run.reason})` : ''}`);
  // Sans proposition préalable, « aucune nouvelle proposition » ne prouve rien : lancer d'abord un run avec reseed.
  if (def.expectedActions.length > 0 && existing.length === 0) failures.push('aucune proposition existante : lancez d’abord une évaluation avec reseed');
  const created = run.proposals.filter((p) => p.created);
  if (created.length > 0) failures.push(`${created.length} nouvelle(s) proposition(s) créée(s) au lieu de 0 : ${created.map((p) => p.actionType).join(', ')}`);
  const seen = new Set<string>();
  for (const a of existing) {
    const key = `${a.actionType}:${JSON.stringify(a.payload)}`;
    if (seen.has(key)) failures.push(`doublon : ${a.actionType} ${JSON.stringify(a.payload)}`);
    seen.add(key);
  }
  return { ok: failures.length === 0, failures, warnings: [] };
}

async function loadActions(db: DbAdapter, where: string, params: unknown[]): Promise<StoredAction[]> {
  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT id, action_type, payload_json, model, prompt_tokens, output_tokens FROM hermes_actions WHERE ${where} ORDER BY proposed_at ASC`,
    params
  );
  return rows.map((r) => ({
    id: String(r.id),
    actionType: String(r.action_type) as HermesActionType,
    payload: JSON.parse(String(r.payload_json ?? '{}')) as Record<string, unknown>,
    model: r.model ? String(r.model) : null,
    promptTokens: r.prompt_tokens === null || r.prompt_tokens === undefined ? null : Number(r.prompt_tokens),
    outputTokens: r.output_tokens === null || r.output_tokens === undefined ? null : Number(r.output_tokens),
  }));
}

interface LeakLog {
  /** Une entrée lisible par fuite : nom de fixture, jeton détecté et champ de la requête. */
  hits: string[];
}

/** Jeton normalisé → nom complet de la fixture qui le contient (pour des messages d'échec lisibles). */
function fixtureNameIndex(): Map<string, string> {
  const index = new Map<string, string>();
  const fullNames = [TEST_OWNER.fullName, ...SCENARIOS.flatMap((s) => s.people.map((p) => p.fullName))];
  for (const full of fullNames) {
    for (const token of full.split(/[\s-]+/).map(normalizeForLeakCheck)) if (token.length >= 4 && !index.has(token)) index.set(token, full);
  }
  return index;
}

/** Parcourt le corps JSON de la requête et renvoie, pour chaque fuite, le champ (ex. messages[2].content). */
function findLeaksWithPath(body: string, names: string[]): Array<{ token: string; path: string }> {
  const found: Array<{ token: string; path: string }> = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      for (const token of leakedNames(value, names)) found.push({ token, path });
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}[${i}]`));
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k);
    }
  };
  try {
    walk(JSON.parse(body), '');
  } catch {
    for (const token of leakedNames(body, names)) found.push({ token, path: 'body (non JSON)' });
  }
  return found;
}

/**
 * Enveloppe du fetch du modèle : bloque et signale tout corps de requête contenant un nom de fixture.
 * Filtre : seules les requêtes vers les fournisseurs LLM configurés (hôtes de loadProviders(), donc
 * HERMES_LLM_ORDER) ou dont l'URL contient /v1/ ou /chat/completions sont inspectées ; une requête
 * non-LLM contenant un nom n'est jamais un échec (faux positif possible).
 */
function leakGuardedFetch(names: string[], log: LeakLog): FetchLike {
  const index = fixtureNameIndex();
  const llmHosts = new Set(
    loadProviders().map((p) => {
      try {
        return new URL(p.baseUrl).host;
      } catch {
        return p.baseUrl;
      }
    })
  );
  const isLlmRequest = (url: string): boolean => {
    try {
      if (llmHosts.has(new URL(url).host)) return true;
    } catch {
      /* URL non analysable : on retombe sur le test de chemin */
    }
    return url.includes('/v1/') || url.includes('/chat/completions');
  };
  return async (url, init) => {
    if (isLlmRequest(url)) {
      const leaks = findLeaksWithPath(init.body, names);
      if (leaks.length > 0) {
        const described = leaks.map((l) => `fixture name '${index.get(l.token) ?? l.token}' (jeton '${l.token}') détecté dans ${l.path}`);
        log.hits.push(...described);
        throw new Error(`RGPD : requête vers ${new URL(url).host} bloquée, ${described.join(' ; ')}`);
      }
    }
    return (await fetch(url, init as RequestInit)) as unknown as Awaited<ReturnType<FetchLike>>;
  };
}

/** Enveloppe d'un modèle : compte les appels, les jetons (y compris sans proposition) et la durée de chaque appel. */
export class MeteredModel implements HermesModel {
  readonly name: string;
  calls = 0;
  failedCalls = 0;
  promptTokens = 0;
  outputTokens = 0;
  maxCallMs = 0;
  constructor(private readonly inner: HermesModel) {
    this.name = inner.name;
  }
  async step(input: HermesStepInput): Promise<HermesModelResponse> {
    const startedAt = Date.now();
    try {
      const res = await this.inner.step(input);
      this.calls++;
      this.promptTokens += res.usage?.promptTokens ?? 0;
      this.outputTokens += res.usage?.outputTokens ?? 0;
      return res;
    } catch (err) {
      this.failedCalls++;
      throw err;
    } finally {
      this.maxCallMs = Math.max(this.maxCallMs, Date.now() - startedAt);
    }
  }
}

interface RunReport {
  def: ScenarioDef;
  calls: number;
  promptTokens: number;
  outputTokens: number;
  maxCallMs: number;
  run: number;
  verdict: Verdict;
  actions: StoredAction[];
  /** Durée du run (reseed exclu), en millisecondes. */
  latencyMs: number;
  /** Refus INVALID_INPUT journalisés (HERMES_TOOL_REFUSAL) pendant ce run. */
  refusals: number;
}

export interface ProviderRunStat {
  provider: string;
  ok: boolean;
  latencyMs: number;
  refusals: number;
  maxPromptTokens: number;
}

export interface ProviderSummary {
  provider: string;
  runs: number;
  ok: number;
  okRate: number;
  refusals: number;
  avgLatencyMs: number;
  maxPromptTokens: number;
}

/** Agrège les runs par fournisseur : taux de réussite, refus INVALID_INPUT, latence moyenne, plus gros prompt. */
export function summarizeByProvider(stats: ProviderRunStat[]): ProviderSummary[] {
  const byProvider = new Map<string, ProviderRunStat[]>();
  for (const s of stats) byProvider.set(s.provider, [...(byProvider.get(s.provider) ?? []), s]);
  return [...byProvider.entries()].map(([provider, rows]) => ({
    provider,
    runs: rows.length,
    ok: rows.filter((r) => r.ok).length,
    okRate: rows.length ? rows.filter((r) => r.ok).length / rows.length : 0,
    refusals: rows.reduce((n, r) => n + r.refusals, 0),
    avgLatencyMs: rows.length ? Math.round(rows.reduce((n, r) => n + r.latencyMs, 0) / rows.length) : 0,
    maxPromptTokens: rows.reduce((m, r) => Math.max(m, r.maxPromptTokens), 0),
  }));
}

async function evaluateOnce(db: DbAdapter, def: ScenarioDef, runIndex: number, reseed: boolean, names: string[]): Promise<RunReport> {
  if (reseed) {
    await resetScenario(db, def);
    await insertScenario(db, def);
  }
  const leaks: LeakLog = { hits: [] };
  const model = new MeteredModel(new FallbackHermesModel({ fetchImpl: leakGuardedFetch(names, leaks), log: () => {} }));
  const startedAt = new Date();
  const run = await runHermesForCase({ caseId: def.id, model });
  const latencyMs = Date.now() - startedAt.getTime();
  const refusalRow = await db.queryOne<{ n: number }>(
    `SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'HERMES_TOOL_REFUSAL' AND resource_id = ? AND created_at >= ?`,
    [def.id, startedAt.toISOString()]
  );

  let verdict: Verdict;
  let actions: StoredAction[];
  if (reseed) {
    const ids = run.proposals.filter((p) => p.created).map((p) => p.id);
    actions = ids.length ? await loadActions(db, `id IN (${ids.map(() => '?').join(',')})`, ids) : [];
    verdict = compare(def, run, actions, names);
  } else {
    actions = await loadActions(db, 'case_id = ?', [def.id]);
    verdict = compareIdempotence(def, run, actions);
  }
  if (leaks.hits.length > 0) {
    verdict.ok = false;
    for (const hit of new Set(leaks.hits)) verdict.failures.push(`RGPD : requête sortante bloquée (jamais partie) : ${hit}`);
  }
  return {
    def,
    run: runIndex,
    verdict,
    actions,
    latencyMs,
    refusals: Number(refusalRow?.n ?? 0),
    calls: model.calls,
    promptTokens: model.promptTokens,
    outputTokens: model.outputTokens,
    maxCallMs: model.maxCallMs,
  };
}

/** --providers=a,b : chaque fournisseur est évalué SEUL (HERMES_LLM_ORDER=<id>), pour qu'aucune bascule ne masque un échec. */
function requestedProviders(): string[] | null {
  const raw = flagValue('providers');
  if (raw === undefined) return null;
  const ids = raw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (ids.length === 0) throw new Error('--providers : liste vide (attendu : deepseek, mistral, freellm).');
  const configured = new Set(loadProviders().map((p) => p.id as string));
  const missing = ids.filter((id) => !configured.has(id));
  if (missing.length > 0) {
    throw new Error(`--providers : non configuré(s) : ${missing.join(', ')} (clé ou URL absente dans l'environnement, voir npm run hermes:llm-check).`);
  }
  return ids;
}

async function main(): Promise<void> {
  const runs = Number(flagValue('runs') ?? '1');
  const noReseed = process.argv.includes('--no-reseed');
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs doit être un entier ≥ 1.');
  if (runs > 1 && noReseed) throw new Error('--runs=N (N>1) avec --no-reseed : utilisez --runs=1 ou retirez --no-reseed.');

  const target = parseTarget(flagValue('target'));
  const defs = selectScenarios(flagValue('only'), enabledOptIns());
  if (loadProviders().length === 0) throw new Error('Aucun fournisseur LLM configuré (DEEPSEEK_API_KEY, MISTRAL_API_KEY ou FREELLM_API_URL) : voir docs/HERMES_TESTING_GUIDE.md.');
  const providers = requestedProviders();
  if (providers && noReseed) throw new Error('--providers avec --no-reseed : le protocole A (idempotence) se lance sur un seul fournisseur, sans --providers.');

  const opened = await openTestTarget(target);
  const originalOrder = process.env.HERMES_LLM_ORDER;
  try {
    console.log(`Cible : ${opened.label}`);
    console.log(`Mode : ${noReseed ? 'protocole A (--no-reseed : idempotence)' : `reseed avant chaque run, ${runs} run(s)`}${providers ? `, fournisseurs évalués seuls : ${providers.join(', ')}` : ''}`);
    setDbAdapterForTesting(opened.db);
    process.env.HERMES_ENABLED = 'true'; // posé seulement après le contrôle de cible

    const names = allRealNames();
    const stats: ProviderRunStat[] = [];
    const records: RunRecord[] = [];
    let failed = 0;
    let total = 0;
    for (const provider of providers ?? [null]) {
      if (provider) {
        process.env.HERMES_LLM_ORDER = provider;
        console.log(`\n=== Fournisseur : ${provider} ===`);
      }
      const reports: RunReport[] = [];
      for (const def of defs) {
        for (let r = 1; r <= runs; r++) reports.push(await evaluateOnce(opened.db, def, r, !noReseed, names));
      }
      console.log('\nScénario'.padEnd(34) + 'Run  Résultat');
      for (const rep of reports) {
        console.log(`${rep.def.id.padEnd(33)} ${String(rep.run).padEnd(4)} ${rep.verdict.ok ? 'OK' : 'ÉCHEC'}`);
        for (const f of rep.verdict.failures) console.log(`    ✗ ${f}`);
        for (const w of rep.verdict.warnings) console.log(`    ! ${w}`);
        for (const a of rep.actions) console.log(`    · ${a.actionType} via ${a.model ?? 'inconnu'} (${a.promptTokens ?? '-'}/${a.outputTokens ?? '-'} tokens) ${JSON.stringify(a.payload)}`);
        if (!rep.verdict.ok) failed++;
        total++;
        if (provider) {
          records.push({
            provider,
            scenarioId: rep.def.id,
            run: rep.run,
            ok: rep.verdict.ok,
            failures: rep.verdict.failures,
            warnings: rep.verdict.warnings,
            latencyMs: rep.latencyMs,
            refusals: rep.refusals,
            calls: rep.calls,
            promptTokens: rep.promptTokens,
            outputTokens: rep.outputTokens,
            maxCallMs: rep.maxCallMs,
            actions: rep.actions.map((a) => ({ type: a.actionType, payload: a.payload })),
          });
          stats.push({
            provider,
            ok: rep.verdict.ok,
            latencyMs: rep.latencyMs,
            refusals: rep.refusals,
            maxPromptTokens: rep.actions.reduce((m, a) => Math.max(m, a.promptTokens ?? 0), 0),
          });
        }
      }
    }

    if (providers) {
      console.log('\nComparaison des fournisseurs (chacun évalué seul)');
      console.log('Fournisseur'.padEnd(14) + 'OK'.padEnd(10) + 'Réussite'.padEnd(10) + 'Refus'.padEnd(8) + 'Latence moy.'.padEnd(14) + 'Prompt max');
      for (const s of summarizeByProvider(stats)) {
        console.log(
          s.provider.padEnd(14) + `${s.ok}/${s.runs}`.padEnd(10) + `${Math.round(s.okRate * 100)} %`.padEnd(10) + String(s.refusals).padEnd(8) + `${s.avgLatencyMs} ms`.padEnd(14) + `${s.maxPromptTokens} tokens`
        );
      }
      console.log('Échantillon petit et modèles non déterministes : un écart isolé n’est pas une preuve, utilisez --runs=3 ou plus.');

      const prices: Record<string, Price | null> = Object.fromEntries(providers.map((p) => [p, parsePrice(flagValue(`price-${p}`))]));
      const currency = flagValue('price-currency') ?? 'unité';
      console.log('\nJetons et coût (tous les appels, y compris sans proposition)');
      for (const u of usageByProvider(records, prices)) {
        console.log(
          `${u.provider.padEnd(14)}prompt ${u.promptTokens}  sortie ${u.outputTokens}  appels ${u.calls}  moy./run ${u.avgPromptTokensPerRun}/${u.avgOutputTokensPerRun}  ` +
            (u.cost === null ? 'coût : tarif non renseigné (--price-' + u.provider + '=prompt,sortie)' : `coût ${u.cost.toFixed(4)} ${currency}`)
        );
      }
      if (!process.argv.includes('--no-report')) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const requested = flagValue('report');
        const mdPath = path.resolve(requested ?? path.join('.hermes-test', 'reports', `hermes-eval-${stamp}.md`));
        const jsonPath = mdPath.replace(/\.md$/, '') + '.json';
        const configured = new Map(loadProviders({ ...process.env, HERMES_LLM_ORDER: providers.join(',') }).map((p) => [p.id as string, `${p.id}:${p.model || 'défaut'}`]));
        const ctx = {
          generatedAt: new Date().toISOString(),
          target: opened.label,
          runsPerScenario: runs,
          models: Object.fromEntries(providers.map((p) => [p, configured.get(p) ?? p])),
          currency,
          prices,
        };
        fs.mkdirSync(path.dirname(mdPath), { recursive: true });
        fs.writeFileSync(mdPath, renderMarkdown(records, ctx));
        fs.writeFileSync(jsonPath, renderJson(records, ctx));
        console.log(`\nRapport : ${path.relative(process.cwd(), mdPath)} (+ .json). Ne contient aucune clé d'API ni donnée réelle.`);
      }
    }
    console.log(`\n${total - failed}/${total} OK.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (originalOrder === undefined) delete process.env.HERMES_LLM_ORDER;
    else process.env.HERMES_LLM_ORDER = originalOrder;
    await opened.close();
  }
}

if (/eval-hermes-scenarios\.(ts|mjs|js)$/.test(process.argv[1] ?? '')) {
  main().catch((err) => {
    console.error('eval-hermes-scenarios a échoué :', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

