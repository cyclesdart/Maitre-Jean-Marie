import { FallbackHermesModel } from './llm/fallbackModel';
import type { HermesMessage, HermesModel, HermesModelResponse, HermesToolSpec } from './types';

/**
 * Step 1: no external model. FakeHermesModel replays a fixed script of tool calls.
 * The real models (DeepSeek, then Mistral, then FreeLLMAI, see ./llm) sit behind the same interface.
 */
export type HermesScript = (input: {
  transcript: HermesMessage[];
  tools: HermesToolSpec[];
  stepIndex: number;
}) => HermesModelResponse;

export class FakeHermesModel implements HermesModel {
  readonly name = 'fake-hermes-v1';
  constructor(private readonly script: HermesScript = defaultScript) {}
  async step(input: { transcript: HermesMessage[]; tools: HermesToolSpec[]; stepIndex: number }): Promise<HermesModelResponse> {
    return this.script(input);
  }
}

function lastResult(transcript: HermesMessage[], tool: string): unknown {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const m = transcript[i];
    if (m.role === 'tool_result' && m.toolName === tool) {
      const match = m.content.match(/<UNTRUSTED_USER_DOCUMENT_DATA>\n([\s\S]*)\n<\/UNTRUSTED_USER_DOCUMENT_DATA>/);
      try {
        return JSON.parse(match ? match[1] : m.content);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Deterministic policy: read the case, then propose a reminder and a checklist review if pieces are
 * missing, or « ready for instruction » when the readiness check passes.
 */
export const defaultScript: HermesScript = ({ transcript, stepIndex }) => {
  if (stepIndex === 0) {
    return {
      toolCalls: [
        { name: 'get_case_snapshot', input: {} },
        { name: 'list_missing_documents', input: {} },
        { name: 'get_transmission_readiness', input: {} },
      ],
    };
  }
  if (stepIndex === 1) {
    const missing = (lastResult(transcript, 'list_missing_documents') as { missing?: Array<{ code: string }> } | null)?.missing ?? [];
    const snapshot = lastResult(transcript, 'get_case_snapshot') as { completenessScore?: number; isBlocked?: boolean } | null;
    const readiness = lastResult(transcript, 'get_transmission_readiness') as { ready?: boolean } | null;
    const calls = [];
    if (missing.length > 0) {
      calls.push({ name: 'propose_reminder', input: { requirementCodes: missing.map((m) => m.code) } });
      calls.push({ name: 'propose_checklist_review', input: { findings: ['MISSING_REQUIRED'] } });
    } else if (readiness?.ready) {
      calls.push({ name: 'propose_ready_for_instruction', input: {} });
    } else if (snapshot?.isBlocked) {
      calls.push({ name: 'propose_checklist_review', input: { findings: ['CASE_BLOCKED'] } });
    }
    return calls.length ? { toolCalls: calls } : { done: true };
  }
  return { done: true };
};

let overrideModel: HermesModel | null = null;

/** Test seam, same pattern as setGeminiClientFactoryForTesting. */
export function setHermesModelForTesting(model: HermesModel | null): void {
  overrideModel = model;
}

export function getHermesModel(): HermesModel {
  if (overrideModel) return overrideModel;
  // Jamais de repli silencieux : le modèle réel n'est utilisé que si HERMES_MODEL="llm" est explicite.
  const mode = (process.env.HERMES_MODEL ?? 'fake').trim().toLowerCase();
  if (mode === 'fake') return new FakeHermesModel();
  if (mode === 'llm') return new FallbackHermesModel();
  throw new Error('HERMES_MODEL : valeurs acceptées « fake » ou « llm ».');
}
