import { useState } from 'react';
import { MessageSquare, PhoneCall, Send, UserCheck, X } from 'lucide-react';
import { api } from '../api/client';
import type { ChatSource, UserSession } from '../shared/types';

interface ChatMessageItem {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  sources?: ChatSource[];
  requiresHumanEscalation?: boolean;
}

interface ChatbotDrawerProps {
  isOpen: boolean;
  onToggle: (open: boolean) => void;
  session: UserSession | null;
  activeCaseId?: string | null;
  onEscalateToHuman: () => void;
}

export function ChatbotDrawer({
  isOpen,
  onToggle,
  session,
  activeCaseId,
  onEscalateToHuman,
}: ChatbotDrawerProps) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: "Bonjour, je suis l'Agent IA de facilitation patrimoniale. Posez-moi une question sur les documents d'indivision, les étapes du parcours, ou sur l'avancement de votre dossier après connexion.",
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [showVoicePreview, setShowVoicePreview] = useState(false);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const q = input.trim();
    if (!q || loading) return;

    const userMsg: ChatMessageItem = { id: `u-${Date.now()}`, sender: 'user', text: q };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const res = await api.askChatbot({ question: q, caseId: activeCaseId }, session?.token);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: res.answer,
          sources: res.sources,
          requiresHumanEscalation: res.requiresHumanEscalation,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text:
            err instanceof Error
              ? err.message
              : "Le service assistant n'a pas pu répondre. Vous pouvez contacter directement Maître Jean-Marie.",
          requiresHumanEscalation: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={() => onToggle(true)}
          aria-label="Ouvrir l'assistant IA de facilitation patrimoniale"
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2.5 bg-[#111111] text-white px-4 py-3 text-sm font-semibold shadow-lg hover:bg-[#FF5A44] transition-colors"
        >
          <MessageSquare className="w-4 h-4" />
          <span>J&apos;ai une question</span>
        </button>
      )}

      {isOpen && (
        <aside
          aria-label="Agent IA de facilitation patrimoniale"
          className="fixed bottom-4 right-4 z-50 w-[calc(100vw-2rem)] max-w-md bg-white border border-[#111111] shadow-2xl flex flex-col max-h-[82vh]"
        >
          <div className="px-4 py-3.5 bg-[#111111] text-white flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-semibold">Agent IA de facilitation</h2>
              <p className="text-xs text-[#C7C5BE]">
                {session ? `Connecté : ${session.fullName}` : 'Mode public · Base documentaire M432Hz'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowVoicePreview((v) => !v)}
                aria-label="Aperçu assistant vocal"
                title="Assistant téléphonique (préparé pour extension)"
                className="p-1.5 text-[#C7C5BE] hover:text-white"
              >
                <PhoneCall className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onToggle(false)}
                aria-label="Fermer l'assistant"
                className="p-1.5 text-[#C7C5BE] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {showVoicePreview && (
            <div className="px-4 py-3 bg-[#F3F2EE] border-b border-[#D8D5CD] text-xs text-[#262626]">
              <p className="font-semibold text-[#111111]">
                Assistant téléphonique vocal · PRÉPARÉ POUR EXTENSION
              </p>
              <p className="mt-1">
                Architecture prête pour recevoir les appels, identifier le demandeur, consulter le statut autorisé du dossier et transférer vers Maître Jean-Marie.
              </p>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#FAF9F6]">
            {messages.map((m) => (
              <div
                key={m.id}
                className={m.sender === 'user' ? 'ml-8 bg-[#111111] text-white p-3 text-sm' : 'mr-4 bg-white border border-[#E5E3DC] p-3 text-sm text-[#111111]'}
              >
                <p className="whitespace-pre-line leading-relaxed">{m.text}</p>
                {m.sources && m.sources.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-[#E5E3DC] text-xs text-[#6B6A65] space-y-1">
                    <p className="font-medium text-[#4A4945]">Sources consultées :</p>
                    {m.sources.slice(0, 2).map((s, idx) => (
                      <p key={idx} className="truncate">
                        {s.sourceType} · {s.title}
                      </p>
                    ))}
                  </div>
                )}
                {m.requiresHumanEscalation && (
                  <button
                    type="button"
                    onClick={onEscalateToHuman}
                    className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#FF5A44] hover:underline"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Solliciter Maître Jean-Marie (humain)</span>
                  </button>
                )}
              </div>
            ))}
            {loading && <p className="text-xs text-[#6B6A65]">Recherche documentaire et rédaction...</p>}
          </div>

          <div className="px-4 py-2 border-t border-[#E5E3DC] bg-white flex items-center justify-between text-xs text-[#6B6A65]">
            <button
              type="button"
              onClick={() => setInput('Quels documents sont nécessaires pour une indivision ?')}
              className="hover:text-[#111111] truncate"
            >
              Ex : Pièces indivision ?
            </button>
            <button
              type="button"
              onClick={onEscalateToHuman}
              className="text-[#111111] font-medium hover:text-[#FF5A44] whitespace-nowrap shrink-0 ml-2"
            >
              Parler à un humain
            </button>
          </div>

          <form onSubmit={handleSend} className="p-3 border-t border-[#D8D5CD] bg-white flex gap-2">
            <label htmlFor="chatbot-input" className="sr-only">
              Votre question
            </label>
            <input
              id="chatbot-input"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Posez votre question..."
              className="flex-1 border border-[#D8D5CD] px-3 py-2 text-sm text-[#111111] focus:outline-none focus:border-[#111111]"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="Envoyer la question"
              className="px-3.5 py-2 bg-[#111111] text-white hover:bg-[#FF5A44] disabled:opacity-40 transition-colors"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </aside>
      )}
    </>
  );
}
