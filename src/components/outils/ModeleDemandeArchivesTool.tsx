import { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import {
  generateArchiveRequestLetter,
  type ArchiveLetterInput,
} from '../../shared/outilsLogic';
import type { TerritoryCode } from '../../shared/types';

export function ModeleDemandeArchivesTool() {
  const [input, setInput] = useState<ArchiveLetterInput>({
    recipientType: 'archives_departementales',
    territory: 'Guadeloupe',
    applicantName: '',
    applicantAddress: '',
    applicantEmail: '',
    ownerName: '',
    commune: 'Pointe-à-Pitre',
    cadastralRef: '',
    approxYear: '1954',
    actType: 'acte_vente',
  });
  const [copied, setCopied] = useState(false);

  const letter = useMemo(() => generateArchiveRequestLetter(input), [input]);

  async function handleCopy() {
    await navigator.clipboard.writeText(letter.body).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleDownload() {
    const blob = new Blob([letter.body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `demande-archives-${(input.commune || 'patrimoine').toLowerCase().replace(/\s+/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-4">
        <div>
          <h2 className="text-lg font-display font-bold text-[#1B2A4A]">
            Paramètres du courrier administratif
          </h2>
          <p className="mt-1 text-xs text-[#5A657C]">
            Généré localement dans votre navigateur — aucune donnée n’est envoyée ou conservée.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="let-dest" className="block text-xs font-semibold text-[#1B2A4A]">
              Organisme destinataire
            </label>
            <select
              id="let-dest"
              value={input.recipientType}
              onChange={(e) =>
                setInput((p) => ({ ...p, recipientType: e.target.value as ArchiveLetterInput['recipientType'] }))
              }
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-2.5 py-2 text-xs text-[#1B2A4A]"
            >
              <option value="archives_departementales">Archives Départementales</option>
              <option value="spf_hypotheques">Service de Publicité Foncière (SPF)</option>
              <option value="mairie_etat_civil">Mairie (État civil / Cadastre)</option>
              <option value="etude_notariale">Étude notariale</option>
            </select>
          </div>
          <div>
            <label htmlFor="let-ter" className="block text-xs font-semibold text-[#1B2A4A]">
              Territoire
            </label>
            <select
              id="let-ter"
              value={input.territory}
              onChange={(e) => setInput((p) => ({ ...p, territory: e.target.value as TerritoryCode }))}
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-2.5 py-2 text-xs text-[#1B2A4A]"
            >
              <option value="Guadeloupe">Guadeloupe</option>
              <option value="Martinique">Martinique</option>
              <option value="France métropolitaine">France métropolitaine</option>
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="let-act" className="block text-xs font-semibold text-[#1B2A4A]">
            Nature de la pièce recherchée
          </label>
          <select
            id="let-act"
            value={input.actType}
            onChange={(e) =>
              setInput((p) => ({ ...p, actType: e.target.value as ArchiveLetterInput['actType'] }))
            }
            className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm text-[#1B2A4A]"
          >
            <option value="acte_vente">Copie d’acte de vente / acquisition / donation</option>
            <option value="acte_notoriete">Acte de notoriété ou attestation immobilière</option>
            <option value="matrice_cadastrale">Extrait de matrice cadastrale ancienne</option>
            <option value="acte_deces_naissance">Acte d’état civil (décès / filiation)</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="let-commune" className="block text-xs font-semibold text-[#1B2A4A]">
              Commune du bien
            </label>
            <input
              id="let-commune"
              type="text"
              value={input.commune}
              onChange={(e) => setInput((p) => ({ ...p, commune: e.target.value }))}
              placeholder="Pointe-à-Pitre"
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm"
            />
          </div>
          <div>
            <label htmlFor="let-year" className="block text-xs font-semibold text-[#1B2A4A]">
              Année / période estimée
            </label>
            <input
              id="let-year"
              type="text"
              value={input.approxYear}
              onChange={(e) => setInput((p) => ({ ...p, approxYear: e.target.value }))}
              placeholder="Ex. 1954 ou 1960-1968"
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="let-owner" className="block text-xs font-semibold text-[#1B2A4A]">
            Nom du propriétaire / auteur recherché
          </label>
          <input
            id="let-owner"
            type="text"
            value={input.ownerName}
            onChange={(e) => setInput((p) => ({ ...p, ownerName: e.target.value }))}
            placeholder="Ex. Émile Clément"
            className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm"
          />
        </div>

        <div>
          <label htmlFor="let-parcel" className="block text-xs font-semibold text-[#1B2A4A]">
            Section / parcelle / lieu-dit (si connu)
          </label>
          <input
            id="let-parcel"
            type="text"
            value={input.cadastralRef}
            onChange={(e) => setInput((p) => ({ ...p, cadastralRef: e.target.value }))}
            placeholder="Ex. Section AK n° 142 — Assainissement"
            className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm"
          />
        </div>

        <div className="pt-2 border-t border-[#ECE7DC] grid grid-cols-1 gap-3">
          <div>
            <label htmlFor="let-app" className="block text-xs font-semibold text-[#1B2A4A]">
              Votre nom complet (optionnel pour l’aperçu)
            </label>
            <input
              id="let-app"
              type="text"
              value={input.applicantName}
              onChange={(e) => setInput((p) => ({ ...p, applicantName: e.target.value }))}
              placeholder="[Prénom NOM du demandeur]"
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm"
            />
          </div>
          <div>
            <label htmlFor="let-addr" className="block text-xs font-semibold text-[#1B2A4A]">
              Votre adresse postale (optionnelle)
            </label>
            <input
              id="let-addr"
              type="text"
              value={input.applicantAddress}
              onChange={(e) => setInput((p) => ({ ...p, applicantAddress: e.target.value }))}
              placeholder="[Adresse postale]"
              className="mt-1 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3 py-2 text-xs sm:text-sm"
            />
          </div>
        </div>
      </div>

      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between gap-5">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Modèle généré prêt à copier ou télécharger
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 bg-white text-[#1B2A4A] px-3 py-1.5 text-xs font-semibold hover:bg-[#F5EFE4] transition-colors"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#1B4D3E]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copié' : 'Copier le texte'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 bg-[#D96B43] text-white px-3 py-1.5 text-xs font-semibold hover:bg-[#C35832] transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Télécharger (.txt)</span>
              </button>
            </div>
          </div>

          <pre className="mt-4 bg-white text-[#1B2A4A] p-5 text-xs leading-relaxed whitespace-pre-wrap font-sans border border-white/20 max-h-[420px] overflow-y-auto">
            {letter.body}
          </pre>

          <div className="mt-5 pt-4 border-t border-white/15">
            <p className="text-xs font-semibold text-[#D4AF37]">
              Pièces usuelles à joindre à l’envoi :
            </p>
            <ul className="mt-2 space-y-1.5 text-xs text-white/85 list-disc pl-4">
              {letter.attachmentsChecklist.map((att) => (
                <li key={att}>{att}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
