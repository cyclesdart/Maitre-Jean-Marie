import { useState } from 'react';
import { BookOpen, MessageSquare, Play, Sparkles } from 'lucide-react';
import type { MediaArticle, MediaVideo } from '../shared/types';

interface MediaHubProps {
  articles: MediaArticle[];
  videos: MediaVideo[];
  onStartDossier: () => void;
  onAskQuestion: () => void;
}

const CATEGORIES = [
  'Toutes',
  'Actualités',
  'Vidéos',
  'Interviews',
  'Cas concrets',
  'Guides',
  'Questions fréquentes',
] as const;

export function MediaHub({
  articles,
  videos,
  onStartDossier,
  onAskQuestion,
}: MediaHubProps) {
  const [selectedCategory, setSelectedCategory] = useState<(typeof CATEGORIES)[number]>('Toutes');
  const [activeArticle, setActiveArticle] = useState<MediaArticle | null>(null);
  const [activeVideo, setActiveVideo] = useState<MediaVideo | null>(videos[0] ?? null);

  const filteredArticles =
    selectedCategory === 'Toutes' || selectedCategory === 'Vidéos'
      ? articles
      : articles.filter((a) => a.category === selectedCategory);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 space-y-10">
      {/* Media Identity Header — legally separated from Maître Jean-Marie facilitation service */}
      <div className="border-b border-[#D8D5CD] pb-6 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#FF5A44]">
            M432Hz — Média du patrimoine, de l’indivision et des enjeux immobiliers
          </p>
          <h1 className="mt-2 text-3xl sm:text-4xl font-display font-bold text-[#111111] tracking-tight">
            Guides, vidéos pédagogiques et retours d’expérience
          </h1>
          <p className="mt-2 text-sm text-[#4A4945] max-w-2xl">
            Entité éditoriale opérée par M432Hz (distincte juridiquement du service d’accompagnement porté par Maître Jean-Marie). Chaque article et transcription vidéo alimente la base documentaire de l’Agent IA.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={onAskQuestion}
            className="px-4 py-2 bg-white border border-[#111111] text-xs font-semibold hover:bg-[#FAF9F6] inline-flex items-center gap-1.5"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Poser une question</span>
          </button>
          <button
            type="button"
            onClick={onStartDossier}
            className="px-4 py-2 bg-[#111111] text-white text-xs font-semibold hover:bg-[#FF5A44] transition-colors"
          >
            Passer au diagnostic
          </button>
        </div>
      </div>

      {/* Category Navigation */}
      <div className="flex flex-wrap gap-1 p-1 bg-white border border-[#D8D5CD] w-fit">
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setSelectedCategory(cat)}
            className={`px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              selectedCategory === cat
                ? 'bg-[#111111] text-white'
                : 'text-[#4A4945] hover:text-[#111111]'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Video Player & Transcript Section */}
      {(selectedCategory === 'Toutes' || selectedCategory === 'Vidéos') && videos.length > 0 && (
        <section className="bg-white border border-[#D8D5CD] grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-7 bg-[#111111] text-white flex flex-col justify-between">
            <div className="relative aspect-video bg-black">
              <img
                src={activeVideo?.thumbnailUrl || videos[0].thumbnailUrl}
                alt={activeVideo?.title || videos[0].title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover opacity-80"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent flex flex-col justify-end p-6">
                <p className="text-xs text-[#FF5A44] font-semibold">
                  {activeVideo?.series || videos[0].series} · {activeVideo?.durationLabel || videos[0].durationLabel}
                </p>
                <h2 className="mt-1 text-xl font-display font-bold">
                  {activeVideo?.title || videos[0].title}
                </h2>
                <div className="mt-4 flex flex-wrap gap-2">
                  {(activeVideo?.chapters || videos[0].chapters).map((ch) => (
                    <span key={ch.time} className="text-xs bg-white/15 px-2.5 py-1 font-mono">
                      {ch.time} · {ch.label}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <div className="p-4 flex items-center justify-between border-t border-white/15 text-xs">
              <span className="inline-flex items-center gap-1.5 text-[#D8D5CD]">
                <Play className="w-3.5 h-3.5 text-[#FF5A44]" />
                <span>Lecteur &amp; chapitres · Transcription indexée pour le chatbot</span>
              </span>
              <div className="flex gap-2">
                {videos.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setActiveVideo(v)}
                    className={`px-2.5 py-1 border text-xs ${
                      activeVideo?.id === v.id
                        ? 'border-[#FF5A44] text-white'
                        : 'border-white/25 text-[#C7C5BE]'
                    }`}
                  >
                    {v.durationLabel}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 p-6 flex flex-col justify-between space-y-4">
            <div>
              <p className="text-xs font-semibold text-[#6B6A65] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#1E8BFF]" />
                <span>Transcription &amp; source RAG</span>
              </p>
              <p className="mt-2 text-sm font-medium text-[#111111]">
                {activeVideo?.summary || videos[0].summary}
              </p>
              <p className="mt-3 text-xs text-[#4A4945] leading-relaxed">
                {activeVideo?.transcript || videos[0].transcript}
              </p>
            </div>
            <div className="pt-4 border-t border-[#E5E3DC] flex items-center justify-between">
              <button
                type="button"
                onClick={onAskQuestion}
                className="text-xs font-semibold text-[#1E8BFF] hover:underline"
              >
                Interroger l’IA sur cette vidéo
              </button>
              <button
                type="button"
                onClick={onStartDossier}
                className="text-xs font-semibold text-[#111111] underline"
              >
                Créer mon dossier
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Articles Grid */}
      {selectedCategory !== 'Vidéos' && (
        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredArticles.map((art) => (
            <article key={art.id} className="bg-white border border-[#D8D5CD] flex flex-col justify-between">
              <div>
                <div className="aspect-[4/3] bg-[#EAE8E1] overflow-hidden">
                  <img
                    src={art.imageUrl}
                    alt={art.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-5">
                  <p className="text-xs text-[#6B6A65]">
                    {art.category} · {art.territoryFocus} · {art.readTimeMinutes} min
                  </p>
                  <h3 className="mt-2 text-lg font-display font-bold text-[#111111] leading-snug">
                    {art.title}
                  </h3>
                  <p className="mt-2 text-sm text-[#4A4945]">{art.excerpt}</p>
                </div>
              </div>
              <div className="px-5 pb-5 pt-3 border-t border-[#F3F2EE] flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setActiveArticle(art)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#111111] hover:text-[#FF5A44]"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Lire l&apos;article complet</span>
                </button>
                <button
                  type="button"
                  onClick={onStartDossier}
                  className="text-xs text-[#6B6A65] hover:text-[#111111]"
                >
                  Diagnostic
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {/* Article Reader Drawer/Panel */}
      {activeArticle && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="article-reader-title"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="max-w-2xl w-full bg-white border border-[#111111] p-6 sm:p-8 space-y-4 my-8">
            <div className="flex items-start justify-between gap-4 border-b border-[#E5E3DC] pb-4">
              <div>
                <p className="text-xs text-[#FF5A44] font-semibold">
                  {activeArticle.category} · {activeArticle.territoryFocus}
                </p>
                <h2 id="article-reader-title" className="mt-1 text-2xl font-display font-bold text-[#111111]">
                  {activeArticle.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveArticle(null)}
                className="text-xs font-semibold text-[#111111] border border-[#D8D5CD] px-3 py-1.5"
              >
                Fermer
              </button>
            </div>
            <p className="text-sm text-[#262626] leading-relaxed whitespace-pre-line">{activeArticle.body}</p>
            <div className="pt-4 border-t border-[#E5E3DC] flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-[#6B6A65]">
                Mots-clés SEO : {activeArticle.seoKeywords.join(' · ')}
              </p>
              <button
                type="button"
                onClick={() => {
                  setActiveArticle(null);
                  onStartDossier();
                }}
                className="px-4 py-2 bg-[#FF5A44] text-white text-xs font-semibold"
              >
                Démarrer mon dossier maintenant
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
