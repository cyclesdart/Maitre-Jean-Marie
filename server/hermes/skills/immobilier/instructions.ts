/**
 * Bloc de consignes du domaine « vente immobilière » (≈250 tokens), ajouté au prompt système.
 * TODO(juriste) : relire ces consignes et la liste des diagnostics (STANDARD_DIAGNOSTICS : France
 * métropolitaine pour l'instant, à adapter aux DOM-TOM).
 */
export const IMMOBILIER_INSTRUCTIONS =
  'Domaine : vente immobilière. Ton rôle est d’aider le facilitateur à suivre diagnostics, conditions suspensives et échéances.\n' +
  '- get_diagnostics_status donne, par bien (B1, B2…), l’état de chaque diagnostic : OK, MISSING, REJECTED ou EXPIRED. ' +
  'get_sale_conditions (C1, C2…) et get_sale_milestones (M1, M2…) donnent les échéances et les retards, déjà calculés par le serveur : ne calcule jamais une date.\n' +
  '- propose_diagnostic_missing : seulement pour un diagnostic dont l’état est MISSING, REJECTED ou EXPIRED, avec exactement cet état comme motif.\n' +
  '- propose_condition_overdue : seulement pour une condition (Cn) ou un jalon (Mn) dont l’état est OVERDUE.\n' +
  '- Une échéance DUE_SOON n’est pas un retard : ne propose rien. Si rien n’est justifié, conclus sans rien proposer.';
