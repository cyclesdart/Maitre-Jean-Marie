export type OutilSlug =
  | 'simulateur-indivision-succession'
  | 'checklist-audit-foncier'
  | 'diagnostic-maturite-patrimoniale'
  | 'orientation-demarches-foncieres'
  | 'arbre-transmission-familiale'
  | 'estimateur-frais-regularisation'
  | 'convertisseur-cadastre-historique'
  | 'modele-demande-archives'
  | 'chronologie-transmission-bien'
  | 'verification-certificat-titrement';

export interface OutilMetadata {
  slug: OutilSlug;
  route: `/outils/${OutilSlug}`;
  order: string;
  shortTitle: string;
  title: string;
  clearSerpKeyword: string;
  category: string;
  seoTitle: string;
  seoDescription: string;
  summaryLine: string;
  ctaTitle: string;
  ctaButtonLabel: string;
  ctaHref: string;
  seoIntroParagraphs: string[];
}

export const MANDATORY_LEGAL_DISCLAIMER =
  'Ce micro-outil et les synthèses produites fournissent un éclairage documentaire et indicatif. Ils ne constituent pas un acte juridique authentique, un avis juridique ou un titre de propriété officiel, et ne se substituent pas aux démarches et actes relevant de la compétence exclusive des notaires, géomètres-experts et autorités publiques.';

