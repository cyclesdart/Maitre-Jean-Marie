/**
 * Erreur d'un fournisseur LLM.
 * - retryable : timeout, réseau, 429, 5xx, réponse invalide, etc. => on bascule sur le fournisseur suivant.
 * - fatal : 401/403 (clé invalide, accès refusé) => erreur de configuration, AUCUNE bascule :
 *   basculer masquerait un problème grave de configuration.
 */
export class LlmProviderError extends Error {
  constructor(
    public readonly provider: string,
    public readonly kind: 'retryable' | 'fatal',
    message: string,
    public readonly status?: number
  ) {
    super(`[${provider}] ${message}`);
    this.name = 'LlmProviderError';
  }
}

export function classifyHttpStatus(status: number): 'retryable' | 'fatal' {
  return status === 401 || status === 403 ? 'fatal' : 'retryable';
}

/** Tous les fournisseurs disponibles ont échoué (erreurs retryables uniquement). */
export class LlmAllProvidersFailedError extends Error {
  constructor(public readonly failures: LlmProviderError[]) {
    super(`Tous les fournisseurs LLM ont échoué : ${failures.map((f) => f.message).join(' | ')}`.slice(0, 600));
    this.name = 'LlmAllProvidersFailedError';
  }
}
