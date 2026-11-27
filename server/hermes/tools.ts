import { calculateCompletenessScore, evaluateTransmissionReadiness } from '../../src/shared/workflow';
import type { CaseDetail, CaseTypeCode } from '../../src/shared/types';
import { getHermesCaseDetail } from './minimalRead';
import { writeAuditLog } from '../security';
import { HERMES_ACTOR_ROLE, HERMES_FORBIDDEN_TOOL_NAMES, LOW_COMPLETENESS_THRESHOLD } from './policy';
import { proposeAction } from './queue';
import { asStringArray, documentRefs, hasPendingException, missingRequirements } from './skills/common';
import { ALL_SKILL_TOOLS, skillToolsFor } from './skills';
import { HermesToolError, type HermesTool, type HermesToolContext, type HermesToolResult } from './skills/types';
import type { HermesToolCall, HermesToolSpec } from './types';

/**
 * Tool registry. Only two kinds of tools exist: read (returns pseudonymised data) and propose
 * (writes a PROPOSED row). No tool takes a transmission status or a sale proof: they do not
 * exist here, which is the structural guarantee of the "no automated legal decision" rule.
 * Generic tools live here; domain tools live in ./skills and are exposed per case type.
 */

export { HermesToolError };
export type { HermesToolContext, HermesToolResult };

const CHECKLIST_FINDINGS = ['MISSING_REQUIRED', 'EXCEPTION_PENDING', 'LOW_COMPLETENESS', 'CASE_BLOCKED'] as const;
type ChecklistFinding = (typeof CHECKLIST_FINDINGS)[number];

/** Pour chaque constat : le fait du dossier qui l'autorise, et le message de refus sinon. */
function checklistFindingFacts(detail: CaseDetail): Record<ChecklistFinding, { justified: boolean; refusal: string }> {
  const score = calculateCompletenessScore(detail.requirements).score;
  return {
    MISSING_REQUIRED: {
      justified: missingRequirements(detail).length > 0,
      refusal: 'MISSING_REQUIRED refusé : aucune pièce obligatoire manquante ou refusée.',
    },
    EXCEPTION_PENDING: {
      justified: hasPendingException(detail),
      refusal: 'EXCEPTION_PENDING refusé : aucune exception en attente.',
    },
    CASE_BLOCKED: {
      justified: detail.isBlocked === true,
      refusal: 'CASE_BLOCKED refusé : le dossier n’est pas bloqué.',
    },
    LOW_COMPLETENESS: {
      justified: score < LOW_COMPLETENESS_THRESHOLD,
      refusal: `LOW_COMPLETENESS refusé : complétude ${score} % (constat réservé aux scores inférieurs à ${LOW_COMPLETENESS_THRESHOLD} %).`,
    },
  };
}

const DOCUMENT_FLAG_REASONS = ['SUSPECT_TYPE', 'UNREADABLE', 'MISMATCH'] as const;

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
    description: 'Propose une revue de checklist avec des constats parmi une liste fermée. Chaque constat est refusé si le dossier ne le justifie pas.',
    async run(ctx, input, detail) {
      const findings = asStringArray(input.findings, 'findings');
      if (findings.length === 0 || findings.some((f) => !(CHECKLIST_FINDINGS as readonly string[]).includes(f))) {
        throw new HermesToolError('INVALID_INPUT', `findings doit être dans : ${CHECKLIST_FINDINGS.join(', ')}.`);
      }
      // Contrôle côté serveur : chaque constat doit être justifié par un fait du dossier (score calculé en direct).
      const facts = checklistFindingFacts(detail);
      const refused = [...new Set(findings)].filter((f) => !facts[f as ChecklistFinding].justified);
      if (refused.length > 0) {
        const justified = CHECKLIST_FINDINGS.filter((f) => facts[f].justified);
        throw new HermesToolError(
          'INVALID_INPUT',
          `${refused.map((f) => facts[f as ChecklistFinding].refusal).join(' ')} Constats justifiés actuellement : ${justified.length ? justified.join(', ') : 'aucun'}.`
        );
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
for (const t of [...TOOLS, ...ALL_SKILL_TOOLS]) {
  if ((HERMES_FORBIDDEN_TOOL_NAMES as readonly string[]).includes(t.name)) {
    throw new Error(`Hermes : outil interdit dans le registre : ${t.name}`);
  }
}

/** Outils génériques + outils de domaine du type de dossier. Un outil de domaine remplace le générique de même nom. */
function toolsFor(caseType: CaseTypeCode | undefined): HermesTool[] {
  const skills = skillToolsFor(caseType);
  const overridden = new Set(skills.map((t) => t.name));
  return [...TOOLS.filter((t) => !overridden.has(t.name)), ...skills];
}

export function listHermesTools(caseType?: CaseTypeCode): HermesToolSpec[] {
  return toolsFor(caseType).map(({ name, kind, description }) => ({ name, kind, description }));
}

export async function runHermesTool(ctx: HermesToolContext, call: HermesToolCall): Promise<HermesToolResult> {
  const known = [...TOOLS, ...ALL_SKILL_TOOLS].some((t) => t.name === call.name);
  if (!known) throw new HermesToolError('UNKNOWN_TOOL', `Outil inconnu : ${call.name}`);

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

  // Lecture minimale (D17) : jamais getCaseDetail, qui charge OCR, noms, messages et destinataires.
  const detail = await getHermesCaseDetail(ctx.caseId);
  if (!detail) throw new HermesToolError('CASE_NOT_FOUND', 'Dossier introuvable.');

  // Un outil de domaine n'est appelable que sur un dossier du type correspondant.
  const tool = toolsFor(detail.caseType).find((t) => t.name === call.name);
  if (!tool) throw new HermesToolError('UNKNOWN_TOOL', `Outil inconnu : ${call.name}`);

  const result = await tool.run(ctx, call.input ?? {}, detail);
  await writeAuditLog({
    actorUserId: null,
    actorRole: HERMES_ACTOR_ROLE,
    action: 'HERMES_TOOL_CALL',
    resourceType: 'case',
    resourceId: ctx.caseId,
    // `model` = fournisseur réellement utilisé (ex. deepseek:deepseek-chat) : permet de rapprocher appels et refus.
    details: { tool: call.name, kind: tool.kind, model: ctx.modelName },
    critical: tool.kind === 'propose',
  });
  return result;
}
