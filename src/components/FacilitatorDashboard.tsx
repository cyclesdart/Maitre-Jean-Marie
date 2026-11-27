import { useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Download,
  FileCheck2,
  Send,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import { HermesConsole } from './HermesConsole';
import { SaleTrackingPanel } from './SaleTrackingPanel';
import type { CaseDetail, CaseSummary, SaleProofType, TransmissionStatus, UserSession } from '../shared/types';
import { evaluateTransmissionReadiness } from '../shared/workflow';

interface FacilitatorDashboardProps {
  session: UserSession | null;
  cases: CaseSummary[];
  selectedCase: CaseDetail | null;
  onSelectCase: (caseId: string) => Promise<void>;
  onCaseUpdated: (updated: CaseDetail) => void;
}

const TRANSMISSION_STATUSES: TransmissionStatus[] = [
  'PRÉPARATION',
  'PRÊT',
  'TRANSMIS',
  'REÇU',
  'EN TRAITEMENT',
  'DEMANDE COMPLÉMENTAIRE',
  'ÉVOLUTION DU DOSSIER',
  'VENTE RÉALISÉE',
];

export function FacilitatorDashboard({
  session,
  cases,
  selectedCase,
  onSelectCase,
  onCaseUpdated,
}: FacilitatorDashboardProps) {
  const [filterTab, setFilterTab] = useState<'all' | 'exceptions' | 'ready' | 'transmitted' | 'blocked'>('all');
  const [recipientName, setRecipientName] = useState('Étude Notariale Caraïbes');
  const [recipientType, setRecipientType] = useState<'Notaire' | 'Professionnel du patrimoine' | 'Autre professionnel compétent'>('Notaire');
  const [recipientEmail, setRecipientEmail] = useState('office.caraibes@notaires.exemple.fr');
  const [facilitatorNotes, setFacilitatorNotes] = useState('');
  const [saleProofType, setSaleProofType] = useState<SaleProofType>('ATTESTATION_NOTARIALE');
  const [saleProof, setSaleProof] = useState('');
  const [saleProofDocId, setSaleProofDocId] = useState('');
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [view, setView] = useState<'dossiers' | 'propositions' | 'vente'>('dossiers');

  if (!session || (session.role !== 'facilitator' && session.role !== 'admin')) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h1 className="text-2xl font-display font-bold text-[#111111]">
          Accès réservé au Facilitateur (Maître Jean-Marie) ou à l’Administration
        </h1>
        <p className="mt-2 text-sm text-[#4A4945]">
          Basculez sur le compte Maître Jean-Marie ou Administrateur via le menu de connexion pour accéder à ce tableau de bord.
        </p>
      </div>
    );
  }

  const filteredCases = cases.filter((c) => {
    if (filterTab === 'exceptions') return c.exceptionCount > 0;
    if (filterTab === 'ready') return c.completenessScore === 100 && c.workflowStage !== 'TRANSMIS';
    if (filterTab === 'transmitted') return c.workflowStage === 'TRANSMIS';
    if (filterTab === 'blocked') return c.isBlocked;
    return true;
  });

  const stats = {
    nouveaux: cases.filter((c) => c.workflowStage === 'COLLECTE').length,
    enCours: cases.filter((c) => ['A_COMPLETER', 'ANALYSE_IA', 'VALIDATION_HUMAINE'].includes(c.workflowStage)).length,
    complets: cases.filter((c) => c.completenessScore === 100).length,
    bloques: cases.filter((c) => c.isBlocked).length,
    exceptionsIa: cases.reduce((sum, c) => sum + c.exceptionCount, 0),
    transmis: cases.filter((c) => c.workflowStage === 'TRANSMIS').length,
  };

  async function handleValidateDoc(docId: string, decision: 'HUMAN_VALIDATED' | 'REJECTED') {
    if (!session) return;
    setActionError(null);
    setActionFeedback(null);
    try {
      const res = await api.validateDocument(
        {
          documentId: docId,
          decision,
          notes: decision === 'HUMAN_VALIDATED' ? 'Contrôlé et validé humainement.' : 'Pièce non recevable, nouveau dépôt demandé.',
        },
        session.token
      );
      onCaseUpdated(res.case);
      setActionFeedback(
        decision === 'HUMAN_VALIDATED'
          ? `Document validé par ${session.role === 'admin' ? 'Administration' : 'Maître Jean-Marie'}.`
          : 'Document marqué à redéposer.'
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur de validation');
    }
  }

  async function handleSendReminder() {
    if (!session || !selectedCase) return;
    setActionError(null);
    const res = await api.sendReminder(selectedCase.id, session.token);
    onCaseUpdated(res.case);
    setActionFeedback('Relance automatique envoyée dans le fil du demandeur.');
  }

  async function handleTransmit(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selectedCase) return;
    setActionError(null);
    setActionFeedback(null);
    try {
      const res = await api.transmitCase(
        {
          caseId: selectedCase.id,
          recipientName,
          recipientType,
          recipientEmail,
          facilitatorNotes,
        },
        session.token
      );
      onCaseUpdated(res.case);
      setActionFeedback('Dossier structuré transmis et archivé. Synthèse exportable prête.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erreur de transmission');
    }
  }

  async function handleStatusChange(transmissionId: string, nextStatus: TransmissionStatus) {
    if (!session) return;
    setActionError(null);
    setActionFeedback(null);
    try {
      const res = await api.updateTransmissionStatus(
        transmissionId,
        nextStatus === 'VENTE RÉALISÉE'
          ? {
              status: nextStatus,
              saleProofType,
              saleProofReference: saleProof || undefined,
              saleProofDocumentId: saleProofDocId || undefined,
              saleVerifiedBy: saleProof || undefined,
            }
          : { status: nextStatus },
        session.token
      );
      onCaseUpdated(res.case);
      setActionFeedback(`Statut mis à jour vers « ${nextStatus} ».`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Transition non autorisée');
    }
  }

  async function handleDossierPdf(detail: CaseDetail) {
    setActionError(null);
    setActionFeedback(null);
    try {
      await api.downloadDossierPdf(detail.id, session!.token);
      setActionFeedback('Dossier PDF généré. Le visa reste à apposer avant toute transmission.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Génération du dossier PDF impossible.');
    }
  }

  function exportDossierPackage(detail: CaseDetail) {
    const payload = {
      exportedAt: new Date().toISOString(),
      facilitator: 'Maître Jean-Marie',
      technicalOperator: 'M432Hz',
      disclaimer: 'Dossier préparatoire structuré — ne vaut pas acceptation automatique par le notaire.',
      reference: detail.reference,
      title: detail.title,
      completenessScore: detail.completenessScore,
      people: detail.people,
      properties: detail.properties,
      requirements: detail.requirements,
      documents: detail.documents.map((d) => ({
        fileName: d.fileName,
        validationState: d.validationState,
        validatedBy: d.validatedBy,
        aiProposal: d.analysis?.summary,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dossier-${detail.reference}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 space-y-6">
      {/* Header & Actor identity */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[#D8D5CD]">
        <div>
          <p className="text-xs text-[#6B6A65]">
            Validation humaine multi-acteurs · {session.role === 'admin' ? 'Administration' : 'Maître Jean-Marie'}
          </p>
          <h1 className="text-2xl sm:text-3xl font-display font-bold text-[#111111] mt-1">
            Dashboard Facilitateur &amp; Contrôle
          </h1>
        </div>

        <div className="flex gap-1 p-1 bg-white border border-[#D8D5CD] shrink-0" role="tablist" aria-label="Sections">
          {([
            ['dossiers', 'Dossiers'],
            ['propositions', 'Propositions'],
            ['vente', 'Ventes'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`px-4 py-2 text-xs font-semibold ${view === id ? 'bg-[#111111] text-white' : 'text-[#111111] hover:bg-[#F3F2EE]'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {view === 'propositions' ? (
        <HermesConsole session={session} cases={cases} />
      ) : view === 'vente' ? (
        <SaleTrackingPanel session={session} cases={cases} />
      ) : (
        <>
      {/* Axis-style At-a-Glance KPI strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 bg-white border border-[#D8D5CD] divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DC]">
        <div className="p-4">
          <p className="text-xs text-[#6B6A65]">Nouveaux</p>
          <p className="mt-1 text-2xl font-display font-bold tabular-nums">{stats.nouveaux}</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#6B6A65]">En cours</p>
          <p className="mt-1 text-2xl font-display font-bold tabular-nums">{stats.enCours}</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#6B6A65]">Complets (100 %)</p>
          <p className="mt-1 text-2xl font-display font-bold text-[#16A34A] tabular-nums">{stats.complets}</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#6B6A65]">Bloqués</p>
          <p className="mt-1 text-2xl font-display font-bold text-[#DC2626] tabular-nums">{stats.bloques}</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#6B6A65]">Exceptions</p>
          <p className="mt-1 text-2xl font-display font-bold text-[#D97706] tabular-nums">{stats.exceptionsIa}</p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#6B6A65]">Transmis</p>
          <p className="mt-1 text-2xl font-display font-bold text-[#1E8BFF] tabular-nums">{stats.transmis}</p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-white border border-[#D8D5CD] w-fit">
        {[
          { id: 'all', label: `Tous (${cases.length})` },
          { id: 'exceptions', label: `À vérifier (${cases.filter((c) => c.exceptionCount > 0).length})` },
          { id: 'blocked', label: `Bloqués (${stats.bloques})` },
          { id: 'ready', label: 'Prêts' },
          { id: 'transmitted', label: `Transmis (${stats.transmis})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilterTab(tab.id as typeof filterTab)}
            className={`px-3.5 py-1.5 text-xs font-medium transition-colors ${
              filterTab === tab.id ? 'bg-[#111111] text-white' : 'text-[#4A4945] hover:text-[#111111]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Main Split: Case Table + Active Facilitation Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-[#D8D5CD] divide-y divide-[#E5E3DC]">
          {filteredCases.map((c) => {
            const active = selectedCase?.id === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCase(c.id)}
                className={`w-full text-left p-4 transition-colors ${
                  active ? 'bg-[#F3F2EE]' : 'hover:bg-[#FAF9F6]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-[#6B6A65]">{c.reference}</span>
                  <span className="text-xs font-semibold tabular-nums text-[#111111]">
                    {c.completenessScore} %
                  </span>
                </div>
                <p className="mt-1 text-sm font-semibold text-[#111111]">{c.title}</p>
                <p className="mt-1 text-xs text-[#4A4945]">
                  {c.ownerName} · {c.territory} · {c.workflowStage}
                </p>
                {c.exceptionCount > 0 && (
                  <p className="mt-1.5 text-xs font-semibold text-[#DC2626] flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>{c.exceptionCount} exception(s) à vérifier</span>
                  </p>
                )}
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-7 space-y-6">
          {selectedCase ? (
            <>
              <div className="bg-white border border-[#D8D5CD] p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#E5E3DC]">
                  <div>
                    <p className="font-mono text-xs text-[#6B6A65]">{selectedCase.reference}</p>
                    <h2 className="text-xl font-display font-bold text-[#111111] mt-1">
                      {selectedCase.title}
                    </h2>
                    <p className="text-xs text-[#4A4945] mt-1">
                      Demandeur : {selectedCase.ownerName} ({selectedCase.ownerEmail}) · {selectedCase.heirCount} héritier(s)
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleSendReminder}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#FAF9F6] border border-[#D8D5CD] hover:border-[#111111] text-xs font-semibold"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      <span>Envoyer relance</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => exportDossierPackage(selectedCase)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#111111] text-white hover:bg-[#FF5A44] text-xs font-semibold"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Exporter synthèse</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDossierPdf(selectedCase)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#111111] hover:bg-[#F3F2EE] text-xs font-semibold"
                    >
                      <FileCheck2 className="w-3.5 h-3.5" />
                      <span>Générer le dossier PDF</span>
                    </button>
                  </div>
                </div>

                {actionFeedback && (
                  <p className="text-xs text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] px-3 py-2">
                    {actionFeedback}
                  </p>
                )}
                {actionError && (
                  <p role="alert" className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] px-3 py-2">
                    {actionError}
                  </p>
                )}

                {/* Documents & Human Validation */}
                <div>
                  <h3 className="text-sm font-display font-bold text-[#111111] mb-3">
                    Contrôle des documents &amp; file « À vérifier »
                  </h3>
                  <div className="divide-y divide-[#E5E3DC] border border-[#E5E3DC]">
                    {selectedCase.documents.map((doc) => (
                      <div key={doc.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-[#111111]">{doc.fileName}</p>
                          <p className="text-xs text-[#4A4945]">
                            PROPOSITION : {doc.analysis?.proposedDocType || 'Document'} · Confiance {doc.analysis ? Math.round(doc.analysis.confidence * 100) : 0} %
                          </p>
                          {doc.analysis?.hasException && doc.analysis.exceptionReason && (
                            <p className="text-xs font-semibold text-[#DC2626]">
                              Exception : {doc.analysis.exceptionReason}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {doc.validationState === 'HUMAN_VALIDATED' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16A34A]">
                              <CheckCircle2 className="w-4 h-4" />
                              <span>Validé ({doc.validatedBy === 'M432HZ_SUPPORT' ? 'Administration' : 'Maître JM'})</span>
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleValidateDoc(doc.id, 'HUMAN_VALIDATED')}
                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#16A34A] text-white text-xs font-semibold hover:opacity-90"
                              >
                                <FileCheck2 className="w-3.5 h-3.5" />
                                <span>Valider</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleValidateDoc(doc.id, 'REJECTED')}
                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-[#DC2626] text-[#DC2626] text-xs font-semibold hover:bg-[#FEF2F2]"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Refuser</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Transmission & Post-Transmission Tracking */}
              <div className="bg-white border border-[#D8D5CD] p-6 space-y-5">
                <h3 className="text-base font-display font-bold text-[#111111]">
                  Dossier prêt à transmettre &amp; suivi post-transmission
                </h3>

                {(() => {
                  const readiness = evaluateTransmissionReadiness(selectedCase);
                  if (readiness.ready) {
                    return (
                      <p className="text-xs text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] px-3 py-2">
                        Contrôle de complétude conforme ({readiness.requiredValidated}/{readiness.requiredTotal} pièces obligatoires validées humainement). Transmission autorisée.
                      </p>
                    );
                  }
                  return (
                    <div className="text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 space-y-1">
                      <p className="font-semibold">
                        Transmission verrouillée tant que les conditions ne sont pas réunies :
                      </p>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {readiness.reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  );
                })()}

                <form onSubmit={handleTransmit} className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-5 border-b border-[#E5E3DC]">
                  <div>
                    <label htmlFor="trans-recipient" className="block text-xs font-medium text-[#111111]">
                      Professionnel destinataire
                    </label>
                    <input
                      id="trans-recipient"
                      type="text"
                      required
                      value={recipientName}
                      onChange={(e) => setRecipientName(e.target.value)}
                      className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="trans-type" className="block text-xs font-medium text-[#111111]">
                      Qualité
                    </label>
                    <select
                      id="trans-type"
                      value={recipientType}
                      onChange={(e) => setRecipientType(e.target.value as typeof recipientType)}
                      className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-xs"
                    >
                      <option value="Notaire">Notaire</option>
                      <option value="Professionnel du patrimoine">Professionnel du patrimoine</option>
                      <option value="Autre professionnel compétent">Autre professionnel compétent</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="trans-email" className="block text-xs font-medium text-[#111111]">
                      Email de transmission sécurisée
                    </label>
                    <input
                      id="trans-email"
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="trans-notes" className="block text-xs font-medium text-[#111111]">
                      Notes du facilitateur
                    </label>
                    <input
                      id="trans-notes"
                      type="text"
                      value={facilitatorNotes}
                      onChange={(e) => setFacilitatorNotes(e.target.value)}
                      placeholder="Synthèse ou réserve à signaler..."
                      className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-between pt-2">
                    <span className="text-xs text-[#6B6A65]">
                      La transmission génère un paquet structuré ; elle ne vaut pas acceptation automatique par le notaire.
                    </span>
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1E8BFF] text-white text-xs font-semibold hover:bg-[#111111] transition-colors whitespace-nowrap shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Transmettre le dossier</span>
                    </button>
                  </div>
                </form>

                {selectedCase.transmissions.length > 0 && (
                  <div className="space-y-4">
                    {selectedCase.transmissions.map((t) => (
                      <div key={t.id} className="border border-[#E5E3DC] p-4 space-y-3 bg-[#FAF9F6]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-[#111111]">
                              {t.recipientName} ({t.recipientType})
                            </p>
                            <p className="text-xs text-[#4A4945]">{t.packageSummary}</p>
                            {t.saleValidationState && t.saleValidationState !== 'NONE' && (
                              <p className="text-[11px] font-mono text-[#166534] mt-1">
                                Preuve vente : {t.saleValidationState} {t.saleProofType ? `· ${t.saleProofType}` : ''}{' '}
                                {t.saleProofReference ? `(${t.saleProofReference})` : ''}
                              </p>
                            )}
                          </div>
                          <span className="font-mono text-xs font-semibold text-[#1E8BFF]">
                            {t.status}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-[#E5E3DC]">
                          <select
                            aria-label="Type de justificatif de vente"
                            value={saleProofType}
                            onChange={(e) => setSaleProofType(e.target.value as SaleProofType)}
                            className="border border-[#D8D5CD] bg-white px-2.5 py-1.5 text-xs"
                          >
                            <option value="ATTESTATION_NOTARIALE">Attestation notariale</option>
                            <option value="ACTE_AUTHENTIQUE_REF">Réf. acte authentique</option>
                            <option value="COMPROMIS_SIGNE_REITERATION">Compromis + réitération</option>
                            <option value="RELEVE_SPF">Relevé SPF</option>
                          </select>
                          <input
                            type="text"
                            placeholder="Réf. structurée (ex. NOT-971-2026-441)"
                            value={saleProof}
                            onChange={(e) => setSaleProof(e.target.value)}
                            className="border border-[#D8D5CD] bg-white px-2.5 py-1.5 text-xs"
                          />
                          <select
                            aria-label="Document justificatif validé"
                            value={saleProofDocId}
                            onChange={(e) => setSaleProofDocId(e.target.value)}
                            className="border border-[#D8D5CD] bg-white px-2.5 py-1.5 text-xs"
                          >
                            <option value="">Document justificatif validé (requis pour vente)</option>
                            {selectedCase.documents
                              .filter((d) => d.validationState === 'HUMAN_VALIDATED')
                              .map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.fileName}
                                </option>
                              ))}
                          </select>
                          <select
                            aria-label="Changer le statut post-transmission"
                            value={t.status}
                            onChange={(e) => handleStatusChange(t.id, e.target.value as TransmissionStatus)}
                            className="border border-[#D8D5CD] bg-white px-2.5 py-1.5 text-xs font-medium"
                          >
                            {TRANSMISSION_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="bg-white border border-[#D8D5CD] p-8 text-sm text-[#6B6A65]">
              Sélectionnez un dossier dans la liste pour vérifier les exceptions, valider les pièces ou déclencher la transmission.
            </div>
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
}
