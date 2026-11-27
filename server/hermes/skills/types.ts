import type { CaseDetail } from '../../../src/shared/types';
import type { HermesToolSpec, HermesUsage } from '../types';

export class HermesToolError extends Error {
  constructor(
    public readonly code: 'UNKNOWN_TOOL' | 'INVALID_INPUT' | 'CASE_SCOPE_VIOLATION' | 'CASE_NOT_FOUND',
    message: string
  ) {
    super(message);
    this.name = 'HermesToolError';
  }
}

export interface HermesToolContext {
  /** The single case this run may touch. Any other caseId is refused. */
  caseId: string;
  modelName: string;
  usage?: HermesUsage;
}

export interface HermesToolResult {
  /** JSON string given back to the model, always treated as untrusted data. */
  output: string;
  /** Free-text fragments derived from user content, scanned for prompt injection by the loop. */
  untrustedTexts: string[];
}

export interface HermesTool extends HermesToolSpec {
  run(ctx: HermesToolContext, input: Record<string, unknown>, detail: CaseDetail): Promise<HermesToolResult>;
}
