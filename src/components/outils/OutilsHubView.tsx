import { ArrowRight, ShieldCheck } from 'lucide-react';
import { CERTIFICATE_VERIFIER_ENABLED, OUTILS_CATALOG } from '../../shared/outilsCatalog';
import { SeoHead } from './SeoHead';

interface OutilsHubViewProps {
  onNavigatePath: (path: string) => void;
}

export function OutilsHubView({ onNavigatePath }: OutilsHubViewProps) {
  return (
    <div className="bg-[#FDFBF7] text-[#1B2A4A] min-h-screen">
      <SeoHead
        title={`${OUTILS_CATALOG.length} Micro-Outils Fonciers Gratuits — La Route du Patrimoine & GTIPP`}
        description={`Espace Public pédagogique GTIPP : simulateur d’indivision, check-list audit foncier, diagnostic de titrement, cadastre historique${CERTIFICATE_VERIFIER_ENABLED ? ' et vérification de certificat' : ''}.`}
        canonicalPath="/outils"
        enableAdSense
        schemaName={`Portail pédagogique des ${OUTILS_CATALOG.length} micro-outils La Route du Patrimoine`}
      />

      <section className="max-w-[1200px] mx-auto px-4 sm:px-8 pt-10 pb-14">
        <div className="bg-[#1B2A4A] text-white p-8 sm:p-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-8">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Espace Public pédagogique GTIPP · Accès libre et sans inscription
            </p>
            <h1
              className="mt-3 font-display font-bold tracking-tight text-white leading-[1.1]"
              style={{ fontSize: 'clamp(2rem, 3.5vw, 3rem)', textWrap: 'balance' }}
            >
              {OUTILS_CATALOG.length} micro-outils gratuits pour éclairer votre patrimoine foncier
            </h1>
            <p className="mt-4 text-sm sm:text-base text-white/85 leading-relaxed max-w-2xl">
              Conçus pour les familles de Pointe-à-Pitre, de Guadeloupe, de Martinique et de France métropolitaine, ces simulateurs et générateurs documentaires préparent le dialogue avec les notaires, géomètres-experts et services d’archives sans exposer aucune donnée personnelle.
            </p>
          </div>
          <div className="lg:col-span-4 border border-white/20 bg-white/5 p-6 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#D4AF37]">
              <ShieldCheck className="w-4 h-4" />
              <span>Confidentialité privée par défaut</span>
            </div>
            <p className="text-xs text-white/80 leading-relaxed">
              Vos calculs et courriers restent exclusivement sur votre appareil. Lorsque vous êtes prêt, transférez vos paramètres vers votre coffre-fort confidentiel.
            </p>
            <a
              href="/dossier/creer"
              onClick={(e) => {
                e.preventDefault();
                onNavigatePath('/dossier/creer');
              }}
              className="inline-flex items-center gap-2 bg-[#D96B43] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#C35832] transition-colors whitespace-nowrap"
            >
              <span>Ouvrir un dossier préparatoire</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-5">
          {OUTILS_CATALOG.map((outil) => (
            <article
              key={outil.slug}
              className="bg-white border border-[#E3DDD1] p-6 sm:p-7 flex flex-col justify-between gap-5 hover:border-[#1B2A4A] transition-colors"
            >
              <div>
                <p className="text-xs text-[#5A657C]">
                  <span className="font-mono font-semibold text-[#D96B43] tabular-nums">{outil.order}</span>{' '}
                  <span aria-hidden="true">·</span> {outil.category}
                </p>
                <h2 className="mt-2 text-lg sm:text-xl font-display font-bold text-[#1B2A4A]">
                  {outil.title}
                </h2>
                <p className="mt-2 text-sm text-[#43506B] leading-relaxed">{outil.summaryLine}</p>
              </div>

              <div className="pt-4 border-t border-[#ECE7DC] flex items-center justify-between gap-4">
                <a
                  href={outil.route}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigatePath(outil.route);
                  }}
                  className="inline-flex items-center gap-2 text-sm font-semibold text-[#1B4D3E] hover:text-[#D96B43] transition-colors"
                >
                  <span>Accéder à l’outil</span>
                  <ArrowRight className="w-4 h-4" />
                </a>
                <span className="text-xs font-mono text-[#7C869B] truncate max-w-[200px]">
                  {outil.route}
                </span>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
