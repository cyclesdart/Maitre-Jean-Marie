import { ArrowLeft, ArrowRight, Mail, Scale, ShieldCheck } from 'lucide-react';
import { CERTIFICATE_VERIFIER_ENABLED, MANDATORY_LEGAL_DISCLAIMER } from '../shared/outilsCatalog';
import { SeoHead } from './outils/SeoHead';

export type PublicSecondaryRoute =
  | '/mentions-legales'
  | '/politique-de-confidentialite'
  | '/cgv'
  | '/certificat/information'
  | '/tarifs-et-accompagnement'
  | '/ressources/guide'
  | '/contact';

interface SecondaryPageProps {
  route: PublicSecondaryRoute;
  onNavigatePath: (path: string) => void;
  onStartDossier: () => void;
}

export function SecondaryPublicPage({ route, onNavigatePath, onStartDossier }: SecondaryPageProps) {
  const metaMap: Record<PublicSecondaryRoute, { title: string; desc: string; eyebrow: string; heading: string }> = {
    '/mentions-legales': {
      title: 'Mentions Légales — La Route du Patrimoine & GTIPP',
      desc: 'Informations légales, éditeur, hébergement et limites de responsabilité de la plateforme La Route du Patrimoine (Maître Jean-Marie / M432Hz).',
      eyebrow: 'Informations réglementaires · Espace Public',
      heading: 'Mentions légales',
    },
    '/politique-de-confidentialite': {
      title: 'Politique de Confidentialité & RGPD — La Route du Patrimoine',
      desc: 'Engagement de confidentialité privée par défaut, chiffrement des pièces, durée de conservation et exercice de vos droits RGPD.',
      eyebrow: 'Protection des données personnelles · RGPD',
      heading: 'Politique de confidentialité',
    },
    '/cgv': {
      title: 'Conditions Générales d’Utilisation & de Service — La Route du Patrimoine',
      desc: 'Conditions générales régissant l’accès gratuit à l’Espace Public, la structuration de dossiers préparatoires et l’intervention des professionnels.',
      eyebrow: 'Cadre contractuel · CGU / CGV',
      heading: 'Conditions Générales d’Utilisation et de Vente',
    },
    '/certificat/information': {
      title: 'Le Certificat de Titrement Documentaire — GTIPP',
      desc: 'Présentation du Certificat de Titrement documentaire GTIPP : critères de complétude, traçabilité et vérification publique sans exposition de données.',
      eyebrow: 'Observatoire GTIPP · Traçabilité documentaire',
      heading: 'Le Certificat de Titrement documentaire',
    },
    '/tarifs-et-accompagnement': {
      title: 'Tarifs & Accompagnement — La Route du Patrimoine',
      desc: 'Gratuité de la préparation documentaire pour les usagers particuliers et distinction avec les actes réglementés des notaires et géomètres.',
      eyebrow: 'Transparence économique',
      heading: 'Tarifs et modalités d’accompagnement',
    },
    '/ressources/guide': {
      title: 'Guide Pratique des Archives & Publicité Foncière — La Route du Patrimoine',
      desc: 'Méthodologie de recherche auprès des Archives Départementales (Gourbeyre, Tartenson) et des Services de Publicité Foncière.',
      eyebrow: 'Ressources documentaires GTIPP',
      heading: 'Guide pratique de recherche d’actes et d’archives',
    },
    '/contact': {
      title: 'Solliciter le GTIPP & Maître Jean-Marie — La Route du Patrimoine',
      desc: 'Modalités d’orientation vers Maître Jean-Marie, le réseau interprofessionnel GTIPP et ouverture d’un dossier sécurisé.',
      eyebrow: 'Orientation interprofessionnelle',
      heading: 'Contacter l’équipe de facilitation patrimoniale',
    },
  };

  const meta = metaMap[route];

  return (
    <div className="bg-[#FDFBF7] text-[#1B2A4A] min-h-screen">
      <SeoHead title={meta.title} description={meta.desc} canonicalPath={route} />

      <div className="border-b border-[#E3DDD1] bg-white">
        <div className="max-w-[1000px] mx-auto px-4 sm:px-8 py-4 flex items-center justify-between gap-4">
          <a
            href="/outils"
            onClick={(e) => {
              e.preventDefault();
              onNavigatePath('/outils');
            }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1B2A4A] hover:text-[#D96B43]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Retour aux micro-outils</span>
          </a>
          <span className="text-xs text-[#5A657C]">{meta.eyebrow}</span>
        </div>
      </div>

      <article className="max-w-[1000px] mx-auto px-4 sm:px-8 py-12 space-y-8">
        <header>
          <h1
            className="font-display font-bold text-[#1B2A4A] tracking-tight"
            style={{ fontSize: 'clamp(1.875rem, 3vw, 2.5rem)', textWrap: 'balance' }}
          >
            {meta.heading}
          </h1>
          <p className="mt-3 text-base text-[#43506B] max-w-2xl leading-relaxed">{meta.desc}</p>
        </header>

        <div className="bg-white border border-[#E3DDD1] p-6 sm:p-10 space-y-6 text-[15px] text-[#2F3B52] leading-[1.75]">
          {route === '/mentions-legales' && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">1. Éditeur et gouvernance</h2>
                <p>
                  La plateforme <strong>La Route du Patrimoine / Maître Jean-Marie</strong> est dédiée à la facilitation et à la structuration documentaire des dossiers d’indivision et de succession dans le cadre des travaux de l’Observatoire du Patrimoine et du Titrement Foncier (GTIPP). L’infrastructure technique, l’hébergement sécurisé et les modules d’analyse documentaire sont opérés par <strong>M432Hz</strong>.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">2. Nature strictement préparatoire des services</h2>
                <p>{MANDATORY_LEGAL_DISCLAIMER}</p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">3. Propriété intellectuelle &amp; Données publiques</h2>
                <p>
                  Les textes pédagogiques, algorithmes de simulation et modèles de courriers publiés dans l’Espace Public sont mis à disposition des usagers pour un usage personnel et familial. Toute reproduction commerciale automatisée est interdite sans accord préalable.
                </p>
              </section>
            </>
          )}

          {route === '/politique-de-confidentialite' && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">1. Principe de Confidentialité privée par défaut</h2>
                <p>
                  Les 10 micro-outils accessibles dans l’Espace Public (<code>/outils/*</code>) s’exécutent localement dans votre navigateur sans création de compte et sans enregistrement de données nominatives. Aucun dossier personnel n’est indexé ni exposé publiquement.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">2. Cloisonnement du Coffre-fort &amp; Chiffrement</h2>
                <p>
                  Lorsque vous choisissez d’ouvrir un dossier dans l’Espace Confidentiel (<code>/dossier/creer</code>), vos pièces justificatives sont analysées après contrôle antivirus et chiffrées par enveloppe (AES-256-GCM) avant stockage. Seuls vous-même, le facilitateur habilité et le professionnel destinataire désigné peuvent y accéder.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">3. Vos droits RGPD (Accès, Portabilité, Effacement)</h2>
                <p>
                  Vous pouvez à tout moment exporter l’intégralité de vos données personnelles au format JSON ou solliciter l’effacement de votre compte et de vos pièces depuis votre espace personnel (« Mon Dossier »), sous réserve des obligations légales de conservation applicables aux dossiers déjà transmis (durée de rétention configurée de 5 ans conformément à l’article 17(3)(b) et (e) du RGPD).
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">4. Publicité programmatique dans l’Espace Public</h2>
                <p>
                  Des annonces automatiques (Google AdSense) peuvent être affichées exclusivement sur les pages pédagogiques publiques lorsque activées par l’éditeur, afin de financer la gratuité du parcours usager. Aucun fichier déposé dans l’Espace Confidentiel n’est jamais utilisé à des fins publicitaires.
                </p>
              </section>
            </>
          )}

          {route === '/cgv' && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">1. Objet</h2>
                <p>
                  Les présentes Conditions Générales définissent les modalités d’accès aux micro-outils gratuits de l’Espace Public et au service de préparation documentaire de dossiers d’indivision, de succession et de régularisation foncière.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">2. Gratuité pour l’utilisateur particulier</h2>
                <p>
                  L’accès aux calculateurs pédagogiques ainsi que l’ouverture et la structuration préparatoire d’un dossier familial sont 100 % gratuits pour l’usager particulier. La plateforme ne facture aucun honoraire juridique ou notarial.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">3. Actes réglementés des officiers ministériels</h2>
                <p>
                  L’établissement d’actes authentiques (notoriété, attestation immobilière, partage, vente), les opérations de bornage et les formalités de publicité foncière relèvent exclusivement des notaires et géomètres-experts selon les tarifs réglementés et honoraires qui leur sont propres.
                </p>
              </section>
            </>
          )}

          {route === '/certificat/information' && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">Qu’est-ce que le Certificat de Titrement documentaire ?</h2>
                <p>
                  Émis à l’issue du contrôle de complétude humaine et documentaire au sein de la plateforme, le Certificat de Titrement atteste qu’un dossier préparatoire réunit un socle cohérent de pièces (titres antérieurs, état civil des souches, repères cadastraux) permettant son instruction efficace par un notaire ou un géomètre-expert.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">Vérification publique sans exposition de données</h2>
                <p>
                  Chaque certificat comporte un identifiant unique et une empreinte SHA-256 vérifiables publiquement sur{' '}
                  {CERTIFICATE_VERIFIER_ENABLED ? (
                    <a
                      href="/outils/verification-certificat-titrement"
                      onClick={(e) => {
                        e.preventDefault();
                        onNavigatePath('/outils/verification-certificat-titrement');
                      }}
                      className="font-semibold text-[#D96B43] underline underline-offset-4"
                    >
                      notre vérificateur de certificat
                    </a>
                  ) : (
                    <span>notre vérificateur de certificat (bientôt disponible)</span>
                  )}
                  , sans jamais dévoiler le nom des ayants droit ni les pièces du dossier.
                </p>
              </section>
            </>
          )}

          {route === '/tarifs-et-accompagnement' && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">100 % gratuit pour les particuliers</h2>
                <p>
                  L’utilisation des 10 micro-outils en ligne, la constitution du coffre-fort documentaire, l’analyse IA préparatoire et la transmission structurée de votre dossier au professionnel compétent sont entièrement gratuits pour les familles.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">Frais officiels ultérieurs</h2>
                <p>
                  Seules les prestations réglementées réalisées par des professionnels indépendants (actes notariés, bornage de géomètre-expert, états hypothécaires de l’administration fiscale) donnent lieu à devis et facturation directe par lesdits professionnels.
                </p>
              </section>
            </>
          )}

          {route === '/ressources/guide' && (
            <>
              <section className="space-y-2">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">Où demander un acte ancien en Guadeloupe et Martinique ?</h2>
                <ul className="list-disc pl-5 space-y-2">
                  <li>
                    <strong>Actes publiés après 1956 :</strong> Service de la Publicité Foncière (SPF) de Pointe-à-Pitre, Basse-Terre ou Fort-de-France via les formulaires Cerfa 3231-SD ou 3233-SD.
                  </li>
                  <li>
                    <strong>Actes et transcriptions antérieurs à 1956 :</strong> Archives Départementales de la Guadeloupe (Bisdary, Gourbeyre) ou Archives Territoriales de Martinique (Tartenson).
                  </li>
                  <li>
                    <strong>Matrices et plans cadastraux actuels :</strong> Centre des Impôts Fonciers (CDIF) ou portail officiel <em>cadastre.gouv.fr</em>.
                  </li>
                </ul>
              </section>
            </>
          )}

          {route === '/contact' && (
            <>
              <section className="space-y-3">
                <h2 className="text-lg font-display font-bold text-[#1B2A4A]">Orienter votre situation vers le GTIPP</h2>
                <p>
                  Pour une prise en charge sécurisée et traçable, la voie recommandée consiste à ouvrir votre dossier préparatoire gratuit : Maître Jean-Marie supervise la vérification de complétude et assure le lien avec les offices notariaux et géomètres compétents sur votre territoire.
                </p>
                <div className="pt-2 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={onStartDossier}
                    className="inline-flex items-center gap-2 bg-[#D96B43] text-white px-5 py-3 text-sm font-semibold hover:bg-[#C35832] transition-colors"
                  >
                    <span>Ouvrir mon dossier maintenant</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <span className="inline-flex items-center gap-2 text-xs text-[#5A657C]">
                    <Mail className="w-4 h-4" />
                    <span>Pointe-à-Pitre · Guadeloupe · Martinique · France métropolitaine</span>
                  </span>
                </div>
              </section>
            </>
          )}
        </div>

        <aside className="bg-[#F7F3EA] border border-[#D4AF37]/60 p-5 flex items-start gap-3 text-xs text-[#1B2A4A]">
          <Scale className="w-4 h-4 text-[#9A7B1C] shrink-0 mt-0.5" />
          <p>{MANDATORY_LEGAL_DISCLAIMER}</p>
        </aside>

        <div className="bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-[#D4AF37] shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-display font-bold">Prêt à structurer votre dossier familial ?</p>
              <p className="text-xs text-white/80 mt-0.5">
                Démarrez gratuitement votre diagnostic et déposez vos premiers documents.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onStartDossier}
            className="bg-[#D96B43] text-white px-5 py-3 text-xs font-semibold hover:bg-[#C35832] transition-colors whitespace-nowrap shrink-0"
          >
            Créer mon dossier
          </button>
        </div>
      </article>
    </div>
  );
}
