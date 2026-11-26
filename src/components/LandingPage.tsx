import { ArrowRight, CheckCircle2, FileText, PlayCircle, ShieldCheck } from 'lucide-react';
import type { AppView } from './Header';
import type { MediaArticle } from '../shared/types';

interface LandingPageProps {
  onStartDossier: () => void;
  onOpenChat: () => void;
  onNavigate: (view: AppView) => void;
  featuredArticles: MediaArticle[];
}

const PARCOURS_STEPS = [
  { num: '01', title: 'Comprendre', desc: 'Identifiez votre situation (indivision, succession, vente, transmission).' },
  { num: '02', title: 'Déposer', desc: 'Importez vos pièces au format PDF depuis ordinateur ou mobile.' },
  { num: '03', title: 'Vérifier', desc: 'L’IA extrait et classe vos documents en indiquant une proposition à confirmer.' },
  { num: '04', title: 'Compléter', desc: 'Visualisez votre score de complétude et comment obtenir chaque pièce manquante.' },
  { num: '05', title: 'Faciliter', desc: 'Maître Jean-Marie supervise les exceptions et valide la cohérence humaine.' },
  { num: '06', title: 'Transmettre', desc: 'Votre dossier structuré est exporté vers le notaire ou professionnel compétent.' },
  { num: '07', title: 'Suivre', desc: 'Suivez l’évolution après transmission jusqu’à l’issue du dossier.' },
];