const ALL_OUTILS: OutilMetadata[] = [
  {
    slug: 'simulateur-indivision-succession',
    route: '/outils/simulateur-indivision-succession',
    order: '01',
    shortTitle: 'Simulateur d’Indivision',
    title: 'Simulateur d’indivision successorale et quotes-parts',
    clearSerpKeyword: 'calculateur part indivision succession',
    category: 'Calcul patrimonial',
    seoTitle: 'Simulateur d’Indivision Successorale — La Route du Patrimoine',
    seoDescription:
      'Calculez les quotes-parts théoriques d’indivision successorale (conjoint, enfants, souches) avant de préparer votre dossier pour le notaire.',
    summaryLine: 'Calcul théorique des fractions de propriété selon le nombre d’enfants, le conjoint et les souches familiales.',
    ctaTitle: 'Vous souhaitez constituer le dossier complet des ayants droit pour votre notaire ?',
    ctaButtonLabel: 'Générer mon dossier d’instruction patrimoniale',
    ctaHref: '/dossier/creer',
    seoIntroParagraphs: [
      'Lorsqu’un bien immobilier ou une parcelle familiale est transmis sans partage préalable, les héritiers entrent automatiquement en régime d’indivision successorale. Sur les territoires antillais comme en France métropolitaine, notamment dans les centres urbains anciens tels que Pointe-à-Pitre ou les zones rurales morcelées, plusieurs générations peuvent se succéder sur un même bien sans qu’une liquidation notariale complète n’ait été publiée au Service de Publicité Foncière. Utiliser un calculateur part indivision succession permet d’abord de visualiser concrètement comment les droits théoriques se répartissent entre le conjoint survivant, les enfants vivants et les petits-enfants venant en représentation d’une souche prédécédée.',
      'Comprendre ces fractions — par exemple un quart en pleine propriété pour le conjoint et trois quarts en indivision entre les descendants, ou un démembrement complet entre usufruit et nue-propriété — éclaire la préparation documentaire. Avant même de solliciter un office notarial pour établir l’acte de notoriété ou le projet de partage, chaque co-indivisaire mesure l’importance de réunir les pièces d’état civil et les justificatifs de filiation de l’ensemble des branches. Ce simulateur pédagogique vous offre une lecture chiffrée immédiate, sans collecte de données personnelles, pour structurer sereinement votre futur dossier patrimonial.',
    ],
  },
  {
    slug: 'checklist-audit-foncier',
    route: '/outils/checklist-audit-foncier',
    order: '02',
    shortTitle: 'Check-list Titre de Propriété',
    title: 'Check-list d’audit foncier et pièces manquantes',
    clearSerpKeyword: 'pieces manque succession fonciere',
    category: 'Audit documentaire',
    seoTitle: 'Check-list Audit Foncier & Pièces Manquantes — La Route du Patrimoine',
    seoDescription:
      'Identifiez les pièces manquantes de votre dossier foncier ou de succession (titre, notoriété, cadastre) et préparez votre coffre-fort.',
    summaryLine: 'Générateur personnalisé de liste des actes à réunir et des guichets compétents où les demander.',
    ctaTitle: 'Prêt à déposer vos premières pièces dans votre coffre-fort documentaire sécurisé ?',
    ctaButtonLabel: 'Télécharger la check-list et solliciter le GTIPP',
    ctaHref: '/dossier/creer',
    seoIntroParagraphs: [
      'La constitution d’un dossier foncier ou successoral échoue rarement par manque de bonne volonté familiale ; elle bloque presque toujours sur l’identification des pieces manque succession fonciere indispensables à l’instruction notariale. Entre un ancien titre de propriété égaré, une attestation immobilière jamais publiée après un décès ancien, un extrait de matrice cadastrale obsolète ou des actes d’état civil dispersés entre plusieurs communes de Guadeloupe, de Martinique ou d’Hexagone, les familles perdent souvent des mois à solliciter les mauvais interlocuteurs.',
      'Cette check-list interactive d’audit foncier établit un inventaire pragmatique et hiérarchisé de votre dossier selon votre situation précise : succession récemment ouverte, indivision ancienne sur plusieurs générations, projet de vente ou absence totale de titre retrouvé. Pour chaque pièce manquante, l’outil indique son degré de criticité et précise l’administration exacte auprès de laquelle l’obtenir : Service de Publicité Foncière, Centre des Impôts Fonciers, mairie ou Archives Départementales. Vous pouvez ainsi anticiper les démarches avant d’ouvrir votre dossier préparatoire gratuit et transmettre un ensemble cohérent au notaire.',
    ],
  },
  {
    slug: 'diagnostic-maturite-patrimoniale',
    route: '/outils/diagnostic-maturite-patrimoniale',
    order: '03',
    shortTitle: 'Diagnostic de Titrement',
    title: 'Diagnostic de maturité patrimoniale et niveau de preuve',
    clearSerpKeyword: 'test validite titre propriete',
    category: 'Évaluation de preuve',
    seoTitle: 'Diagnostic Maturité Patrimoniale & Titrement — La Route du Patrimoine',
    seoDescription:
      'Évaluez en 2 minutes le niveau de preuve documentaire d’un bien familial et découvrez les critères du Certificat de Titrement GTIPP.',
    summaryLine: 'Test structuré en 6 piliers évaluant la solidité documentaire d’un bien immobilier ou d’une parcelle.',
    ctaTitle: 'Comprendre les critères d’obtention du Certificat de Titrement documentaire GTIPP',
    ctaButtonLabel: 'Découvrir le Certificat de Titrement',
    ctaHref: '/certificat/information',
    seoIntroParagraphs: [
      'Avant d’engager une vente, une donation ou un projet de construction sur un terrain familial, il est essentiel d’effectuer un test validite titre propriete sur le plan strictement documentaire. Disposer d’un ancien papier sous seing privé ou payer la taxe foncière depuis vingt ans ne signifie pas automatiquement que le bien bénéficie d’un titre opposable aux tiers et publié au fichier immobilier. À Pointe-à-Pitre comme dans l’ensemble des communes de l’archipel guadeloupéen, de nombreux dossiers restent bloqués faute de concordance entre le cadastre, les actes d’état civil et les publications hypothécaires.',
      'Le diagnostic de maturité patrimoniale évalue votre dossier selon six piliers objectifs utilisés lors des travaux interprofessionnels : existence d’un titre publié au Service de Publicité Foncière, identification complète des héritiers par souches, accord des co-indivisaires, concordance cadastrale, absence de succession non apurée et continuité fiscale. À l’issue de ce test anonyme, vous obtenez un indicateur de maturité documentaire ainsi que la priorité immédiate à consolider avant de solliciter la structuration d’un Certificat de Titrement préparatoire.',
    ],
  },
  {
    slug: 'orientation-demarches-foncieres',
    route: '/outils/orientation-demarches-foncieres',
    order: '04',
    shortTitle: 'Assistant Titre Introuvable',
    title: 'Assistant d’orientation en cas de titre de propriété introuvable',
    clearSerpKeyword: 'que faire titre de propriete introuvable',
    category: 'Orientation métier',
    seoTitle: 'Titre de Propriété Introuvable : Assistant d’Orientation — La Route du Patrimoine',
    seoDescription:
      'Arbre décisionnel gratuit pour savoir vers quel service vous tourner lorsque le titre de propriété familial reste introuvable.',
    summaryLine: 'Arbre décisionnel orientant vers le SPF, les Archives Départementales, le géomètre ou le notaire.',
    ctaTitle: 'Besoin d’un cadrage humain avec Maître Jean-Marie et le réseau GTIPP ?',
    ctaButtonLabel: 'Solliciter une orientation GTIPP',
    ctaHref: '/contact',
    seoIntroParagraphs: [
      'La question que faire titre de propriete introuvable revient fréquemment chez les familles qui découvrent, au moment d’une succession ou d’une mise en valeur d’un bien, qu’aucun acte notarié n’est conservé dans les papiers du défunt. Cette situation ne signifie pas pour autant que la preuve de la propriété est définitivement perdue : selon la date présumée du dernier acte, la connaissance ou non de la référence cadastrale et la durée d’occupation paisible et continue par la famille, les circuits de recherche diffèrent sensiblement.',
      'Cet assistant décisionnel vous guide étape par étape vers l’interlocuteur administratif ou ministériel pertinent. Si le dernier acte a été publié après la réforme de la publicité foncière de 1955, une simple réquisition au Service de Publicité Foncière permet d’en obtenir copie. Si la transmission remonte à la période antérieure à 1956 ou à des registres coloniaux anciens, les Archives Départementales conservent les tables et transcriptions. Enfin, en cas de possession trentenaire sans titre écrit, seul un notaire assisté d’un géomètre-expert peut apprécier l’ouverture d’une procédure de notoriété acquisitive.',
    ],
  },
  {
    slug: 'arbre-transmission-familiale',
    route: '/outils/arbre-transmission-familiale',
    order: '05',
    shortTitle: 'Schéma des Ayants Droit',
    title: 'Modélisateur d’arbre de transmission familiale par souches',
    clearSerpKeyword: 'outil arbre genealogique succession',
    category: 'Généalogie & Souches',
    seoTitle: 'Arbre de Transmission Familiale & Ayants Droit — La Route du Patrimoine',
    seoDescription:
      'Cartographiez les générations, enfants vivants et souches représentées pour préparer le schéma des ayants droit d’une parcelle.',
    summaryLine: 'Modélisation interactive des branches familiales actives et du nombre total de co-indivisaires.',
    ctaTitle: 'Transférez cette cartographie familiale vers un dossier préparatoire structuré',
    ctaButtonLabel: 'Générer mon dossier d’instruction patrimoniale',
    ctaHref: '/dossier/creer',
    seoIntroParagraphs: [
      'Dans les indivisions immobilières étendues sur deux ou trois générations, la principale difficulté pour le notaire consiste à identifier avec certitude l’ensemble des ayants droit vivants et la part exacte rattachée à chaque branche familiale. Recourir à un outil arbre genealogique succession permet de clarifier dès le départ qui est directement appelé à la succession et comment s’opère le mécanisme de la représentation lorsqu’un enfant du propriétaire initial est lui-même décédé en laissant des descendants.',
      'Ce modélisateur public vous permet de déclarer librement les différentes souches de la famille, de distinguer un héritier vivant d’une branche représentée par plusieurs petits-enfants ou d’une souche éteinte sans postérité, et de visualiser immédiatement la fraction théorique attachée à chaque personne. L’exercice s’effectue intégralement dans votre navigateur sans enregistrement ni exposition de données nominatives réelles. Une fois le schéma stabilisé, vous pouvez l’utiliser comme support de discussion familiale avant d’ouvrir votre dossier de collecte des actes d’état civil.',
    ],
  },
  {
    slug: 'estimateur-frais-regularisation',
    route: '/outils/estimateur-frais-regularisation',
    order: '06',
    shortTitle: 'Estimateur Frais Fonciers',
    title: 'Estimateur indicatif des frais de régularisation foncière',
    clearSerpKeyword: 'cout regularisation titre foncier',
    category: 'Budget & Préparation',
    seoTitle: 'Estimateur Coût Régularisation Titre Foncier — La Route du Patrimoine',
    seoDescription:
      'Obtenez une fourchette indicative des coûts d’instruction notariale, de publicité foncière et de géomètre pour régulariser un bien.',
    summaryLine: 'Estimation transparente des postes de dépenses publics et ministériels à anticiper.',
    ctaTitle: 'Consultez nos principes d’accompagnement gratuit côté usager et les barèmes indicatifs',
    ctaButtonLabel: 'Voir les tarifs et l’accompagnement',
    ctaHref: '/tarifs-et-accompagnement',
    seoIntroParagraphs: [
      'Anticiper le cout regularisation titre foncier constitue une préoccupation légitime pour les familles confrontées à une indivision bloquée ou à l’absence d’attestation immobilière après décès. Beaucoup renoncent à engager les démarches par crainte d’honoraires opaques ou imprévisibles, alors que l’absence de régularisation aggrave mécaniquement les coûts futurs à mesure que les générations et les héritiers se multiplient sur la parcelle.',
      'Cet estimateur décompose les grandes masses budgétaires à prévoir de façon pédagogique : la phase de préparation et de structuration documentaire sur la plateforme La Route du Patrimoine demeure entièrement gratuite pour l’utilisateur particulier ; viennent ensuite les débours administratifs et états hypothécaires, les émoluments réglementés des actes successoraux notariés proportionnels ou fixes, et, lorsque la situation l’exige, l’intervention d’un géomètre-expert pour le bornage ou d’un généalogiste pour localiser des branches éloignées. Les montants obtenus constituent des ordres de grandeur indicatifs destinés à éclairer la décision familiale avant demande de devis officiel auprès des professionnels.',
    ],
  },
  {
    slug: 'convertisseur-cadastre-historique',
    route: '/outils/convertisseur-cadastre-historique',
    order: '07',
    shortTitle: 'Outil Parcelles & Cadastre',
    title: 'Convertisseur et table de correspondance cadastre historique',
    clearSerpKeyword: 'equivalence ancienne parcelle',
    category: 'Cadastre & Territoire',
    seoTitle: 'Convertisseur Cadastre Historique & Lieux-dits — La Route du Patrimoine',
    seoDescription:
      'Retrouvez les correspondances indicatives entre anciens lieux-dits, sections coloniales et sections cadastrales rénovées en Guadeloupe et Martinique.',
    summaryLine: 'Table de correspondance par commune, lieu-dit historique, ancienne section et guichet SPF.',
    ctaTitle: 'Explorer les enjeux territoriaux et l’Observatoire patrimonial du bassin pointois',
    ctaButtonLabel: 'Consulter la carte et l’Observatoire patrimonial',
    ctaHref: '/carte-patrimoniale',
    seoIntroParagraphs: [
      'Lorsqu’on relit un acte notarié antérieur aux années 1975–1985 en Guadeloupe ou en Martinique, les immeubles sont souvent désignés par un ancien nom d’habitation, un lieu-dit de faubourg ou une numérotation cadastrale antérieure aux grandes rénovations parcellaires. Rechercher une equivalence ancienne parcelle est alors indispensable pour éviter de confondre deux terrains voisins ou de demander un relevé hypothécaire sur une référence devenue caduque depuis la mise en place du cadastre rénové.',
      'Ce convertisseur rassemble des repères historiques documentés sur Pointe-à-Pitre, Les Abymes, Le Gosier, Sainte-Anne, Baie-Mahault, Basse-Terre et Fort-de-France. Il met en regard les appellations de quartiers ou d’habitations anciennes, les anciennes sections pré-rénovation, les sections actuelles usuelles, le Service de Publicité Foncière compétent et le fonds d’archives départementales correspondant. Cet outil facilite le repérage initial avant toute vérification officielle auprès du Centre des Impôts Fonciers ou d’un géomètre-expert.',
    ],
  },
  {
    slug: 'modele-demande-archives',
    route: '/outils/modele-demande-archives',
    order: '08',
    shortTitle: 'Générateur Lettre Archives',
    title: 'Générateur de modèle de demande d’acte aux archives',
    clearSerpKeyword: 'modele demande acte de propriete',
    category: 'Courriers administratifs',
    seoTitle: 'Générateur Lettre Demande Acte & Archives — La Route du Patrimoine',
    seoDescription:
      'Générez gratuitement un courrier administratif prêt à envoyer aux Archives Départementales, au SPF ou en mairie pour retrouver un acte ancien.',
    summaryLine: 'Rédaction automatique d’une lettre administrative conforme et liste des justificatifs à joindre.',
    ctaTitle: 'Besoin de repères méthodologiques pour vos recherches aux Archives et au SPF ?',
    ctaButtonLabel: 'Consulter le guide pratique des archives',
    ctaHref: '/ressources/guide',
    seoIntroParagraphs: [
      'Retrouver la trace d’un ancien acte de vente, d’une transcription hypothécaire antérieure à 1956 ou d’un acte de décès ancien exige d’adresser une requête précise aux services détenteurs des registres. Un modele demande acte de propriete incomplet, dépourvu de référence cadastrale, d’année approximative ou de justificatif d’intérêt légitime, entraîne fréquemment un rejet ou un délai de traitement de plusieurs semaines auprès des guichets publics.',
      'Ce générateur prépare automatiquement un courrier administratif structuré et adapté à l’organisme destinataire : Archives Départementales de la Guadeloupe à Gourbeyre, Archives Territoriales de Martinique, Service de Publicité Foncière (SPF), mairie pour l’état civil ou étude notariale détentrice de minutes. Il vous suffit de renseigner les indices connus — nom de l’auteur présumé, commune, lieu-dit ou section cadastrale et période — pour copier ou télécharger une lettre prête à signer, accompagnée de la liste des pièces justificatives usuelles à joindre à votre envoi.',
    ],
  },
  {
    slug: 'chronologie-transmission-bien',
    route: '/outils/chronologie-transmission-bien',
    order: '09',
    shortTitle: 'Frise Historique Foncier',
    title: 'Chronologie visuelle et continuité de transmission d’un bien',
    clearSerpKeyword: 'historique propriete bien',
    category: 'Traçabilité foncière',
    seoTitle: 'Chronologie de Transmission d’un Bien Foncier — La Route du Patrimoine',
    seoDescription:
      'Reconstituez visuellement l’historique de propriété d’un bien et détectez les ruptures de chaîne successorale avant de consulter un notaire.',
    summaryLine: 'Frise chronologique interactive identifiant les actes manquants et successions non réglées.',
    ctaTitle: 'Transformez cette frise chronologique en dossier de structuration complet',
    ctaButtonLabel: 'Générer mon dossier d’instruction patrimoniale',
    ctaHref: '/dossier/creer',
    seoIntroParagraphs: [
      'Établir l’historique propriete bien sur trente, cinquante ou soixante-dix ans constitue le cœur de la sécurisation foncière. En droit français, l’effet relatif de la publicité foncière exige qu’aucune publication ne puisse être opérée sans que le titre du précédent titulaire n’ait été lui-même régulièrement publié. Dès qu’un maillon manque dans la chaîne — un décès jamais suivi d’une attestation de propriété immobilière, une donation familiale restée orale ou un partage partiel non enregistré — toute vente ou hypothèque future se trouve paralysée.',
      'Cet outil de chronologie visuelle vous aide à ordonner dans le temps chaque événement marquant la vie du bien : acquisition d’origine, décès successifs, donations, bornages ou projets de partage, tout en précisant si vous détenez ou non le justificatif correspondant. L’algorithme détecte automatiquement les lacunes documentaires et les successions restées sans acte de suite afin que vous puissiez cibler exactement les pièces à récupérer avant d’ouvrir votre dossier de facilitation.',
    ],
  },
  {
    slug: 'verification-certificat-titrement',
    route: '/outils/verification-certificat-titrement',
    order: '10',
    shortTitle: 'Vérificateur de Certificat',
    title: 'Vérification publique d’un Certificat de Titrement (QR / ID)',
    clearSerpKeyword: 'verification certificat titrement',
    category: 'Contrôle d’authenticité',
    seoTitle: 'Vérification Certificat de Titrement — La Route du Patrimoine',
    seoDescription:
      'Contrôlez l’authenticité, la validité et le statut d’un Certificat de Titrement documentaire GTIPP sans exposition de données personnelles.',
    summaryLine: 'Contrôle en temps réel par identifiant unique ou URL de QR code dans le respect du RGPD.',
    ctaTitle: 'Accéder au portail dédié de vérification et de présentation du Certificat GTIPP',
    ctaButtonLabel: 'Ouvrir l’espace de vérification dédié',
    ctaHref: '/certificat/verifier',
    seoIntroParagraphs: [
      'La verification certificat titrement permet à un notaire, un géomètre-expert, un établissement bancaire ou un co-indivisaire de s’assurer en quelques secondes qu’une attestation de structuration documentaire délivrée sous l’égide du GTIPP et de Maître Jean-Marie est authentique, active et non révoquée. Chaque dossier arrivé à maturité documentaire reçoit un identifiant unique horodaté accompagné d’une empreinte cryptographique permettant d’en contrôler l’intégrité sans manipuler de copies falsifiables.',
      'Conformément au principe strict de confidentialité privée par défaut appliqué sur l’ensemble de la plateforme, ce widget public ne révèle jamais l’identité des héritiers, la valeur du bien, les pièces d’état civil ni les documents confidentiels conservés dans le coffre-fort. Il retourne exclusivement le statut du certificat (émis valide, en cours d’instruction, révoqué ou introuvable), le territoire concerné, le niveau de complétude validé et l’empreinte technique de contrôle. L’accès au contenu détaillé du dossier reste strictement cloisonné aux seuls ayants droit authentifiés et au professionnel destinataire.',
    ],
  },
];

/**
 * Le vérificateur de certificat est désactivé par défaut : aucun certificat n'est émis par l'application
 * et le serveur n'expose pas /api/v1/public/certificates/verify. Il ne reste accessible que si
 * VITE_ENABLE_CERT_VERIFIER="true" (build). Le code de l'outil est conservé.
 */
export const CERTIFICATE_VERIFIER_SLUG: OutilSlug = 'verification-certificat-titrement';
export const CERTIFICATE_VERIFIER_ENABLED: boolean =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ENABLE_CERT_VERIFIER === 'true';

export const OUTILS_CATALOG: OutilMetadata[] = ALL_OUTILS.filter(
  (o) => o.slug !== CERTIFICATE_VERIFIER_SLUG || CERTIFICATE_VERIFIER_ENABLED,
);

export function getOutilBySlug(slug: string): OutilMetadata | undefined {
  return OUTILS_CATALOG.find((o) => o.slug === slug);
}
