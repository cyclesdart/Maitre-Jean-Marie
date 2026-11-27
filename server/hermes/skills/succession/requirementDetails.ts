import { personRefs, documentRefs, asStringArray } from '../common';
import type { HermesTool } from '../types';

export const getRequirementDetails: HermesTool = {
  name: 'get_requirement_details',
  kind: 'read',
  description:
    'Détail des pièces du dossier : code, titre, statut, pièce liée (Dn), état de validation ; et personnes (Pn) avec identité vérifiée ou non. Filtre optionnel par codes. Aucun nom, aucun nom de fichier.',
  async run(_ctx, input, detail) {
    const filter = input.codes === undefined ? null : new Set(asStringArray(input.codes, 'codes'));
    const docRefs = new Map([...documentRefs(detail)].map(([ref, id]) => [id, ref]));
    const requirements = detail.requirements
      .filter((r) => !filter || filter.has(r.code))
      .map((r) => {
        const docs = detail.documents.filter((d) => d.requirementId === r.id);
        return {
          code: r.code,
          title: r.title,
          category: r.category,
          required: r.required,
          status: r.status,
          documents: docs.map((d) => ({ ref: docRefs.get(d.id) ?? null, validationState: d.validationState })),
          hasFacilitatorNote: Boolean(r.facilitatorNote),
        };
      });
    const pRefs = [...personRefs(detail).keys()];
    const people = detail.people.map((p, i) => ({ ref: pRefs[i], roleInCase: p.roleInCase, identityVerified: p.identityVerified }));
    return {
      output: JSON.stringify({ requirements, people }),
      // roleInCase est saisi par un humain : scanné contre l'injection de prompt.
      untrustedTexts: detail.people.map((p) => p.roleInCase),
    };
  },
};
