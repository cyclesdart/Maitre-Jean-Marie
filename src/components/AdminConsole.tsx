import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, Plus, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import type { FeatureTruthStatus, MediaArticle, MediaEditorialStatus, MediaVideo, ScaleSimulationRow, UserSession } from '../shared/types';

const ARTICLE_NEXT_STATUSES: Record<MediaEditorialStatus, MediaEditorialStatus[]> = {
  BROUILLON: ['EN_REVUE'],
  EN_REVUE: ['VALIDÉ', 'BROUILLON'],
  VALIDÉ: ['PUBLIÉ', 'BROUILLON'],
  PUBLIÉ: ['ARCHIVÉ', 'EN_REVUE'],
  ARCHIVÉ: [],
};

const STATUS_LABELS: Record<MediaEditorialStatus, string> = {
  BROUILLON: 'Brouillon',
  EN_REVUE: 'En revue',
  VALIDÉ: 'Validé',
  PUBLIÉ: 'Publié',
  ARCHIVÉ: 'Archivé',
};

interface AdminConsoleProps {
  session: UserSession | null;
  onMediaUpdated: (articles: MediaArticle[]) => void;
}

interface InternalConsolePayload {
  remunerationConfig: {
    model_name: string;
    m432hz_percent: number;
    facilitator_percent: number;
    legal_validation_status: string;
    legal_disclaimer: string;
  };
  financialEvents: {
    id: string;
    event_label: string;
    status: string;
    gross_amount_eur: number;
    allocations: { recipient_entity: string; share_percent: number; amount_eur: number }[];
  }[];
  auditLogs: {
    id: string;
    actor_role: string;
    action: string;
    resource_type: string;
    created_at: string;
  }[];
  unitEconomics: {
    dossiersActifs: number;
    documentsParDossier: number;
    dossiersTransmis: number;
    tauxTransmissionPercent: number;
    cacEstimeEur: number;
    ltvHypothetiqueEur: number;
    coutMoyenDossierEur: number;
    coutIaMoyenEur: number;
    coutStockageMoyenEur: number;
    coutChatbotMoyenEur: number;
    coutVocalEstimeEur: number;
    revenuPotentielEur: number;
    revenuRealiseEur: number;
  };
  scaleSimulation: ScaleSimulationRow[];
}

const FEATURE_TRUTH_MATRIX: { module: string; status: FeatureTruthStatus; detail: string }[] = [
  { module: 'Parcours utilisateur gratuit + Diagnostic dynamique', status: 'FUNCTIONNEL', detail: 'Création dossier SQLite, checklist adaptée au territoire/type.' },
  { module: 'Dépôt PDF + Validation magic-bytes + OCR / Analyse automatique', status: 'FUNCTIONNEL', detail: 'Affichage PROPOSITION explicite, jamais certifié juridiquement.' },
  { module: 'Dashboard Facilitateur Maître Jean-Marie & Administration', status: 'FUNCTIONNEL', detail: 'File À vérifier, validation humaine multi-acteurs, relances.' },
  { module: 'Transmission structurée & Suivi post-transmission', status: 'FUNCTIONNEL', detail: 'Export JSON complet, statut VENTE RÉALISÉE conditionné à preuve.' },
  { module: 'Assistant d’orientation + protection contre les contenus piégés', status: 'FUNCTIONNEL', detail: 'RBAC strict, isolation 50/50, sources Média + Vidéos + Dossier.' },
  { module: 'Média (Articles, Vidéos, Transcriptions, CMS)', status: 'FUNCTIONNEL', detail: 'Publication dynamique alimentant le moteur RAG.' },
  { module: 'Observatoire agrégé & Console Administration (Unit Economics & Simulateur)', status: 'FUNCTIONNEL', detail: 'Agrégation anonymisée + simulateur 1k à 500k dossiers.' },
  { module: 'Compte Professionnel Notaire & API Partenaires', status: 'PRÉPARÉ POUR EXTENSION', detail: 'Schéma DB et aperçu prêts ; activation commerciale bloquée avant validation.' },
  { module: 'Agent Téléphonique Vocal (VoIP / Live API)', status: 'PRÉPARÉ POUR EXTENSION', detail: 'Point d’accroche UI et estimation coût/dossier intégrés.' },
  { module: 'Transcodage vidéo cloud & Antivirus ClamAV dédié', status: 'À DÉVELOPPER', detail: 'Upload lecteur actuel par miniature/chapitres + contrôle signature local.' },
  { module: 'Mécanisme économique de commissionnement (50 % / 50 %)', status: 'À VALIDER', detail: 'Soumis à validation juridique et déontologique des professions réglementées.' },
];

