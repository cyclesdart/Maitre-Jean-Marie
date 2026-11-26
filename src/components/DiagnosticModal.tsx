import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { CaseTypeCode, DiagnosticInput, TerritoryCode } from '../shared/types';

interface DiagnosticModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (input: DiagnosticInput) => Promise<void>;
  isAuthenticated: boolean;
  onRequestAuthFirst: (pendingInput: DiagnosticInput) => void;
  initialValues?: Partial<DiagnosticInput> | null;
}

export function DiagnosticModal({
  isOpen,
  onClose,
  onSubmit,
  isAuthenticated,
  onRequestAuthFirst,
  initialValues,
}: DiagnosticModalProps) {
  const [title, setTitle] = useState('');
  const [caseType, setCaseType] = useState<CaseTypeCode>('indivision');
  const [territory, setTerritory] = useState<TerritoryCode>('Guadeloupe');
  const [commune, setCommune] = useState('');
  const [hasRealEstate, setHasRealEstate] = useState(true);
  const [hasDeceasedOwner, setHasDeceasedOwner] = useState(true);
  const [heirCount, setHeirCount] = useState(3);
  const [summary, setSummary] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen || !initialValues) return;
    if (initialValues.caseType) setCaseType(initialValues.caseType);
    if (initialValues.territory) setTerritory(initialValues.territory);
    if (initialValues.commune) setCommune(initialValues.commune);
    if (typeof initialValues.heirCount === 'number' && initialValues.heirCount >= 1) {
      setHeirCount(initialValues.heirCount);
    }
    if (initialValues.summary) setSummary(initialValues.summary);
    if (initialValues.title) setTitle(initialValues.title);
  }, [isOpen, initialValues]);

  if (!isOpen) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('Veuillez donner un intitulé clair à votre situation (ex. Maison familiale Les Abymes).');
      return;
    }
    const payload: DiagnosticInput = {
      title: title.trim(),
      caseType,
      territory,
      commune: commune.trim() || territory,
      hasRealEstate,
      hasDeceasedOwner,
      heirCount,
      summary: summary.trim(),
    };

    if (!isAuthenticated) {
      onRequestAuthFirst(payload);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de créer le dossier.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="diagnostic-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-2xl bg-white border border-[#D8D5CD] p-6 sm:p-8 my-8">
        <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#E5E3DC]">
          <div>
            <p className="text-xs font-medium text-[#FF5A44]">Parcours gratuit · Étape 1 à 4</p>
            <h2 id="diagnostic-title" className="text-2xl font-display font-bold text-[#111111] mt-1">
              Diagnostic initial &amp; création de dossier
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le diagnostic"
            className="p-2 text-[#4A4945] hover:text-[#111111] border border-transparent hover:border-[#D8D5CD]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          <div>
            <label htmlFor="diag-title" className="block text-sm font-medium text-[#111111]">
              Intitulé du dossier
            </label>
            <input
              id="diag-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex. Indivision familiale — Parcelle Sainte-Anne"
              className="mt-1.5 w-full border border-[#D8D5CD] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#111111]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="diag-type" className="block text-sm font-medium text-[#111111]">
                Nature du besoin
              </label>
              <select
                id="diag-type"
                value={caseType}
                onChange={(e) => setCaseType(e.target.value as CaseTypeCode)}
                className="mt-1.5 w-full border border-[#D8D5CD] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#111111]"
              >
                <option value="indivision">Indivision immobilière / familiale</option>
                <option value="succession">Succession ouverte</option>
                <option value="vente">Vente en indivision</option>
                <option value="transmission">Transmission patrimoniale</option>
                <option value="patrimoine">Régularisation de patrimoine</option>
              </select>
            </div>

            <div>
              <label htmlFor="diag-territory" className="block text-sm font-medium text-[#111111]">
                Territoire principal
              </label>
              <select
                id="diag-territory"
                value={territory}
                onChange={(e) => setTerritory(e.target.value as TerritoryCode)}
                className="mt-1.5 w-full border border-[#D8D5CD] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#111111]"
              >
                <option value="Guadeloupe">Guadeloupe</option>
                <option value="Martinique">Martinique</option>
                <option value="France métropolitaine">France métropolitaine</option>
                <option value="Autre">Autre territoire</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="diag-commune" className="block text-sm font-medium text-[#111111]">
                Commune du bien ou du dossier
              </label>
              <input
                id="diag-commune"
                type="text"
                value={commune}
                onChange={(e) => setCommune(e.target.value)}
                placeholder="Ex. Les Abymes, Fort-de-France, Lyon"
                className="mt-1.5 w-full border border-[#D8D5CD] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#111111]"
              />
            </div>

            <div>
              <label htmlFor="diag-heirs" className="block text-sm font-medium text-[#111111]">
                Nombre d’héritiers ou co-indivisaires
              </label>
              <input
                id="diag-heirs"
                type="number"
                min={1}
                max={40}
                value={heirCount}
                onChange={(e) => setHeirCount(Math.max(1, Number(e.target.value)))}
                className="mt-1.5 w-full border border-[#D8D5CD] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#111111] tabular-nums focus:outline-none focus:border-[#111111]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <label className="flex items-center gap-3 border border-[#E5E3DC] p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={hasRealEstate}
                onChange={(e) => setHasRealEstate(e.target.checked)}
                className="w-4 h-4 accent-[#111111]"
              />
              <span className="text-sm text-[#111111]">Bien immobilier ou terrain concerné</span>
            </label>

            <label className="flex items-center gap-3 border border-[#E5E3DC] p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={hasDeceasedOwner}
                onChange={(e) => setHasDeceasedOwner(e.target.checked)}
                className="w-4 h-4 accent-[#111111]"
              />
              <span className="text-sm text-[#111111]">Succession suite à un décès</span>
            </label>
          </div>

          <div>
            <label htmlFor="diag-summary" className="block text-sm font-medium text-[#111111]">
              Contexte bref (optionnel)
            </label>
            <textarea
              id="diag-summary"
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Précisez si un titre de propriété existe déjà ou si des documents sont manquants..."
              className="mt-1.5 w-full border border-[#D8D5CD] bg-[#FAF9F6] px-3.5 py-2 text-sm text-[#111111] focus:outline-none focus:border-[#111111]"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] px-3 py-2">
              {error}
            </p>
          )}

          <div className="pt-3 border-t border-[#E5E3DC] flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#6B6A65]">
              {isAuthenticated
                ? 'Votre liste documentaire personnalisée sera générée automatiquement.'
                : 'Étape suivante : création gratuite de votre espace personnel sécurisé.'}
            </p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-[#4A4945] hover:text-[#111111]"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 text-sm font-semibold bg-[#FF5A44] text-white hover:bg-[#E04832] disabled:opacity-50 transition-colors"
              >
                {submitting ? 'Création en cours...' : 'Générer ma liste documentaire'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
