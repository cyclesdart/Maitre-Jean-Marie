import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import {
  generateFoncierAuditChecklist,
  type AuditFoncierInput,
} from '../../shared/outilsLogic';
import type { TerritoryCode } from '../../shared/types';

interface ChecklistAuditFoncierToolProps {
  onPrefillHrefChange?: (href: string) => void;
}

export function ChecklistAuditFoncierTool({ onPrefillHrefChange }: ChecklistAuditFoncierToolProps) {
  const [situation, setSituation] = useState<AuditFoncierInput['situation']>('indivision_ancienne');
  const [territory, setTerritory] = useState<TerritoryCode>('Guadeloupe');
  const [hasTitleDeed, setHasTitleDeed] = useState(false);
  const [hasNotorietyAct, setHasNotorietyAct] = useState(false);
  const [hasCadastralExtract, setHasCadastralExtract] = useState(true);
  const [hasDeathCertificates, setHasDeathCertificates] = useState(true);
  const [hasHeirIds, setHasHeirIds] = useState(false);
  const [multipleGenerations, setMultipleGenerations] = useState(true);

  const audit = useMemo(
    () =>
      generateFoncierAuditChecklist({
        situation,
        territory,
        hasTitleDeed,
        hasNotorietyAct,
        hasCadastralExtract,
        hasDeathCertificates,
        hasHeirIds,
        multipleGenerations,
      }),
    [
      situation,
      territory,
      hasTitleDeed,
      hasNotorietyAct,
      hasCadastralExtract,
      hasDeathCertificates,
      hasHeirIds,
      multipleGenerations,
    ]
  );

  useEffect(() => {
    onPrefillHrefChange?.(`/dossier/creer?${audit.dossierPrefillQuery}`);
  }, [onPrefillHrefChange, audit.dossierPrefillQuery]);

  function handleExportChecklist() {
    const lines = [
      'LA ROUTE DU PATRIMOINE — CHECK-LIST AUDIT FONCIER',
      `Territoire : ${territory} | Situation : ${situation}`,
      `Complétude estimée : ${audit.readinessPercent} % (${audit.missingCount} pièce(s) manquante(s))`,
      '',
      ...audit.items.map(
        (item) =>
          `[${item.status}] (${item.priority}) ${item.title}\n   Où l'obtenir : ${item.whereToObtain}`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `checklist-audit-foncier-${territory.toLowerCase().replace(/\s+/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-5">
        <div>
          <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
            Déclarez les pièces déjà en votre possession
          </h2>
          <p className="mt-1 text-xs text-[#5A657C]">
            L’outil génère immédiatement la liste des actes manquants et le guichet compétent.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="audit-sit" className="block text-xs font-semibold text-[#1B2A4A]">
              Situation du bien
            </label>
            <select
              id="audit-sit"
              value={situation}
              onChange={(e) => setSituation(e.target.value as AuditFoncierInput['situation'])}
              className="mt-1.5 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm text-[#1B2A4A]"
            >
              <option value="indivision_ancienne">Indivision ancienne</option>
              <option value="succession_ouverte">Succession ouverte</option>
              <option value="vente_bien">Projet de vente</option>
              <option value="absence_titre">Absence de titre connu</option>
            </select>
          </div>
          <div>
            <label htmlFor="audit-ter" className="block text-xs font-semibold text-[#1B2A4A]">
              Territoire
            </label>
            <select
              id="audit-ter"
              value={territory}
              onChange={(e) => setTerritory(e.target.value as TerritoryCode)}
              className="mt-1.5 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm text-[#1B2A4A]"
            >
              <option value="Guadeloupe">Guadeloupe</option>
              <option value="Martinique">Martinique</option>
              <option value="France métropolitaine">France métropolitaine</option>
            </select>
          </div>
        </div>

        <div className="space-y-2.5 pt-2 border-t border-[#ECE7DC]">
          {[
            { label: 'Titre de propriété ou copie d’acte publié', checked: hasTitleDeed, set: setHasTitleDeed },
            { label: 'Acte de notoriété successorale établi', checked: hasNotorietyAct, set: setHasNotorietyAct },
            { label: 'Extrait cadastral / avis de taxe foncière', checked: hasCadastralExtract, set: setHasCadastralExtract },
            { label: 'Actes de décès & livrets de famille', checked: hasDeathCertificates, set: setHasDeathCertificates },
            { label: 'Pièces d’identité de tous les co-indivisaires', checked: hasHeirIds, set: setHasHeirIds },
            { label: 'Succession étendue sur plusieurs générations', checked: multipleGenerations, set: setMultipleGenerations },
          ].map((ctrl) => (
            <label key={ctrl.label} className="flex items-center gap-3 p-2.5 border border-[#ECE7DC] bg-[#FDFBF7] cursor-pointer">
              <input
                type="checkbox"
                checked={ctrl.checked}
                onChange={(e) => ctrl.set(e.target.checked)}
                className="w-4 h-4 accent-[#1B2A4A]"
              />
              <span className="text-xs sm:text-sm text-[#1B2A4A]">{ctrl.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Bilan d’audit documentaire · {territory}
            </p>
            <button
              type="button"
              onClick={handleExportChecklist}
              className="text-xs font-semibold border border-white/30 px-3 py-1.5 hover:bg-white/10 transition-colors whitespace-nowrap"
            >
              Télécharger la check-list (.txt)
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-baseline gap-6">
            <p className="text-3xl font-display font-bold tabular-nums text-white">
              {audit.readinessPercent} % <span className="text-sm font-normal text-white/75">de pièces réunies</span>
            </p>
            <p className="text-sm font-mono text-[#D96B43] tabular-nums">
              {audit.missingCount} pièce(s) manquante(s)
            </p>
          </div>

          <div className="mt-6 space-y-3">
            {audit.items.map((item) => {
              const isMissing = item.status === 'MANQUANT';
              return (
                <div
                  key={item.code}
                  className={`p-4 border ${
                    isMissing
                      ? 'border-[#D96B43]/60 bg-white/5'
                      : 'border-[#1B4D3E] bg-[#1B4D3E]/30'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isMissing ? (
                        <AlertCircle className="w-4 h-4 text-[#D96B43] shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-[#6EE7B7] shrink-0" />
                      )}
                      <span className="text-sm font-semibold text-white">{item.title}</span>
                    </div>
                    <span className="text-xs font-mono text-[#D4AF37] whitespace-nowrap">
                      {item.status} · {item.priority}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-white/80 pl-6 leading-relaxed">
                    Guichet : {item.whereToObtain}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
