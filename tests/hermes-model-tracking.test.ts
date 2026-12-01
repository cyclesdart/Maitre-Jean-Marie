import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHermesTestEnv } from './hermes-helpers';

const { sqlitePath } = prepareHermesTestEnv('hermes-model-tracking');

import { createDbAdapter, getDb, initDatabaseSchema, seedDatabaseIfEmpty, setDbAdapterForTesting } from '../server/db';

test.before(async () => {
  const adapter = createDbAdapter({ dialect: 'sqlite', sqlitePath });
  setDbAdapterForTesting(adapter);
  await initDatabaseSchema(adapter);
  await seedDatabaseIfEmpty(adapter);
});

import { runHermesForCase } from '../server/hermes/loop';
import { FakeHermesModel, type HermesScript } from '../server/hermes/model';
import { runHermesTool } from '../server/hermes/tools';
import { summarizeByProvider } from '../scripts/eval-hermes-scenarios';
import { checkProvider, FREELLM_UPSTREAM_WARNING } from '../scripts/check-llm-providers';

async function toolCallRows(caseId: string) {
  const rows = await getDb().queryAll<{ details_json: string }>(
    `SELECT details_json FROM audit_logs WHERE action = 'HERMES_TOOL_CALL' AND resource_id = ? ORDER BY created_at ASC, rowid ASC`,
    [caseId]
  );
  return rows.map((r) => JSON.parse(r.details_json) as { tool: string; kind: string; model?: string });
}

test('HERMES_TOOL_CALL porte le fournisseur réellement utilisé (champ model), lecture comme proposition', async () => {
  await getDb().execute(`DELETE FROM audit_logs WHERE action = 'HERMES_TOOL_CALL'`);
  const script: HermesScript = ({ stepIndex }) =>
    stepIndex === 0
      ? { toolCalls: [{ name: 'get_case_snapshot', input: {} }, { name: 'propose_checklist_review', input: { findings: ['MISSING_REQUIRED'] } }], model: 'mistral:mistral-large-latest' }
      : { done: true };
  const r = await runHermesForCase({ caseId: 'case-gp-001', model: new FakeHermesModel(script) });
  assert.equal(r.status, 'completed');
  const rows = await toolCallRows('case-gp-001');
  assert.deepEqual(rows.map((x) => [x.tool, x.kind, x.model]), [
    ['get_case_snapshot', 'read', 'mistral:mistral-large-latest'],
    ['propose_checklist_review', 'propose', 'mistral:mistral-large-latest'],
  ]);
});

test('sans modèle précisé par la réponse, le nom du modèle du run est tracé ; un appel direct trace son modelName', async () => {
  await getDb().execute(`DELETE FROM audit_logs WHERE action = 'HERMES_TOOL_CALL'`);
  await runHermesForCase({ caseId: 'case-gp-001', model: new FakeHermesModel(({ stepIndex }) => (stepIndex === 0 ? { toolCalls: [{ name: 'get_case_snapshot', input: {} }] } : { done: true })) });
  assert.equal((await toolCallRows('case-gp-001'))[0].model, 'fake-hermes-v1');
  await getDb().execute(`DELETE FROM audit_logs WHERE action = 'HERMES_TOOL_CALL'`);
  await runHermesTool({ caseId: 'case-gp-001', modelName: 'freellm:default' }, { name: 'get_case_snapshot', input: {} });
  assert.equal((await toolCallRows('case-gp-001'))[0].model, 'freellm:default');
});

test('comparaison : agrégation par fournisseur (taux de réussite, refus, latence moyenne, plus gros prompt)', () => {
  const stat = (provider: string, ok: boolean, latencyMs: number, refusals: number, maxPromptTokens: number) => ({ provider, ok, latencyMs, refusals, maxPromptTokens });
  const [ds, mi] = summarizeByProvider([
    stat('deepseek', true, 4000, 0, 3300),
    stat('deepseek', true, 6000, 1, 3800),
    stat('mistral', true, 2000, 0, 3500),
    stat('mistral', false, 3000, 3, 3900),
    stat('mistral', false, 1000, 0, 0),
    stat('mistral', false, 0, 0, 0),
  ]);
  assert.deepEqual(ds, { provider: 'deepseek', runs: 2, ok: 2, okRate: 1, refusals: 1, avgLatencyMs: 5000, maxPromptTokens: 3800 });
  assert.equal(mi.runs, 4);
  assert.equal(mi.ok, 1);
  assert.equal(mi.okRate, 0.25);
  assert.equal(mi.refusals, 3);
  assert.equal(mi.avgLatencyMs, 1500);
  assert.equal(mi.maxPromptTokens, 3900);
  assert.deepEqual(summarizeByProvider([]), []);
});

test('hermes:llm-check : un fournisseur injoignable donne un échec lisible (jamais la clé), FreeLLM porte l’avertissement', async () => {
  const unreachable = { id: 'freellm' as const, baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-secret-ne-doit-pas-sortir', model: '', timeoutMs: 1500 };
  const c = await checkProvider(unreachable);
  assert.equal(c.ok, false);
  assert.match(c.detail, /erreur réseau|timeout/);
  assert.equal(c.warning, FREELLM_UPSTREAM_WARNING);
  assert.doesNotMatch(JSON.stringify(c), /sk-secret/);
  assert.equal(c.host, '127.0.0.1:9');
  assert.equal((await checkProvider({ ...unreachable, id: 'mistral' })).warning, undefined);
});
