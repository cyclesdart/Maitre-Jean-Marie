import type { CaseTypeCode } from '../../../src/shared/types';
import { proposeBlockerFlag } from './succession/blocker';
import { getCaseTimeline } from './succession/caseTimeline';
import { SUCCESSION_INSTRUCTIONS } from './succession/instructions';
import { proposeReminder } from './succession/reminder';
import { getRequirementDetails } from './succession/requirementDetails';
import type { HermesTool } from './types';

/** Outils du domaine succession. propose_reminder (étendu) remplace la version générique de tools.ts. */
export const SUCCESSION_TOOLS: HermesTool[] = [getRequirementDetails, getCaseTimeline, proposeReminder, proposeBlockerFlag];

/**
 * Outils de domaine exposés selon le type de dossier. Un type absent n'a que les outils génériques.
 * L'immobilier viendra dans une PR ultérieure.
 */
export const SKILLS_BY_CASE_TYPE: Partial<Record<CaseTypeCode, HermesTool[]>> = {
  succession: SUCCESSION_TOOLS,
  indivision: SUCCESSION_TOOLS,
};

export const INSTRUCTIONS_BY_CASE_TYPE: Partial<Record<CaseTypeCode, string>> = {
  succession: SUCCESSION_INSTRUCTIONS,
  indivision: SUCCESSION_INSTRUCTIONS,
};

export function skillToolsFor(caseType: CaseTypeCode | undefined): HermesTool[] {
  return (caseType && SKILLS_BY_CASE_TYPE[caseType]) || [];
}
