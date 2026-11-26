import { useEffect, useState } from 'react';
import { api, loadStoredSession, saveStoredSession } from './api/client';
import { AdminConsole } from './components/AdminConsole';
import { AuthModal } from './components/AuthModal';
import { ChatbotDrawer } from './components/ChatbotDrawer';
import { DiagnosticModal } from './components/DiagnosticModal';
import { FacilitatorDashboard } from './components/FacilitatorDashboard';
import { Header, type AppView } from './components/Header';
import { LandingPage } from './components/LandingPage';
import { SecondaryPublicPage, type PublicSecondaryRoute } from './components/LegalPages';
import { MediaHub } from './components/MediaHub';
import { ObservatoireView } from './components/ObservatoireView';
import { OutilsRouter } from './components/outils/OutilsRouter';
import { UserPortal } from './components/UserPortal';
import type {
  CaseDetail,
  CaseSummary,
  CaseTypeCode,
  DiagnosticInput,
  MediaArticle,
  MediaVideo,
  TerritoryCode,
  UserSession,
} from './shared/types';

const SECONDARY_ROUTES: PublicSecondaryRoute[] = [
  '/mentions-legales',
  '/politique-de-confidentialite',
  '/cgv',
  '/certificat/information',
  '/tarifs-et-accompagnement',
  '/ressources/guide',
  '/contact',
];

function parsePrefillFromSearch(search: string): Partial<DiagnosticInput> | null {
  const params = new URLSearchParams(search);
  const caseType = params.get('caseType') as CaseTypeCode | null;
  const territory = params.get('territory') as TerritoryCode | null;
  const commune = params.get('commune');
  const heirCountRaw = params.get('heirCount');
  const summary = params.get('summary');

  if (!caseType && !territory && !commune && !heirCountRaw && !summary) {
    return null;
  }

  return {
    ...(caseType ? { caseType } : {}),
    ...(territory ? { territory } : {}),
    ...(commune ? { commune } : {}),
    ...(heirCountRaw ? { heirCount: Math.max(1, Number(heirCountRaw) || 1) } : {}),
    ...(summary ? { summary } : {}),
  };
}

function resolveViewFromPath(pathname: string): {
  view: AppView;
  secondaryRoute: PublicSecondaryRoute | null;
  outilsPath: string | null;
  openDossierCreate: boolean;
} {
  const clean = pathname.replace(/\/+$/, '') || '/';

  if (clean === '/outils' || clean.startsWith('/outils/')) {
    return { view: 'outils', secondaryRoute: null, outilsPath: clean, openDossierCreate: false };
  }
  if (clean === '/certificat/verifier') {
    return {
      view: 'outils',
      secondaryRoute: null,
      outilsPath: '/outils/verification-certificat-titrement',
      openDossierCreate: false,
    };
  }
  if (clean === '/carte-patrimoniale' || clean === '/observatoire') {
    return { view: 'observatoire', secondaryRoute: null, outilsPath: null, openDossierCreate: false };
  }
  if (clean === '/media') {
    return { view: 'media', secondaryRoute: null, outilsPath: null, openDossierCreate: false };
  }
  if (clean === '/dossier/creer') {
    return { view: 'landing', secondaryRoute: null, outilsPath: null, openDossierCreate: true };
  }
  if ((SECONDARY_ROUTES as string[]).includes(clean)) {
    return {
      view: 'landing',
      secondaryRoute: clean as PublicSecondaryRoute,
      outilsPath: null,
      openDossierCreate: false,
    };
  }
  return { view: 'landing', secondaryRoute: null, outilsPath: null, openDossierCreate: false };
}

