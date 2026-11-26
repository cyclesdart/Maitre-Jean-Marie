import type { CaseDetail } from '../../src/shared/types';
import { evaluateTransmissionReadiness } from '../../src/shared/workflow';
import { getCaseDetail } from '../repository';
import { writeAuditLog } from '../security';
import { HERMES_ACTOR_ROLE, HERMES_FORBIDDEN_TOOL_NAMES } from './policy';
import { proposeAction } from './queue';
import type { HermesToolCall, HermesToolSpec, HermesUsage } from './types';

/**
 * Tool registry. Only two kinds of tools exist: read (returns pseudonymised data) and propose
 * (writes a PROPOSED row). No tool takes a transmission status or a sale proof: they do not
 * exist here, which is the structural guarantee of the "no automated legal decision" rule.
 */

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

interface HermesTool extends HermesToolSpec {
  run(ctx: HermesToolContext, input: Record<string, unknown>, detail: CaseDetail): Promise<HermesToolResult>;
}

const CHECKLIST_FINDINGS = ['MISSING_REQUIRED', 'EXCEPTION_PENDING', 'LOW_COMPLETENESS', 'CASE_BLOCKED'] as const;
const DOCUMENT_FLAG_REASONS = ['SUSPECT_TYPE', 'UNREADABLE', 'MISMATCH'] as const;

function missingRequirements(detail: CaseDetail) {
  return detail.requirements.filter((r) => r.required && (r.status === 'MISSING' || r.status === 'REJECTED'));
}

function documentRefs(detail: CaseDetail): Map<string, string> {
  const map = new Map<string, string>();
  detail.documents.forEach((d, i) => map.set(`D${i + 1}`, d.id));
  return map;
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new HermesToolError('INVALID_INPUT', `${field} doit être une liste de chaînes.`);
  }
  return value as string[];
}

const TOOLS: HermesTool[] = [
  {
    name: 'get_case_snapshot',
    kind: 'read',
    description: 'État pseudonymisé du dossier : exigences, statut des pièces, complétude. Aucun nom, aucun nom de fichier.',
    async run(_ctx, _input, detail) {
      const labels: string[] = [];
      const documents = detail.documents.map((d, i) => {
        const label = d.analysis?.proposedDocType ?? null;
        if (label) labels.push(label);
        return {
          ref: `D${i + 1}`,
          requirementId: d.requirementId ?? null,
          validationState: d.validationState,
          antivirusStatus: d.antivirusStatus,
          proposedDocType: label,
        };
      });
      return {
        output: JSON.stringify({
          caseType: detail.caseType,
          territory: detail.territory,
          workflowStage: detail.workflowStage,
          completenessScore: detail.completenessScore,
          isBlocked: detail.isBlocked,
          requirements: detail.requirements.map((r) => ({
            code: r.code,
            title: r.title,
            required: r.required,
            status: r.status,
          })),
          documents,
        }),
        untrustedTexts: labels,
      };
    },
  },
  {
    name: 'list_missing_documents',
    kind: 'read',
    description: 'Pièces obligatoires manquantes ou rejetées (code et titre).',
    async run(_ctx, _input, detail) {
      return {
        output: JSON.stringify({ missing: missingRequirements(detail).map((r) => ({ code: r.code, title: r.title })) }),
        untrustedTexts: [],
      };
    },
  },
  {
    name: 'get_transmission_readiness',
    kind: 'read',
    description: 'Le dossier est-il prêt à instruire ? (booléen, pièces obligatoires validées / total, nombre de blocages).',
    async run(_ctx, _input, detail) {
      const r = evaluateTransmissionReadiness(detail);
      return {
        output: JSON.stringify({
          ready: r.ready,
          requiredTotal: r.requiredTotal,
          requiredValidated: r.requiredValidated,
          blockers: r.reasons.length,
        }),
        untrustedTexts: [],
      };
    },
  },
  {
    name: 'propose_ready_for_instruction',
    kind: 'propose',
    description: 'Propose au facilitateur de générer et viser le PDF d’un dossier prêt à instruire. Refusé si le dossier n’est pas prêt.',
    async run(ctx, _input, detail) {
      // Contrôle côté serveur : le modèle ne peut pas déclarer « prêt » un dossier qui ne l'est pas.
      const readiness = evaluateTransmissionReadiness(detail);
      if (!readiness.ready) {
        throw new HermesToolError('INVALID_INPUT', 'Le dossier n’est pas prêt à instruire : proposition refusée.');
      }
      if (detail.workflowStage === 'TRANSMIS' || detail.workflowStage === 'SUIVI') {
        throw new HermesToolError('INVALID_INPUT', 'Le dossier est déjà transmis : proposition inutile.');
      }
      const result = await proposeAction({
        caseId: ctx.caseId,
        actionType: 'READY_FOR_INSTRUCTION',
        payload: { requiredTotal: readiness.requiredTotal },
        model: ctx.modelName,
        usage: ctx.usage,
      });
      return { output: JSON.stringify(result), untrustedTexts: [] };
    },
  },
  {
    name: 'propose_reminder',
    kind: 'propose',
    description: 'Propose une relance à l’héritier (gabarit figé) pour des pièces manquantes. Envoi seulement après clic du facilitateur.',
    async run(ctx, input, detail) {
      const codes = asStringArray(input.requirementCodes, 'requirementCodes');
      const missing = new Set(missingRequirements(detail).map((r) => r.code));
      if (codes.length === 0 || codes.some((c) => !missing.has(c))) {
        throw new HermesToolError('INVALID_INPUT', 'requirementCodes doit citer uniquement des pièces actuellement manquantes.');
      }
      const result = await proposeAction({
        caseId: ctx.caseId,
        actionType: 'REMINDER',
        payload: { template: 'MISSING_DOCS', requirementCodes: [...new Set(codes)].sort() },
        model: ctx.modelName,
        usage: ctx.usage,
      });
      return { output: JSON.stringify(result), untrustedTexts: [] };
    },
  },
  {
    name: 'propose_checklist_review',
    kind: 'propose',
    description: 'Propose une revue de checklist avec des constats parmi une liste fermée.',
    async run(ctx, input) {
      const findings = asStringArray(input.findings, 'findings');
      if (findings.length === 0 || findings.some((f) => !(CHECKLIST_FINDINGS as readonly string[]).includes(f))) {
        throw new HermesToolError('INVALID_INPUT', `findings doit être dans : ${CHECKLIST_FINDINGS.join(', ')}.`);
      }
      const result = await proposeAction({
        caseId: ctx.caseId,
        actionType: 'CHECKLIST_REVIEW',
        payload: { findings: [...new Set(findings)].sort() },
        model: ctx.modelName,
        usage: ctx.usage,
      });
      return { output: JSON.stringify(result), untrustedTexts: [] };
    },
  },
  {
    name: 'propose_document_flag',
    kind: 'propose',
    description: 'Signale une pièce au facilitateur (référence Dn, motif dans une liste fermée). Ne valide ni ne rejette la pièce.',
    async run(ctx, input, detail) {
      const ref = typeof input.documentRef === 'string' ? input.documentRef : '';
      const reason = typeof input.reason === 'string' ? input.reason : '';
      const documentId = documentRefs(detail).get(ref);
      if (!documentId) throw new HermesToolError('INVALID_INPUT', 'documentRef inconnue pour ce dossier.');
      if (!(DOCUMENT_FLAG_REASONS as readonly string[]).includes(reason)) {
        throw new HermesToolError('INVALID_INPUT', `reason doit être dans : ${DOCUMENT_FLAG_REASONS.join(', ')}.`);
      }
      const result = await proposeAction({
        caseId: ctx.caseId,
        actionType: 'DOCUMENT_FLAG',
        payload: { documentId, reason },
        model: ctx.modelName,
        usage: ctx.usage,
      });
      return { output: JSON.stringify(result), untrustedTexts: [] };
    },
  },
];

