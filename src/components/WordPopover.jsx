import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Volume2, Loader2, BookmarkPlus, Check, AlertCircle } from 'lucide-react';
import { speakGerman } from '../lib/tts';
import { ARTICLE_STYLE } from '../lib/seedData';
import { SPRING_SMOOTH } from './StudioMotion';
import { playTap, playSuccess } from '../lib/sound';

export default function WordPopover({
  lookupState, // { word, loading, data, error, saved }
  ttsRate,
  isAdmin,
  canSaveToLesson,
  onClose,
  onSaveToVocab,
}) {
  const { word, loading, data, error, saved } = lookupState || {};
  const articleKey = (data?.article || '').toLowerCase();
  const articleClass =
    ARTICLE_STYLE[articleKey] ||
    'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';

  return (
    <AnimatePresence>
      {lookupState && (
        <motion.div
          key="word-popover-sheet"
          initial={{ y: 42, opacity: 0, scale: 0.97 }}
          animate={{ y: 0, opacity: 1, scale: 1 }}
          exit={{ y: 36, opacity: 0, scale: 0.97 }}
          transition={SPRING_SMOOTH}
          drag="y"
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0.05, bottom: 0.45 }}
          onDragEnd={(_, info) => {
            if (info.offset.y > 70 || info.velocity.y > 380) {
              onClose?.();
            }
          }}
          className="fixed bottom-0 sm:bottom-5 left-0 right-0 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-50 w-full sm:w-[94vw] sm:max-w-lg"
        >
          <div className="bg-white/98 dark:bg-slate-900/98 backdrop-blur-xl rounded-t-3xl sm:rounded-2xl shadow-2xl border-t sm:border border-slate-200 dark:border-slate-700/90 studio-card overflow-hidden">
            {/* Mobile drag handle */}
            <div className="sm:hidden pt-2.5 pb-0.5 flex justify-center cursor-grab active:cursor-grabbing">
              <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>

            {/* Top bar */}
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Từ điển DE → VN
                </span>
                {data?.word_type && (
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    {data.word_type}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg transition"
                aria-label="Đóng"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Content */}
            <div className="p-4 pb-6 sm:pb-4 space-y-3">
              {loading ? (
                <div className="py-5 flex items-center justify-center gap-2.5 text-sm text-slate-600 dark:text-slate-300 font-medium">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
                  Đang tra “{word}”...
                </div>
              ) : error ? (
                <div className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-400 py-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              ) : data ? (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {data.article && (
                          <span className={`px-2 py-0.5 rounded-md text-xs font-bold border ${articleClass}`}>
                            {data.article}
                          </span>
                        )}
                        <h4 className="font-serif text-xl font-medium text-slate-900 dark:text-white tracking-tight">
                          {data.lemma_de || word}
                        </h4>
                        {data.plural && (
                          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                            Pl. {data.plural}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-indigo-700 dark:text-indigo-400">
                        {data.meaning_vn}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        playTap();
                        speakGerman(data.article ? `${data.article} ${data.lemma_de}` : data.lemma_de || word, ttsRate);
                      }}
                      className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition shrink-0 active:scale-95"
                      title="Nghe phát âm"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  </div>

                  {data.grammar_note_vn && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 rounded-xl px-3 py-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">Ngữ pháp: </span>
                      {data.grammar_note_vn}
                    </p>
                  )}

                  {(data.example_de || data.example_vn) && (
                    <div className="bg-slate-50/90 dark:bg-slate-800/50 border-l-2 border-indigo-400/70 rounded-r-xl px-3.5 py-2.5 text-xs space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium text-slate-800 dark:text-slate-100">{data.example_de}</p>
                        {data.example_de && (
                          <button
                            type="button"
                            onClick={() => {
                              playTap();
                              speakGerman(data.example_de, ttsRate);
                            }}
                            className="text-slate-400 hover:text-indigo-500 shrink-0"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      {data.example_vn && (
                        <p className="text-slate-500 dark:text-slate-400">{data.example_vn}</p>
                      )}
                    </div>
                  )}

                  {isAdmin && canSaveToLesson && (
                    <div className="pt-1 flex justify-end">
                      <button
                        type="button"
                        disabled={saved}
                        onClick={() => {
                          playSuccess();
                          onSaveToVocab?.(data);
                        }}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition active:scale-95 ${
                          saved
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                            : 'btn-studio-primary'
                        }`}
                      >
                        {saved ? (
                          <>
                            <Check className="w-3.5 h-3.5" /> Đã lưu từ vựng
                          </>
                        ) : (
                          <>
                            <BookmarkPlus className="w-3.5 h-3.5" /> Lưu vào bài học
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
