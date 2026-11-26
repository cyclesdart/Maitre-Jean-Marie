import { useEffect, useState } from 'react';
import { CheckCircle2, QrCode, ShieldAlert, Search } from 'lucide-react';
import { api } from '../../api/client';
import type { PublicCertificateVerificationResult } from '../../shared/outilsLogic';

const SAMPLE_CODES = [
  { code: 'LRP-GTIPP-2026-PAP-001', label: 'Certificat valide (Pointe-à-Pitre)' },
  { code: 'LRP-GTIPP-2025-ABY-014', label: 'Dossier en instruction (Les Abymes)' },
  { code: 'LRP-GTIPP-2024-REV-009', label: 'Certificat révoqué (Fort-de-France)' },
];

export function VerificationCertificatTool({ initialCode = '' }: { initialCode?: string }) {
  const [codeInput, setCodeInput] = useState(initialCode || 'LRP-GTIPP-2026-PAP-001');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PublicCertificateVerificationResult | null>(null);

  async function runVerification(targetCode: string) {
    const clean = targetCode.trim();
    if (!clean) {
      setError('Veuillez saisir un identifiant de certificat ou coller l’URL issue du QR code.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await api.verifyPublicCertificate(clean);
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vérification impossible pour le moment.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const urlCode = new URLSearchParams(window.location.search).get('code');
    const first = urlCode || initialCode || 'LRP-GTIPP-2026-PAP-001';
    setCodeInput(first);
    runVerification(first).catch(() => undefined);
  }, [initialCode]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    runVerification(codeInput);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-5 bg-white border border-[#E3DDD1] p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#1B4D3E]">
          <QrCode className="w-4 h-4" aria-hidden="true" />
          <span>Contrôle public par identifiant ou URL QR code</span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="cert-code" className="block text-sm font-semibold text-[#1B2A4A]">
              Identifiant du Certificat de Titrement
            </label>
            <input
              id="cert-code"
              type="text"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="Ex. LRP-GTIPP-2026-PAP-001 ou PAT-2026-001"
              className="mt-1.5 w-full border border-[#D8D1C5] bg-[#FDFBF7] px-3.5 py-2.5 text-sm font-mono text-[#1B2A4A]"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 bg-[#1B2A4A] text-white px-5 py-3 text-sm font-semibold hover:bg-[#D96B43] disabled:opacity-50 transition-colors"
          >
            <Search className="w-4 h-4" />
            <span>{loading ? 'Vérification en cours...' : 'Vérifier l’authenticité'}</span>
          </button>
        </form>

        <div className="pt-4 border-t border-[#ECE7DC]">
          <p className="text-xs font-semibold text-[#5A657C]">Codes de démonstration publique :</p>
          <div className="mt-2 flex flex-col gap-2">
            {SAMPLE_CODES.map((sample) => (
              <button
                key={sample.code}
                type="button"
                onClick={() => {
                  setCodeInput(sample.code);
                  runVerification(sample.code);
                }}
                className="text-left px-3 py-2 border border-[#E3DDD1] bg-[#FDFBF7] hover:border-[#1B2A4A] text-xs flex items-center justify-between gap-2"
              >
                <span className="font-mono font-semibold text-[#1B2A4A]">{sample.code}</span>
                <span className="text-[#5A657C]">{sample.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="lg:col-span-7 bg-[#1B2A4A] text-white p-6 sm:p-8 flex flex-col justify-between">
        {error && (
          <div role="alert" className="p-4 border border-[#D96B43] bg-[#D96B43]/15 text-sm text-white">
            {error}
          </div>
        )}

        {!error && result && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {result.valid ? (
                  <CheckCircle2 className="w-6 h-6 text-[#6EE7B7]" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="w-6 h-6 text-[#D96B43]" aria-hidden="true" />
                )}
                <span className="text-sm font-mono font-bold text-[#D4AF37]">
                  STATUT : {result.status}
                </span>
              </div>
              <span className="font-mono text-xs text-white/80">{result.certificateCode}</span>
            </div>

            <p className="text-base sm:text-lg font-display font-semibold text-white leading-snug">
              {result.message}
            </p>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-white/15 text-xs sm:text-sm">
              <div>
                <dt className="text-white/65">Autorité / Référentiel</dt>
                <dd className="mt-1 font-medium text-white">{result.issuer}</dd>
              </div>
              {result.territory && (
                <div>
                  <dt className="text-white/65">Territoire / Commune</dt>
                  <dd className="mt-1 font-medium text-white">
                    {result.territory} {result.commune ? `· ${result.commune}` : ''}
                  </dd>
                </div>
              )}
              {result.issuedAtLabel && (
                <div>
                  <dt className="text-white/65">Horodatage</dt>
                  <dd className="mt-1 font-mono text-white">{result.issuedAtLabel}</dd>
                </div>
              )}
              {result.completenessTier && (
                <div>
                  <dt className="text-white/65">Niveau documentaire</dt>
                  <dd className="mt-1 text-white">{result.completenessTier}</dd>
                </div>
              )}
            </dl>

            {result.fingerprintSha256 && (
              <div className="p-4 border border-white/15 bg-white/5">
                <p className="text-xs text-[#D4AF37] font-semibold">
                  Empreinte cryptographique de contrôle (SHA-256)
                </p>
                <p className="mt-1 font-mono text-xs text-white/85 break-all">
                  {result.fingerprintSha256}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
