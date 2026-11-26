import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { searchHistoricalCadastre } from '../../shared/outilsLogic';

export function ConvertisseurCadastreTool() {
  const [query, setQuery] = useState('');
  const [territoryFilter, setTerritoryFilter] = useState('ALL');

  const rows = useMemo(
    () => searchHistoricalCadastre(query, territoryFilter),
    [query, territoryFilter]
  );

  return (
    <div className="bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="flex-1">
          <label htmlFor="cad-search" className="block text-sm font-semibold text-[#1B2A4A]">
            Rechercher une commune, un lieu-dit ou une ancienne section
          </label>
          <div className="mt-2 relative">
            <Search className="w-4 h-4 text-[#5A657C] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              id="cad-search"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ex. Pointe-à-Pitre, Boissard, Assainissement, AK..."
              className="w-full border border-[#D8D1C5] bg-[#FDFBF7] pl-9 pr-3 py-2.5 text-sm text-[#1B2A4A]"
            />
          </div>
        </div>

        <div className="w-full md:w-64">
          <label htmlFor="cad-ter" className="block text-sm font-semibold text-[#1B2A4A]">
            Territoire
          </label>
          <select
            id="cad-ter"
            value={territoryFilter}
            onChange={(e) => setTerritoryFilter(e.target.value)}
            className="mt-2 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2.5 text-sm text-[#1B2A4A]"
          >
            <option value="ALL">Tous les territoires (8 repères)</option>
            <option value="Guadeloupe">Guadeloupe</option>
            <option value="Martinique">Martinique</option>
          </select>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="p-8 border border-[#E3DDD1] bg-[#FDFBF7] text-center space-y-2">
          <p className="text-sm font-semibold text-[#1B2A4A]">
            Aucune correspondance exacte trouvée dans le référentiel public.
          </p>
          <p className="text-xs text-[#5A657C]">
            Essayez le nom de la commune (Pointe-à-Pitre, Les Abymes, Le Gosier, Sainte-Anne, Fort-de-France) ou réinitialisez le filtre.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto border border-[#E3DDD1]">
          <table className="w-full text-left text-xs sm:text-sm border-collapse">
            <thead>
              <tr className="bg-[#1B2A4A] text-white">
                <th className="py-3 px-4 font-semibold">Commune</th>
                <th className="py-3 px-4 font-semibold">Lieux-dits / Habitations historiques</th>
                <th className="py-3 px-4 font-semibold">Anciennes sections</th>
                <th className="py-3 px-4 font-semibold">Sections actuelles</th>
                <th className="py-3 px-4 font-semibold">Guichet &amp; Archives</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3DDD1]">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-[#FDFBF7]">
                  <td className="py-3.5 px-4 align-top font-semibold text-[#1B2A4A] whitespace-nowrap">
                    {r.commune}
                    <span className="block text-xs font-normal text-[#5A657C]">{r.territory}</span>
                  </td>
                  <td className="py-3.5 px-4 align-top text-[#2F3B52]">
                    <p className="font-medium">{r.lieuDitHistorique}</p>
                    <p className="text-xs text-[#5A657C] mt-1">{r.note}</p>
                  </td>
                  <td className="py-3.5 px-4 align-top font-mono text-xs text-[#D96B43]">
                    {r.ancienneSection}
                    <span className="block text-[#5A657C] mt-1 font-sans">{r.periodeRenovation}</span>
                  </td>
                  <td className="py-3.5 px-4 align-top font-mono font-semibold text-[#1B4D3E]">
                    {r.sectionActuelle}
                  </td>
                  <td className="py-3.5 px-4 align-top text-xs text-[#43506B]">
                    <p className="font-semibold text-[#1B2A4A]">{r.bureauSpf}</p>
                    <p className="mt-1">{r.archivesRef}</p>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
