import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  buildFamilyTransmissionTree,
  type FamilyBranchInput,
} from '../../shared/outilsLogic';

interface ArbreTransmissionToolProps {
  onPrefillHrefChange?: (href: string) => void;
}

export function ArbreTransmissionTool({ onPrefillHrefChange }: ArbreTransmissionToolProps) {
  const [founderLabel, setFounderLabel] = useState('Auteur originel de la parcelle (G0)');
  const [branches, setBranches] = useState<FamilyBranchInput[]>([
    { name: 'Souche A (Enfant aîné)', status: 'vivant', descendantsCount: 0 },
    { name: 'Souche B (Enfant prédécédé)', status: 'decede_avec_enfants', descendantsCount: 2 },
    { name: 'Souche C (Enfant cadet)', status: 'vivant', descendantsCount: 0 },
  ]);

  const tree = useMemo(() => buildFamilyTransmissionTree(branches), [branches]);

  useEffect(() => {
    const q = new URLSearchParams({
      caseType: 'indivision',
      heirCount: String(Math.max(1, tree.totalAyantsDroit)),
      summary: `Schéma des ayants droit (${tree.activeBranchesCount} souches actives, ${tree.totalAyantsDroit} ayants droit, complexité ${tree.complexityLevel}).`,
    }).toString();
    onPrefillHrefChange?.(`/dossier/creer?${q}`);
  }, [onPrefillHrefChange, tree.activeBranchesCount, tree.complexityLevel, tree.totalAyantsDroit]);

  function addBranch() {
    setBranches((prev) => [
      ...prev,
      { name: `Souche ${String.fromCharCode(65 + prev.length)}`, status: 'vivant', descendantsCount: 0 },
    ]);
  }

  function removeBranch(index: number) {
    setBranches((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-6 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
              Composition des souches familiales
            </h2>
            <p className="mt-1 text-xs text-[#5A657C]">
              Modélisez les branches vivantes ou représentées par petits-enfants (sans données nominatives).
            </p>
          </div>
          <button
            type="button"
            onClick={addBranch}
            className="inline-flex items-center gap-1.5 bg-[#1B2A4A] text-white px-3 py-2 text-xs font-semibold hover:bg-[#D96B43] transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Ajouter une souche</span>
          </button>
        </div>

        <div>
          <label htmlFor="tree-founder" className="block text-xs font-semibold text-[#1B2A4A]">
            Titulaire initial (Génération 0)
          </label>
          <input
            id="tree-founder"
            type="text"
            value={founderLabel}
            onChange={(e) => setFounderLabel(e.target.value)}
            className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm text-[#1B2A4A]"
          />
        </div>

        <div className="space-y-3">
          {branches.map((branch, idx) => (
            <div key={idx} className="p-4 border border-[#E3DDD1] bg-[#FDFBF7] space-y-3">
              <div className="flex items-center gap-2">
                <input
                  aria-label={`Nom de la souche ${idx + 1}`}
                  type="text"
                  value={branch.name}
                  onChange={(e) =>
                    setBranches((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                    )
                  }
                  className="flex-1 border border-[#D8D1C5] bg-white px-3 py-1.5 text-sm font-medium text-[#1B2A4A]"
                />
                {branches.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Supprimer ${branch.name}`}
                    onClick={() => removeBranch(idx)}
                    className="p-2 text-[#5A657C] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  aria-label={`Statut de ${branch.name}`}
                  value={branch.status}
                  onChange={(e) =>
                    setBranches((prev) =>
                      prev.map((item, i) =>
                        i === idx
                          ? {
                              ...item,
                              status: e.target.value as FamilyBranchInput['status'],
                              descendantsCount:
                                e.target.value === 'decede_avec_enfants'
                                  ? Math.max(1, item.descendantsCount || 2)
                                  : 0,
                            }
                          : item
                      )
                    )
                  }
                  className="border border-[#D8D1C5] bg-white px-2.5 py-1.5 text-xs text-[#1B2A4A]"
                >
                  <option value="vivant">Enfant vivant (1 ayant droit)</option>
                  <option value="decede_avec_enfants">Prédécédé représenté par enfants</option>
                  <option value="decede_sans_enfant">Prédécédé sans descendance</option>
                </select>

                {branch.status === 'decede_avec_enfants' && (
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-[#43506B] whitespace-nowrap">Représentants :</label>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={branch.descendantsCount}
                      onChange={(e) =>
                        setBranches((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, descendantsCount: Math.max(1, Number(e.target.value) || 1) }
                              : item
                          )
                        )
                      }
                      className="w-20 border border-[#D8D1C5] bg-white px-2.5 py-1.5 text-xs font-mono tabular-nums"
                    />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="lg:col-span-6 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Cartographie par générations · Complexité {tree.complexityLevel}
            </p>
            <p className="text-xs font-mono text-white/80 tabular-nums">
              {tree.activeBranchesCount} souche(s) · {tree.totalAyantsDroit} ayant(s) droit
            </p>
          </div>

          <div className="mt-5 p-4 border border-[#D4AF37]/60 bg-white/10 text-center">
            <p className="text-xs text-[#D4AF37]">Génération 0</p>
            <p className="text-sm font-display font-bold text-white mt-0.5">{founderLabel}</p>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3">
            {tree.branches.map((b, i) => (
              <div key={i} className="p-4 border border-white/15 bg-white/5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-white">{b.name}</p>
                  <span className="text-xs font-mono text-[#D4AF37] tabular-nums">
                    Souche : {b.branchFraction} ({b.branchPercent} %)
                  </span>
                </div>
                {b.descendants.length > 0 ? (
                  <div className="mt-3 pl-4 border-t border-white/10 pt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {b.descendants.map((d) => (
                      <div key={d} className="bg-white/10 px-3 py-2 text-xs flex items-center justify-between">
                        <span>{d}</span>
                        <span className="font-mono text-[#D4AF37] tabular-nums">
                          {b.perDescendantFraction}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-xs text-white/70">
                    {b.status === 'decede_sans_enfant'
                      ? 'Souche éteinte sans représentation.'
                      : `Part directe conservée en génération 1 (${b.branchFraction}).`}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
