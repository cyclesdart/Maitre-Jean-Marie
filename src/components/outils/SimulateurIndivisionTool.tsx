import { useEffect, useMemo, useState } from 'react';
import {
  calculateIndivisionShares,
  type SpouseOption,
} from '../../shared/outilsLogic';

interface SimulateurIndivisionToolProps {
  onPrefillHrefChange?: (href: string) => void;
}

export function SimulateurIndivisionTool({ onPrefillHrefChange }: SimulateurIndivisionToolProps) {
  const [childrenCount, setChildrenCount] = useState<number>(3);
  const [hasSpouse, setHasSpouse] = useState<boolean>(true);
  const [hasDonationEntreEpoux, setHasDonationEntreEpoux] = useState<boolean>(false);
  const [spouseOption, setSpouseOption] = useState<SpouseOption>('quart_pp');
  const [multipleBranches, setMultipleBranches] = useState<boolean>(false);
  const [deceasedChildrenBranches, setDeceasedChildrenBranches] = useState<number>(1);
  const [grandchildrenPerBranch, setGrandchildrenPerBranch] = useState<number>(2);

  const result = useMemo(
    () =>
      calculateIndivisionShares({
        childrenCount,
        hasSpouse,
        hasDonationEntreEpoux,
        spouseOption,
        multipleBranches,
        deceasedChildrenBranches,
        grandchildrenPerBranch,
      }),
    [
      childrenCount,
      hasSpouse,
      hasDonationEntreEpoux,
      spouseOption,
      multipleBranches,
      deceasedChildrenBranches,
      grandchildrenPerBranch,
    ]
  );

  useEffect(() => {
    onPrefillHrefChange?.(`/dossier/creer?${result.dossierPrefillQuery}`);
  }, [onPrefillHrefChange, result.dossierPrefillQuery]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      {/* Left: Inputs Panel */}
      <div className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div className="space-y-5">
          <div>
            <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
              Paramètres de la situation familiale
            </h2>
            <p className="mt-1 text-xs text-[#5A657C]">
              Ajustez le nombre d’enfants, la présence du conjoint survivant et d’éventuelles souches représentées.
            </p>
          </div>

          <div>
            <label htmlFor="sim-children" className="block text-sm font-medium text-[#1B2A4A]">
              Nombre d’enfants du défunt (souches directes)
            </label>
            <div className="mt-2 flex items-center gap-3">
              <input
                id="sim-children"
                type="range"
                min={0}
                max={12}
                value={childrenCount}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setChildrenCount(next);
                  if (deceasedChildrenBranches > next) {
                    setDeceasedChildrenBranches(next);
                  }
                }}
                className="flex-1 accent-[#D96B43]"
              />
              <input
                aria-label="Nombre exact d'enfants"
                type="number"
                min={0}
                max={20}
                value={childrenCount}
                onChange={(e) => setChildrenCount(Math.max(0, Math.min(20, Number(e.target.value) || 0)))}
                className="w-16 border border-[#D8D1C5] bg-[#FDFBF7] px-2.5 py-1.5 text-sm font-mono text-center tabular-nums text-[#1B2A4A]"
              />
            </div>
          </div>

          <div className="pt-4 border-t border-[#ECE7DC] space-y-3">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={hasSpouse}
                onChange={(e) => setHasSpouse(e.target.checked)}
                className="w-4 h-4 accent-[#1B2A4A]"
              />
              <span className="text-sm font-medium text-[#1B2A4A]">
                Présence d’un conjoint survivant (marié)
              </span>
            </label>

            {hasSpouse && childrenCount > 0 && (
              <div className="pl-7 space-y-3">
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasDonationEntreEpoux}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setHasDonationEntreEpoux(checked);
                      if (checked) {
                        setSpouseOption('donation_quart_pp_trois_quarts_usufruit');
                      } else if (spouseOption === 'donation_quart_pp_trois_quarts_usufruit') {
                        setSpouseOption('quart_pp');
                      }
                    }}
                    className="w-4 h-4 accent-[#D96B43]"
                  />
                  <span className="text-xs font-medium text-[#33415C]">
                    Donation entre époux (quotité disponible spéciale)
                  </span>
                </label>

                <div>
                  <label htmlFor="sim-spouse-opt" className="block text-xs font-medium text-[#43506B]">
                    Option successorale simulée du conjoint
                  </label>
                  <select
                    id="sim-spouse-opt"
                    value={spouseOption}
                    onChange={(e) => setSpouseOption(e.target.value as SpouseOption)}
                    className="mt-1.5 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm text-[#1B2A4A]"
                  >
                    <option value="quart_pp">1/4 en pleine propriété + 3/4 aux enfants</option>
                    <option value="usufruit_total">100 % en usufruit + 100 % nue-propriété aux enfants</option>
                    {hasDonationEntreEpoux && (
                      <option value="donation_quart_pp_trois_quarts_usufruit">
                        Donation entre époux : 1/4 pleine propriété + 3/4 usufruit
                      </option>
                    )}
                  </select>
                </div>
              </div>
            )}
          </div>

          {childrenCount > 0 && (
            <div className="pt-4 border-t border-[#ECE7DC] space-y-3">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={multipleBranches}
                  onChange={(e) => setMultipleBranches(e.target.checked)}
                  className="w-4 h-4 accent-[#1B2A4A]"
                />
                <span className="text-sm font-medium text-[#1B2A4A]">
                  Présence de plusieurs souches (enfant(s) prédécédé(s) représenté(s))
                </span>
              </label>

              {multipleBranches && (
                <div className="pl-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="sim-dec-branches" className="block text-xs text-[#43506B]">
                      Souches représentées
                    </label>
                    <input
                      id="sim-dec-branches"
                      type="number"
                      min={1}
                      max={childrenCount}
                      value={deceasedChildrenBranches}
                      onChange={(e) =>
                        setDeceasedChildrenBranches(
                          Math.max(1, Math.min(childrenCount, Number(e.target.value) || 1))
                        )
                      }
                      className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-1.5 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="sim-grandchildren" className="block text-xs text-[#43506B]">
                      Petits-enfants / souche
                    </label>
                    <input
                      id="sim-grandchildren"
                      type="number"
                      min={1}
                      max={10}
                      value={grandchildrenPerBranch}
                      onChange={(e) =>
                        setGrandchildrenPerBranch(Math.max(1, Math.min(10, Number(e.target.value) || 1)))
                      }
                      className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-1.5 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setChildrenCount(3);
            setHasSpouse(true);
            setHasDonationEntreEpoux(false);
            setSpouseOption('quart_pp');
            setMultipleBranches(false);
            setDeceasedChildrenBranches(1);
            setGrandchildrenPerBranch(2);
          }}
          className="self-start text-xs font-semibold text-[#43506B] underline underline-offset-4 hover:text-[#1B2A4A]"
        >
          Réinitialiser l’exemple standard
        </button>
      </div>

      {/* Right: Deep Navy Results Card (#1B2A4A) */}
      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Répartition théorique estimée
            </p>
            <p className="text-xs font-mono text-white/80 tabular-nums">
              {result.totalCoIndivisaires} ayant(s) droit estimé(s)
            </p>
          </div>
          <h3 className="mt-2 text-xl sm:text-2xl font-display font-bold text-white">
            {result.regimeLabel}
          </h3>
          <p className="mt-2 text-sm text-white/85 leading-relaxed">
            {result.summaryText}
          </p>

          {/* Visual Proportional Bar Chart */}
          <div className="mt-6" aria-label="Graphique de répartition des droits en propriété">
            <div className="flex items-center justify-between text-xs text-white/75 mb-2">
              <span>Répartition visuelle du capital (Pleine ou Nue-propriété)</span>
              <span className="font-mono tabular-nums">Base 100 %</span>
            </div>
            <div className="h-7 w-full flex overflow-hidden border border-white/20 bg-white/10">
              {result.barSegments.map((seg, i) => (
                <div
                  key={`${seg.label}-${i}`}
                  style={{
                    width: `${Math.max(4, seg.percent)}%`,
                    backgroundColor: seg.color === '#1B2A4A' ? '#1B4D3E' : seg.color,
                  }}
                  title={`${seg.label} : ${seg.percent} % (${seg.nature})`}
                  className="h-full flex items-center justify-center text-[11px] font-mono font-semibold text-white px-1 truncate border-r border-white/20 last:border-r-0"
                >
                  {seg.percent >= 12 ? `${seg.percent}%` : ''}
                </div>
              ))}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-white/85">
              {result.barSegments.map((seg, i) => (
                <span key={`${seg.label}-leg-${i}`} className="inline-flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 inline-block shrink-0"
                    style={{ backgroundColor: seg.color === '#1B2A4A' ? '#1B4D3E' : seg.color }}
                    aria-hidden="true"
                  />
                  <span>
                    {seg.label} ({seg.percent} %)
                  </span>
                </span>
              ))}
            </div>
          </div>

          {/* Summary Table */}
          <div className="mt-6 overflow-x-auto border border-white/15">
            <table className="w-full text-left text-xs sm:text-sm border-collapse">
              <thead>
                <tr className="border-b border-white/15 bg-white/5 text-[#D4AF37]">
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Ayant droit / Souche</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Nature du droit</th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">Fraction</th>
                  <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">Part %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {result.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="py-3 px-3 align-top">
                      <p className="font-medium text-white">{row.label}</p>
                      <p className="mt-0.5 text-xs text-white/70">{row.note}</p>
                    </td>
                    <td className="py-3 px-3 align-top text-white/90 whitespace-nowrap">
                      {row.natureDroit}
                    </td>
                    <td className="py-3 px-3 align-top text-right font-mono font-semibold text-[#D4AF37] tabular-nums whitespace-nowrap">
                      {row.fractionLabel}
                    </td>
                    <td className="py-3 px-3 align-top text-right font-mono text-white/90 tabular-nums whitespace-nowrap">
                      {row.ownershipPercent > 0 ? `${row.ownershipPercent} %` : 'Usufruit'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
