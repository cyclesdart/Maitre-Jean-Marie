import type { UserSession } from '../shared/types';
import { NotificationBell } from './NotificationBell';

export type AppView =
  | 'landing'
  | 'outils'
  | 'espace'
  | 'facilitateur'
  | 'media'
  | 'observatoire'
  | 'm432hz';

interface HeaderProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  session: UserSession | null;
  onStartDossier: () => void;
  onOpenAuth: () => void;
  onOpenCaseFromNotification?: (caseId: string) => void;
}

export function Header({
  activeView,
  onNavigate,
  session,
  onStartDossier,
  onOpenAuth,
  onOpenCaseFromNotification,
}: HeaderProps) {
  const navItems: { id: AppView; label: string }[] = [
    { id: 'landing', label: 'Accueil' },
    { id: 'outils', label: 'Outils' },
    { id: 'espace', label: 'Mon Dossier' },
    { id: 'media', label: 'Média' },
    { id: 'observatoire', label: 'Observatoire' },
  ];

  if (session?.role === 'facilitator' || session?.role === 'admin') {
    navItems.push({ id: 'facilitateur', label: 'Facilitateur' });
  }
  if (session?.role === 'admin') {
    navItems.push({ id: 'm432hz', label: 'M432Hz Interne' });
  }

  return (
    <header className="sticky top-0 z-30 bg-[#F3F2EE]/95 backdrop-blur-sm border-b border-[#D8D5CD]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => onNavigate('landing')}
          className="text-lg font-display font-bold tracking-tight text-[#111111] whitespace-nowrap shrink-0 hover:opacity-80 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
        >
          Maître Jean-Marie
        </button>

        <nav
          aria-label="Navigation principale"
          className="hidden md:flex items-center gap-6 text-sm font-medium text-[#4A4945]"
        >
          {navItems.slice(0, 5).map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] ${
                  isActive
                    ? 'border-[#FF5A44] text-[#111111] font-semibold'
                    : 'border-transparent hover:text-[#111111] hover:border-[#D8D5CD]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          {navItems.length > 5 && (
            <button
              type="button"
              onClick={() => onNavigate(navItems[5].id)}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                activeView === navItems[5].id
                  ? 'border-[#1E8BFF] text-[#111111] font-semibold'
                  : 'border-transparent hover:text-[#111111]'
              }`}
            >
              {navItems[5].label}
            </button>
          )}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          {session ? (
            <>
              <NotificationBell session={session} onOpenCase={onOpenCaseFromNotification} />
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-4 py-2 text-xs font-medium bg-[#111111] text-white hover:bg-[#262626] transition-colors whitespace-nowrap shrink-0"
              >
                {session.fullName}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onStartDossier}
              className="px-4 py-2 text-xs font-semibold bg-[#111111] text-white hover:bg-[#FF5A44] transition-colors whitespace-nowrap shrink-0"
            >
              Commencer mon dossier
            </button>
          )}
        </div>
      </div>

      {/* Mobile navigation strip */}
      <nav
        aria-label="Navigation mobile"
        className="md:hidden flex items-center gap-4 px-4 py-2 border-t border-[#E5E3DC] overflow-x-auto text-xs font-medium text-[#4A4945]"
      >
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onNavigate(item.id)}
            className={`whitespace-nowrap shrink-0 py-1 ${
              activeView === item.id ? 'text-[#111111] font-semibold underline underline-offset-4' : ''
            }`}
          >
            {item.label}
          </button>
        ))}
        {!session && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="whitespace-nowrap shrink-0 py-1 text-[#111111] font-semibold ml-auto"
          >
            Connexion
          </button>
        )}
      </nav>
    </header>
  );
}