// Fail at load time if someone adds a forbidden capability.
for (const t of TOOLS) {
  if ((HERMES_FORBIDDEN_TOOL_NAMES as readonly string[]).includes(t.name)) {
    throw new Error(`Hermes : outil interdit dans le registre : ${t.name}`);
  }
}

export function listHermesTools(): HermesToolSpec[] {
  return TOOLS.map(({ name, kind, description }) => ({ name, kind, description }));
}

export async function runHermesTool(ctx: HermesToolContext, call: HermesToolCall): Promise<HermesToolResult> {
  const tool = TOOLS.find((t) => t.name === call.name);
  if (!tool) throw new HermesToolError('UNKNOWN_TOOL', `Outil inconnu : ${call.name}`);

  const requestedCase = call.input?.caseId;
  if (requestedCase !== undefined && requestedCase !== ctx.caseId) {
    await writeAuditLog({
      actorUserId: null,
      actorRole: HERMES_ACTOR_ROLE,
      action: 'HERMES_SCOPE_VIOLATION',
      resourceType: 'case',
      resourceId: ctx.caseId,
      details: { tool: call.name },
    });
    throw new HermesToolError('CASE_SCOPE_VIOLATION', 'Hermes ne peut agir que sur le dossier de la session.');
  }

  const detail = await getCaseDetail(ctx.caseId);
  if (!detail) throw new HermesToolError('CASE_NOT_FOUND', 'Dossier introuvable.');

  const result = await tool.run(ctx, call.input ?? {}, detail);
  await writeAuditLog({
    actorUserId: null,
    actorRole: HERMES_ACTOR_ROLE,
    action: 'HERMES_TOOL_CALL',
    resourceType: 'case',
    resourceId: ctx.caseId,
    details: { tool: call.name, kind: tool.kind },
    critical: tool.kind === 'propose',
  });
  return result;
}
