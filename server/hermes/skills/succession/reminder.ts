import { proposeAction } from '../../queue';
import { asEnum, asStringArray, missingRequirements } from '../common';
import { HermesToolError, type HermesTool } from '../types';

/**
 * Gabarits fermés : le modèle choisit le gabarit et les pièces, le serveur rédige le texte
 * (buildReminderText dans queue.ts). Aucun texte libre du modèle.
 */
export const REMINDER_TEMPLATES = ['MISSING_DOCS', 'REJECTED_DOC'] as const;

export const proposeReminder: HermesTool = {
  name: 'propose_reminder',
  kind: 'propose',
  description:
    'Propose une relance au propriétaire du dossier (gabarit figé, texte rédigé par le serveur). template : MISSING_DOCS (pièces manquantes ou refusées, défaut) ou REJECTED_DOC (pièces refusées seulement). Envoi seulement après clic du facilitateur.',
  async run(ctx, input, detail) {
    const codes = asStringArray(input.requirementCodes, 'requirementCodes');
    const template = input.template === undefined ? 'MISSING_DOCS' : asEnum(input.template, REMINDER_TEMPLATES, 'template');
    const eligible = new Set(
      missingRequirements(detail)
        .filter((r) => template === 'MISSING_DOCS' || r.status === 'REJECTED')
        .map((r) => r.code)
    );
    if (codes.length === 0 || codes.some((c) => !eligible.has(c))) {
      throw new HermesToolError(
        'INVALID_INPUT',
        template === 'REJECTED_DOC'
          ? 'requirementCodes doit citer uniquement des pièces actuellement refusées.'
          : 'requirementCodes doit citer uniquement des pièces actuellement manquantes.'
      );
    }
    const result = await proposeAction({
      caseId: ctx.caseId,
      actionType: 'REMINDER',
      payload: { template, requirementCodes: [...new Set(codes)].sort() },
      model: ctx.modelName,
      usage: ctx.usage,
    });
    return { output: JSON.stringify(result), untrustedTexts: [] };
  },
};
