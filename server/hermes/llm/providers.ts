export type ProviderId = 'deepseek' | 'mistral' | 'freellm';

export interface ProviderConfig {
  id: ProviderId;
  baseUrl: string;
  apiKey: string;
  /** Vide = champ `model` omis de la requête (le serveur choisit). */
  model: string;
  timeoutMs: number;
}

const DEFAULT_ORDER: ProviderId[] = ['deepseek', 'mistral', 'freellm'];

function clean(value: string | undefined): string {
  return (value ?? '').trim();
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(clean(value), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Lit la configuration des fournisseurs. Un fournisseur sans clé (DeepSeek, Mistral) ou sans URL
 * (FreeLLMAI) est ignoré. L'ordre vient de HERMES_LLM_ORDER (défaut : deepseek,mistral,freellm).
 */
export function loadProviders(env: NodeJS.ProcessEnv = process.env): ProviderConfig[] {
  const globalTimeout = positiveInt(env.HERMES_LLM_TIMEOUT_MS, 20_000);
  const order = clean(env.HERMES_LLM_ORDER)
    ? clean(env.HERMES_LLM_ORDER)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : DEFAULT_ORDER;

  const providers: ProviderConfig[] = [];
  for (const id of order) {
    if (id === 'deepseek') {
      const apiKey = clean(env.DEEPSEEK_API_KEY);
      if (!apiKey) continue;
      providers.push({
        id,
        apiKey,
        baseUrl: trimSlash(clean(env.DEEPSEEK_BASE_URL) || 'https://api.deepseek.com'),
        model: clean(env.DEEPSEEK_MODEL) || 'deepseek-chat',
        timeoutMs: globalTimeout,
      });
    } else if (id === 'mistral') {
      const apiKey = clean(env.MISTRAL_API_KEY);
      if (!apiKey) continue;
      providers.push({
        id,
        apiKey,
        baseUrl: trimSlash(clean(env.MISTRAL_BASE_URL) || 'https://api.mistral.ai/v1'),
        model: clean(env.MISTRAL_MODEL) || 'mistral-large-latest',
        timeoutMs: globalTimeout,
      });
    } else if (id === 'freellm') {
      const url = clean(env.FREELLM_API_URL);
      if (!url) continue;
      providers.push({
        id,
        apiKey: clean(env.FREELLM_API_KEY) || 'sk-local',
        baseUrl: trimSlash(url),
        model: clean(env.FREELLM_MODEL),
        // Modèle local : plus lent.
        timeoutMs: positiveInt(env.FREELLM_TIMEOUT_MS, 60_000),
      });
    } else {
      throw new Error(`HERMES_LLM_ORDER : fournisseur inconnu « ${id} » (attendu : deepseek, mistral, freellm).`);
    }
  }
  return providers;
}
