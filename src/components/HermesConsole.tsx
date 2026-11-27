import { useCallback, useEffect, useState } from 'react';
import { Check, FileCheck2, OctagonX, X } from 'lucide-react';
import { api } from '../api/client';
import type { CaseSummary, Proposition, PropositionType, UserSession } from '../shared/types';

interface HermesConsoleProps {
  session: UserSession;
  cases: CaseSummary[];
  onChanged?: () => void;
}

const TYPE_LABEL: Record<PropositionType, string> = {
  REMINDER: 'Relance à l’héritier',
  CHECKLIST_REVIEW: 'Revue de checklist',
  DOCUMENT_FLAG: 'Pièce à vérifier',
  READY_FOR_INSTRUCTION: 'Dossier prêt à instruire',
  BLOCKER_FLAG: 'Blocage signalé',
  DIAGNOSTIC_ALERT: 'Diagnostic à traiter',
  DEADLINE_ALERT: 'Échéance en retard',
};

const BLOCKER_LABEL: Record<string, string> = {
  HEIR_UNREACHABLE: 'Héritier injoignable',
  CONFLICTING_DOCS: 'Pièces contradictoires',
  EXCEPTION_UNRESOLVED: 'Exception non résolue',
  MISSING_IDENTITY: 'Identité non établie',
};

const FINDING_LABEL: Record<string, string> = {
  MISSING_REQUIRED: 'Pièces obligatoires manquantes',
  EXCEPTION_PENDING: 'Exceptions en attente de contrôle',
  LOW_COMPLETENESS: 'Complétude faible',
  CASE_BLOCKED: 'Dossier bloqué',
};

const REASON_LABEL: Record<string, string> = {
  SUSPECT_TYPE: 'Type de pièce douteux',
  UNREADABLE: 'Pièce illisible',
  MISMATCH: 'Incohérence avec une autre pièce',
};

const STATUS_LABEL: Record<Proposition['status'], string> = {
  PROPOSED: 'En attente',
  APPROVED: 'Approuvée (en attente d’exécution)',
  EXECUTED: 'Exécutée',
  REJECTED: 'Rejetée',
  FAILED: 'Échec',
};

function describe(p: Proposition): string {
  const payload = p.payload;
  if (p.actionType === 'REMINDER') {
    const n = Array.isArray(payload.requirementCodes) ? payload.requirementCodes.length : 0;
    return `Message de rappel à l’héritier pour ${n} pièce(s) manquante(s). Texte fixe, envoyé seulement après votre accord.`;
  }
  if (p.actionType === 'CHECKLIST_REVIEW') {
    const f = Array.isArray(payload.findings) ? payload.findings.map((x) => FINDING_LABEL[String(x)] ?? String(x)) : [];
    return `Constats : ${f.join(', ') || '—'}. Aucune modification du dossier.`;
  }
  if (p.actionType === 'READY_FOR_INSTRUCTION') {
    return 'Dossier prêt à instruire : veuillez générer et viser le PDF. L’approbation prend acte de la proposition ; le visa et la transmission restent vos décisions.';
  }
  if (p.actionType === 'BLOCKER_FLAG') {
    const r = BLOCKER_LABEL[String(payload.reason)] ?? String(payload.reason ?? '—');
    return `Blocage signalé : ${r}. L’approbation prend acte du signalement ; le dossier n’est pas modifié.`;
  }
  if (p.actionType === 'DIAGNOSTIC_ALERT') {
    const state = { MISSING: 'manquant', REJECTED: 'refusé', EXPIRED: 'expiré' }[String(payload.reason)] ?? String(payload.reason ?? '—');
    return `Diagnostic ${String(payload.kind ?? '—')} ${state}. L’approbation prend acte de l’alerte ; le suivi n’est pas modifié.`;
  }
  if (p.actionType === 'DEADLINE_ALERT') {
    const what = payload.itemType === 'MILESTONE' ? 'Jalon' : 'Condition suspensive';
    return `${what} ${String(payload.kind ?? '—')} en retard. L’approbation prend acte de l’alerte ; le suivi n’est pas modifié.`;
  }
  const reason = REASON_LABEL[String(payload.reason)] ?? String(payload.reason ?? '—');
  return `${reason}. Cette proposition ne valide ni ne rejette la pièce.`;
}

