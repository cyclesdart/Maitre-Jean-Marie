import { classifyHttpStatus, LlmProviderError } from './errors';
import type { ChatMessage, ChatTool } from './promptAdapter';
import type { ProviderConfig } from './providers';

export interface ChatCompletionResult {
  toolCalls: unknown;
  promptTokens: number;
  outputTokens: number;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

/** Appel /chat/completions compatible OpenAI, sans SDK. Un seul essai, timeout propre au fournisseur. */
export async function chatCompletion(
  provider: ProviderConfig,
  input: { messages: ChatMessage[]; tools: ChatTool[] },
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<ChatCompletionResult> {
  const body: Record<string, unknown> = {
    messages: input.messages,
    tools: input.tools,
    tool_choice: 'auto',
    temperature: 0,
  };
  if (provider.model) body.model = provider.model;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), provider.timeoutMs);
  let status = 0;
  let text: string;
  try {
    const res = await fetchImpl(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    status = res.status;
    text = await res.text();
    if (!res.ok) {
      throw new LlmProviderError(provider.id, classifyHttpStatus(status), `HTTP ${status}`, status);
    }
  } catch (err) {
    if (err instanceof LlmProviderError) throw err;
    const aborted = controller.signal.aborted;
    // Jamais le corps de la requête ni la clé dans le message.
    throw new LlmProviderError(provider.id, 'retryable', aborted ? `timeout après ${provider.timeoutMs} ms` : 'erreur réseau');
  } finally {
    clearTimeout(timer);
  }

  let json: { choices?: Array<{ message?: { tool_calls?: unknown } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  try {
    json = JSON.parse(text);
  } catch {
    throw new LlmProviderError(provider.id, 'retryable', 'réponse non JSON', status);
  }
  const message = json.choices?.[0]?.message;
  if (!message) throw new LlmProviderError(provider.id, 'retryable', 'réponse sans choices[0].message', status);
  return {
    toolCalls: message.tool_calls,
    promptTokens: json.usage?.prompt_tokens ?? 0,
    outputTokens: json.usage?.completion_tokens ?? 0,
  };
}
