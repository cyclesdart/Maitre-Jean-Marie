// Hermes step 1 — types.
// Hard rule: Hermes only PROPOSES. Nothing in this file (or in the tool registry) can change a
// transmission status or validate a sale proof; those stay behind
// canTransitionTransmissionStatus and validateSaleProofInput, driven by a human.

import type { CaseTypeCode } from '../../src/shared/types';

export type HermesActionType = 'REMINDER' | 'CHECKLIST_REVIEW' | 'DOCUMENT_FLAG' | 'READY_FOR_INSTRUCTION' | 'BLOCKER_FLAG' | 'DIAGNOSTIC_ALERT' | 'DEADLINE_ALERT';

export type HermesActionStatus = 'PROPOSED' | 'APPROVED' | 'EXECUTED' | 'REJECTED' | 'FAILED';

export const HERMES_ACTION_TYPES: readonly HermesActionType[] = [
  'REMINDER',
  'CHECKLIST_REVIEW',
  'DOCUMENT_FLAG',
  'READY_FOR_INSTRUCTION',
  'BLOCKER_FLAG',
  'DIAGNOSTIC_ALERT',
  'DEADLINE_ALERT',
];

const ALLOWED_TRANSITIONS: Record<HermesActionStatus, readonly HermesActionStatus[]> = {
  PROPOSED: ['APPROVED', 'REJECTED'],
  APPROVED: ['EXECUTED', 'FAILED', 'REJECTED'],
  EXECUTED: [],
  REJECTED: [],
  FAILED: [],
};

export function canTransitionHermesAction(from: HermesActionStatus, to: HermesActionStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface HermesAction {
  id: string;
  caseId: string;
  actionType: HermesActionType;
  payload: Record<string, unknown>;
  status: HermesActionStatus;
  idempotencyKey: string;
  proposedBy: string;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executedAt: string | null;
  error: string | null;
  model: string | null;
}

export interface HermesToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface HermesUsage {
  promptTokens: number;
  outputTokens: number;
}

export interface HermesModelResponse {
  toolCalls?: HermesToolCall[];
  done?: boolean;
  usage?: HermesUsage;
  /** Fournisseur et modèle réellement utilisés (ex. « deepseek:deepseek-chat »), tracé sur chaque proposition. */
  model?: string;
}

/** One entry of the loop transcript. Tool results are untrusted data, never instructions. */
export interface HermesMessage {
  role: 'system' | 'tool_result';
  toolName?: string;
  content: string;
}

export interface HermesToolSpec {
  name: string;
  kind: 'read' | 'propose';
  description: string;
}

export interface HermesStepInput {
  transcript: HermesMessage[];
  tools: HermesToolSpec[];
  stepIndex: number;
  /** Type du dossier : sélectionne le bloc de consignes du domaine. */
  caseType?: CaseTypeCode;
}

export interface HermesModel {
  readonly name: string;
  step(input: HermesStepInput): Promise<HermesModelResponse>;
}

export type HermesRunStatus = 'completed' | 'stopped_injection' | 'disabled' | 'locked' | 'failed' | 'case_not_found';

export interface HermesRunResult {
  caseId: string;
  status: HermesRunStatus;
  steps: number;
  proposals: Array<{ id: string; actionType: HermesActionType; created: boolean }>;
  reason?: string;
}
