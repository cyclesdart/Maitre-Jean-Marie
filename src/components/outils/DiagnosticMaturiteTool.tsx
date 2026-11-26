import { useMemo, useState } from 'react';
import { evaluatePatrimonialMaturity, type MaturityInput } from '../../shared/outilsLogic';

const CRITERIA_LABELS: { key: keyof MaturityInput; label: string; hint: string; weight: number }[] = [
  {
    key: 'hasPublishedTitle',
    label: 'Titre de propriété publié au Service de Publicité Foncière',
    hint: 'Acte de vente, partage ou attestation après décès enregistré aux hypothèques.',
    weight: 25,
  },
  {
    key: 'knowsAllHeirs',
    label: 'Identification complète des héritiers / souches vivantes',
    hint: 'Livrets de famille et actes d’état civil disponibles pour chaque branche.',
    weight: 20,
  },
  {
    key: 'heirsAgreeToAct',
    label: 'Accord de principe des co-indivisaires pour instruire le dossier',
    hint: 'Contacts établis et volonté partagée de régulariser ou de céder.',
    weight: 15,
  },
  {
    key: 'hasUpToDateCadastre',
    label: 'Correspondance cadastrale claire (section et numéro à jour)',
    hint: 'Parcelle identifiée sur cadastre.gouv.fr sans litige majeur de limite.',
    weight: 15,
  },
  {
    key: 'noUnsettledOldSuccession',
    label: 'Absence de succession intermédiaire non réglée',
    hint: 'Chaque décès antérieur a fait l’objet d’une attestation immobilière.',
    weight: 15,
  },
  {
    key: 'hasTaxHistory',
    label: 'Continuité fiscale (avis de taxe foncière conservés)',
    hint: 'Preuve de paiement régulier et d’occupation paisible du bien.',
    weight: 10,
  },
];

export function DiagnosticMaturiteTool() {
  const [state, setState] = useState<MaturityInput>({
    hasPublishedTitle: true,
    knowsAllHeirs: true,
    heirsAgreeToAct: false,
    hasUpToDateCadastre: true,
    noUnsettledOldSuccession: false,
    hasTaxHistory: true,
  });

  const result = useMemo(() => evaluatePatrimonialMaturity(state), [state]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-7 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-4">
        <div>
          <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
            Test des 6 piliers de preuve patrimoniale
          </h2>
          <p className="mt-1 text-xs text-[#5A657C]">
            Cochez les éléments déjà consolidés dans votre situation familiale.
          </p>
        </div>

        <div className="space-y-3">
          {CRITERIA_LABELS.map((item) => (
            <label
              key={item.key}
              className="flex items-start justify-between gap-4 p-4 border border-[#E3DDD1] bg-[#FDFBF7] cursor-pointer hover:border-[#1B2A4A] transition-colors"
            >
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={state[item.key]}
                  onChange={(e) => setState((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                  className="mt-1 w-4 h-4 accent-[#1B2A4A]"
                />
                <div>
                  <span className="text-sm font-semibold text-[#1B2A4A] block">{item.label}</span>
                  <span className="text-xs text-[#5A657C] block mt-0.5">{item.hint}</span>
                </div>
              </div>
              <span className="text-xs font-mono text-[#1B4D3E] tabular-nums whitespace-nowrap shrink-0">
                +{item.weight} pts
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="lg:col-span-5 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div>
          <p className="text-xs font-semibold text-[#D4AF37]">
            Indice indicatif de maturité documentaire
          </p>
          <div className="mt-3 flex items-baseline gap-3">
            <span className="text-4xl font-display font-bold tabular-nums text-white">
              {result.score} / 100
            </span>
            <span className="text-sm font-semibold text-[#D96B43]">
              Niveau : {result.level}
            </span>
          </div>

          <div className="mt-4 h-3 w-full bg-white/15 overflow-hidden">
            <div
              className="h-full bg-[#D4AF37] transition-all duration-200"
              style={{ width: `${result.score}%` }}
            />
          </div>

          <p className="mt-5 p-4 border border-white/15 bg-white/5 text-sm text-white leading-relaxed">
            {result.nextPriorityAction}
          </p>

          <ul className="mt-6 space-y-2.5 text-xs">
            {result.pillars.map((p) => (
              <li key={p.name} className="flex items-center justify-between gap-3 border-b border-white/10 pb-2">
                <span className="text-white/85">{p.name}</span>
                <span
                  className={`font-mono whitespace-nowrap ${
                    p.status === 'Acquis' ? 'text-[#6EE7B7]' : 'text-[#D96B43]'
                  }`}
                >
                  {p.status}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
