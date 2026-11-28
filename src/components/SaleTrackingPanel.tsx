import { useCallback, useEffect, useState } from 'react';
import { Check, ListChecks, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import type { CaseSummary, SaleTrackingResponse, UserSession } from '../shared/types';

interface SaleTrackingPanelProps {
  session: UserSession;
  cases: CaseSummary[];
}

const KIND_LABEL: Record<string, string> = {
  DPE: 'DPE',
  AMIANTE: 'Amiante',
  PLOMB: 'Plomb',
  ELECTRICITE: 'Électricité',
  GAZ: 'Gaz',
  TERMITES: 'Termites',
  ERP: 'État des risques (ERP)',
  PRET: 'Obtention du prêt',
  PURGE_PREEMPTION: 'Purge du droit de préemption',
  URBANISME: 'Urbanisme',
  AUTRE: 'Autre condition',
  COMPROMIS: 'Compromis',
  SIGNATURE_ACTE: 'Signature de l’acte',
};

const DIAG_STATE: Record<string, { label: string; tone: string }> = {
  OK: { label: 'Valide', tone: 'text-[#16A34A]' },
  EXPIRED: { label: 'Expiré', tone: 'text-[#DC2626]' },
  MISSING: { label: 'Manquant', tone: 'text-[#DC2626]' },
  REJECTED: { label: 'Refusé', tone: 'text-[#DC2626]' },
};

const DUE_STATE: Record<string, { label: string; tone: string }> = {
  OVERDUE: { label: 'En retard', tone: 'text-[#DC2626]' },
  DUE_SOON: { label: 'Échéance proche', tone: 'text-[#B45309]' },
  ON_TRACK: { label: 'Dans les délais', tone: 'text-[#16A34A]' },
  DONE: { label: 'Réalisé', tone: 'text-[#16A34A]' },
  CLOSED: { label: 'Clôturée', tone: 'text-[#6B6A65]' },
  FAILED: { label: 'Échec', tone: 'text-[#DC2626]' },
};

const CONDITION_KINDS = ['PRET', 'PURGE_PREEMPTION', 'URBANISME', 'AUTRE'] as const;
const MILESTONE_KINDS = ['COMPROMIS', 'SIGNATURE_ACTE'] as const;

const fmt = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC' });

/**
 * Suivi d'une vente : les états (expiré, en retard) sont calculés par le serveur ; cet écran ne calcule
 * aucune date. Il permet seulement de marquer un diagnostic comme reçu ou refusé.
 */
export function SaleTrackingPanel({ session, cases }: SaleTrackingPanelProps) {
  const ventes = cases.filter((c) => c.caseType === 'vente');
  const [caseId, setCaseId] = useState<string>(ventes[0]?.id ?? '');
  const [data, setData] = useState<SaleTrackingResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [validUntil, setValidUntil] = useState<Record<string, string>>({});
  const [condForm, setCondForm] = useState<{ kind: string; dueDate: string }>({ kind: 'PRET', dueDate: '' });
  const [mileForm, setMileForm] = useState<{ kind: string; dueDate: string }>({ kind: 'COMPROMIS', dueDate: '' });
  const [feedback, setFeedback] = useState<string | null>(null);
  const [closeDate, setCloseDate] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<{ kind: 'condition' | 'milestone'; id: string; dueDate: string; closedAt: string } | null>(null);

  const load = useCallback(async () => {
    if (!caseId) return;
    try {
      setData(await api.getSaleTracking(caseId, session.token));
      setError(null);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : 'Chargement impossible.');
    }
  }, [caseId, session.token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run<T extends SaleTrackingResponse>(action: () => Promise<T>, successMessage?: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      setData(await action());
      if (successMessage) setFeedback(successMessage);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action impossible.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addCondition(e: React.FormEvent) {
    e.preventDefault();
    if (!condForm.dueDate) return;
    if (await run(() => api.createSaleCondition(caseId, condForm, session.token), 'Condition suspensive ajoutée.')) {
      setCondForm((f) => ({ ...f, dueDate: '' }));
    }
  }

  async function addMilestone(e: React.FormEvent) {
    e.preventDefault();
    if (!mileForm.dueDate || !mileKind) return;
    if (await run(() => api.createSaleMilestone(caseId, { kind: mileKind, dueDate: mileForm.dueDate }, session.token), 'Jalon ajouté.')) {
      setMileForm((f) => ({ ...f, dueDate: '' }));
    }
  }

  async function resolveCondition(id: string, status: 'FULFILLED' | 'FAILED') {
    const resolvedAt = closeDate[id] ?? data?.today ?? '';
    if (!resolvedAt) return;
    await run(() => api.resolveSaleCondition(caseId, id, { status, resolvedAt }, session.token), status === 'FULFILLED' ? 'Condition marquée levée.' : 'Condition marquée échouée.');
  }

  async function completeMilestone(id: string) {
    const doneAt = closeDate[id] ?? data?.today ?? '';
    if (!doneAt) return;
    await run(() => api.completeSaleMilestone(caseId, id, { doneAt }, session.token), 'Jalon marqué réalisé.');
  }

  async function resetDiagnostic(id: string) {
    await run(() => api.setDiagnosticStatus(caseId, id, { status: 'MISSING' }, session.token), 'Diagnostic remis à « manquant ».');
  }

  async function reopenCondition(id: string) {
    await run(() => api.reopenSaleCondition(caseId, id, session.token), 'Condition rouverte : elle est de nouveau en cours.');
  }

  async function reopenMilestone(id: string) {
    await run(() => api.reopenSaleMilestone(caseId, id, session.token), 'Jalon rouvert : il n’est plus marqué réalisé.');
  }

  // Suppression définitive : confirmation explicite ; les valeurs restent dans le journal d'audit.
  async function deleteItem(kind: 'condition' | 'milestone', id: string) {
    const label = kind === 'condition' ? 'cette condition suspensive' : 'ce jalon';
    if (!window.confirm(`Supprimer ${label} ? La suppression est définitive (les valeurs restent dans le journal d’audit).`)) return;
    if (edit?.id === id) setEdit(null);
    await run(
      () => (kind === 'condition' ? api.deleteSaleCondition(caseId, id, session.token) : api.deleteSaleMilestone(caseId, id, session.token)),
      kind === 'condition' ? 'Condition supprimée.' : 'Jalon supprimé.'
    );
  }

  async function saveDates(e: React.FormEvent) {
    e.preventDefault();
    if (!edit || !data) return;
    const original = edit.kind === 'condition' ? data.conditions.find((c) => c.id === edit.id) : data.milestones.find((m) => m.id === edit.id);
    if (!original) return;
    const originalClosed = edit.kind === 'condition' ? (original as typeof data.conditions[number]).resolvedAt : (original as typeof data.milestones[number]).doneAt;
    // Seuls les champs réellement modifiés sont envoyés.
    const dueDate = edit.dueDate && edit.dueDate !== original.dueDate ? edit.dueDate : undefined;
    const closedAt = originalClosed && edit.closedAt && edit.closedAt !== originalClosed ? edit.closedAt : undefined;
    if (!dueDate && !closedAt) {
      setEdit(null);
      return;
    }
    const ok =
      edit.kind === 'condition'
        ? await run(() => api.updateSaleConditionDates(caseId, edit.id, { dueDate, resolvedAt: closedAt }, session.token), 'Dates de la condition corrigées.')
        : await run(() => api.updateSaleMilestoneDates(caseId, edit.id, { dueDate, doneAt: closedAt }, session.token), 'Dates du jalon corrigées.');
    if (ok) setEdit(null);
  }

  if (ventes.length === 0) {
    return <div className="bg-white border border-[#D8D5CD] p-8 text-sm text-[#6B6A65]">Aucun dossier de type vente.</div>;
  }

  // Un seul jalon par type et par dossier : on ne propose que les types pas encore enregistrés.
  const availableMilestoneKinds: string[] = MILESTONE_KINDS.filter((k) => !data?.milestones.some((m) => m.kind === k));
  const mileKind = availableMilestoneKinds.includes(mileForm.kind) ? mileForm.kind : (availableMilestoneKinds[0] ?? '');

  const propertyLabel = (id: string) => data?.properties?.find((p) => p.id === id)?.label ?? 'Bien';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="sale-case" className="text-xs font-semibold text-[#111111]">Dossier de vente</label>
        <select
          id="sale-case"
          value={caseId}
          onChange={(e) => setCaseId(e.target.value)}
          className="px-3 py-2 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none"
        >
          {ventes.map((c) => (
            <option key={c.id} value={c.id}>{c.reference} · {c.title}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => api.initSaleTracking(caseId, session.token))}
          className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#D8D5CD] hover:border-[#111111] text-xs font-semibold text-[#111111] disabled:opacity-50"
        >
          <ListChecks className="w-4 h-4" /> Initialiser les diagnostics standard
        </button>
      </div>
      <p className="text-xs text-[#6B6A65]">
        Liste standard métropolitaine (à adapter aux DOM-TOM). Les états et retards sont calculés par le serveur. La saisie reste la vôtre.
      </p>

      {error && <div role="alert" className="p-3 bg-white border border-[#DC2626] text-xs text-[#DC2626]">{error}</div>}
      {feedback && <div role="status" className="p-3 bg-white border border-[#16A34A] text-xs text-[#16A34A]">{feedback}</div>}

      {data && (
        <>
          <section aria-labelledby="diag-title" className="bg-white border border-[#D8D5CD] p-4 space-y-3">
            <h2 id="diag-title" className="text-sm font-display font-bold text-[#111111]">Diagnostics</h2>
            {data.diagnostics.length === 0 ? (
              <p className="text-xs text-[#6B6A65]">Aucun diagnostic suivi. Utilisez « Initialiser les diagnostics standard ».</p>
            ) : (
              <ul className="divide-y divide-[#E5E3DC]">
                {data.diagnostics.map((d) => (
                  <li key={d.id} className="py-2 flex flex-col md:flex-row md:items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-[#111111]">{KIND_LABEL[d.kind] ?? d.kind} <span className="font-normal text-[#6B6A65]">· {propertyLabel(d.propertyId)}</span></p>
                      <p className={`text-xs ${DIAG_STATE[d.state].tone}`}>
                        {DIAG_STATE[d.state].label}
                        {d.validUntil ? ` · valable jusqu’au ${fmt(d.validUntil)}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="sr-only" htmlFor={`valid-${d.id}`}>Valable jusqu’au</label>
                      <input
                        id={`valid-${d.id}`}
                        type="date"
                        value={validUntil[d.id] ?? ''}
                        onChange={(e) => setValidUntil((v) => ({ ...v, [d.id]: e.target.value }))}
                        className="px-2 py-1.5 text-xs border border-[#D8D5CD] focus:border-[#111111] outline-none"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => api.setDiagnosticStatus(caseId, d.id, { status: 'RECEIVED', ...(validUntil[d.id] ? { validUntil: validUntil[d.id] } : {}) }, session.token))}
                        className="flex items-center gap-1 px-3 py-1.5 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" /> Reçu
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => api.setDiagnosticStatus(caseId, d.id, { status: 'REJECTED' }, session.token))}
                        className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#111111] text-[#111111] text-xs font-semibold hover:bg-[#F3F2EE] disabled:opacity-50"
                      >
                        <X className="w-3.5 h-3.5" /> Refusé
                      </button>
                      {d.status !== 'MISSING' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => resetDiagnostic(d.id)}
                          className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#4A4945] underline underline-offset-4 hover:text-[#111111] disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Remettre à manquant
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="cond-title" className="bg-white border border-[#D8D5CD] p-4 space-y-3">
            <h2 id="cond-title" className="text-sm font-display font-bold text-[#111111]">Conditions suspensives</h2>
            {data.conditions.length === 0 ? (
              <p className="text-xs text-[#6B6A65]">Aucune condition suspensive enregistrée.</p>
            ) : (
              <ul className="divide-y divide-[#E5E3DC]">
                {data.conditions.map((c) => (
                  <li key={c.id} className="py-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#111111]">{KIND_LABEL[c.kind] ?? c.kind}</p>
                      <p className="text-xs text-[#4A4945]">
                        Échéance {fmt(c.dueDate)} ·{' '}
                        <span className={DUE_STATE[c.state].tone}>
                          {c.status === 'FULFILLED' ? 'Levée' : c.status === 'WAIVED' ? 'Renoncée' : c.status === 'FAILED' ? 'Échouée' : DUE_STATE[c.state].label}
                          {c.resolvedAt ? ` le ${fmt(c.resolvedAt)}` : ''}
                          {c.state === 'OVERDUE' ? ` (${c.daysOverdue} j)` : c.state === 'DUE_SOON' ? ` (dans ${c.daysUntilDue} j)` : ''}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {c.status === 'PENDING' && (
                        <>
                          <label className="sr-only" htmlFor={`close-${c.id}`}>Date de réalisation</label>
                          <input
                            id={`close-${c.id}`}
                            type="date"
                            max={data.today}
                            value={closeDate[c.id] ?? data.today}
                            onChange={(e) => setCloseDate((v) => ({ ...v, [c.id]: e.target.value }))}
                            className="px-2 py-1.5 text-xs border border-[#D8D5CD] focus:border-[#111111] outline-none"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => resolveCondition(c.id, 'FULFILLED')}
                            className="flex items-center gap-1 px-3 py-1.5 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" /> Levée
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => resolveCondition(c.id, 'FAILED')}
                            className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#111111] text-[#111111] text-xs font-semibold hover:bg-[#F3F2EE] disabled:opacity-50"
                          >
                            <X className="w-3.5 h-3.5" /> Échouée
                          </button>
                        </>
                      )}
                      {c.status !== 'PENDING' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => reopenCondition(c.id)}
                          className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#111111] text-[#111111] text-xs font-semibold hover:bg-[#F3F2EE] disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Rouvrir
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEdit(edit?.id === c.id ? null : { kind: 'condition', id: c.id, dueDate: c.dueDate, closedAt: c.resolvedAt ?? '' })}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#4A4945] underline underline-offset-4 hover:text-[#111111]"
                      >
                        <Pencil className="w-3.5 h-3.5" /> Corriger les dates
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => deleteItem('condition', c.id)}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#DC2626] underline underline-offset-4 hover:text-[#991B1B] disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Supprimer
                      </button>
                    </div>
                    {edit?.id === c.id && (
                      <form onSubmit={saveDates} className="flex flex-wrap items-end gap-2 p-3 bg-[#F3F2EE] border border-[#E5E3DC]">
                        <div>
                          <label htmlFor={`edit-due-${c.id}`} className="block text-xs font-semibold text-[#111111] mb-1">Échéance</label>
                          <input id={`edit-due-${c.id}`} type="date" required value={edit.dueDate} onChange={(e) => setEdit({ ...edit, dueDate: e.target.value })} className="px-2 py-1.5 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none" />
                        </div>
                        {c.resolvedAt && (
                          <div>
                            <label htmlFor={`edit-closed-${c.id}`} className="block text-xs font-semibold text-[#111111] mb-1">Date de clôture</label>
                            <input id={`edit-closed-${c.id}`} type="date" required max={data.today} value={edit.closedAt} onChange={(e) => setEdit({ ...edit, closedAt: e.target.value })} className="px-2 py-1.5 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none" />
                          </div>
                        )}
                        <button type="submit" disabled={busy} className="px-4 py-1.5 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50">Enregistrer</button>
                        <button type="button" onClick={() => setEdit(null)} className="px-3 py-1.5 text-xs font-semibold text-[#4A4945] underline underline-offset-4">Annuler</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={addCondition} className="flex flex-wrap items-end gap-2 pt-3 border-t border-[#E5E3DC]">
              <div>
                <label htmlFor="cond-kind" className="block text-xs font-semibold text-[#111111] mb-1">Type de condition</label>
                <select
                  id="cond-kind"
                  value={condForm.kind}
                  onChange={(e) => setCondForm((f) => ({ ...f, kind: e.target.value }))}
                  className="px-3 py-2 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none"
                >
                  {CONDITION_KINDS.map((k) => (
                    <option key={k} value={k}>{KIND_LABEL[k]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="cond-date" className="block text-xs font-semibold text-[#111111] mb-1">Échéance</label>
                <input
                  id="cond-date"
                  type="date"
                  required
                  value={condForm.dueDate}
                  onChange={(e) => setCondForm((f) => ({ ...f, dueDate: e.target.value }))}
                  className="px-3 py-2 text-xs border border-[#D8D5CD] focus:border-[#111111] outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busy || !condForm.dueDate}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50"
              >
                <Plus className="w-4 h-4" /> Ajouter la condition
              </button>
            </form>
          </section>

          <section aria-labelledby="mile-title" className="bg-white border border-[#D8D5CD] p-4 space-y-3">
            <h2 id="mile-title" className="text-sm font-display font-bold text-[#111111]">Jalons</h2>
            {data.milestones.length === 0 ? (
              <p className="text-xs text-[#6B6A65]">Aucun jalon enregistré.</p>
            ) : (
              <ul className="divide-y divide-[#E5E3DC]">
                {data.milestones.map((m) => (
                  <li key={m.id} className="py-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#111111]">{KIND_LABEL[m.kind] ?? m.kind}</p>
                      <p className="text-xs text-[#4A4945]">
                        Échéance {fmt(m.dueDate)} ·{' '}
                        <span className={DUE_STATE[m.state].tone}>
                          {m.doneAt ? `Réalisé le ${fmt(m.doneAt)}` : DUE_STATE[m.state].label}
                          {m.state === 'OVERDUE' ? ` (${m.daysOverdue} j)` : m.state === 'DUE_SOON' ? ` (dans ${m.daysUntilDue} j)` : ''}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!m.doneAt && (
                        <>
                          <label className="sr-only" htmlFor={`done-${m.id}`}>Date effective</label>
                          <input
                            id={`done-${m.id}`}
                            type="date"
                            max={data.today}
                            value={closeDate[m.id] ?? data.today}
                            onChange={(e) => setCloseDate((v) => ({ ...v, [m.id]: e.target.value }))}
                            className="px-2 py-1.5 text-xs border border-[#D8D5CD] focus:border-[#111111] outline-none"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => completeMilestone(m.id)}
                            className="flex items-center gap-1 px-3 py-1.5 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" /> Réalisé
                          </button>
                        </>
                      )}
                      {m.doneAt && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => reopenMilestone(m.id)}
                          className="flex items-center gap-1 px-3 py-1.5 bg-white border border-[#111111] text-[#111111] text-xs font-semibold hover:bg-[#F3F2EE] disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Rouvrir
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEdit(edit?.id === m.id ? null : { kind: 'milestone', id: m.id, dueDate: m.dueDate, closedAt: m.doneAt ?? '' })}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#4A4945] underline underline-offset-4 hover:text-[#111111]"
                      >
                        <Pencil className="w-3.5 h-3.5" /> Corriger les dates
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => deleteItem('milestone', m.id)}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#DC2626] underline underline-offset-4 hover:text-[#991B1B] disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Supprimer
                      </button>
                    </div>
                    {edit?.id === m.id && (
                      <form onSubmit={saveDates} className="flex flex-wrap items-end gap-2 p-3 bg-[#F3F2EE] border border-[#E5E3DC]">
                        <div>
                          <label htmlFor={`edit-mdue-${m.id}`} className="block text-xs font-semibold text-[#111111] mb-1">Échéance</label>
                          <input id={`edit-mdue-${m.id}`} type="date" required value={edit.dueDate} onChange={(e) => setEdit({ ...edit, dueDate: e.target.value })} className="px-2 py-1.5 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none" />
                        </div>
                        {m.doneAt && (
                          <div>
                            <label htmlFor={`edit-mdone-${m.id}`} className="block text-xs font-semibold text-[#111111] mb-1">Date de réalisation</label>
                            <input id={`edit-mdone-${m.id}`} type="date" required max={data.today} value={edit.closedAt} onChange={(e) => setEdit({ ...edit, closedAt: e.target.value })} className="px-2 py-1.5 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none" />
                          </div>
                        )}
                        <button type="submit" disabled={busy} className="px-4 py-1.5 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50">Enregistrer</button>
                        <button type="button" onClick={() => setEdit(null)} className="px-3 py-1.5 text-xs font-semibold text-[#4A4945] underline underline-offset-4">Annuler</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {availableMilestoneKinds.length === 0 ? (
              <p className="text-xs text-[#6B6A65] pt-3 border-t border-[#E5E3DC]">Tous les types de jalons sont enregistrés.</p>
            ) : (
              <form onSubmit={addMilestone} className="flex flex-wrap items-end gap-2 pt-3 border-t border-[#E5E3DC]">
                <div>
                  <label htmlFor="mile-kind" className="block text-xs font-semibold text-[#111111] mb-1">Type de jalon</label>
                  <select
                    id="mile-kind"
                    value={mileKind}
                    onChange={(e) => setMileForm((f) => ({ ...f, kind: e.target.value }))}
                    className="px-3 py-2 text-xs border border-[#D8D5CD] bg-white focus:border-[#111111] outline-none"
                  >
                    {availableMilestoneKinds.map((k) => (
                      <option key={k} value={k}>{KIND_LABEL[k]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="mile-date" className="block text-xs font-semibold text-[#111111] mb-1">Date prévue</label>
                  <input
                    id="mile-date"
                    type="date"
                    required
                    value={mileForm.dueDate}
                    onChange={(e) => setMileForm((f) => ({ ...f, dueDate: e.target.value }))}
                    className="px-3 py-2 text-xs border border-[#D8D5CD] focus:border-[#111111] outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !mileForm.dueDate}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" /> Ajouter le jalon
                </button>
              </form>
            )}
          </section>
        </>
      )}
    </div>
  );
}
