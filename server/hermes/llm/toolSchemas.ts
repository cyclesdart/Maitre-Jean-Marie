/** Schémas JSON (format OpenAI) des paramètres des outils Hermes. Les noms doivent suivre tools.ts. */
const EMPTY = { type: 'object', properties: {}, additionalProperties: false };

export const TOOL_PARAMETERS: Record<string, Record<string, unknown>> = {
  get_case_snapshot: EMPTY,
  list_missing_documents: EMPTY,
  get_transmission_readiness: EMPTY,
  propose_ready_for_instruction: EMPTY,
  propose_reminder: {
    type: 'object',
    properties: {
      template: {
        type: 'string',
        enum: ['MISSING_DOCS', 'REJECTED_DOC'],
        description: 'MISSING_DOCS (défaut) : pièces manquantes ou refusées. REJECTED_DOC : pièces refusées seulement.',
      },
      requirementCodes: { type: 'array', items: { type: 'string' }, description: 'Codes des pièces manquantes (list_missing_documents).' },
    },
    required: ['requirementCodes'],
    additionalProperties: false,
  },
  propose_checklist_review: {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        items: { type: 'string', enum: ['MISSING_REQUIRED', 'EXCEPTION_PENDING', 'LOW_COMPLETENESS', 'CASE_BLOCKED'] },
      },
    },
    required: ['findings'],
    additionalProperties: false,
  },
  get_requirement_details: {
    type: 'object',
    properties: { codes: { type: 'array', items: { type: 'string' }, description: 'Filtre optionnel par codes de pièces.' } },
    additionalProperties: false,
  },
  get_case_timeline: EMPTY,
  propose_blocker_flag: {
    type: 'object',
    properties: {
      reason: { type: 'string', enum: ['HEIR_UNREACHABLE', 'CONFLICTING_DOCS', 'EXCEPTION_UNRESOLVED', 'MISSING_IDENTITY'] },
      ref: { type: 'string', description: 'Dn (pièce) ou Pn (personne), obtenus via get_requirement_details / get_case_snapshot.' },
    },
    required: ['reason'],
    additionalProperties: false,
  },
  get_diagnostics_status: EMPTY,
  get_sale_conditions: EMPTY,
  get_sale_milestones: EMPTY,
  propose_diagnostic_missing: {
    type: 'object',
    properties: {
      propertyRef: { type: 'string', description: 'Bn (bien), obtenu via get_diagnostics_status.' },
      kind: { type: 'string', enum: ['DPE', 'AMIANTE', 'PLOMB', 'ELECTRICITE', 'GAZ', 'TERMITES', 'ERP'] },
      reason: { type: 'string', enum: ['MISSING', 'REJECTED', 'EXPIRED'], description: 'Doit être l’état réel du diagnostic.' },
    },
    required: ['propertyRef', 'kind', 'reason'],
    additionalProperties: false,
  },
  propose_condition_overdue: {
    type: 'object',
    properties: { ref: { type: 'string', description: 'Cn (condition suspensive) ou Mn (jalon) dont l’état est OVERDUE.' } },
    required: ['ref'],
    additionalProperties: false,
  },
  propose_document_flag: {
    type: 'object',
    properties: {
      documentRef: { type: 'string', description: 'Référence Dn d’une pièce (get_case_snapshot).' },
      reason: { type: 'string', enum: ['SUSPECT_TYPE', 'UNREADABLE', 'MISMATCH'] },
    },
    required: ['documentRef', 'reason'],
    additionalProperties: false,
  },
};

export function parametersFor(toolName: string): Record<string, unknown> {
  return TOOL_PARAMETERS[toolName] ?? EMPTY;
}