export default function App() {
  const initialRoute = resolveViewFromPath(window.location.pathname);

  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [activeView, setActiveView] = useState<AppView>(initialRoute.view);
  const [secondaryRoute, setSecondaryRoute] = useState<PublicSecondaryRoute | null>(
    initialRoute.secondaryRoute
  );
  const [session, setSession] = useState<UserSession | null>(() => loadStoredSession());
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loadingCases, setLoadingCases] = useState(false);
  const [selectedCase, setSelectedCase] = useState<CaseDetail | null>(null);
  const [articles, setArticles] = useState<MediaArticle[]>([]);
  const [videos, setVideos] = useState<MediaVideo[]>([]);

  const [diagnosticOpen, setDiagnosticOpen] = useState<boolean>(initialRoute.openDossierCreate);
  const [diagnosticPrefill, setDiagnosticPrefill] = useState<Partial<DiagnosticInput> | null>(() =>
    initialRoute.openDossierCreate ? parsePrefillFromSearch(window.location.search) : null
  );
  const [authOpen, setAuthOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [pendingDiagnostic, setPendingDiagnostic] = useState<DiagnosticInput | null>(null);

  // Sync browser back/forward history
  useEffect(() => {
    const onPopState = () => {
      const nextPath = window.location.pathname;
      const resolved = resolveViewFromPath(nextPath);
      setPathname(nextPath);
      setActiveView(resolved.view);
      setSecondaryRoute(resolved.secondaryRoute);
      if (resolved.openDossierCreate) {
        setDiagnosticPrefill(parsePrefillFromSearch(window.location.search));
        setDiagnosticOpen(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  function navigateToPath(target: string) {
    const url = new URL(target, window.location.origin);
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    const resolved = resolveViewFromPath(url.pathname);
    setPathname(url.pathname);
    setActiveView(resolved.view);
    setSecondaryRoute(resolved.secondaryRoute);

    if (resolved.openDossierCreate) {
      setDiagnosticPrefill(parsePrefillFromSearch(url.search));
      setDiagnosticOpen(true);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function handleHeaderNavigate(view: AppView) {
    setSecondaryRoute(null);
    setActiveView(view);
    const viewPathMap: Record<AppView, string> = {
      landing: '/',
      outils: '/outils',
      espace: '/mon-dossier',
      facilitateur: '/facilitateur',
      media: '/media',
      observatoire: '/observatoire',
      m432hz: '/m432hz',
    };
    const nextUrl = viewPathMap[view] || '/';
    if (window.location.pathname !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
      setPathname(nextUrl);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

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
    handleHeaderNavigate('espace');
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
      handleHeaderNavigate('facilitateur');
    } else if (newSession.role === 'admin') {
      handleHeaderNavigate('m432hz');
    } else {
      handleHeaderNavigate('espace');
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
    handleHeaderNavigate('landing');
  }

  const resolvedCurrent = resolveViewFromPath(pathname);

  return (
    <div className="min-h-screen flex flex-col bg-[#F3F2EE] text-[#111111]">
      <Header
        activeView={activeView}
        onNavigate={handleHeaderNavigate}
        session={session}
        onStartDossier={() => setDiagnosticOpen(true)}
        onOpenAuth={() => setAuthOpen(true)}
        onOpenCaseFromNotification={handleOpenCaseFromNotification}
      />

      <main className="flex-1">
        {secondaryRoute ? (
          <SecondaryPublicPage
            route={secondaryRoute}
            onNavigatePath={navigateToPath}
            onStartDossier={() => setDiagnosticOpen(true)}
          />
        ) : activeView === 'outils' ? (
          <OutilsRouter
            pathname={resolvedCurrent.outilsPath || '/outils'}
            onNavigatePath={navigateToPath}
          />
        ) : activeView === 'landing' ? (
          <LandingPage
            onStartDossier={() => setDiagnosticOpen(true)}
            onOpenChat={() => setChatOpen(true)}
            onNavigate={handleHeaderNavigate}
            featuredArticles={articles}
          />
        ) : activeView === 'espace' ? (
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
        ) : activeView === 'facilitateur' ? (
          <FacilitatorDashboard
            session={session}
            cases={cases}
            selectedCase={selectedCase}
            onSelectCase={handleSelectCase}
            onCaseUpdated={handleCaseUpdated}
          />
        ) : activeView === 'media' ? (
          <MediaHub
            articles={articles}
            videos={videos}
            onStartDossier={() => setDiagnosticOpen(true)}
            onAskQuestion={() => setChatOpen(true)}
          />
        ) : activeView === 'observatoire' ? (
          <ObservatoireView />
        ) : activeView === 'm432hz' ? (
          <AdminConsole session={session} onMediaUpdated={setArticles} />
        ) : null}
      </main>

      <footer className="bg-white border-t border-[#D8D5CD] py-8 px-4 sm:px-8 text-xs text-[#4A4945]">
        <div className="max-w-[1440px] mx-auto flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
          <div>
            <p className="font-semibold text-[#111111]">
              La Route du Patrimoine · Maître Jean-Marie &amp; Observatoire GTIPP · Infrastructure opérée par M432Hz
            </p>
            <p className="mt-1 text-[#6B6A65]">
              Service préparatoire gratuit pour l’utilisateur · Transmission vers notaire ou professionnel compétent · Confidentialité privée par défaut.
            </p>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <a
              href="/outils"
              onClick={(e) => {
                e.preventDefault();
                navigateToPath('/outils');
              }}
              className="hover:text-[#111111] font-medium"
            >
              Outils gratuits (10)
            </a>
            <a
              href="/mentions-legales"
              onClick={(e) => {
                e.preventDefault();
                navigateToPath('/mentions-legales');
              }}
              className="hover:text-[#111111]"
            >
              Mentions légales
            </a>
            <a
              href="/politique-de-confidentialite"
              onClick={(e) => {
                e.preventDefault();
                navigateToPath('/politique-de-confidentialite');
              }}
              className="hover:text-[#111111]"
            >
              Confidentialité &amp; RGPD
            </a>
            <a
              href="/cgv"
              onClick={(e) => {
                e.preventDefault();
                navigateToPath('/cgv');
              }}
              className="hover:text-[#111111]"
            >
              CGU / CGV
            </a>
            <button type="button" onClick={() => handleHeaderNavigate('observatoire')} className="hover:text-[#111111]">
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
        initialValues={diagnosticPrefill}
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
            handleHeaderNavigate('espace');
          } else {
            setAuthOpen(true);
          }
        }}
      />
    </div>
  );
}
