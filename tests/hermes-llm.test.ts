import test from 'node:test';
import assert from 'node:assert/strict';

import { FallbackHermesModel } from '../server/hermes/llm/fallbackModel';
import { LlmAllProvidersFailedError, LlmProviderError } from '../server/hermes/llm/errors';
import { loadProviders, type ProviderConfig } from '../server/hermes/llm/providers';
import { pseudonymizeText } from '../server/hermes/llm/pseudonymize';
import { buildMessages } from '../server/hermes/llm/promptAdapter';
import type { FetchLike } from '../server/hermes/llm/openaiCompatClient';

const providers: ProviderConfig[] = [
  { id: 'deepseek', baseUrl: 'http://ds', apiKey: 'k1', model: 'deepseek-chat', timeoutMs: 50 },
  { id: 'mistral', baseUrl: 'http://mi', apiKey: 'k2', model: 'mistral-large-latest', timeoutMs: 50 },
  { id: 'freellm', baseUrl: 'http://fl', apiKey: 'sk-local', model: '', timeoutMs: 50 },
];
const tools = [{ name: 'get_case_snapshot', kind: 'read' as const, description: 'x' }];
const input = { transcript: [{ role: 'system' as const, content: 's' }], tools, stepIndex: 0 };

const ok = (calls: unknown[] = []) => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { tool_calls: calls } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }) });
const http = (status: number) => ({ ok: false, status, text: async () => 'err' });
const call = { id: 'c1', type: 'function', function: { name: 'get_case_snapshot', arguments: '{}' } };

type Handler = (url: string, init: { signal: AbortSignal }) => Promise<unknown>;
function model(handler: Handler, now = () => 0) {
  const seen: string[] = [];
  const fetchImpl = (async (url: string, init: { signal: AbortSignal }) => {
    seen.push(url);
    return handler(url, init) as never;
  }) as unknown as FetchLike;
  return { m: new FallbackHermesModel({ providers, fetchImpl, now, log: () => {} }), seen };
}

test('deepseek répond : pas de bascule, fournisseur tracé', async () => {
  const { m, seen } = model(async () => ok([call]));
  const r = await m.step(input);
  assert.equal(r.model, 'deepseek:deepseek-chat');
  assert.deepEqual(r.toolCalls, [{ name: 'get_case_snapshot', input: {} }]);
  assert.equal(seen.length, 1);
});

for (const status of [429, 500, 503]) {
  test(`HTTP ${status} sur deepseek : bascule sur mistral`, async () => {
    const { m } = model(async (u) => (u.startsWith('http://ds') ? http(status) : ok()));
    const r = await m.step(input);
    assert.equal(r.model, 'mistral:mistral-large-latest');
    assert.equal(r.done, true);
  });
}

test('timeout deepseek + 500 mistral : bascule sur freellm', async () => {
  const { m, seen } = model((u, init) => {
    if (u.startsWith('http://ds')) return new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
    return Promise.resolve(u.startsWith('http://mi') ? http(500) : ok());
  });
  const r = await m.step(input);
  assert.equal(r.model, 'freellm:default');
  assert.equal(seen.length, 3);
});

test('réponse invalide (outil inconnu) : bascule', async () => {
  const bad = { ...call, function: { name: 'delete_everything', arguments: '{}' } };
  const { m } = model(async (u) => (u.startsWith('http://ds') ? ok([bad]) : ok([call])));
  assert.equal((await m.step(input)).model, 'mistral:mistral-large-latest');
});

for (const status of [401, 403]) {
  test(`HTTP ${status} : échec immédiat, aucune bascule`, async () => {
    const { m, seen } = model(async () => http(status));
    await assert.rejects(m.step(input), (e: unknown) => e instanceof LlmProviderError && e.kind === 'fatal');
    assert.equal(seen.length, 1);
  });
}

test('trois échecs : erreur globale', async () => {
  const { m } = model(async () => http(500));
  await assert.rejects(m.step(input), LlmAllProvidersFailedError);
});

test('circuit breaker : deepseek sauté 60 s après 3 échecs', async () => {
  let t = 0;
  const { m, seen } = model(async (u) => (u.startsWith('http://ds') ? http(500) : ok()), () => t);
  for (let i = 0; i < 3; i++) await m.step(input);
  seen.length = 0;
  await m.step(input);
  assert.ok(!seen.some((u) => u.startsWith('http://ds')));
  t = 61_000;
  seen.length = 0;
  await m.step(input);
  assert.ok(seen[0].startsWith('http://ds'));
});

test('loadProviders : ordre, fournisseurs sans clé ignorés, freellm par URL', () => {
  const p = loadProviders({ MISTRAL_API_KEY: 'm', FREELLM_API_URL: 'http://freellmapi:3001/v1/' } as NodeJS.ProcessEnv);
  assert.deepEqual(p.map((x) => x.id), ['mistral', 'freellm']);
  assert.equal(p[1].baseUrl, 'http://freellmapi:3001/v1');
  assert.equal(p[1].apiKey, 'sk-local');
  assert.throws(() => loadProviders({ HERMES_LLM_ORDER: 'gemini' } as NodeJS.ProcessEnv));
  assert.throws(() => new FallbackHermesModel({ providers: [] }));
});

test('pseudonymisation : noms, adresse, téléphone, email, jetons stables', () => {
  const out = pseudonymizeText('Mme Martin Claire, 12 rue des Lilas, 97100 Basse-Terre, 06 12 34 56 78, a@b.fr. DUPONT Jean puis DUPONT Jean. Code ACTE_NAISSANCE MISSING');
  assert.ok(!/Martin|Lilas|97100|06 12|a@b\.fr|DUPONT/.test(out), out);
  assert.match(out, /\[PERSONNE_1\]/);
  assert.equal(out.match(/\[PERSONNE_2\]/g)?.length, 2);
  assert.match(out, /ACTE_NAISSANCE/);
});

test('messages : tool_result pseudonymisé et balises UNTRUSTED conservées', () => {
  const msgs = buildMessages([{ role: 'tool_result', toolName: 'get_case_snapshot', content: '<UNTRUSTED_USER_DOCUMENT_DATA>\nM. Durand a écrit à x@y.fr\n</UNTRUSTED_USER_DOCUMENT_DATA>' }]);
  const last = msgs[msgs.length - 1].content;
  assert.ok(!/Durand|x@y\.fr/.test(last));
  assert.match(last, /<UNTRUSTED_USER_DOCUMENT_DATA>/);
  assert.match(msgs[0].content, /UNTRUSTED_USER_DOCUMENT_DATA/);
});
