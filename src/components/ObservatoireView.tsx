import { useEffect, useState } from 'react';
import { BarChart3, Lock } from 'lucide-react';
import { api } from '../api/client';

interface ObservatoireData {
  anonymizationNotice: string;
  confidentialityNotice?: string;
  methodologyVersion?: string;
  totalCases: number;
  averageCompletenessScore: number;
  totalDocumentsAnalyzed: number;
  averageDocsPerCase: number;
  byTerritory: { territory: string; count: number }[];
  byCaseType: { caseType: string; count: number }[];
  topMissingDocuments: { title: string; cnt: number }[];
}

export function ObservatoireView() {
  const [data, setData] = useState<ObservatoireData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getObservatoire()
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Erreur de chargement'));
  }, []);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 space-y-6">
      <div className="border-b border-[#D8D5CD] pb-6">
        <p className="text-xs font-semibold text-[#6B6A65]">
          Module d’intelligence territoriale · PRÉPARÉ POUR EXTENSION
        </p>
        <h1 className="mt-2 text-3xl font-display font-bold text-[#111111]">
          Observatoire de l’Indivision
        </h1>
        <p className="mt-2 text-sm text-[#4A4945] max-w-3xl">
          Indicateurs strictement agrégés et anonymisés issus des dossiers préparés sur l’infrastructure M432Hz. Ce module n’est plus le produit central mais valorise la donnée territoriale dans le respect strict du RGPD.
        </p>
      </div>

      <div className="bg-white border border-[#D8D5CD] px-4 py-3 flex items-start gap-2.5 text-xs text-[#262626]">
        <Lock className="w-4 h-4 text-[#16A34A] shrink-0 mt-0.5" />
        <span>{data?.anonymizationNotice || 'Agrégation anonymisée — aucune donnée personnelle brute.'}</span>
      </div>

      {/* Never let the dashboard read as exhaustive when groups were redacted for confidentiality. */}
      {data?.confidentialityNotice && (
        <div className="bg-[#FFFBEB] border border-[#FDE68A] px-4 py-3 text-xs text-[#92400E]">
          {data.confidentialityNotice}
        </div>
      )}

      {error && <p className="text-sm text-[#B91C1C]">{error}</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#D8D5CD] divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DC]">
            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Dossiers suivis (base active)</p>
              <p className="mt-1 text-3xl font-display font-bold tabular-nums">{data.totalCases}</p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Taux moyen de complétude</p>
              <p className="mt-1 text-3xl font-display font-bold tabular-nums text-[#1E8BFF]">
                {data.averageCompletenessScore} %
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Documents analysés</p>
              <p className="mt-1 text-3xl font-display font-bold tabular-nums">
                {data.totalDocumentsAnalyzed}
              </p>
            </div>
            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Moyenne pièces / dossier</p>
              <p className="mt-1 text-3xl font-display font-bold tabular-nums">
                {data.averageDocsPerCase}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <section className="bg-white border border-[#D8D5CD] p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#111111] flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[#1E8BFF]" />
                <span>Répartition géographique</span>
              </h2>
              <div className="space-y-3">
                {data.byTerritory.map((item) => (
                  <div key={item.territory} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-[#111111]">{item.territory}</span>
                      <span className="font-mono tabular-nums text-[#4A4945]">{item.count} dossier(s)</span>
                    </div>
                    <div className="h-2 bg-[#F3F2EE]">
                      <div
                        className="h-2 bg-[#111111]"
                        style={{ width: `${Math.round((item.count / Math.max(1, data.totalCases)) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white border border-[#D8D5CD] p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#111111]">
                Typologie des situations
              </h2>
              <div className="divide-y divide-[#E5E3DC]">
                {data.byCaseType.map((item) => (
                  <div key={item.caseType} className="py-2.5 flex justify-between text-xs">
                    <span className="capitalize font-medium text-[#111111]">{item.caseType}</span>
                    <span className="font-mono tabular-nums">{item.count}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white border border-[#D8D5CD] p-6 space-y-4">
              <h2 className="text-base font-display font-bold text-[#111111]">
                Documents fréquemment manquants
              </h2>
              <div className="divide-y divide-[#E5E3DC]">
                {data.topMissingDocuments.map((doc) => (
                  <div key={doc.title} className="py-2.5 flex justify-between gap-3 text-xs">
                    <span className="text-[#262626]">{doc.title}</span>
                    <span className="font-mono tabular-nums font-semibold text-[#D97706] shrink-0">
                      {doc.cnt} dossier(s)
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
