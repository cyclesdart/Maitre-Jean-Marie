import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  buildPropertyTimeline,
  type PropertyTimelineEvent,
} from '../../shared/outilsLogic';

interface ChronologieTransmissionToolProps {
  onPrefillHrefChange?: (href: string) => void;
}

const EVENT_TYPE_LABELS: Record<PropertyTimelineEvent['eventType'], string> = {
  acquisition: 'Acquisition / Titre initial',
  donation: 'Donation familiale',
  deces_ouverture: 'Décès d’un titulaire (ouverture succession)',
  partage: 'Attestation immobilière / Partage publié',
  bornage: 'Bornage / Arpentage géomètre',
  hypotheque: 'Inscription / mainlevée hypothécaire',
};

export function ChronologieTransmissionTool({ onPrefillHrefChange }: ChronologieTransmissionToolProps) {
  const [events, setEvents] = useState<PropertyTimelineEvent[]>([
    {
      id: 'ev-1',
      year: 1964,
      eventType: 'acquisition',
      title: 'Acquisition initiale du terrain bâti (Pointe-à-Pitre)',
      parties: 'Auteurs fondateurs',
      hasProof: true,
    },
    {
      id: 'ev-2',
      year: 1996,
      eventType: 'deces_ouverture',
      title: 'Décès du premier titulaire (sans attestation immobilière retrouvée)',
      parties: 'Conjoint & 3 enfants',
      hasProof: false,
    },
    {
      id: 'ev-3',
      year: 2018,
      eventType: 'bornage',
      title: 'Relevé parcellaire géomètre réalisé par la famille',
      parties: 'Co-indivisaires',
      hasProof: true,
    },
  ]);

  const [newYear, setNewYear] = useState(2024);
  const [newType, setNewType] = useState<PropertyTimelineEvent['eventType']>('partage');
  const [newTitle, setNewTitle] = useState('');
  const [newParties, setNewParties] = useState('');
  const [newHasProof, setNewHasProof] = useState(false);

  const timeline = useMemo(() => buildPropertyTimeline(events), [events]);

  useEffect(() => {
    const q = new URLSearchParams({
      caseType: 'patrimoine',
      summary: `Chronologie sur ${timeline.spanYears} ans : ${timeline.sorted.length} événements, ${timeline.unprovenCount} justificatif(s) manquant(s), statut ${timeline.continuityStatus}.`,
    }).toString();
    onPrefillHrefChange?.(`/dossier/creer?${q}`);
  }, [onPrefillHrefChange, timeline.continuityStatus, timeline.sorted.length, timeline.spanYears, timeline.unprovenCount]);

  function addEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setEvents((prev) => [
      ...prev,
      {
        id: `ev-${Date.now()}`,
        year: Math.max(1850, Math.min(2030, Number(newYear) || 2024)),
        eventType: newType,
        title: newTitle.trim(),
        parties: newParties.trim() || 'Ayants droit',
        hasProof: newHasProof,
      },
    ]);
    setNewTitle('');
    setNewParties('');
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <form onSubmit={addEvent} className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-4">
        <div>
          <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
            Ajouter un jalon historique du bien
          </h2>
          <p className="mt-1 text-xs text-[#5A657C]">
            Reconstituez les mutations successives pour repérer les maillons manquants.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="tl-year" className="block text-xs font-semibold text-[#1B2A4A]">
              Année
            </label>
            <input
              id="tl-year"
              type="number"
              min={1850}
              max={2030}
              value={newYear}
              onChange={(e) => setNewYear(Number(e.target.value))}
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm font-mono tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="tl-type" className="block text-xs font-semibold text-[#1B2A4A]">
              Type d’événement
            </label>
            <select
              id="tl-type"
              value={newType}
              onChange={(e) => setNewType(e.target.value as PropertyTimelineEvent['eventType'])}
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-2.5 py-2 text-xs text-[#1B2A4A]"
            >
              {Object.entries(EVENT_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="tl-title" className="block text-xs font-semibold text-[#1B2A4A]">
            Libellé du jalon
          </label>
          <input
            id="tl-title"
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Ex. Attestation notariée publiée au SPF"
            className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label htmlFor="tl-parties" className="block text-xs font-semibold text-[#1B2A4A]">
            Parties ou branche concernée (anonyme)
          </label>
          <input
            id="tl-parties"
            type="text"
            value={newParties}
            onChange={(e) => setNewParties(e.target.value)}
            placeholder="Ex. Souche maternelle / Héritiers"
            className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-sm"
          />
        </div>

        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={newHasProof}
            onChange={(e) => setNewHasProof(e.target.checked)}
            className="w-4 h-4 accent-[#1B2A4A]"
          />
          <span className="text-xs sm:text-sm text-[#1B2A4A]">Acte ou justificatif déjà en notre possession</span>
        </label>

        <button
          type="submit"
          className="inline-flex items-center gap-2 bg-[#1B2A4A] text-white px-4 py-2.5 text-xs font-semibold hover:bg-[#D96B43] transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>Ajouter à la chronologie</span>
        </button>
      </form>

      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-[#D4AF37]">
              Analyse de continuité foncière · {timeline.spanYears} ans couverts
            </p>
            <h3 className="mt-1 text-xl font-display font-bold text-white">
              Statut : {timeline.continuityStatus}
            </h3>
          </div>
          <p className="text-xs font-mono text-white/80 tabular-nums">
            {timeline.unprovenCount} pièce(s) non prouvée(s) · {timeline.unsettledSuccessionGaps} succession(s) sans suite
          </p>
        </div>

        <ol className="space-y-3">
          {timeline.sorted.map((ev) => (
            <li
              key={ev.id}
              className={`p-4 border flex items-start justify-between gap-4 ${
                ev.hasProof ? 'border-[#1B4D3E] bg-[#1B4D3E]/25' : 'border-[#D96B43]/70 bg-white/5'
              }`}
            >
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono font-bold text-[#D4AF37] tabular-nums">{ev.year}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-white/80">{EVENT_TYPE_LABELS[ev.eventType]}</span>
                  <span aria-hidden="true">·</span>
                  <span className={ev.hasProof ? 'text-[#6EE7B7]' : 'text-[#D96B43]'}>
                    {ev.hasProof ? 'Pièce disponible' : 'Justificatif manquant'}
                  </span>
                </div>
                <p className="mt-1 text-sm font-semibold text-white">{ev.title}</p>
                <p className="mt-0.5 text-xs text-white/75">{ev.parties}</p>
              </div>
              {events.length > 1 && (
                <button
                  type="button"
                  aria-label={`Retirer ${ev.title}`}
                  onClick={() => setEvents((prev) => prev.filter((item) => item.id !== ev.id))}
                  className="text-white/60 hover:text-white p-1"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
