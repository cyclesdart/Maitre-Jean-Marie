import { useMemo, useState } from 'react';
import { Compass } from 'lucide-react';
import {
  resolveFoncierOrientation,
  type OrientationInput,
} from '../../shared/outilsLogic';

export function OrientationDemarchesTool() {
  const [input, setInput] = useState<OrientationInput>({
    knowsParcelRef: false,
    lastActPeriod: 'avant_1956',
    hasTaxNotice: true,
    occupationYears: 32,
    allHeirsLocated: false,
  });

  const rec = useMemo(() => resolveFoncierOrientation(input), [input]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-5">
        <div>
          <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
            Paramètres de recherche de titre
          </h2>
          <p className="mt-1 text-xs text-[#5A657C]">
            Répondez aux 5 questions pour obtenir le parcours d’orientation adapté.
          </p>
        </div>

        <div>
          <label htmlFor="ori-period" className="block text-sm font-medium text-[#1B2A4A]">
            Période estimée du dernier acte connu
          </label>
          <select
            id="ori-period"
            value={input.lastActPeriod}
            onChange={(e) =>
              setInput((prev) => ({
                ...prev,
                lastActPeriod: e.target.value as OrientationInput['lastActPeriod'],
              }))
            }
            className="mt-1.5 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm text-[#1B2A4A]"
          >
            <option value="apres_1956">Après 1956 (fichier immobilier informatisable)</option>
            <option value="avant_1956">Avant 1956 (registres anciens / archives)</option>
            <option value="inconnue">Période inconnue / aucun acte en main</option>
          </select>
        </div>

        <div>
          <label htmlFor="ori-years" className="block text-sm font-medium text-[#1B2A4A]">
            Durée d’occupation familiale continue estimée (années)
          </label>
          <div className="mt-2 flex items-center gap-3">
            <input
              id="ori-years"
              type="range"
              min={0}
              max={80}
              value={input.occupationYears}
              onChange={(e) =>
                setInput((prev) => ({ ...prev, occupationYears: Number(e.target.value) }))
              }
              className="flex-1 accent-[#D96B43]"
            />
            <span className="w-16 text-right font-mono text-sm font-semibold tabular-nums">
              {input.occupationYears} ans
            </span>
          </div>
        </div>

        <div className="space-y-2.5 pt-2 border-t border-[#ECE7DC]">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={input.knowsParcelRef}
              onChange={(e) => setInput((prev) => ({ ...prev, knowsParcelRef: e.target.checked }))}
              className="w-4 h-4 accent-[#1B2A4A]"
            />
            <span className="text-sm text-[#1B2A4A]">Je connais la section et le numéro de parcelle</span>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={input.hasTaxNotice}
              onChange={(e) => setInput((prev) => ({ ...prev, hasTaxNotice: e.target.checked }))}
              className="w-4 h-4 accent-[#1B2A4A]"
            />
            <span className="text-sm text-[#1B2A4A]">La famille dispose d’avis de taxe foncière</span>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={input.allHeirsLocated}
              onChange={(e) => setInput((prev) => ({ ...prev, allHeirsLocated: e.target.checked }))}
              className="w-4 h-4 accent-[#1B2A4A]"
            />
            <span className="text-sm text-[#1B2A4A]">Tous les héritiers potentiels sont localisés</span>
          </label>
        </div>
      </div>

      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-[#D4AF37]">
            <Compass className="w-4 h-4" aria-hidden="true" />
            <span>Guichet prioritaire recommandé : {rec.primaryActor}</span>
          </div>
          <h3 className="mt-2 text-xl sm:text-2xl font-display font-bold text-white">
            {rec.primaryTrack}
          </h3>

          <ol className="mt-6 space-y-4">
            {rec.steps.map((step) => (
              <li key={step.order} className="p-4 border border-white/15 bg-white/5">
                <p className="text-xs font-mono text-[#D4AF37] tabular-nums">
                  Étape 0{step.order}
                </p>
                <p className="mt-1 text-sm font-semibold text-white">{step.title}</p>
                <p className="mt-1 text-xs text-white/80 leading-relaxed">{step.detail}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
