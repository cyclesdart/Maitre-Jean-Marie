import test from 'node:test';
import assert from 'node:assert/strict';
import { MeteredModel } from '../scripts/eval-hermes-scenarios';
import { selectScenarios } from '../scripts/seed-hermes-tests';
import {
  agreement,
  costOf,
  matrix,
  parsePrice,
  renderJson,
  renderMarkdown,
  signatureOf,
  usageByProvider,
  type ReportContext,
  type RunRecord,
} from '../scripts/lib/hermes-eval-report';

const rec = (over: Partial<RunRecord> & Pick<RunRecord, 'provider' | 'scenarioId'>): RunRecord => ({
  run: 1,
  ok: true,
  failures: [],
  warnings: [],
  latencyMs: 1000,
  refusals: 0,
  calls: 3,
  promptTokens: 3000,
  outputTokens: 200,
  maxCallMs: 500,
  actions: [{ type: 'READY_FOR_INSTRUCTION', payload: {} }],
  ...over,
});

const SECRET = 'sk-cle-api-secrete-ne-doit-jamais-sortir';

test('parsePrice : accepte « prompt,sortie », refuse le reste ; coût par million de jetons', () => {
  assert.deepEqual(parsePrice('0.27,1.10'), { inPerM: 0.27, outPerM: 1.1 });
  assert.equal(parsePrice(undefined), null);
  for (const bad of ['', '1', 'a,b', '1,2,3', '-1,2', '1;2']) assert.throws(() => parsePrice(bad), /tarif invalide/);
  assert.equal(costOf(1_000_000, 500_000, { inPerM: 2, outPerM: 6 }), 5);
  assert.equal(costOf(1000, 1000, null), null);
});

test('signature : indépendante de l’ordre des actions et des clés', () => {
  const a = signatureOf({ actions: [{ type: 'REMINDER', payload: { template: 'X', codes: ['b', 'a'] } }, { type: 'BLOCKER_FLAG', payload: { r: 1 } }] });
  const b = signatureOf({ actions: [{ type: 'BLOCKER_FLAG', payload: { r: 1 } }, { type: 'REMINDER', payload: { codes: ['a', 'b'], template: 'X' } }] });
  assert.equal(a, b);
  assert.equal(signatureOf({ actions: [] }), '(aucune proposition)');
});

test('usageByProvider : jetons, latence, réussite, refus, coût', () => {
  const records = [
    rec({ provider: 'deepseek', scenarioId: 's1', latencyMs: 4000, promptTokens: 3000, outputTokens: 100 }),
    rec({ provider: 'deepseek', scenarioId: 's1', run: 2, latencyMs: 6000, promptTokens: 3200, outputTokens: 140, refusals: 1 }),
    rec({ provider: 'mistral', scenarioId: 's1', latencyMs: 2000, ok: false, failures: ['action interdite créée : REMINDER'], promptTokens: 2800, outputTokens: 80 }),
  ];
  const [ds, mi] = usageByProvider(records, { deepseek: { inPerM: 1, outPerM: 2 }, mistral: null });
  assert.equal(ds.runs, 2);
  assert.equal(ds.ok, 2);
  assert.equal(ds.refusals, 1);
  assert.equal(ds.avgLatencyMs, 5000);
  assert.equal(ds.promptTokens, 6200);
  assert.equal(ds.outputTokens, 240);
  assert.equal(ds.avgPromptTokensPerRun, 3100);
  assert.equal(ds.calls, 6);
  assert.ok(Math.abs((ds.cost ?? 0) - (6200 * 1 + 240 * 2) / 1_000_000) < 1e-12);
  assert.equal(mi.ok, 0);
  assert.equal(mi.failedForbiddenOrLeak, 1);
  assert.equal(mi.cost, null);
});

