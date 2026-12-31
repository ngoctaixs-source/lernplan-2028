import React, { useState, useMemo } from 'react';
import { motion } from 'framer-motion';
import { Search, X, BookOpen, BookMarked, Layers, ChevronRight, FileText } from 'lucide-react';
import { SPRING_SMOOTH } from './StudioMotion';
import { playTap } from '../lib/sound';

export default function SearchModal({
  subjects,
  lessons,
  sections,
  vocabularies,
  flashcards,
  onClose,
  onOpenLesson,
  onGoToVocab,
}) {
  const [query, setQuery] = useState('');

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return null;

    const matchedLessons = lessons
      .filter(
        (l) =>
          (l.title_de || '').toLowerCase().includes(q) ||
          (l.title_vn || '').toLowerCase().includes(q) ||
          (l.overview_de || '').toLowerCase().includes(q)
      )
      .slice(0, 6);

    const matchedSections = sections
      .filter(
        (s) =>
          (s.heading_de || '').toLowerCase().includes(q) ||
          (s.content_de || '').toLowerCase().includes(q) ||
          (s.content_vn || '').toLowerCase().includes(q)
      )
      .slice(0, 8);

    const matchedVocab = vocabularies
      .filter(
        (v) =>
          (v.word_de || '').toLowerCase().includes(q) ||
          (v.meaning_vn || '').toLowerCase().includes(q)
      )
      .slice(0, 8);

    const matchedCards = flashcards
      .filter(
        (c) =>
          (c.front_de || '').toLowerCase().includes(q) ||
          (c.back_de || '').toLowerCase().includes(q) ||
          (c.back_vn || '').toLowerCase().includes(q)
      )
      .slice(0, 6);

    return { matchedLessons, matchedSections, matchedVocab, matchedCards };
  }, [query, lessons, sections, vocabularies, flashcards]);

  const lessonMap = useMemo(() => {
    const m = {};
    lessons.forEach((l) => (m[l.id] = l));
    return m;
  }, [lessons]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/65 backdrop-blur-sm p-4 pt-12 sm:pt-20 overflow-y-auto cursor-pointer"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: -8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: -6 }}
        transition={SPRING_SMOOTH}
        onClick={(e) => e.stopPropagation()}
        className="cursor-default bg-white/98 dark:bg-slate-900/98 backdrop-blur-xl w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 studio-card overflow-hidden"
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200/80 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm điều luật (§ 631, § 50a), khái niệm, từ vựng hoặc bài học..."
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          <kbd className="hidden sm:inline px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-slate-100 dark:bg-slate-800 rounded border border-slate-200 dark:border-slate-700">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-3.5 space-y-4">
          {!results ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-xs text-slate-400">
                Nhập ít nhất 2 ký tự để tìm toàn bộ bài học, từ vựng và thẻ nhớ.
              </p>
              <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                {['§ 50a', 'Break-even', 'KSK', 'MVStättV', 'Bilanz'].map((hint) => (
                  <button
                    key={hint}
                    type="button"
                    onClick={() => {
                      playTap();
                      setQuery(hint);
                    }}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                  >
                    {hint}
                  </button>
                ))}
              </div>
            </div>
          ) : results.matchedLessons.length === 0 &&
            results.matchedSections.length === 0 &&
            results.matchedVocab.length === 0 &&
            results.matchedCards.length === 0 ? (
            <p className="text-sm text-center text-slate-500 py-10">Không có kết quả cho “{query}”.</p>
          ) : (
            <>
              {results.matchedLessons.length > 0 && (
                <div className="space-y-1">
                  <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <BookOpen className="w-3 h-3" /> Bài học ({results.matchedLessons.length})
                  </p>
                  {results.matchedLessons.map((l) => (
                    <button
                      key={l.id}
                      onClick={() => {
                        playTap();
                        onOpenLesson(l.id, 'study');
                        onClose();
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 flex items-center justify-between gap-2 transition"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{l.title_de}</p>
                        {l.title_vn && <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{l.title_vn}</p>}
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}

              {results.matchedSections.length > 0 && (
                <div className="space-y-1">
                  <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <FileText className="w-3 h-3" /> Mục nội dung ({results.matchedSections.length})
                  </p>
                  {results.matchedSections.map((s) => {
                    const les = lessonMap[s.lesson_id];
                    return (
                      <button
                        key={s.id}
                        onClick={() => {
                          playTap();
                          if (s.lesson_id) onOpenLesson(s.lesson_id, 'study');
                          onClose();
                        }}
                        className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 flex items-center justify-between gap-2 transition"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{s.heading_de}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {les?.title_de || ''}
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}

              {results.matchedVocab.length > 0 && (
                <div className="space-y-1">
                  <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <BookMarked className="w-3 h-3" /> Từ vựng ({results.matchedVocab.length})
                  </p>
                  {results.matchedVocab.map((v) => (
                    <button
                      key={v.id}
                      onClick={() => {
                        playTap();
                        if (v.lesson_id) onOpenLesson(v.lesson_id, 'vocab');
                        else onGoToVocab?.();
                        onClose();
                      }}
                      className="w-full text-left px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 flex items-center justify-between gap-2 transition"
                    >
                      <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {v.article ? `${v.article} ` : ''}{v.word_de}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 truncate">{v.meaning_vn}</span>
                    </button>
                  ))}
                </div>
              )}

              {results.matchedCards.length > 0 && (
                <div className="space-y-1">
                  <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Layers className="w-3 h-3" /> Flashcard ({results.matchedCards.length})
                  </p>
                  {results.matchedCards.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => {
                        playTap();
                        if (c.lesson_id) onOpenLesson(c.lesson_id, 'cards');
                        onClose();
                      }}
                      className="w-full text-left px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 flex items-center justify-between gap-2 transition"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{c.front_de}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{c.back_de}</p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
