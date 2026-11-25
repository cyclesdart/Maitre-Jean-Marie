import { Bell, Check, CheckCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { NotificationRecord, UserSession } from '../shared/types';

const POLL_INTERVAL_MS = 30_000;

interface NotificationBellProps {
  session: UserSession;
  onOpenCase?: (caseId: string) => void;
}

export function NotificationBell({ session, onOpenCase }: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    function refreshUnreadCount() {
      api
        .getUnreadNotificationCount(session.token)
        .then((res) => {
          if (!cancelled) setUnreadCount(res.unreadCount);
        })
        .catch(() => undefined);
    }
    refreshUnreadCount();
    const interval = setInterval(refreshUnreadCount, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [session.token]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  function loadNotifications() {
    setLoading(true);
    setError(null);
    api
      .listNotifications({ page: 1, pageSize: 20, status: 'ALL' }, session.token)
      .then((res) => {
        setNotifications(res.notifications);
        setUnreadCount(res.unreadCount);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Erreur de chargement.'))
      .finally(() => setLoading(false));
  }

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    if (next) loadNotifications();
  }

  async function handleMarkRead(n: NotificationRecord) {
    if (n.readAt) return;
    try {
      await api.markNotificationRead(n.id, session.token);
      setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch {
      // Best-effort UI update; a transient failure here does not need a visible error.
    }
  }

  async function handleMarkAllRead() {
    try {
      await api.markAllNotificationsRead(session.token);
      const now = new Date().toISOString();
      setNotifications((prev) => prev.map((x) => (x.readAt ? x : { ...x, readAt: now })));
      setUnreadCount(0);
    } catch {
      // Best-effort; counts will self-correct on next poll.
    }
  }

  function handleClickNotification(n: NotificationRecord) {
    handleMarkRead(n);
    if (n.caseId && onOpenCase) {
      onOpenCase(n.caseId);
      setOpen(false);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={toggleOpen}
        aria-label="Notifications"
        aria-expanded={open}
        className="relative p-2 text-[#4A4945] hover:text-[#111111] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
      >
        <Bell size={20} />
        {unreadCount > 0 && (
          <span className="absolute top-0 right-0 min-w-[18px] h-[18px] px-1 rounded-full bg-[#FF5A44] text-white text-[10px] font-semibold flex items-center justify-center">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 max-h-[28rem] overflow-y-auto bg-white border border-[#D8D5CD] shadow-lg z-40">
          <div className="flex items-center justify-between px-4 py-3 border-b border-[#E5E3DC]">
            <span className="text-sm font-semibold text-[#111111]">Notifications</span>
            {notifications.some((n) => !n.readAt) && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="flex items-center gap-1 text-xs text-[#4A4945] hover:text-[#111111]"
              >
                <CheckCheck size={14} /> Tout marquer lu
              </button>
            )}
          </div>

          {loading && <p className="px-4 py-6 text-sm text-[#6B6A65]">Chargement…</p>}
          {!loading && error && <p className="px-4 py-6 text-sm text-red-600">{error}</p>}
          {!loading && !error && notifications.length === 0 && (
            <p className="px-4 py-6 text-sm text-[#6B6A65]">Aucune notification.</p>
          )}

          {!loading &&
            !error &&
            notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => handleClickNotification(n)}
                className={`w-full text-left px-4 py-3 border-b border-[#F0EEE8] hover:bg-[#F7F6F3] transition-colors ${
                  n.readAt ? '' : 'bg-[#FFF7F5]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className={`text-sm ${n.readAt ? 'font-normal text-[#4A4945]' : 'font-semibold text-[#111111]'}`}>
                    {n.title}
                  </span>
                  {!n.readAt && <span className="mt-1 w-2 h-2 rounded-full bg-[#FF5A44] shrink-0" aria-hidden />}
                  {n.readAt && <Check size={14} className="mt-0.5 text-[#B9B6AC] shrink-0" aria-hidden />}
                </div>
                <p className="mt-1 text-xs text-[#6B6A65] line-clamp-2">{n.body}</p>
                <p className="mt-1 text-[11px] text-[#9A978E]">
                  {new Date(n.createdAt).toLocaleString('fr-FR')}
                </p>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
