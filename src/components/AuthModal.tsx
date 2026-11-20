import { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { api } from '../api/client';
import type { TerritoryCode, UserSession } from '../shared/types';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  session: UserSession | null;
  onAuthenticated: (session: UserSession) => void;
  onLogout: () => void;
}

const DEMO_ACTORS = [
  {
    id: 'user-nadia',
    label: 'Nadia Deschamps',
    roleDesc: 'Utilisatrice · Guadeloupe (Dossier 78 % complet)',
  },
  {
    id: 'user-marc',
    label: 'Marc-Antoine Bellony',
    roleDesc: 'Utilisateur · Martinique (Exception IA à vérifier)',
  },
  {
    id: 'facilitator-jm',
    label: 'Maître Jean-Marie',
    roleDesc: 'Facilitateur Patrimonial · Validation & Transmission',
  },
  {
    id: 'admin-m432hz',
    label: 'M432Hz Opérateur',
    roleDesc: 'Opérateur Technique · Finance interne, CMS & Simulateur',
  },
];

export function AuthModal({
  isOpen,
  onClose,
  session,
  onAuthenticated,
  onLogout,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'demo'>('login');
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [territory, setTerritory] = useState<TerritoryCode>('Guadeloupe');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    api
      .getHealth()
      .then((h) => {
        const enabled = Boolean(h.demoModeEnabled);
        setDemoEnabled(enabled);
        if (!enabled && mode === 'demo') {
          setMode('login');
        }
      })
      .catch(() => {
        setDemoEnabled(false);
      });
  }, [isOpen]);

  if (!isOpen) return null;

  async function handleDemoSwitch(userId: string) {
    setError(null);
    setLoading(true);
    try {
      const s = await api.demoSession(userId);
      onAuthenticated(s);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de session');
    } finally {
      setLoading(false);
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'register') {
        const s = await api.register({
          email,
          password,
          fullName,
          territory,
          consentAccepted,
        });
        onAuthenticated(s);
      } else {
        const s = await api.login({ email, password });
        onAuthenticated(s);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentification échouée');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-lg bg-white border border-[#D8D5CD] p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E5E3DC]">
          <div>
            <h2 id="auth-modal-title" className="text-xl font-display font-bold text-[#111111]">
              {session ? 'Espace & Sécurité RBAC' : 'Connexion ou création de compte gratuit'}
            </h2>
            <p className="text-xs text-[#6B6A65] mt-1">
              Séparation stricte des droits entre Utilisateur, Maître Jean-Marie et M432Hz.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre de connexion"
            className="p-1.5 text-[#4A4945] hover:text-[#111111]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-4 flex gap-1 p-1 bg-[#F3F2EE] border border-[#E5E3DC]">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode('login');
            }}
            className={`flex-1 py-1.5 text-xs font-medium transition-colors ${
              mode === 'login' ? 'bg-white text-[#111111] shadow-sm' : 'text-[#4A4945]'
            }`}
          >
            Connexion email
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode('register');
            }}
            className={`flex-1 py-1.5 text-xs font-medium transition-colors ${
              mode === 'register' ? 'bg-white text-[#111111] shadow-sm' : 'text-[#4A4945]'
            }`}
          >
            Créer un compte
          </button>
          {demoEnabled && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setMode('demo');
              }}
              className={`flex-1 py-1.5 text-xs font-medium transition-colors ${
                mode === 'demo' ? 'bg-white text-[#111111] shadow-sm' : 'text-[#4A4945]'
              }`}
            >
              Démo locale
            </button>
          )}
        </div>

        {mode === 'demo' && demoEnabled ? (
          <div className="mt-5 space-y-2.5">
            {DEMO_ACTORS.map((actor) => {
              const active = session?.id === actor.id;
              return (
                <button
                  key={actor.id}
                  type="button"
                  disabled={loading}
                  onClick={() => handleDemoSwitch(actor.id)}
                  className={`w-full text-left p-3.5 border transition-colors flex items-center justify-between gap-3 ${
                    active
                      ? 'border-[#111111] bg-[#FAF9F6]'
                      : 'border-[#E5E3DC] hover:border-[#111111]'
                  }`}
                >
                  <div>
                    <p className="text-sm font-semibold text-[#111111]">{actor.label}</p>
                    <p className="text-xs text-[#6B6A65] mt-0.5">{actor.roleDesc}</p>
                  </div>
                  <span className="text-xs font-medium text-[#111111] whitespace-nowrap shrink-0">
                    {active ? 'Actif' : 'Accéder'}
                  </span>
                </button>
              );
            })}
            {error && (
              <p role="alert" className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] p-2.5">
                {error}
              </p>
            )}
          </div>
        ) : (
          <form onSubmit={handleAuthSubmit} className="mt-5 space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label htmlFor="auth-name" className="block text-sm font-medium text-[#111111]">
                    Nom complet
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="auth-terr" className="block text-sm font-medium text-[#111111]">
                    Territoire
                  </label>
                  <select
                    id="auth-terr"
                    value={territory}
                    onChange={(e) => setTerritory(e.target.value as TerritoryCode)}
                    className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-sm"
                  >
                    <option value="Guadeloupe">Guadeloupe</option>
                    <option value="Martinique">Martinique</option>
                    <option value="France métropolitaine">France métropolitaine</option>
                  </select>
                </div>
              </>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-sm font-medium text-[#111111]">
                Adresse email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="auth-pwd" className="block text-sm font-medium text-[#111111]">
                Mot de passe
              </label>
              <input
                id="auth-pwd"
                type="password"
                required
                minLength={mode === 'register' ? 10 : 8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full border border-[#D8D5CD] px-3 py-2 text-sm"
              />
              {mode === 'register' && (
                <p className="mt-1 text-[11px] text-[#6B6A65]">
                  Minimum 10 caractères avec majuscule, minuscule et chiffre ou caractère spécial.
                </p>
              )}
            </div>

            {mode === 'register' && (
              <label className="flex items-start gap-2.5 text-xs text-[#4A4945] cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 accent-[#111111]"
                />
                <span>
                  J’accepte le traitement de mes pièces justificatives à des fins exclusives de préparation de mon dossier patrimonial (RGPD — aucune vente de données personnelles).
                </span>
              </label>
            )}

            {error && (
              <p role="alert" className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] p-2.5">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 bg-[#111111] text-white text-sm font-semibold hover:bg-[#FF5A44] transition-colors"
            >
              {mode === 'register' ? 'Créer mon espace gratuit' : 'Se connecter'}
            </button>
          </form>
        )}

        {session && (
          <div className="mt-5 pt-4 border-t border-[#E5E3DC] flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 text-[#4A4945]">
              <ShieldCheck className="w-4 h-4 text-[#16A34A]" />
              Session sécurisée · Rôle : {session.role}
            </span>
            <button
              type="button"
              onClick={() => {
                onLogout();
                onClose();
              }}
              className="text-[#B91C1C] font-medium hover:underline"
            >
              Se déconnecter
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
