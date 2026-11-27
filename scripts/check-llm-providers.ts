// Contrôle de connectivité des fournisseurs LLM (DeepSeek, Mistral, FreeLLM) : clé valide, modèle accepté,
// appels d'outils au format OpenAI conformes, latence. N'envoie AUCUNE donnée de dossier : un prompt fixe
// et un outil factice. Aucune base de données n'est ouverte.
//   npm run hermes:llm-check                     tous les fournisseurs configurés
//   npm run hermes:llm-check -- --list-models    liste aussi les modèles proposés (pour fixer FREELLM_MODEL)
//   HERMES_LLM_ORDER=mistral npm run hermes:llm-check   un seul fournisseur
import 'dotenv/config';
import { LlmProviderError } from '../server/hermes/llm/errors';
import { chatCompletion } from '../server/hermes/llm/openaiCompatClient';
import { parseToolCalls, type ChatMessage, type ChatTool } from '../server/hermes/llm/promptAdapter';
import { loadProviders, type ProviderConfig } from '../server/hermes/llm/providers';

const PING_TOOLS: ChatTool[] = [
  {
    type: 'function',
    function: {
      name: 'ping',
      description: 'Outil de contrôle de connectivité.',
      parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'], additionalProperties: false },
    },
  },
];
const PING_MESSAGES: ChatMessage[] = [
  { role: 'system', content: 'Tu es un test de connectivité. Réponds uniquement en appelant l’outil demandé.' },
  { role: 'user', content: 'Appelle l’outil ping avec message="ok".' },
];

/** FreeLLMAPI n'est pas un modèle local : c'est une passerelle vers des offres gratuites de fournisseurs externes. */
export const FREELLM_UPSTREAM_WARNING =
  'FreeLLMAPI agrège des offres gratuites de dizaines de fournisseurs cloud externes (Gemini, OpenRouter, Groq, etc.) : même sur le VPS, les requêtes quittent le serveur vers des tiers choisis par son routeur. À valider par le juriste avant d’y envoyer le moindre contenu issu d’un dossier.';

export interface ProviderCheck {
  provider: string;
  model: string;
  host: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
  warning?: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'url invalide';
  }
}

export async function checkProvider(provider: ProviderConfig): Promise<ProviderCheck> {
  const base = {
    provider: provider.id,
    model: provider.model || '(vide : champ « model » omis)',
    host: hostOf(provider.baseUrl),
    warning: provider.id === 'freellm' ? FREELLM_UPSTREAM_WARNING : undefined,
  };
  const startedAt = Date.now();
  try {
    const res = await chatCompletion(provider, { messages: PING_MESSAGES, tools: PING_TOOLS });
    const latencyMs = Date.now() - startedAt;
    let calls;
    try {
      calls = parseToolCalls(res.toolCalls, new Set(['ping']));
    } catch (e) {
      return { ...base, ok: false, latencyMs, detail: `réponse reçue mais appel d'outil non conforme : ${(e as Error).message}` };
    }
    if (calls.length === 0) {
      return { ...base, ok: false, latencyMs, detail: 'réponse reçue mais aucun appel d’outil (le fournisseur ignore peut-être les tools)' };
    }
    return { ...base, ok: true, latencyMs, detail: `appel d'outil conforme (${res.promptTokens}/${res.outputTokens} tokens)` };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    if (err instanceof LlmProviderError) {
      const hint = err.status === 401 || err.status === 403 ? ' (clé invalide ou accès refusé : erreur de configuration, aucune bascule en production)' : '';
      return { ...base, ok: false, latencyMs, detail: `${err.message}${hint}` };
    }
    return { ...base, ok: false, latencyMs, detail: 'erreur inattendue' };
  }
}

/** Liste des identifiants de modèles (GET /models). Jamais la clé dans la sortie. */
export async function listModels(provider: ProviderConfig): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), provider.timeoutMs);
  try {
    const res = await fetch(`${provider.baseUrl}/models`, { headers: { Authorization: `Bearer ${provider.apiKey}` }, signal: controller.signal });
    if (!res.ok) return [`(HTTP ${res.status})`];
    const json = (await res.json()) as { data?: Array<{ id?: unknown }> };
    return (json.data ?? []).map((m) => String(m.id)).filter(Boolean);
  } catch {
    return ['(liste indisponible)'];
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const providers = loadProviders();
  if (providers.length === 0) {
    throw new Error('Aucun fournisseur configuré (DEEPSEEK_API_KEY, MISTRAL_API_KEY ou FREELLM_API_URL).');
  }
  const wantModels = process.argv.includes('--list-models');
  let failed = 0;
  for (const p of providers) {
    const c = await checkProvider(p);
    console.log(`${c.ok ? 'OK    ' : 'ÉCHEC '} ${c.provider.padEnd(9)} ${c.host}  modèle: ${c.model}  ${c.latencyMs} ms`);
    console.log(`       ${c.detail}`);
    if (c.warning) console.log(`       ⚠ ${c.warning}`);
    if (wantModels) {
      const models = await listModels(p);
      console.log(`       modèles (${models.length}) : ${models.slice(0, 40).join(', ')}${models.length > 40 ? ', …' : ''}`);
    }
    if (!c.ok) failed++;
  }
  console.log(`\n${providers.length - failed}/${providers.length} fournisseur(s) opérationnel(s).`);
  if (failed > 0) process.exitCode = 1;
}

if (/check-llm-providers\.(ts|mjs|js)$/.test(process.argv[1] ?? '')) {
  main().catch((err) => {
    console.error('check-llm-providers a échoué :', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
