import type { CaseTypeCode } from '../../../src/shared/types';
import { getDiagnosticsStatus, proposeDiagnosticMissing } from './immobilier/diagnostics';
import { getSaleConditions, getSaleMilestones } from './immobilier/conditions';
import { proposeConditionOverdue } from './immobilier/delays';
import { IMMOBILIER_INSTRUCTIONS } from './immobilier/instructions';
import { proposeBlockerFlag } from './succession/blocker';
import { getCaseTimeline } from './succession/caseTimeline';
import { SUCCESSION_INSTRUCTIONS } from './succession/instructions';
import { proposeReminder } from './succession/reminder';
import { getRequirementDetails } from './succession/requirementDetails';
import type { HermesTool } from './types';

/** Outils du domaine succession. propose_reminder (étendu) remplace la version générique de tools.ts. */
export const SUCCESSION_TOOLS: HermesTool[] = [getRequirementDetails, getCaseTimeline, proposeReminder, proposeBlockerFlag];

/** Outils du domaine immobilier (vente) : 3 lectures, 2 propositions. */
export const IMMOBILIER_TOOLS: HermesTool[] = [getDiagnosticsStatus, getSaleConditions, getSaleMilestones, proposeDiagnosticMissing, proposeConditionOverdue];

/** Tous les outils de domaine (contrôle des noms interdits, résolution d'un nom d'outil). */
export const ALL_SKILL_TOOLS: HermesTool[] = [...SUCCESSION_TOOLS, ...IMMOBILIER_TOOLS];

/**
 * Outils de domaine exposés selon le type de dossier. Un type absent n'a que les outils génériques.
 * Succession et vente sont disjoints : aucun outil d'un domaine n'est exposé à l'autre.
 */
export const SKILLS_BY_CASE_TYPE: Partial<Record<CaseTypeCode, HermesTool[]>> = {
  succession: SUCCESSION_TOOLS,
  indivision: SUCCESSION_TOOLS,
  vente: IMMOBILIER_TOOLS,
};

export const INSTRUCTIONS_BY_CASE_TYPE: Partial<Record<CaseTypeCode, string>> = {
  succession: SUCCESSION_INSTRUCTIONS,
  indivision: SUCCESSION_INSTRUCTIONS,
  vente: IMMOBILIER_INSTRUCTIONS,
};

export function skillToolsFor(caseType: CaseTypeCode | undefined): HermesTool[] {
  return (caseType && SKILLS_BY_CASE_TYPE[caseType]) || [];
}