export function AdminConsole({ session, onMediaUpdated }: AdminConsoleProps) {
  const [tab, setTab] = useState<'finance' | 'simulator' | 'cms' | 'architecture' | 'security'>('finance');
  const [data, setData] = useState<InternalConsolePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [m432Pct, setM432Pct] = useState(50);
  const [modelName, setModelName] = useState('');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  // CMS state
  const [artTitle, setArtTitle] = useState('');
  const [artCat, setArtCat] = useState<MediaArticle['category']>('Guides');
  const [artTerritory, setArtTerritory] = useState('Guadeloupe');
  const [artBody, setArtBody] = useState('');
  const [adminArticles, setAdminArticles] = useState<MediaArticle[]>([]);
  const [adminVideos, setAdminVideos] = useState<MediaVideo[]>([]);
  const [cmsError, setCmsError] = useState<string | null>(null);
  const [vidTitle, setVidTitle] = useState('');
  const [vidUrl, setVidUrl] = useState('');
  const [vidSeries, setVidSeries] = useState('');

  useEffect(() => {
    if (!session || session.role !== 'admin') return;
    api
      .getInternalConsole(session.token)
      .then((res) => {
        const typed = res as unknown as InternalConsolePayload;
        setData(typed);
        setM432Pct(typed.remunerationConfig.m432hz_percent);
        setModelName(typed.remunerationConfig.model_name);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Accès refusé'));
  }, [session?.token, session?.role]);

  function refreshAdminMedia(token: string) {
    api.getAdminArticles(token).then((res) => setAdminArticles(res.articles)).catch(() => undefined);
    api.getAdminVideos(token).then((res) => setAdminVideos(res.videos)).catch(() => undefined);
  }

  useEffect(() => {
    if (!session || session.role !== 'admin') return;
    refreshAdminMedia(session.token);
  }, [session?.token, session?.role]);

  async function handleArticleTransition(id: string, toStatus: MediaEditorialStatus) {
    if (!session) return;
    setCmsError(null);
    try {
      const res = await api.transitionArticleStatus(id, toStatus, session.token);
      setAdminArticles((prev) => prev.map((a) => (a.id === id ? res.article : a)));
      // Only a transition that can change public visibility (publish/archive/back-to-review)
      // needs to refresh the public article list consumed by MediaHub/LandingPage.
      onMediaUpdated(res.articles);
    } catch (err) {
      setCmsError(err instanceof Error ? err.message : 'Transition refusée.');
    }
  }

  async function handleArticleDelete(id: string) {
    if (!session) return;
    setCmsError(null);
    try {
      const res = await api.deleteArticle(id, session.token);
      setAdminArticles(res.articles);
    } catch (err) {
      setCmsError(err instanceof Error ? err.message : 'Suppression refusée.');
    }
  }

  async function handleCreateVideo(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !vidTitle.trim()) return;
    setCmsError(null);
    try {
      const res = await api.createVideo(
        { title: vidTitle, series: vidSeries || undefined, videoUrl: vidUrl || undefined },
        session.token
      );
      setAdminVideos(res.videos);
      setVidTitle('');
      setVidUrl('');
      setVidSeries('');
    } catch (err) {
      setCmsError(err instanceof Error ? err.message : 'Création refusée.');
    }
  }

  async function handleVideoTransition(id: string, toStatus: MediaEditorialStatus) {
    if (!session) return;
    setCmsError(null);
    try {
      const res = await api.transitionVideoStatus(id, toStatus, session.token);
      setAdminVideos((prev) => prev.map((v) => (v.id === id ? res.video : v)));
    } catch (err) {
      setCmsError(err instanceof Error ? err.message : 'Transition refusée.');
    }
  }

  async function handleVideoDelete(id: string) {
    if (!session) return;
    setCmsError(null);
    try {
      const res = await api.deleteVideo(id, session.token);
      setAdminVideos(res.videos);
    } catch (err) {
      setCmsError(err instanceof Error ? err.message : 'Suppression refusée.');
    }
  }

  if (!session || session.role !== 'admin') {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <Lock className="w-8 h-8 mx-auto text-[#DC2626]" />
        <h1 className="mt-3 text-2xl font-display font-bold text-[#111111]">
          Module strictement interne — Administration uniquement
        </h1>
        <p className="mt-2 text-sm text-[#4A4945]">
          Les données financières internes, la configuration de répartition 50 % / 50 % et le simulateur économique ne sont jamais accessibles aux utilisateurs, au média ni à l’assistant d’orientation.
        </p>
      </div>
    );
  }

  async function handleSaveRemuneration(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setSaveMsg(null);
    await api.updateRemunerationConfig(
      {
        m432hzPercent: m432Pct,
        facilitatorPercent: 100 - m432Pct,
        modelName,
        legalValidationStatus: 'À VALIDER JURIDIQUEMENT',
      },
      session.token
    );
    setSaveMsg('Configuration interne enregistrée (statut : À VALIDER JURIDIQUEMENT).');
  }

  async function handleCreateDraftArticle(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !artTitle.trim() || !artBody.trim()) return;
    setCmsError(null);
    try {
      const res = await api.publishArticle(
        {
          title: artTitle,
          category: artCat,
          excerpt: artBody.slice(0, 140),
          body: artBody,
          territoryFocus: artTerritory,
        },
        session.token
      );
      setAdminArticles(res.articles);
      setArtTitle('');
      setArtBody('');
      setSaveMsg('Brouillon créé. Soumettez-le en revue puis validez-le pour le publier dans le Média.');
    } catch (err) {
      setCmsError(err instanceof Error ? err.message : 'Création refusée.');
    }
  }

  return (
    <div className="bg-[#0B0B0B] text-white min-h-[calc(100vh-4rem)] py-8">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        <div className="border-b border-[#262626] pb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[#FF5A44]">
              Actif technologique · Accès strictement interne
            </p>
            <h1 className="mt-1 text-3xl font-display font-bold">
              Console Opérateur, Finance &amp; Architecture
            </h1>
          </div>
          <div className="flex flex-wrap gap-1 p-1 bg-[#171717] border border-[#262626]">
            {[
              { id: 'finance', label: 'Finance interne (50/50)' },
              { id: 'simulator', label: 'Unit Economics & Simulateur' },
              { id: 'cms', label: 'CMS Média' },
              { id: 'architecture', label: 'Odoo & Registre Vérité' },
              { id: 'security', label: 'Sécurité & Audit' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as typeof tab)}
                className={`px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  tab === t.id ? 'bg-white text-[#111111]' : 'text-[#A3A3A3] hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="text-sm text-[#FCA5A5]">{error}</p>}
        {saveMsg && <p className="text-xs text-[#86EFAC] bg-[#052E16] border border-[#166534] px-4 py-2.5">{saveMsg}</p>}

        {data && tab === 'finance' && (
          <div className="space-y-6">
            <div className="bg-[#171717] border border-[#D97706] p-5 text-xs text-[#FDE68A] flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-[#F59E0B] shrink-0 mt-0.5" />
              <p>{data.remunerationConfig.legal_disclaimer}</p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 bg-[#141414] border border-[#262626] p-6 space-y-4">
                <h2 className="text-lg font-display font-bold">Configuration du modèle interne</h2>
                <form onSubmit={handleSaveRemuneration} className="space-y-4">
                  <div>
                    <label htmlFor="remun-name" className="block text-xs text-[#A3A3A3]">
                      Libellé du modèle économique
                    </label>
                    <input
                      id="remun-name"
                      type="text"
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="m432-pct" className="block text-xs text-[#A3A3A3]">
                        Part Administration (%)
                      </label>
                      <input
                        id="m432-pct"
                        type="number"
                        min={0}
                        max={100}
                        value={m432Pct}
                        onChange={(e) => setM432Pct(Math.max(0, Math.min(100, Number(e.target.value))))}
                        className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm font-mono tabular-nums text-white"
                      />
                    </div>
                    <div>
                      <p className="text-xs text-[#A3A3A3]">Part Maître Jean-Marie (%)</p>
                      <p className="mt-1 bg-[#0B0B0B] border border-[#262626] px-3 py-2 text-sm font-mono tabular-nums text-[#D4D4D4]">
                        {100 - m432Pct} %
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-[#F59E0B]">
                    Statut juridique : {data.remunerationConfig.legal_validation_status}
                  </p>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-white text-[#111111] text-xs font-semibold hover:bg-[#FF5A44] hover:text-white transition-colors"
                  >
                    Enregistrer la règle configurable
                  </button>
                </form>
              </div>

              <div className="lg:col-span-7 bg-[#141414] border border-[#262626] p-6 space-y-4">
                <h2 className="text-lg font-display font-bold">
                  Suivi des flux potentiels vs réalisés (Administration / Maître Jean-Marie)
                </h2>
                <div className="divide-y divide-[#262626]">
                  {data.financialEvents.map((ev) => (
                    <div key={ev.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium text-white">{ev.event_label}</p>
                        <p className="text-xs text-[#A3A3A3] mt-0.5">
                          Statut : {ev.status} · Total brut hypothétique : {ev.gross_amount_eur} €
                        </p>
                      </div>
                      <div className="flex gap-4 font-mono text-xs tabular-nums">
                        {ev.allocations.map((al) => (
                          <span key={al.recipient_entity} className="text-[#D4D4D4]">
                            {al.recipient_entity}: {al.amount_eur} € ({al.share_percent}%)
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {data && tab === 'simulator' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 bg-[#141414] border border-[#262626] divide-y sm:divide-y-0 sm:divide-x divide-[#262626]">
              <div className="p-4">
                <p className="text-xs text-[#A3A3A3]">Coût / dossier</p>
                <p className="mt-1 text-xl font-display font-bold tabular-nums">{data.unitEconomics.coutMoyenDossierEur} €</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#A3A3A3]">Coût automatisation / dossier</p>
                <p className="mt-1 text-xl font-display font-bold tabular-nums">{data.unitEconomics.coutIaMoyenEur} €</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#A3A3A3]">Stockage / dossier</p>
                <p className="mt-1 text-xl font-display font-bold tabular-nums">{data.unitEconomics.coutStockageMoyenEur} €</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#A3A3A3]">CAC estimé</p>
                <p className="mt-1 text-xl font-display font-bold tabular-nums">{data.unitEconomics.cacEstimeEur} €</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#A3A3A3]">LTV hypothétique</p>
                <p className="mt-1 text-xl font-display font-bold tabular-nums text-[#86EFAC]">{data.unitEconomics.ltvHypothetiqueEur} €</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-[#A3A3A3]">Docs / dossier</p>
                <p className="mt-1 text-xl font-display font-bold tabular-nums">{data.unitEconomics.documentsParDossier}</p>
              </div>
            </div>

            <div className="bg-[#141414] border border-[#262626] overflow-x-auto">
              <div className="p-5 border-b border-[#262626]">
                <h2 className="text-lg font-display font-bold">
                  Simulateur d’échelle (1 000 → 500 000 dossiers gratuits)
                </h2>
                <p className="text-xs text-[#A3A3A3] mt-1">
                  Modélisation économique indicative (hypothèses de conversion 18 %, revenu qualifié B2B/partenaire 650 € — ne constitue pas un revenu acquis).
                </p>
              </div>
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="border-b border-[#262626] text-[#A3A3A3]">
                  <tr>
                    <th className="p-4">Volume dossiers</th>
                    <th className="p-4 text-right">Infra</th>
                    <th className="p-4 text-right">Stockage</th>
                    <th className="p-4 text-right">Automatisation &amp; OCR</th>
                    <th className="p-4 text-right">Support</th>
                    <th className="p-4 text-right">Coût total</th>
                    <th className="p-4 text-right">Coût / dossier</th>
                    <th className="p-4 text-right">Revenu hypothétique</th>
                    <th className="p-4 text-right">Marge</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#262626] font-mono">
                  {data.scaleSimulation.map((row) => (
                    <tr key={row.dossierVolume} className="hover:bg-[#1E1E1E]">
                      <td className="p-4 font-semibold text-white">
                        {row.dossierVolume.toLocaleString('fr-FR')}
                      </td>
                      <td className="p-4 text-right">{row.infraCostEur.toLocaleString('fr-FR')} €</td>
                      <td className="p-4 text-right">{row.storageCostEur.toLocaleString('fr-FR')} €</td>
                      <td className="p-4 text-right">{row.aiCostEur.toLocaleString('fr-FR')} €</td>
                      <td className="p-4 text-right">{row.supportCostEur.toLocaleString('fr-FR')} €</td>
                      <td className="p-4 text-right text-[#FCA5A5]">{row.totalCostEur.toLocaleString('fr-FR')} €</td>
                      <td className="p-4 text-right">{row.costPerDossierEur} €</td>
                      <td className="p-4 text-right text-[#93C5FD]">{row.hypotheticalRevenueEur.toLocaleString('fr-FR')} €</td>
                      <td className="p-4 text-right text-[#86EFAC]">
                        {row.marginEur.toLocaleString('fr-FR')} € ({row.marginPercent} %)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'cms' && (
          <div className="space-y-6">
            {cmsError && <p className="text-xs text-[#FCA5A5] bg-[#1F0A0A] border border-[#7F1D1D] px-4 py-2.5">{cmsError}</p>}

            <div className="bg-[#141414] border border-[#262626] p-6 max-w-2xl space-y-4">
              <h2 className="text-lg font-display font-bold">
                CMS Journaliste — Nouveau brouillon d’article
              </h2>
              <p className="text-xs text-[#A3A3A3]">
                Un nouvel article démarre toujours en BROUILLON. Il doit passer par EN_REVUE puis VALIDÉ avant de pouvoir être PUBLIÉ dans le Média et indexé par le RAG.
              </p>
              <form onSubmit={handleCreateDraftArticle} className="space-y-4">
                <div>
                  <label htmlFor="cms-title" className="block text-xs text-[#A3A3A3]">Titre SEO de l’article</label>
                  <input
                    id="cms-title"
                    type="text"
                    required
                    value={artTitle}
                    onChange={(e) => setArtTitle(e.target.value)}
                    className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="cms-cat" className="block text-xs text-[#A3A3A3]">Catégorie</label>
                    <select
                      id="cms-cat"
                      value={artCat}
                      onChange={(e) => setArtCat(e.target.value as MediaArticle['category'])}
                      className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                    >
                      <option value="Guides">Guides</option>
                      <option value="Actualités">Actualités</option>
                      <option value="Cas concrets">Cas concrets</option>
                      <option value="Interviews">Interviews</option>
                      <option value="Questions fréquentes">Questions fréquentes</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="cms-terr" className="block text-xs text-[#A3A3A3]">Territoire</label>
                    <input
                      id="cms-terr"
                      type="text"
                      value={artTerritory}
                      onChange={(e) => setArtTerritory(e.target.value)}
                      className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="cms-body" className="block text-xs text-[#A3A3A3]">Contenu éditorial (indexé automatiquement par l’assistant d’orientation une fois PUBLIÉ)</label>
                  <textarea
                    id="cms-body"
                    rows={5}
                    required
                    value={artBody}
                    onChange={(e) => setArtBody(e.target.value)}
                    className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                  />
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#FF5A44] text-white text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Créer le brouillon</span>
                </button>
              </form>
            </div>

            <div className="bg-[#141414] border border-[#262626] p-6 space-y-3">
              <h2 className="text-lg font-display font-bold">Articles — workflow éditorial</h2>
              <div className="space-y-2">
                {adminArticles.length === 0 && <p className="text-xs text-[#A3A3A3]">Aucun article.</p>}
                {adminArticles.map((a) => (
                  <div key={a.id} className="border border-[#262626] p-3 flex flex-wrap items-center gap-3 text-xs">
                    <span className="px-2 py-0.5 bg-[#262626] font-semibold">{STATUS_LABELS[a.status]}</span>
                    <span className="flex-1 min-w-[200px] text-[#D4D4D4]">{a.title}</span>
                    <span className="text-[#737373]">{a.category}</span>
                    {ARTICLE_NEXT_STATUSES[a.status].map((next) => (
                      <button
                        key={next}
                        type="button"
                        onClick={() => handleArticleTransition(a.id, next)}
                        className="px-2.5 py-1 bg-[#1D4ED8] text-white font-semibold hover:bg-[#2563EB]"
                      >
                        → {STATUS_LABELS[next]}
                      </button>
                    ))}
                    {a.status === 'BROUILLON' && (
                      <button
                        type="button"
                        onClick={() => handleArticleDelete(a.id)}
                        aria-label={`Supprimer ${a.title}`}
                        className="p-1.5 text-[#FCA5A5] hover:bg-[#1F0A0A]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-[#141414] border border-[#262626] p-6 max-w-2xl space-y-4">
              <h2 className="text-lg font-display font-bold">Nouvelle vidéo (lien déjà hébergé)</h2>
              <p className="text-xs text-[#A3A3A3]">
                Aucun hébergeur vidéo n’est imposé : renseignez l’URL d’une vidéo déjà hébergée. Le stockage interne est une abstraction préparée (voir PROJECT_OPEN_DECISIONS.md D7) mais non implémentée tant que le fournisseur n’est pas choisi.
              </p>
              <form onSubmit={handleCreateVideo} className="space-y-4">
                <div>
                  <label htmlFor="vid-title" className="block text-xs text-[#A3A3A3]">Titre</label>
                  <input
                    id="vid-title"
                    type="text"
                    required
                    value={vidTitle}
                    onChange={(e) => setVidTitle(e.target.value)}
                    className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="vid-series" className="block text-xs text-[#A3A3A3]">Série</label>
                    <input
                      id="vid-series"
                      type="text"
                      value={vidSeries}
                      onChange={(e) => setVidSeries(e.target.value)}
                      className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="vid-url" className="block text-xs text-[#A3A3A3]">URL déjà hébergée</label>
                    <input
                      id="vid-url"
                      type="url"
                      value={vidUrl}
                      onChange={(e) => setVidUrl(e.target.value)}
                      className="mt-1 w-full bg-[#0B0B0B] border border-[#333333] px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#FF5A44] text-white text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Créer le brouillon vidéo</span>
                </button>
              </form>
            </div>

            <div className="bg-[#141414] border border-[#262626] p-6 space-y-3">
              <h2 className="text-lg font-display font-bold">Vidéos — workflow éditorial</h2>
              <div className="space-y-2">
                {adminVideos.length === 0 && <p className="text-xs text-[#A3A3A3]">Aucune vidéo.</p>}
                {adminVideos.map((v) => (
                  <div key={v.id} className="border border-[#262626] p-3 flex flex-wrap items-center gap-3 text-xs">
                    <span className="px-2 py-0.5 bg-[#262626] font-semibold">{STATUS_LABELS[v.status]}</span>
                    <span className="flex-1 min-w-[200px] text-[#D4D4D4]">{v.title}</span>
                    <span className="text-[#737373]">{v.series}</span>
                    {ARTICLE_NEXT_STATUSES[v.status].map((next) => (
                      <button
                        key={next}
                        type="button"
                        onClick={() => handleVideoTransition(v.id, next)}
                        className="px-2.5 py-1 bg-[#1D4ED8] text-white font-semibold hover:bg-[#2563EB]"
                      >
                        → {STATUS_LABELS[next]}
                      </button>
                    ))}
                    {v.status === 'BROUILLON' && (
                      <button
                        type="button"
                        onClick={() => handleVideoDelete(v.id)}
                        aria-label={`Supprimer ${v.title}`}
                        className="p-1.5 text-[#FCA5A5] hover:bg-[#1F0A0A]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'architecture' && (
          <div className="space-y-6">
            <div className="bg-[#141414] border border-[#262626] p-6 space-y-3">
              <h2 className="text-lg font-display font-bold">
                Étude objective : Odoo vs Architecture SaaS Native (Décision : SaaS Natif)
              </h2>
              <p className="text-sm text-[#D4D4D4] leading-relaxed">
                Le cœur du produit (workflow documentaire, OCR / automatisation, scoring de complétude, RBAC strict, RAG et média) est construit en architecture SaaS native indépendante (React + Express + SQLite/PostgreSQL). Odoo n’est pas retenu pour le cœur produit afin d’éviter un verrou sur l’UX mobile, la sécurité IA/prompt-injection et la latence API, mais peut être connecté ultérieurement comme brique CRM/facturation B2B si nécessaire.
              </p>
            </div>

            <div className="bg-[#141414] border border-[#262626] overflow-x-auto">
              <div className="p-5 border-b border-[#262626]">
                <h3 className="text-base font-display font-bold">
                  Registre de Vérité des Fonctionnalités (Section 75 &amp; 76)
                </h3>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#262626] text-[#A3A3A3]">
                  <tr>
                    <th className="p-4">Composant / Capacité</th>
                    <th className="p-4">Statut strict</th>
                    <th className="p-4">Précision factuelle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#262626]">
                  {FEATURE_TRUTH_MATRIX.map((row) => (
                    <tr key={row.module}>
                      <td className="p-4 font-medium text-white">{row.module}</td>
                      <td className="p-4 font-mono whitespace-nowrap">
                        <span
                          className={
                            row.status === 'FUNCTIONNEL'
                              ? 'text-[#86EFAC]'
                              : row.status === 'PRÉPARÉ POUR EXTENSION'
                              ? 'text-[#93C5FD]'
                              : row.status === 'À VALIDER'
                              ? 'text-[#FDE68A]'
                              : 'text-[#A3A3A3]'
                          }
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="p-4 text-[#D4D4D4]">{row.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {data && tab === 'security' && (
          <div className="bg-[#141414] border border-[#262626] p-6 space-y-4">
            <h2 className="text-lg font-display font-bold flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-[#86EFAC]" />
              <span>Journaux d’audit et contrôles de sécurité actifs</span>
            </h2>
            <div className="divide-y divide-[#262626] text-xs font-mono">
              {data.auditLogs.map((log) => (
                <div key={log.id} className="py-2.5 flex flex-wrap justify-between gap-2">
                  <span className="text-white">{log.action}</span>
                  <span className="text-[#A3A3A3]">
                    {log.actor_role || 'system'} · {log.resource_type} · {new Date(log.created_at).toLocaleString('fr-FR')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
