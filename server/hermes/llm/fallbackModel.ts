import type { HermesMessage, HermesModel, HermesModelResponse, HermesToolSpec } from '../types';
import { LlmAllProvidersFailedError, LlmProviderError } from './errors';
import { chatCompletion, type FetchLike } from './openaiCompatClient';
import { buildMessages, buildTools, parseToolCalls } from './promptAdapter';
import { loadProviders, type ProviderConfig } from './providers';

const BREAKER_THRESHOLD = 3;
const BREAKER_PAUSE_MS = 60_000;

export interface FallbackModelOptions {
  providers?: ProviderConfig[];
  fetchImpl?: FetchLike;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * Essaie les fournisseurs dans l'ordre. Bascule sur timeout, 429, 5xx, réseau, réponse invalide.
 * 401/403 : exception immédiate, pas de bascule (erreur de configuration).
 * Circuit breaker en mémoire : après 3 échecs consécutifs, un fournisseur est sauté 60 s.
 */
export class FallbackHermesModel implements HermesModel {
  readonly name = 'llm-fallback';
  private readonly providers: ProviderConfig[];
  private readonly fetchImpl?: FetchLike;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly failures = new Map<string, number>();
  private readonly pausedUntil = new Map<string, number>();

  constructor(options: FallbackModelOptions = {}) {
    this.providers = options.providers ?? loadProviders();
    if (this.providers.length === 0) {
      throw new Error('HERMES_MODEL=llm : aucun fournisseur configuré (DEEPSEEK_API_KEY, MISTRAL_API_KEY ou FREELLM_API_URL).');
    }
    this.fetchImpl = options.fetchImpl;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.warn(line));
  }

  async step(input: { transcript: HermesMessage[]; tools: HermesToolSpec[]; stepIndex: number }): Promise<HermesModelResponse> {
    const messages = buildMessages(input.transcript);
    const tools = buildTools(input.tools);
    const allowed = new Set(input.tools.map((t) => t.name));

    const t = this.now();
    const available = this.providers.filter((p) => (this.pausedUntil.get(p.id) ?? 0) <= t);
    // Tous en pause : on retente quand même plutôt que d'échouer sans essayer.
    const candidates = available.length > 0 ? available : this.providers;

    const errors: LlmProviderError[] = [];
    for (const provider of candidates) {
      try {
        const res = await chatCompletion(provider, { messages, tools }, this.fetchImpl);
        let toolCalls;
        try {
          toolCalls = parseToolCalls(res.toolCalls, allowed);
        } catch (e) {
          throw new LlmProviderError(provider.id, 'retryable', `réponse invalide : ${(e as Error).message}`);
        }
        this.failures.set(provider.id, 0);
        this.pausedUntil.delete(provider.id);
        return {
          toolCalls,
          done: toolCalls.length === 0,
          usage: { promptTokens: res.promptTokens, outputTokens: res.outputTokens },
          model: `${provider.id}:${provider.model || 'default'}`,
        };
      } catch (err) {
        const perr = err instanceof LlmProviderError ? err : new LlmProviderError(provider.id, 'retryable', 'erreur inattendue');
        if (perr.kind === 'fatal') {
          this.log(`[hermes-llm] ERREUR DE CONFIGURATION, pas de bascule : ${perr.message}`);
          throw perr;
        }
        const n = (this.failures.get(provider.id) ?? 0) + 1;
        this.failures.set(provider.id, n);
        if (n >= BREAKER_THRESHOLD) this.pausedUntil.set(provider.id, this.now() + BREAKER_PAUSE_MS);
        this.log(`[hermes-llm] échec, bascule : ${perr.message}`);
        errors.push(perr);
      }
    }
    throw new LlmAllProvidersFailedError(errors);
  }
}
