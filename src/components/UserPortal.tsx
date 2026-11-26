import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  Info,
  MessageSquare,
  Send,
  Shield,
} from 'lucide-react';
import { api } from '../api/client';
import type { CaseDetail, CaseSummary, CaseTransmissionHistory, TerritoryCode, UserSession } from '../shared/types';
import { COMPLETENESS_LEGAL_DISCLAIMER, RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER } from '../shared/workflow';

interface UserPortalProps {
  session: UserSession | null;
  cases: CaseSummary[];
  loadingCases: boolean;
  selectedCase: CaseDetail | null;
  onSelectCase: (caseId: string) => Promise<void>;
  onCaseUpdated: (updated: CaseDetail) => void;
  onSessionUpdated: (updated: UserSession) => void;
  onLogout: () => void;
  onOpenDiagnostic: () => void;
  onOpenAuth: () => void;
  onOpenChat: () => void;
}

function buildValidSamplePdf(lines: string[]): string {
  const escaped = lines.map((l) => l.replace(/[()\\]/g, '')).join(') Tj T* (');
  const streamContent = `BT\n/F1 12 Tf\n72 740 Td\n16 TL\n(${escaped}) Tj\nET\n`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return pdf;
}

export function UserPortal({
  session,
  cases,
  loadingCases,
  selectedCase,
  onSelectCase,
  onCaseUpdated,
  onSessionUpdated,
  onLogout,
  onOpenDiagnostic,
  onOpenAuth,
  onOpenChat,
}: UserPortalProps) {
  const [targetReqId, setTargetReqId] = useState<string>('');
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [messageError, setMessageError] = useState<string | null>(null);
  const [sendingMsg, setSendingMsg] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [previewDocText, setPreviewDocText] = useState<{ title: string; content: string } | null>(null);
  const [rgpdEditOpen, setRgpdEditOpen] = useState(false);
  const [rgpdFullName, setRgpdFullName] = useState(session?.fullName || '');
  const [rgpdTerritory, setRgpdTerritory] = useState<TerritoryCode>(session?.territory || 'Guadeloupe');
  const [rgpdPhone, setRgpdPhone] = useState('');
  const [rgpdNotice, setRgpdNotice] = useState<string | null>(null);
  const [rgpdError, setRgpdError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<CaseTransmissionHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  useEffect(() => {
    if (session) {
      setRgpdFullName(session.fullName);
      setRgpdTerritory(session.territory || 'Guadeloupe');
    }
  }, [session?.id]);

  useEffect(() => {
    if (selectedCase) {
      const firstMissing = selectedCase.requirements.find((r) => r.status === 'MISSING');
      setTargetReqId(firstMissing?.id || '');
    }
  }, [selectedCase?.id]);

  if (!session) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h1 className="text-3xl font-display font-bold text-[#111111]">
          Accédez à votre espace dossier gratuit
        </h1>
        <p className="mt-3 text-base text-[#4A4945]">
          Connectez-vous ou créez un compte gratuit pour suivre votre avancement, déposer vos documents PDF et échanger avec Maître Jean-Marie.
        </p>
        <div className="mt-6 flex justify-center gap-4">
          <button
            type="button"
            onClick={onOpenAuth}
            className="px-6 py-3 bg-[#111111] text-white text-sm font-semibold hover:bg-[#FF5A44] transition-colors"
          >
            Se connecter / Compte démo
          </button>
          <button
            type="button"
            onClick={onOpenDiagnostic}
            className="px-6 py-3 bg-white border border-[#111111] text-sm font-semibold hover:bg-[#F3F2EE]"
          >
            Commencer un diagnostic
          </button>
        </div>
      </div>
    );
  }

  async function processFileUpload(file: File, explicitReqId?: string) {
    if (!session || !selectedCase) return;
    setUploading(true);
    setUploadError(null);
    setUploadNotice(null);
    try {
      const res = await api.uploadDocument(
        {
          caseId: selectedCase.id,
          requirementId: explicitReqId || targetReqId || null,
          file,
        },
        session.token
      );
      onCaseUpdated(res.case);
      setUploadNotice(
        `Document « ${file.name} » analysé (${res.aiEngineUsed === 'gemini-4-hydrogen' ? 'OCR & classification automatiques' : 'analyse structurelle locale'}). Vérifiez la PROPOSITION IA ci-dessous.`
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Échec de l'envoi du document.");
    } finally {
      setUploading(false);
    }
  }

  async function handleSamplePdfUpload(reqId?: string, labelHint = 'Titre_Propriete_Exemple.pdf') {
    const req = selectedCase?.requirements.find((r) => r.id === reqId);
    const filename =
      req?.code === 'titre_propriete'
        ? 'Titre_Propriete_Les_Abymes.pdf'
        : req?.code === 'pieces_identite_heritiers'
        ? 'Piece_Identite_Heritier.pdf'
        : labelHint;

    const samplePdfContent = buildValidSamplePdf([
      'ATTESTATION IMMOBILIERE / TITRE DE PROPRIETE',
      'Commune : Les Abymes (97139) - Guadeloupe',
      'Parcelle cadastrale : Section AB n 412',
      'Proprietaire indivis : Succession Henri Deschamps / Nadia Deschamps',
      'Date de reference : 14/05/2021',
    ]);
    const file = new File([samplePdfContent], filename, { type: 'application/pdf' });
    await processFileUpload(file, reqId);
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selectedCase || !messageInput.trim()) return;
    setSendingMsg(true);
    setMessageError(null);
    try {
      const res = await api.sendMessage({ caseId: selectedCase.id, body: messageInput }, session.token);
      onCaseUpdated(res.case);
      setMessageInput('');
    } catch (err) {
      setMessageError(err instanceof Error ? err.message : "Échec d'envoi du message.");
    } finally {
      setSendingMsg(false);
    }
  }

  async function handleRgpdDownload() {
    if (!session) return;
    setRgpdError(null);
    try {
      const data = await api.rgpdExport(session.token);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rgpd-export-${session.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setRgpdNotice('Export JSON RGPD téléchargé.');
    } catch (err) {
      setRgpdError(err instanceof Error ? err.message : "Erreur d'export RGPD.");
    }
  }

  async function handleRgpdRectify(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setRgpdError(null);
    setRgpdNotice(null);
    try {
      const res = await api.updateProfile(
        {
          fullName: rgpdFullName,
          territory: rgpdTerritory,
          phone: rgpdPhone || undefined,
        },
        session.token
      );
      onSessionUpdated({
        ...session,
        fullName: res.sessionUpdate.fullName,
        territory: res.sessionUpdate.territory,
      });
      setRgpdEditOpen(false);
      setRgpdNotice('Données rectifiées et journalisées conformément au RGPD.');
    } catch (err) {
      setRgpdError(err instanceof Error ? err.message : 'Erreur lors de la rectification.');
    }
  }

  async function handleRgpdErase() {
    if (!session) return;
    setRgpdError(null);
    setRgpdNotice(null);
    try {
      const res = await api.requestRgpdDeletion(session.token);
      setConfirmDeleteOpen(false);
      setRgpdNotice(res.message);
      setTimeout(() => {
        onLogout();
      }, 1500);
    } catch (err) {
      setRgpdError(err instanceof Error ? err.message : "Erreur lors de la demande d'effacement.");
    }
  }

  async function handlePreviewDoc(docId: string, fileName: string) {
    if (!session) return;
    const res = await fetch(`/api/v1/documents/${docId}/preview`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const json = await res.json();
      setPreviewDocText({ title: fileName, content: json.previewText });
    } else {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
  }

  async function toggleHistory() {
    if (!session || !selectedCase) return;
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await api.getTransmissionHistory(selectedCase.id, session.token);
      setHistory(res.history);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Erreur de chargement de l’historique.');
    } finally {
      setHistoryLoading(false);
    }
  }

  const missingReqs = selectedCase?.requirements.filter(
    (r) => r.status === 'MISSING' || r.status === 'REJECTED'
  ) ?? [];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 space-y-6">
      {/* Top Dossier Switcher & Action */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-[#D8D5CD]">
        <div>
          <p className="text-xs text-[#6B6A65]">Portail utilisateur · Parcours gratuit</p>
          <h1 className="text-2xl sm:text-3xl font-display font-bold text-[#111111] mt-1">
            {selectedCase ? selectedCase.title : 'Mon espace dossier'}
          </h1>
          {selectedCase && (
            <p className="text-xs text-[#4A4945] mt-1 font-mono tabular-nums">
              Réf. {selectedCase.reference} · {selectedCase.territory} ({selectedCase.commune}) · Étape : {selectedCase.workflowStage}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {cases.length > 1 && (
            <select
              aria-label="Choisir un dossier"
              value={selectedCase?.id || ''}
              onChange={(e) => onSelectCase(e.target.value)}
              className="border border-[#D8D5CD] bg-white px-3 py-2 text-xs font-medium text-[#111111]"
            >
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.reference} — {c.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={onOpenDiagnostic}
            className="px-4 py-2 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] transition-colors whitespace-nowrap shrink-0"
          >
            + Nouveau dossier
          </button>
        </div>
      </div>

      {loadingCases ? (
        <div className="bg-white border border-[#D8D5CD] p-10 text-center text-sm text-[#6B6A65]">
          Chargement de votre dossier sécurisé...
        </div>
      ) : !selectedCase ? (
        <div className="bg-white border border-[#D8D5CD] p-10 text-center">
          <p className="text-base font-medium text-[#111111]">Aucun dossier actif pour ce compte.</p>
          <button
            type="button"
            onClick={onOpenDiagnostic}
            className="mt-4 px-5 py-2.5 bg-[#FF5A44] text-white text-sm font-semibold"
          >
            Commencer mon dossier
          </button>
        </div>
      ) : (
        <>
          {/* 1. MON AVANCEMENT (KPI strip) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-white border border-[#D8D5CD] divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DC]">
            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Mon avancement</p>
              <p className="mt-1 text-3xl font-display font-bold text-[#111111] tabular-nums">
                Dossier {selectedCase.completenessScore} % complet
              </p>
              <div className="mt-3 h-2 bg-[#F3F2EE] w-full">
                <div
                  className="h-2 bg-[#1E8BFF] transition-all"
                  style={{ width: `${selectedCase.completenessScore}%` }}
                />
              </div>
            </div>

            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Documents manquants</p>
              <p className="mt-1 text-3xl font-display font-bold text-[#D97706] tabular-nums">
                {selectedCase.missingCount}
              </p>
              <p className="mt-1 text-xs text-[#4A4945]">Pièce(s) requise(s) restante(s)</p>
            </div>

            <div className="p-5">
              <p className="text-xs text-[#6B6A65]">Prochaine étape</p>
              <p className="mt-1 text-base font-display font-bold text-[#111111]">
                {selectedCase.exceptionCount > 0
                  ? 'Vérification par Maître Jean-Marie'
                  : selectedCase.missingCount > 0
                  ? 'Déposer les pièces manquantes'
                  : selectedCase.transmissions.length > 0
                  ? `Suivi : ${selectedCase.transmissions[0].status}`
                  : 'Validation finale avant transmission'}
              </p>
              <p className="mt-1 text-xs text-[#4A4945]">
                {selectedCase.humanValidatedCount} pièce(s) validée(s) humainement
              </p>
            </div>

            <div className="p-5 flex flex-col justify-between">
              <div>
                <p className="text-xs text-[#6B6A65]">Mon contact</p>
                <p className="mt-1 text-base font-display font-bold text-[#111111]">
                  Maître Jean-Marie
                </p>
                <p className="text-xs text-[#4A4945]">Facilitateur patrimonial</p>
              </div>
              <button
                type="button"
                onClick={onOpenChat}
                className="mt-2 text-xs font-semibold text-[#1E8BFF] hover:underline text-left inline-flex items-center gap-1"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Poser une question à l&apos;assistant</span>
              </button>
            </div>
          </div>

          <p className="text-xs text-[#4A4945] flex items-start gap-2 bg-white border border-[#E5E3DC] px-4 py-2.5">
            <Info className="w-4 h-4 text-[#1E8BFF] shrink-0 mt-0.5" />
            <span>{COMPLETENESS_LEGAL_DISCLAIMER}</span>
          </p>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Column: Missing Documents + PDF Upload + My Documents */}
            <div className="lg:col-span-8 space-y-6">
              {/* Upload PDF Zone */}
              <section className="bg-white border border-[#D8D5CD] p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-[#E5E3DC]">
                  <div>
                    <h2 className="text-lg font-display font-bold text-[#111111]">
                      Déposer un document (PDF prioritaire)
                    </h2>
                    <p className="text-xs text-[#6B6A65]">
                      Analyse automatique OCR + classification (affichée comme proposition à confirmer)
                    </p>
                  </div>
                  <select
                    aria-label="Associer le document à une pièce attendue"
                    value={targetReqId}
                    onChange={(e) => setTargetReqId(e.target.value)}
                    className="border border-[#D8D5CD] bg-[#FAF9F6] px-3 py-1.5 text-xs text-[#111111] max-w-xs"
                  >
                    <option value="">Détection automatique</option>
                    {selectedCase.requirements.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) processFileUpload(f);
                  }}
                  className={`mt-4 border-2 border-dashed p-6 text-center transition-colors ${
                    dragActive ? 'border-[#1E8BFF] bg-[#EFF6FF]' : 'border-[#D8D5CD] bg-[#FAF9F6]'
                  }`}
                >
                  <FileUp className="w-7 h-7 mx-auto text-[#4A4945]" />
                  <p className="mt-2 text-sm font-medium text-[#111111]">
                    Glissez-déposez un fichier PDF (ou image JPG/PNG) ici
                  </p>
                  <p className="mt-1 text-xs text-[#6B6A65]">
                    Contrôle antivirus, vérification signature fichier et analyse automatique sécurisée (max 15 Mo)
                  </p>

                  <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <label className="cursor-pointer px-4 py-2 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] transition-colors">
                      <span>{uploading ? 'Analyse en cours...' : 'Sélectionner un PDF'}</span>
                      <input
                        type="file"
                        accept=".pdf,application/pdf,image/png,image/jpeg"
                        disabled={uploading}
                        className="sr-only"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) processFileUpload(f);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => handleSamplePdfUpload(targetReqId || undefined)}
                      className="px-4 py-2 bg-white border border-[#D8D5CD] text-xs font-medium text-[#111111] hover:border-[#111111]"
                    >
                      Tester avec un PDF exemple
                    </button>
                  </div>
                </div>

                {uploadNotice && (
                  <p className="mt-3 text-xs text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] px-3 py-2">
                    {uploadNotice}
                  </p>
                )}
                {uploadError && (
                  <p role="alert" className="mt-3 text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] px-3 py-2">
                    {uploadError}
                  </p>
                )}
              </section>

              {/* Missing Documents */}
              <section className="bg-white border border-[#D8D5CD]">
                <div className="px-6 py-4 border-b border-[#E5E3DC] flex items-center justify-between">
                  <h2 className="text-lg font-display font-bold text-[#111111]">
                    Documents manquants ({missingReqs.length})
                  </h2>
                  <span className="text-xs text-[#6B6A65]">Checklist dynamique</span>
                </div>

                {missingReqs.length === 0 ? (
                  <div className="p-6 text-sm text-[#166534] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Toutes les pièces requises ont été déposées.</span>
                  </div>
                ) : (
                  <div className="divide-y divide-[#E5E3DC]">
                    {missingReqs.map((req) => (
                      <div key={req.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-[#111111]">{req.title}</p>
                          <p className="text-xs text-[#4A4945]">
                            <span className="font-medium text-[#111111]">Pourquoi :</span> {req.why}
                          </p>
                          <p className="text-xs text-[#4A4945]">
                            <span className="font-medium text-[#111111]">Comment l&apos;obtenir :</span> {req.howToObtain}
                          </p>
                          <p className="text-xs text-[#D97706] font-medium">
                            Statut : {req.status === 'REJECTED' ? 'Pièce refusée — à redéposer' : 'Manquant'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSamplePdfUpload(req.id)}
                          disabled={uploading}
                          className="px-3.5 py-2 bg-[#F3F2EE] border border-[#D8D5CD] hover:border-[#111111] text-xs font-semibold text-[#111111] whitespace-nowrap shrink-0"
                        >
                          Déposer le PDF
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* My Uploaded Documents & AI Propositions */}
              <section className="bg-white border border-[#D8D5CD]">
                <div className="px-6 py-4 border-b border-[#E5E3DC] flex items-center justify-between">
                  <h2 className="text-lg font-display font-bold text-[#111111]">
                    Mes documents ({selectedCase.documents.length})
                  </h2>
                  <span className="text-xs text-[#6B6A65]">Analyse automatique ≠ Validation humaine</span>
                </div>

                {selectedCase.documents.length === 0 ? (
                  <p className="p-6 text-sm text-[#6B6A65]">Aucun document déposé pour le moment.</p>
                ) : (
                  <div className="divide-y divide-[#E5E3DC]">
                    {selectedCase.documents.map((doc) => (
                      <div key={doc.id} className="p-5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-[#111111]">{doc.fileName}</p>
                            <p className="text-xs text-[#6B6A65] tabular-nums">
                              v{doc.version} · {Math.round(doc.sizeBytes / 1024)} Ko · Antivirus : {doc.antivirusStatus}
                            </p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span
                              className={`text-xs font-semibold ${
                                doc.validationState === 'HUMAN_VALIDATED'
                                  ? 'text-[#16A34A]'
                                  : doc.validationState === 'EXCEPTION_REVIEW'
                                  ? 'text-[#DC2626]'
                                  : 'text-[#1E8BFF]'
                              }`}
                            >
                              {doc.validationState === 'HUMAN_VALIDATED'
                                ? `Validé (${doc.validatedBy === 'M432HZ_SUPPORT' ? 'Support' : 'Maître Jean-Marie'})`
                                : doc.validationState === 'EXCEPTION_REVIEW'
                                ? 'À vérifier par le facilitateur'
                                : 'PROPOSITION AUTOMATIQUE (en attente de validation humaine)'}
                            </span>
                            <button
                              type="button"
                              onClick={() => handlePreviewDoc(doc.id, doc.fileName)}
                              className="text-xs font-medium text-[#111111] underline hover:text-[#FF5A44]"
                            >
                              Aperçu
                            </button>
                          </div>
                        </div>

                        {doc.analysis && (
                          <div className="bg-[#FAF9F6] border border-[#E5E3DC] p-3 text-xs text-[#3A3935] space-y-1">
                            <p className="font-semibold text-[#111111]">
                              PROPOSITION AUTOMATIQUE · {doc.analysis.proposedDocType} (confiance {Math.round(doc.analysis.confidence * 100)} %)
                            </p>
                            <p>{doc.analysis.summary.replace(/^PROPOSITION IA\s*:\s*/i, "")}</p>
                            {doc.analysis.extractedParcels.length > 0 && (
                              <p className="font-mono text-[11px] text-[#4A4945]">
                                Parcelles détectées : {doc.analysis.extractedParcels.join(', ')}
                              </p>
                            )}
                            {doc.analysis.hasException && doc.analysis.exceptionReason && (
                              <p className="text-[#B91C1C] flex items-center gap-1.5 font-medium pt-1">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>{doc.analysis.exceptionReason}</span>
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {previewDocText && (
                  <div className="p-4 bg-[#111111] text-white text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">Aperçu extrait : {previewDocText.title}</span>
                      <button type="button" onClick={() => setPreviewDocText(null)} className="underline">
                        Fermer
                      </button>
                    </div>
                    <p className="text-[#D8D5CD] whitespace-pre-line">{previewDocText.content}</p>
                  </div>
                )}
              </section>
            </div>

            {/* Right Column: Messages, Transmissions & RGPD */}
            <div className="lg:col-span-4 space-y-6">
              {/* Suivi post-transmission */}
              <section className="bg-white border border-[#D8D5CD] p-5">
                <h2 className="text-base font-display font-bold text-[#111111]">
                  Suivi &amp; transmission notariale
                </h2>
                {selectedCase.transmissions.length === 0 ? (
                  <p className="mt-2 text-xs text-[#4A4945] leading-relaxed">
                    Votre dossier est en phase de préparation. Une fois complet et contrôlé, Maître Jean-Marie le transmettra au notaire ou professionnel compétent.
                  </p>
                ) : (
                  <div className="mt-3 space-y-3">
                    {selectedCase.transmissions.map((t) => (
                      <div key={t.id} className="border border-[#E5E3DC] p-3 text-xs space-y-1">
                        <p className="font-semibold text-[#111111]">{t.recipientName}</p>
                        <p className="text-[#4A4945]">{t.recipientType}</p>
                        <p className="font-semibold text-[#1E8BFF]">Statut : {t.status}</p>
                        <p className="text-[#6B6A65]">{t.packageSummary}</p>
                      </div>
                    ))}
                  </div>
                )}

                {selectedCase.transmissions.length > 0 && (
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={toggleHistory}
                      className="text-xs font-semibold text-[#1E8BFF] hover:underline"
                    >
                      {historyOpen ? 'Masquer l’historique détaillé' : 'Voir l’historique détaillé'}
                    </button>

                    {historyOpen && (
                      <div className="mt-3 space-y-3">
                        {historyLoading && <p className="text-xs text-[#6B6A65]">Chargement…</p>}
                        {historyError && <p className="text-xs text-red-600">{historyError}</p>}
                        {!historyLoading &&
                          !historyError &&
                          history?.transmissions.map((entry) => (
                            <div key={entry.transmission.id} className="border border-[#E5E3DC]">
                              <div className="bg-[#FAF9F6] px-3 py-2 text-xs font-semibold text-[#111111]">
                                {entry.transmission.recipientName} — statut actuel : {entry.transmission.status}
                              </div>
                              <ul className="divide-y divide-[#F0EEE8]">
                                {entry.timeline.map((ev) => (
                                  <li key={ev.id} className="px-3 py-2 text-[11px] text-[#4A4945]">
                                    <p className="font-semibold text-[#111111]">
                                      {ev.kind === 'STATUS_TRANSITION'
                                        ? `${ev.fromStatus ?? 'Création'} → ${ev.toStatus}`
                                        : `Preuve de vente : ${ev.stage}`}{' '}
                                      <span className={ev.outcome === 'REJECTED' ? 'text-red-600' : 'text-[#1E8BFF]'}>
                                        ({ev.outcome === 'REJECTED' ? 'refusé' : 'appliqué'})
                                      </span>
                                    </p>
                                    <p>
                                      {ev.actorName} · {new Date(ev.createdAt).toLocaleString('fr-FR')}
                                    </p>
                                    {ev.reason && <p className="mt-0.5 italic">{ev.reason}</p>}
                                    {ev.proofDocument && <p className="mt-0.5">Pièce jointe : {ev.proofDocument.fileName}</p>}
                                    {ev.isReceiptAcknowledgement && (
                                      <p className="mt-1 text-[10px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] px-2 py-1">
                                        {ev.receiptNote ? `Note : ${ev.receiptNote} — ` : ''}
                                        {RECEIPT_ACKNOWLEDGEMENT_DISCLAIMER}
                                      </p>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        {!historyLoading && !historyError && history?.attempts.length ? (
                          <div className="border border-[#E5E3DC] px-3 py-2">
                            <p className="text-xs font-semibold text-[#111111]">Tentatives de transmission bloquées</p>
                            <ul className="mt-1 space-y-1 text-[11px] text-[#4A4945]">
                              {history.attempts
                                .filter((a) => !a.allowed)
                                .map((a) => (
                                  <li key={a.id}>
                                    {new Date(a.createdAt).toLocaleString('fr-FR')} — {a.rejectionReasons[0] || 'Dossier incomplet'}
                                  </li>
                                ))}
                            </ul>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Mes Messages */}
              <section className="bg-white border border-[#D8D5CD] p-5 flex flex-col">
                <h2 className="text-base font-display font-bold text-[#111111]">
                  Mes messages &amp; relances
                </h2>
                <div className="mt-3 space-y-2.5 max-h-80 overflow-y-auto">
                  {selectedCase.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`p-3 text-xs border ${
                        m.isReminder
                          ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                          : 'bg-[#FAF9F6] border-[#E5E3DC] text-[#111111]'
                      }`}
                    >
                      <p className="font-semibold">
                        {m.senderName} · {new Date(m.createdAt).toLocaleDateString('fr-FR')}
                      </p>
                      <p className="mt-1 leading-relaxed">{m.body}</p>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleSendMessage} className="mt-4 flex gap-2">
                  <label htmlFor="portal-msg" className="sr-only">
                    Écrire à Maître Jean-Marie
                  </label>
                  <input
                    id="portal-msg"
                    type="text"
                    value={messageInput}
                    onChange={(e) => setMessageInput(e.target.value)}
                    placeholder="Écrire à Maître Jean-Marie..."
                    className="flex-1 border border-[#D8D5CD] px-3 py-2 text-xs focus:outline-none focus:border-[#111111]"
                  />
                  <button
                    type="submit"
                    disabled={sendingMsg || !messageInput.trim()}
                    aria-label="Envoyer le message"
                    className="px-3 py-2 bg-[#111111] text-white hover:bg-[#FF5A44] disabled:opacity-40"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
                {messageError && (
                  <p role="alert" className="mt-2 text-xs text-[#B91C1C]">
                    {messageError}
                  </p>
                )}
              </section>

              {/* RGPD Rights */}
              <section className="bg-white border border-[#D8D5CD] p-5 space-y-3">
                <h2 className="text-sm font-display font-bold text-[#111111] flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-[#16A34A]" />
                  <span>Vos données &amp; RGPD</span>
                </h2>
                <p className="text-xs text-[#4A4945] leading-relaxed">
                  Vos données personnelles ne sont jamais vendues. Vous pouvez exporter, rectifier ou demander l’effacement/anonymisation de vos données (sous réserve de conservation probatoire légale pour les dossiers transmis).
                </p>
                <div className="flex flex-col items-start gap-2">
                  <button
                    type="button"
                    onClick={handleRgpdDownload}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#111111] underline hover:text-[#1E8BFF]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Exporter mes données (JSON RGPD)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRgpdEditOpen((v) => !v)}
                    className="text-xs font-semibold text-[#111111] underline hover:text-[#1E8BFF]"
                  >
                    {rgpdEditOpen ? 'Fermer la rectification' : 'Rectifier mes informations'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen((v) => !v)}
                    className="text-xs font-semibold text-[#B91C1C] underline"
                  >
                    Demander l’effacement / anonymisation
                  </button>
                </div>

                {rgpdEditOpen && (
                  <form onSubmit={handleRgpdRectify} className="pt-2 border-t border-[#E5E3DC] space-y-2 text-xs">
                    <input
                      type="text"
                      required
                      value={rgpdFullName}
                      onChange={(e) => setRgpdFullName(e.target.value)}
                      placeholder="Nom complet"
                      className="w-full border border-[#D8D5CD] px-2.5 py-1.5"
                    />
                    <select
                      value={rgpdTerritory}
                      onChange={(e) => setRgpdTerritory(e.target.value as TerritoryCode)}
                      className="w-full border border-[#D8D5CD] px-2.5 py-1.5"
                    >
                      <option value="Guadeloupe">Guadeloupe</option>
                      <option value="Martinique">Martinique</option>
                      <option value="France métropolitaine">France métropolitaine</option>
                      <option value="Autre">Autre</option>
                    </select>
                    <input
                      type="text"
                      value={rgpdPhone}
                      onChange={(e) => setRgpdPhone(e.target.value)}
                      placeholder="Téléphone (optionnel)"
                      className="w-full border border-[#D8D5CD] px-2.5 py-1.5"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 bg-[#111111] text-white font-semibold"
                    >
                      Enregistrer la rectification
                    </button>
                  </form>
                )}

                {confirmDeleteOpen && (
                  <div className="pt-2 border-t border-[#FECACA] bg-[#FEF2F2] p-3 text-xs space-y-2">
                    <p className="text-[#991B1B] font-medium">
                      Confirmer l’effacement RGPD : les dossiers non transmis seront effacés ; les dossiers transmis seront anonymisés et conservés sous obligation légale (10 ans).
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleRgpdErase}
                        className="px-3 py-1.5 bg-[#B91C1C] text-white font-semibold"
                      >
                        Confirmer
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteOpen(false)}
                        className="px-3 py-1.5 bg-white border border-[#D8D5CD]"
                      >
                        Annuler
                      </button>
                    </div>
                  </div>
                )}

                {rgpdNotice && (
                  <p className="text-xs text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] px-2.5 py-1.5">
                    {rgpdNotice}
                  </p>
                )}
                {rgpdError && (
                  <p role="alert" className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] px-2.5 py-1.5">
                    {rgpdError}
                  </p>
                )}
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
