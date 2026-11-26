// TEXTES PROVISOIRES du dossier « prêt à instruire ».
// À REMPLACER par la version validée par le juriste : modifier uniquement les chaînes ci-dessous
// (mention d'intégrité, visa, mentions finales). Aucune autre partie du code ne les duplique.

export const DOSSIER_TEXTS = {
  readyTitle: 'Dossier prêt à instruire',
  notReadyTitle: 'Dossier incomplet : non prêt à instruire',
  subtitle: 'Dossier de pièces préparé par la plateforme La Route du Patrimoine',

  integrityNotice:
    'Document généré à des fins de facilitation administrative. Ne constitue pas un acte authentique.',
  hashExplanation:
    'Les empreintes SHA-256 sont celles enregistrées lors du dépôt de chaque pièce. Elles permettent de détecter une modification ultérieure ; elles ne certifient pas l’authenticité du contenu.',

  visaTitle: 'Visa du facilitateur',
  visaStatement:
    'Visa de Maître Jean-Marie, facilitateur, attestant avoir contrôlé la complétude documentaire du dossier avant transmission.',
  visaDateLabel: 'Date :',
  visaSignatureLabel: 'Signature :',
  visaPendingNotice: 'Visa non apposé : ce document ne doit pas être transmis tant qu’il n’a pas été visé.',

  finalMentionsTitle: 'Mentions',
  finalMentions: [
    'Ce document ne constitue ni une consultation juridique, ni une certification de la valeur juridique des pièces, ni une garantie de vente.',
    'Aucune décision juridique, foncière ou financière n’a été prise automatiquement : les pièces ont été contrôlées par un humain avant visa.',
  ],
} as const;
