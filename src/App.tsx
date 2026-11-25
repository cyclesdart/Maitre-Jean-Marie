import { useEffect, useState } from 'react';
import { api, loadStoredSession, saveStoredSession } from './api/client';
import { AdminConsole } from './components/AdminConsole';
import { AuthModal } from './components/AuthModal';
import { ChatbotDrawer } from './components/ChatbotDrawer';
import { DiagnosticModal } from './components/DiagnosticModal';
import { FacilitatorDashboard } from './components/FacilitatorDashboard';
import { Header, type AppView } from './components/Header';
import { LandingPage } from './components/LandingPage';
import { MediaHub } from './components/MediaHub';
import { ObservatoireView } from './components/ObservatoireView';
import { UserPortal } from './components/UserPortal';
import type {
  CaseDetail,
  CaseSummary,
  DiagnosticInput,
  MediaArticle,
  MediaVideo,
  UserSession,
} from './shared/types';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('landing');
  const [session, setSession] = useState<UserSession | null>(() => loadStoredSession());
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loadingCases, setLoadingCases] = useState(false);
  const [selectedCase, setSelectedCase] = useState<CaseDetail | null>(null);
  const [articles, setArticles] = useState<MediaArticle[]>([]);
  const [videos, setVideos] = useState<MediaVideo[]>([]);

  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [pendingDiagnostic, setPendingDiagnostic] = useState<DiagnosticInput | null>(null);

  // Initial public media load
  useEffect(() => {
    api
      .getMedia()
      .then((res) => {
        setArticles(res.articles);
        setVideos(res.videos);
      })
      .catch(console.error);
  }, []);

  // Load authorized cases whenever session changes
  useEffect(() => {
    if (!session) {
      setCases([]);
      setSelectedCase(null);
      setLoadingCases(false);
      return;
    }

    setLoadingCases(true);
    api
      .listCases(session.token)
      .then(async (res) => {
        setCases(res.cases);
        if (res.cases.length > 0) {
          const detailRes = await api.getCase(res.cases[0].id, session.token);
          setSelectedCase(detailRes.case);
        } else {
          setSelectedCase(null);
        }
      })
      .catch(() => {
        saveStoredSession(null);
        setSession(null);
      })
      .finally(() => {
        setLoadingCases(false);
      });
  }, [session?.token]);

  async function handleSelectCase(caseId: string) {
    if (!session) return;
    const res = await api.getCase(caseId, session.token);
    setSelectedCase(res.case);
  }

  function handleCaseUpdated(updated: CaseDetail) {
    setSelectedCase(updated);
    setCases((prev) => {
      const exists = prev.some((c) => c.id === updated.id);
      if (exists) return prev.map((c) => (c.id === updated.id ? updated : c));
      return [updated, ...prev];
    });
  }

  async function handleCreateCase(input: DiagnosticInput, overrideSession?: UserSession) {
    const activeSession = overrideSession || session;
    if (!activeSession) return;
    const res = await api.createCase(input, activeSession.token);
    handleCaseUpdated(res.case);
    setActiveView('espace');
  }

  async function handleAuthenticated(newSession: UserSession) {
    saveStoredSession(newSession);
    setSession(newSession);

    if (pendingDiagnostic) {
      const toCreate = pendingDiagnostic;
      setPendingDiagnostic(null);
      setDiagnosticOpen(false);
      await handleCreateCase(toCreate, newSession);
      return;
    }

    if (newSession.role === 'facilitator') {
      setActiveView('facilitateur');
    } else if (newSession.role === 'admin') {
      setActiveView('m432hz');
    } else {
      setActiveView('espace');
    }
  }

  async function handleOpenCaseFromNotification(caseId: string) {
    await handleSelectCase(caseId);
    setActiveView(session?.role === 'facilitator' || session?.role === 'admin' ? 'facilitateur' : 'espace');
  }

  async function handleLogout() {
    if (session?.token) {
      await api.logout(session.token).catch(() => undefined);
    }
    saveStoredSession(null);
    setSession(null);
    setActiveView('landing');
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F3F2EE] text-[#111111]">
      <Header
        activeView={activeView}
        onNavigate={setActiveView}
        session={session}
        onStartDossier={() => setDiagnosticOpen(true)}
        onOpenAuth={() => setAuthOpen(true)}
        onOpenCaseFromNotification={handleOpenCaseFromNotification}
      />

      <main className="flex-1">
        {activeView === 'landing' && (
          <LandingPage
            onStartDossier={() => setDiagnosticOpen(true)}
            onOpenChat={() => setChatOpen(true)}
            onNavigate={setActiveView}
            featuredArticles={articles}
          />
        )}

        {activeView === 'espace' && (
          <UserPortal
            session={session}
            cases={cases}
            loadingCases={loadingCases}
            selectedCase={selectedCase}
            onSelectCase={handleSelectCase}
            onCaseUpdated={handleCaseUpdated}
            onSessionUpdated={(updated) => {
              saveStoredSession(updated);
              setSession(updated);
            }}
            onLogout={handleLogout}
            onOpenDiagnostic={() => setDiagnosticOpen(true)}
            onOpenAuth={() => setAuthOpen(true)}
            onOpenChat={() => setChatOpen(true)}
          />
        )}

        {activeView === 'facilitateur' && (
          <FacilitatorDashboard
            session={session}
            cases={cases}
            selectedCase={selectedCase}
            onSelectCase={handleSelectCase}
            onCaseUpdated={handleCaseUpdated}
          />
        )}

        {activeView === 'media' && (
          <MediaHub
            articles={articles}
            videos={videos}
            onStartDossier={() => setDiagnosticOpen(true)}
            onAskQuestion={() => setChatOpen(true)}
          />
        )}

        {activeView === 'observatoire' && <ObservatoireView />}

        {activeView === 'm432hz' && (
          <AdminConsole session={session} onMediaUpdated={setArticles} />
        )}
      </main>

      <footer className="bg-white border-t border-[#D8D5CD] py-8 px-4 sm:px-8 text-xs text-[#4A4945]">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <p className="font-semibold text-[#111111]">
              Maître Jean-Marie — Facilitateur Patrimonial · Infrastructure opérée par M432Hz
            </p>
            <p className="mt-1 text-[#6B6A65]">
              Service préparatoire gratuit pour l’utilisateur · Transmission vers notaire ou professionnel compétent · Conformité RGPD.
            </p>
          </div>
          <div className="flex flex-wrap gap-4">
            <button type="button" onClick={() => setActiveView('media')} className="hover:text-[#111111]">
              Média M432Hz
            </button>
            <button type="button" onClick={() => setActiveView('observatoire')} className="hover:text-[#111111]">
              Observatoire
            </button>
            <button type="button" onClick={() => setAuthOpen(true)} className="hover:text-[#111111]">
              Accès espaces &amp; rôles
            </button>
          </div>
        </div>
      </footer>

      <DiagnosticModal
        isOpen={diagnosticOpen}
        onClose={() => setDiagnosticOpen(false)}
        onSubmit={(input) => handleCreateCase(input)}
        isAuthenticated={Boolean(session)}
        onRequestAuthFirst={(pending) => {
          setPendingDiagnostic(pending);
          setDiagnosticOpen(false);
          setAuthOpen(true);
        }}
      />

      <AuthModal
        isOpen={authOpen}
        onClose={() => setAuthOpen(false)}
        session={session}
        onAuthenticated={handleAuthenticated}
        onLogout={handleLogout}
      />

      <ChatbotDrawer
        isOpen={chatOpen}
        onToggle={setChatOpen}
        session={session}
        activeCaseId={selectedCase?.id ?? null}
        onEscalateToHuman={() => {
          setChatOpen(false);
          if (session) {
            setActiveView('espace');
          } else {
            setAuthOpen(true);
          }
        }}
      />
    </div>
  );
}