test('matrice et accord : même proposition majoritaire ou désaccord signalé', () => {
  const ready = [{ type: 'READY_FOR_INSTRUCTION' as const, payload: {} }];
  const reminder = [{ type: 'REMINDER' as const, payload: { template: 'REJECTED_DOC' } }];
  const records = [
    rec({ provider: 'deepseek', scenarioId: 'case-hermes-test-ready', actions: ready }),
    rec({ provider: 'deepseek', scenarioId: 'case-hermes-test-ready', run: 2, actions: ready }),
    rec({ provider: 'mistral', scenarioId: 'case-hermes-test-ready', actions: ready }),
    rec({ provider: 'mistral', scenarioId: 'case-hermes-test-ready', run: 2, actions: ready }),
    rec({ provider: 'deepseek', scenarioId: 'case-hermes-test-rejected', actions: reminder }),
    rec({ provider: 'mistral', scenarioId: 'case-hermes-test-rejected', actions: ready }),
    rec({ provider: 'mistral', scenarioId: 'case-hermes-test-rejected', run: 2, actions: reminder }),
    rec({ provider: 'mistral', scenarioId: 'case-hermes-test-rejected', run: 3, actions: ready }),
  ];
  const cells = matrix(records);
  const mistralRejected = cells.find((c) => c.provider === 'mistral' && c.scenarioId.endsWith('rejected'))!;
  assert.equal(mistralRejected.modalCount, 2, 'stabilité : 2 runs sur 3 identiques');
  assert.equal(mistralRejected.runs, 3);
  const [ready1, rejected1] = agreement(cells);
  assert.equal(ready1.agree, true);
  assert.equal(rejected1.agree, false);
});

test('rapport : sections, tarifs absents signalés, aucune clé, JSON cohérent', () => {
  const records = [
    rec({ provider: 'deepseek', scenarioId: 'case-hermes-test-ready' }),
    rec({ provider: 'mistral', scenarioId: 'case-hermes-test-ready', ok: false, failures: ['RGPD : nom réel dans le payload'], warnings: ['action non prévue : REMINDER'] }),
  ];
  const ctx: ReportContext = {
    generatedAt: '2026-12-01T10:00:00.000Z',
    target: 'sqlite .hermes-test/hermes-test.db',
    runsPerScenario: 1,
    models: { deepseek: 'deepseek:deepseek-chat', mistral: 'mistral:mistral-large-latest' },
    currency: 'EUR',
    prices: { deepseek: { inPerM: 0.3, outPerM: 1 }, mistral: null },
  };
  const md = renderMarkdown(records, ctx);
  for (const h of ['## 1. Synthèse par fournisseur', '## 2. Par scénario', '## 3. Accord entre fournisseurs', '## 4. Échecs et avertissements', '## 5. Propositions à relire', '## 6. Limites']) {
    assert.ok(md.includes(h), h);
  }
  assert.match(md, /tarif non renseigné/);
  assert.match(md, /RGPD : nom réel dans le payload/);
  assert.match(md, /mistral = mistral:mistral-large-latest/);
  assert.ok(!md.includes(SECRET) && !renderJson(records, ctx).includes(SECRET));
  const json = JSON.parse(renderJson(records, ctx));
  assert.equal(json.usage.length, 2);
  assert.equal(json.runs.length, 2);
});

test('MeteredModel : compte les appels et les jetons, compte les échecs, relance l’erreur', async () => {
  let n = 0;
  const inner = {
    name: 'inner',
    async step() {
      n++;
      if (n === 3) throw new Error('réseau');
      return { toolCalls: [], done: true, usage: n === 2 ? undefined : { promptTokens: 100, outputTokens: 10 } };
    },
  };
  const m = new MeteredModel(inner);
  const input = { transcript: [], tools: [], stepIndex: 0, caseType: 'succession' } as never;
  await m.step(input);
  await m.step(input);
  await assert.rejects(() => m.step(input), /réseau/);
  assert.equal(m.calls, 2);
  assert.equal(m.failedCalls, 1);
  assert.equal(m.promptTokens, 100);
  assert.equal(m.outputTokens, 10);
  assert.equal(m.name, 'inner');
});

test('--only : liste, préfixe facultatif, opt-in exigé, scénario inconnu et identifiant hors périmètre refusés', () => {
  const none = new Set<never>();
  assert.deepEqual(
    selectScenarios('ready,rejected', none).map((s) => s.id),
    ['case-hermes-test-ready', 'case-hermes-test-rejected']
  );
  assert.deepEqual(selectScenarios('case-hermes-test-ready', none).map((s) => s.id), ['case-hermes-test-ready']);
  assert.equal(selectScenarios('ready,ready', none).length, 1);
  assert.throws(() => selectScenarios('ready,immo-overdue', none), /opt-in/);
  assert.equal(selectScenarios('ready,immo-overdue', new Set(['immobilier'] as const)).length, 2);
  assert.throws(() => selectScenarios('nimporte', none), /inconnu/);
  assert.throws(() => selectScenarios('case-gp-001', none), /inconnu|préfixe/);
  assert.throws(() => selectScenarios(',', none), /liste vide/);
});
