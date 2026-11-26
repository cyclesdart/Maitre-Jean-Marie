import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Scale, ShieldCheck } from 'lucide-react';
import {
  MANDATORY_LEGAL_DISCLAIMER,
  OUTILS_CATALOG,
  type OutilMetadata,
} from '../../shared/outilsCatalog';
import { SeoHead } from './SeoHead';

interface OutilLayoutProps {
  outil: OutilMetadata;
  onNavigatePath: (path: string) => void;
  ctaHrefOverride?: string;
  children: ReactNode;
}

export function OutilLayout({
  outil,
  onNavigatePath,
  ctaHrefOverride,
  children,
}: OutilLayoutProps) {
  const effectiveCtaHref = ctaHrefOverride || outil.ctaHref;
  const relatedOutils = OUTILS_CATALOG.filter((item) => item.slug !== outil.slug).slice(0, 4);

  return (
    <div className="bg-[#FDFBF7] text-[#1B2A4A] min-h-screen">
      <SeoHead
        title={outil.seoTitle}
        description={outil.seoDescription}
        canonicalPath={outil.route}
        enableAdSense
        schemaName={outil.title}
      />

      {/* Breadcrumb & Institutional Context Bar */}
      <div className="border-b border-[#E3DDD1] bg-white">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-4">
          <nav aria-label="Fil d'Ariane" className="flex items-center gap-2 text-xs text-[#5A657C]">
            <a
              href="/outils"
              onClick={(e) => {
                e.preventDefault();
                onNavigatePath('/outils');
              }}
              className="inline-flex items-center gap-1.5 font-medium text-[#1B2A4A] hover:text-[#D96B43] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Catalogue des 10 micro-outils</span>
            </a>
            <span aria-hidden="true">/</span>
            <span className="truncate max-w-[240px] sm:max-w-none">{outil.shortTitle}</span>
          </nav>

          <p className="text-xs text-[#5A657C]">
            Espace Public pédagogique GTIPP <span aria-hidden="true">·</span> {outil.category}{' '}
            <span aria-hidden="true">·</span> Confidentialité privée par défaut
          </p>
        </div>
      </div>

      {/* Hero Header & 200-Word SEO Editorial Intro */}
      <article className="max-w-[1200px] mx-auto px-4 sm:px-8 pt-10 pb-14">
        <header className="max-w-4xl">
          <p className="text-xs font-medium text-[#1B4D3E]">
            Outil {outil.order} sur 10 <span aria-hidden="true">·</span> Plateforme La Route du Patrimoine
          </p>
          <h1
            className="mt-3 font-display font-bold tracking-tight text-[#1B2A4A] leading-[1.12]"
            style={{ fontSize: 'clamp(1.875rem, 3.2vw, 2.75rem)', textWrap: 'balance' }}
          >
            {outil.title}
          </h1>
          <p className="mt-3 text-base sm:text-lg text-[#43506B] leading-relaxed max-w-3xl">
            {outil.summaryLine}
          </p>
        </header>

        {/* Interactive Widget Workspace */}
        <section aria-label="Simulateur interactif" className="mt-8">
          {children}
        </section>

        {/* Mandatory Legal Disclaimer (CDC v1.0) */}
        <aside
          aria-label="Avertissement juridique obligatoire"
          className="mt-10 bg-[#F7F3EA] border border-[#D4AF37]/60 p-5 sm:p-6 flex items-start gap-4"
        >
          <Scale className="w-5 h-5 text-[#9A7B1C] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-xs sm:text-sm text-[#1B2A4A] leading-relaxed">
            <p className="font-semibold text-[#1B2A4A]">
              Portée juridique et mention obligatoire (Observatoire GTIPP)
            </p>
            <p className="mt-1 text-[#33415C]">{MANDATORY_LEGAL_DISCLAIMER}</p>
          </div>
        </aside>

        {/* 200-word SEO Educational Section */}
        <section
          aria-label="Guide explicatif patrimonial"
          className="mt-12 pt-10 border-t border-[#E3DDD1] grid grid-cols-1 lg:grid-cols-12 gap-8"
        >
          <div className="lg:col-span-8 space-y-4">
            <h2 className="text-xl sm:text-2xl font-display font-bold text-[#1B2A4A]">
              Comprendre le cadre patrimonial et documentaire
            </h2>
            {outil.seoIntroParagraphs.map((para, idx) => (
              <p key={idx} className="text-[15px] text-[#2F3B52] leading-[1.75] max-w-[70ch]">
                {para}
              </p>
            ))}
          </div>

          <div className="lg:col-span-4 bg-white border border-[#E3DDD1] p-6 self-start space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#1B4D3E]">
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              <span>Confidentialité privée par défaut</span>
            </div>
            <p className="text-xs text-[#43506B] leading-relaxed">
              Les simulations réalisées sur cette page fonctionnent sans création de compte et n’exposent aucune donnée nominative dans l’Espace Public. Seule l’ouverture volontaire d’un dossier crée un coffre-fort cloisonné.
            </p>
            <div className="pt-3 border-t border-[#ECE7DC] text-xs text-[#5A657C] space-y-1">
              <p>
                <span className="font-semibold text-[#1B2A4A]">Territoires :</span> Pointe-à-Pitre, Guadeloupe, Martinique, Hexagone
              </p>
              <p>
                <span className="font-semibold text-[#1B2A4A]">Destinataires :</span> Notaires, géomètres-experts, services d’archives
              </p>
            </div>
          </div>
        </section>

        {/* Final Conversion CTA Card */}
        <section
          aria-label="Passage vers la constitution du dossier"
          className="mt-12 bg-[#1B2A4A] text-white p-7 sm:p-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6"
        >
          <div className="max-w-2xl">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Espace Confidentiel du Dossier · Préparation gratuite pour l’usager
            </p>
            <h2 className="mt-2 text-xl sm:text-2xl font-display font-bold text-white leading-snug">
              {outil.ctaTitle}
            </h2>
            <p className="mt-2 text-sm text-white/80 leading-relaxed">
              Transférez les paramètres de cette simulation vers votre dossier structuré pour déposer vos justificatifs en sécurité et préparer l’intervention du notaire ou du professionnel compétent.
            </p>
          </div>
          <a
            href={effectiveCtaHref}
            onClick={(e) => {
              e.preventDefault();
              onNavigatePath(effectiveCtaHref);
            }}
            className="inline-flex items-center justify-center gap-2.5 bg-[#D96B43] text-white px-6 py-3.5 text-sm font-semibold hover:bg-[#C35832] transition-colors whitespace-nowrap shrink-0"
          >
            <span>{outil.ctaButtonLabel}</span>
            <ArrowRight className="w-4 h-4" />
          </a>
        </section>

        {/* Cross-linking to other micro-tools */}
        <section aria-label="Autres micro-outils gratuits" className="mt-14 pt-10 border-t border-[#E3DDD1]">
          <div className="flex items-center justify-between gap-4 mb-6">
            <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
              Autres micro-outils de l’Espace Public
            </h2>
            <a
              href="/outils"
              onClick={(e) => {
                e.preventDefault();
                onNavigatePath('/outils');
              }}
              className="text-xs font-semibold text-[#1B2A4A] underline underline-offset-4 hover:text-[#D96B43] whitespace-nowrap"
            >
              Voir les 10 outils
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {relatedOutils.map((item) => (
              <a
                key={item.slug}
                href={item.route}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigatePath(item.route);
                }}
                className="bg-white border border-[#E3DDD1] p-5 hover:border-[#1B2A4A] transition-colors flex flex-col justify-between gap-3"
              >
                <div>
                  <p className="text-xs font-mono text-[#D96B43] tabular-nums">{item.order}</p>
                  <h3 className="mt-1 text-sm font-display font-bold text-[#1B2A4A]">
                    {item.shortTitle}
                  </h3>
                  <p className="mt-1.5 text-xs text-[#43506B] line-clamp-2">{item.summaryLine}</p>
                </div>
                <span className="text-xs font-semibold text-[#1B4D3E]">Ouvrir l’outil</span>
              </a>
            ))}
          </div>
        </section>
      </article>
    </div>
  );
}