export function LandingPage({
  onStartDossier,
  onOpenChat,
  onNavigate,
  featuredArticles,
}: LandingPageProps) {
  return (
    <div className="bg-[#F3F2EE] text-[#111111]">
      {/* Hero Section — Zello inspired architectural split */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-6 pb-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 border border-[#111111] bg-white">
          <div className="lg:col-span-7 flex flex-col justify-between bg-[#FF5A44] text-[#111111] p-8 sm:p-12">
            <div>
              <p className="text-xs font-semibold tracking-wide text-[#111111]/85">
                Guadeloupe · Martinique · France métropolitaine · Parcours utilisateur gratuit
              </p>
              <h1
                className="mt-6 font-display font-bold tracking-tight text-[#111111] leading-[1.06]"
                style={{ fontSize: 'clamp(2.25rem, 4vw, 3.75rem)', textWrap: 'balance' }}
              >
                Votre dossier d&apos;indivision commence ici.
              </h1>
              <p className="mt-6 text-base sm:text-lg text-[#111111]/90 max-w-xl leading-relaxed">
                Réunissez vos documents, comprenez ce qui manque et préparez votre dossier avant sa transmission au professionnel compétent.
              </p>
            </div>

            <div className="mt-10 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={onStartDossier}
                className="inline-flex items-center gap-2.5 bg-[#111111] text-white px-6 py-3.5 text-sm font-semibold hover:bg-[#262626] transition-colors whitespace-nowrap shrink-0"
              >
                <span>Commencer mon dossier</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('outils')}
                className="inline-flex items-center gap-2 bg-white text-[#111111] border border-[#111111] px-5 py-3.5 text-sm font-semibold hover:bg-[#F3F2EE] transition-colors whitespace-nowrap shrink-0"
              >
                <span>10 micro-outils gratuits</span>
              </button>
              <button
                type="button"
                onClick={onOpenChat}
                className="inline-flex items-center gap-2 text-sm font-semibold text-[#111111] underline underline-offset-4 hover:opacity-80 whitespace-nowrap shrink-0"
              >
                <span>J&apos;ai une question</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 relative min-h-[340px] lg:min-h-[520px] bg-[#1E1E1E]">
            <img
              src="/src/assets/images/hero_patrimoine_caribbean_1795174468990.jpg"
              alt="Résidence patrimoniale en Guadeloupe au coucher du soleil"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover lg:absolute lg:inset-0"
            />
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-6 text-white">
              <p className="text-xs text-white/80">Infrastructure de facilitation patrimoniale</p>
              <p className="text-base font-display font-semibold mt-1">
                Rendre simple pour les familles ce qui est complexe pour les professionnels.
              </p>
            </div>
          </div>
        </div>

        {/* Clean 4-column summary strip below hero split */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border-x border-b border-[#111111] bg-white divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DC]">
          <div className="p-5">
            <p className="text-xs text-[#6B6A65]">Accès utilisateur</p>
            <p className="mt-1 text-xl font-display font-bold tabular-nums">100 % Gratuit</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#6B6A65]">Format prioritaire</p>
            <p className="mt-1 text-xl font-display font-bold">Dépôt PDF &amp; OCR</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#6B6A65]">Contrôle qualité</p>
            <p className="mt-1 text-xl font-display font-bold">IA + Validation humaine</p>
          </div>
          <div className="p-5">
            <p className="text-xs text-[#6B6A65]">Destinataire final</p>
            <p className="mt-1 text-xl font-display font-bold">Notaire compétent</p>
          </div>
        </div>
      </section>

      {/* 7-Step Parcours */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-14 border-t border-[#D8D5CD]">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
          <div>
            <p className="text-xs font-semibold text-[#FF5A44]">Parcours structuré</p>
            <h2 className="mt-2 text-3xl font-display font-bold tracking-tight text-[#111111]">
              Sept étapes pour passer d’une situation complexe à un dossier prêt
            </h2>
          </div>
          <button
            type="button"
            onClick={onStartDossier}
            className="text-sm font-semibold text-[#111111] underline underline-offset-4 hover:text-[#FF5A44] whitespace-nowrap shrink-0"
          >
            Lancer mon diagnostic maintenant
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 border border-[#D8D5CD] bg-white divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DC]">
          {PARCOURS_STEPS.map((step) => (
            <div key={step.num} className="p-5 flex flex-col justify-between">
              <div>
                <span className="font-mono text-xs font-semibold text-[#FF5A44] tabular-nums">
                  {step.num}
                </span>
                <h3 className="mt-2 text-base font-display font-bold text-[#111111]">
                  {step.title}
                </h3>
                <p className="mt-2 text-xs text-[#4A4945] leading-relaxed">{step.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Separation of Roles: Maître Jean-Marie vs M432Hz vs Notaire */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-14 border-t border-[#D8D5CD]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch bg-white border border-[#D8D5CD]">
          <div className="lg:col-span-4 relative min-h-[320px] bg-[#EAE8E1]">
            <img
              src="/src/assets/images/facilitator_portrait_1795174468624.jpg"
              alt="Portrait de Maître Jean-Marie, Facilitateur Patrimonial"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover lg:absolute lg:inset-0"
            />
          </div>
          <div className="lg:col-span-8 p-8 sm:p-12 flex flex-col justify-between">
            <div>
              <p className="text-xs font-semibold text-[#6B6A65]">
                Gouvernance et accompagnement
              </p>
              <h2 className="mt-2 text-3xl font-display font-bold tracking-tight text-[#111111]">
                Maître Jean-Marie, Facilitateur Patrimonial
              </h2>
              <p className="mt-4 text-base text-[#3A3935] leading-relaxed max-w-2xl">
                Maître Jean-Marie accompagne particuliers, familles, entrepreneurs et investisseurs dans leurs démarches administratives, patrimoniales et immobilières grâce à une approche innovante et numérique.
              </p>

              <div className="mt-8 grid grid-cols-1 sm:grid-cols-3 gap-6 pt-6 border-t border-[#E5E3DC]">
                <div>
                  <p className="text-xs font-semibold text-[#111111] flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-[#16A34A]" />
                    <span>Maître Jean-Marie</span>
                  </p>
                  <p className="mt-1.5 text-xs text-[#4A4945] leading-relaxed">
                    Interlocuteur utilisateur. Supervise, contrôle les exceptions IA, valide la complétude et facilite le lien humain.
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-[#111111] flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#1E8BFF]" />
                    <span>M432Hz</span>
                  </p>
                  <p className="mt-1.5 text-xs text-[#4A4945] leading-relaxed">
                    Opérateur technologique : infrastructure, OCR, IA documentaire, sécurité RGPD, plateforme média et analytics.
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-[#111111] flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-[#FF5A44]" />
                    <span>Professionnel destinataire</span>
                  </p>
                  <p className="mt-1.5 text-xs text-[#4A4945] leading-relaxed">
                    Notaire ou professionnel compétent recevant le dossier structuré. La préparation ne remplace pas l’acte authentique.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Media M432Hz Acquisition Bridge */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-14 border-t border-[#D8D5CD]">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs font-semibold text-[#6B6A65]">
              M432Hz — Média du patrimoine, de l’indivision et des enjeux immobiliers
            </p>
            <h2 className="mt-2 text-2xl sm:text-3xl font-display font-bold tracking-tight">
              Comprendre avant d’agir : guides, cas concrets et vidéos
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('media')}
            className="text-sm font-semibold text-[#111111] underline underline-offset-4 hover:text-[#FF5A44] whitespace-nowrap shrink-0"
          >
            Explorer le média M432Hz
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {featuredArticles.slice(0, 3).map((art) => (
            <article
              key={art.id}
              className="bg-white border border-[#D8D5CD] flex flex-col justify-between"
            >
              <div>
                <div className="aspect-[4/3] bg-[#EAE8E1] overflow-hidden">
                  <img
                    src={art.imageUrl}
                    alt={art.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-5">
                  <p className="text-xs text-[#6B6A65]">
                    {art.category} · {art.territoryFocus} · {art.readTimeMinutes} min
                  </p>
                  <h3 className="mt-2 text-lg font-display font-bold text-[#111111] leading-snug">
                    {art.title}
                  </h3>
                  <p className="mt-2 text-sm text-[#4A4945] line-clamp-3">{art.excerpt}</p>
                </div>
              </div>
              <div className="px-5 pb-5 pt-2 flex items-center justify-between border-t border-[#F3F2EE]">
                <button
                  type="button"
                  onClick={() => onNavigate('media')}
                  className="text-xs font-semibold text-[#111111] hover:text-[#FF5A44]"
                >
                  Lire le dossier
                </button>
                <button
                  type="button"
                  onClick={onStartDossier}
                  className="text-xs font-medium text-[#6B6A65] hover:text-[#111111] inline-flex items-center gap-1"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  <span>Diagnostiquer</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