export function HermesConsole({ session, cases, onChanged }: HermesConsoleProps) {
  const [items, setItems] = useState<Proposition[]>([]);
  const [filter, setFilter] = useState<'PROPOSED' | 'ALL'>('PROPOSED');
  const [enabled, setEnabled] = useState(false);
  const [killSwitch, setKillSwitch] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await api.listPropositions(filter, session.token);
      setItems(res.propositions);
      setEnabled(res.enabled);
      setKillSwitch(res.killSwitch);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chargement impossible.');
    } finally {
      setLoading(false);
    }
  }, [filter, session.token]);

  useEffect(() => {
    void load();
  }, [load]);

  const caseLabel = (caseId: string) => {
    const c = cases.find((x) => x.id === caseId);
    return c ? `${c.reference} · ${c.title}` : caseId;
  };

  async function decide(p: Proposition, decision: 'approve' | 'reject') {
    setBusyId(p.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.decideProposition(p.id, decision, notes[p.id] ?? '', session.token);
      setFeedback(
        decision === 'reject'
          ? 'Proposition rejetée.'
          : res.executed
            ? 'Proposition approuvée et exécutée.'
            : 'Proposition approuvée. L’exécution reste en attente (automatisation désactivée ou arrêtée).'
      );
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action impossible.');
    } finally {
      setBusyId(null);
    }
  }

  async function generatePdf(caseId: string) {
    setError(null);
    setFeedback(null);
    try {
      await api.downloadDossierPdf(caseId, session.token);
      setFeedback('Dossier PDF généré. Le visa reste à apposer avant toute transmission.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Génération du dossier PDF impossible.');
    }
  }

  async function toggleKillSwitch() {
    setError(null);
    try {
      const res = await api.setAutomationKillSwitch(!killSwitch, session.token);
      setKillSwitch(res.killSwitch);
      setFeedback(res.killSwitch ? 'Automatisation arrêtée.' : 'Automatisation réactivée.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action impossible.');
    }
  }

  const status = killSwitch
    ? { text: 'Automatisation arrêtée', cls: 'border-[#DC2626] text-[#DC2626]' }
    : enabled
      ? { text: 'Automatisation active : propositions uniquement', cls: 'border-[#16A34A] text-[#16A34A]' }
      : { text: 'Automatisation désactivée', cls: 'border-[#D8D5CD] text-[#6B6A65]' };

  return (
    <section aria-label="Propositions" className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className={`px-3 py-2 bg-white border text-xs font-semibold ${status.cls}`}>{status.text}</div>
        <div className="flex items-center gap-3">
          <div className="flex gap-1 p-1 bg-white border border-[#D8D5CD]">
            {(['PROPOSED', 'ALL'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 text-xs font-semibold ${filter === f ? 'bg-[#111111] text-white' : 'text-[#111111] hover:bg-[#F3F2EE]'}`}
              >
                {f === 'PROPOSED' ? 'En attente' : 'Historique'}
              </button>
            ))}
          </div>
          {session.role === 'admin' && (
            <button
              type="button"
              onClick={toggleKillSwitch}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border ${killSwitch ? 'bg-[#16A34A] border-[#16A34A] text-white' : 'bg-white border-[#DC2626] text-[#DC2626] hover:bg-[#DC2626] hover:text-white'}`}
            >
              <OctagonX className="w-4 h-4" />
              {killSwitch ? 'Réactiver l’automatisation' : 'Arrêter l’automatisation'}
            </button>
          )}
        </div>
      </div>

      <p className="text-xs text-[#6B6A65]">
        Rien n’est envoyé ni modifié sans votre approbation. Les décisions juridiques, foncières et financières restent les vôtres.
      </p>

      {error && <div role="alert" className="p-3 bg-white border border-[#DC2626] text-xs text-[#DC2626]">{error}</div>}
      {feedback && <div role="status" className="p-3 bg-white border border-[#16A34A] text-xs text-[#16A34A]">{feedback}</div>}

      {loading ? (
        <div className="bg-white border border-[#D8D5CD] p-8 text-sm text-[#6B6A65]">Chargement…</div>
      ) : items.length === 0 ? (
        <div className="bg-white border border-[#D8D5CD] p-8 text-sm text-[#6B6A65]">
          {filter === 'PROPOSED' ? 'Aucune proposition en attente.' : 'Aucune proposition enregistrée.'}
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((p) => (
            <li key={p.id} className="bg-white border border-[#D8D5CD] p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-display font-bold text-[#111111]">{TYPE_LABEL[p.actionType]}</p>
                  <p className="text-xs text-[#6B6A65]">{caseLabel(p.caseId)}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs font-semibold text-[#111111]">{STATUS_LABEL[p.status]}</p>
                  <p className="text-xs text-[#6B6A65]">{new Date(p.proposedAt).toLocaleString('fr-FR')}</p>
                </div>
              </div>
              <p className="text-xs text-[#4A4945]">{describe(p)}</p>
              <button
                type="button"
                onClick={() => generatePdf(p.caseId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#D8D5CD] hover:border-[#111111] text-xs font-semibold text-[#111111]"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                Générer le dossier PDF
              </button>
              {p.error && <p className="text-xs text-[#DC2626]">{p.error}</p>}
              {p.decisionNote && <p className="text-xs text-[#6B6A65]">Note : {p.decisionNote}</p>}
              {p.status === 'PROPOSED' && (
                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <label className="sr-only" htmlFor={`note-${p.id}`}>Note (facultatif)</label>
                  <input
                    id={`note-${p.id}`}
                    type="text"
                    maxLength={500}
                    value={notes[p.id] ?? ''}
                    onChange={(e) => setNotes((n) => ({ ...n, [p.id]: e.target.value }))}
                    placeholder="Note (facultatif)"
                    className="flex-1 px-3 py-2 text-xs border border-[#D8D5CD] focus:border-[#111111] outline-none"
                  />
                  <button
                    type="button"
                    disabled={busyId === p.id}
                    onClick={() => decide(p, 'approve')}
                    className="flex items-center justify-center gap-1.5 px-4 py-2 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50"
                  >
                    <Check className="w-4 h-4" /> Approuver
                  </button>
                  <button
                    type="button"
                    disabled={busyId === p.id}
                    onClick={() => decide(p, 'reject')}
                    className="flex items-center justify-center gap-1.5 px-4 py-2 bg-white border border-[#111111] text-[#111111] text-xs font-semibold hover:bg-[#F3F2EE] disabled:opacity-50"
                  >
                    <X className="w-4 h-4" /> Rejeter
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
