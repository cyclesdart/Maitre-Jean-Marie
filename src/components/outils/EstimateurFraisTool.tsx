import { useMemo, useState } from 'react';
import { estimateRegularisationCosts } from '../../shared/outilsLogic';

export function EstimateurFraisTool() {
  const [estimatedValueEur, setEstimatedValueEur] = useState(140000);
  const [heirCount, setHeirCount] = useState(4);
  const [generationsCount, setGenerationsCount] = useState(2);
  const [missingTitle, setMissingTitle] = useState(false);
  const [needsSurveyor, setNeedsSurveyor] = useState(true);
  const [needsGenealogist, setNeedsGenealogist] = useState(false);

  const estimate = useMemo(
    () =>
      estimateRegularisationCosts({
        estimatedValueEur,
        heirCount,
        generationsCount,
        missingTitle,
        needsSurveyor,
        needsGenealogist,
      }),
    [estimatedValueEur, heirCount, generationsCount, missingTitle, needsSurveyor, needsGenealogist]
  );

  const fmt = (n: number) => `${n.toLocaleString('fr-FR')} €`;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-5">
        <div>
          <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
            Hypothèses d’estimation indicative
          </h2>
          <p className="mt-1 text-xs text-[#5A657C]">
            Renseignez la valeur approximative du bien et les prestations professionnelles pressenties.
          </p>
        </div>

        <div>
          <label htmlFor="cost-value" className="block text-sm font-medium text-[#1B2A4A]">
            Valeur vénale estimée du bien (€)
          </label>
          <input
            id="cost-value"
            type="number"
            min={10000}
            max={5000000}
            step={5000}
            value={estimatedValueEur}
            onChange={(e) => setEstimatedValueEur(Math.max(10000, Number(e.target.value) || 10000))}
            className="mt-1.5 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm font-mono tabular-nums text-[#1B2A4A]"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="cost-heirs" className="block text-xs font-semibold text-[#1B2A4A]">
              Co-indivisaires
            </label>
            <input
              id="cost-heirs"
              type="number"
              min={1}
              max={40}
              value={heirCount}
              onChange={(e) => setHeirCount(Math.max(1, Number(e.target.value) || 1))}
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="cost-gens" className="block text-xs font-semibold text-[#1B2A4A]">
              Successions à régulariser
            </label>
            <input
              id="cost-gens"
              type="number"
              min={1}
              max={5}
              value={generationsCount}
              onChange={(e) => setGenerationsCount(Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-2.5 pt-2 border-t border-[#ECE7DC]">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={missingTitle}
              onChange={(e) => setMissingTitle(e.target.checked)}
              className="w-4 h-4 accent-[#1B2A4A]"
            />
            <span className="text-sm text-[#1B2A4A]">Titre introuvable / prescription à instruire</span>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={needsSurveyor}
              onChange={(e) => setNeedsSurveyor(e.target.checked)}
              className="w-4 h-4 accent-[#1B2A4A]"
            />
            <span className="text-sm text-[#1B2A4A]">Bornage ou division par géomètre-expert</span>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={needsGenealogist}
              onChange={(e) => setNeedsGenealogist(e.target.checked)}
              className="w-4 h-4 accent-[#1B2A4A]"
            />
            <span className="text-sm text-[#1B2A4A]">Recherche généalogique de souche</span>
          </label>
        </div>
      </div>

      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div>
          <p className="text-xs font-semibold text-[#D4AF37]">
            Fourchette indicative globale (hors droits de succession fiscaux)
          </p>
          <p className="mt-2 text-3xl sm:text-4xl font-display font-bold tabular-nums text-white">
            {fmt(estimate.totalMinEur)} — {fmt(estimate.totalMaxEur)}
          </p>
          <p className="mt-2 text-xs text-white/75">
            La structuration préalable sur La Route du Patrimoine reste gratuite (0 €) pour le particulier.
          </p>

          <div className="mt-6 space-y-3">
            {estimate.lines.map((line) => (
              <div key={line.label} className="p-4 border border-white/15 bg-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-white">{line.label}</p>
                  <p className="text-xs text-white/70 mt-0.5">{line.note}</p>
                </div>
                <p className="font-mono text-sm font-semibold text-[#D4AF37] tabular-nums whitespace-nowrap">
                  {line.minEur === 0 && line.maxEur === 0
                    ? '0 € (Gratuit)'
                    : `${fmt(line.minEur)} – ${fmt(line.maxEur)}`}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
