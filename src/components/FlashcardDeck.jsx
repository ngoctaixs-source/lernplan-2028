import React, { useState, useMemo, useEffect, useRef } from 'react';
import { motion, AnimatePresence, useMotionValue, useTransform } from 'framer-motion';
import {
  Volume2,
  RotateCw,
  ChevronLeft,
  ChevronRight,
  Shuffle,
  List,
  Layers,
  Sparkles,
  Plus,
  Trash2,
  Loader2,
  Languages,
  Eye,
  EyeOff,
  X,
  Check,
} from 'lucide-react';
import { isCardDue, formatNextReviewLabel, shuffleArrayFisherYates } from '../lib/seedData';
import { speakGerman } from '../lib/tts';
import { callGeminiApi } from '../lib/api';
import { playFlip, playSuccess, playSoftError, playTap } from '../lib/sound';
import { SPRING_SNAPPY, SPRING_SMOOTH } from './StudioMotion';
import RichContent from './RichContent';

export default function FlashcardDeck({
  cards = [],
  progressMap = {},
  onSetMastery,
  showVn = true,
  ttsRate = 1.0,
  dictMode = true,
  onWordClick = null,
  isAdmin = false,
  onGenerateMoreCards = null,
  onAddManualCard = null,
  onDeleteCard = null,
  subjectMap = null,
}) {
  const [filterMode, setFilterMode] = useState('due'); // 'due' | 'all' | 'mastered'
  const [viewMode, setViewMode] = useState('deck'); // 'deck' | 'list'
  const [shuffledOrder, setShuffledOrder] = useState(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [showFrontVn, setShowFrontVn] = useState(true);
  const [frontTranslations, setFrontTranslations] = useState({});
  const [translatingCardId, setTranslatingCardId] = useState(null);

  const [generating, setGenerating] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [draft, setDraft] = useState({
    category: 'Fachbegriff',
    front_de: '',
    hint_vn: '',
    back_de: '',
    back_vn: '',
    example_de: '',
    example_vn: '',
  });
  const [savingCard, setSavingCard] = useState(false);

  // Gesture physics for tactile swipe-to-rate
  const dragX = useMotionValue(0);
  const cardRotate = useTransform(dragX, [-220, 0, 220], [-9, 0, 9]);
  const rightCueOpacity = useTransform(dragX, [24, 110], [0, 1]);
  const leftCueOpacity = useTransform(dragX, [-110, -24], [1, 0]);
  const didDragRef = useRef(false);

  const dueCount = useMemo(() => cards.filter((c) => isCardDue(progressMap[c.id])).length, [cards, progressMap]);
  const masteredCount = useMemo(
    () => cards.filter((c) => progressMap[c.id]?.status === 'mastered').length,
    [cards, progressMap]
  );

  const filteredCards = useMemo(() => {
    let base = cards;
    if (filterMode === 'due') {
      base = cards.filter((c) => isCardDue(progressMap[c.id]));
      if (base.length === 0 && cards.length > 0) base = cards;
    } else if (filterMode === 'mastered') {
      base = cards.filter((c) => progressMap[c.id]?.status === 'mastered');
    }

    if (Array.isArray(shuffledOrder) && shuffledOrder.length > 0) {
      const byId = new Map(base.map((c) => [c.id, c]));
      const ordered = shuffledOrder.map((id) => byId.get(id)).filter(Boolean);
      const seen = new Set(ordered.map((c) => c.id));
      base.forEach((c) => {
        if (!seen.has(c.id)) ordered.push(c);
      });
      return ordered;
    }
    return base;
  }, [cards, progressMap, filterMode, shuffledOrder]);

  const safeIdx = Math.min(currentIdx, Math.max(0, filteredCards.length - 1));
  const activeCard = filteredCards[safeIdx] || null;

  useEffect(() => {
    setFlipped(false);
    dragX.set(0);
  }, [safeIdx, filterMode, dragX]);

  const toggleFlip = () => {
    playFlip();
    setFlipped((f) => !f);
  };

  const handleRate = async (status) => {
    if (!activeCard || !onSetMastery) return;
    if (status === 'mastered') playSuccess();
    else if (status === 'new') playSoftError();
    else playTap();

    const ratedId = activeCard.id;
    const wasDueFilter = filterMode === 'due' && dueCount > 0;
    const willLeaveDueList = wasDueFilter && (status === 'learning' || status === 'mastered');

    if (status === 'new' && filteredCards.length > 1) {
      const curIds = filteredCards.map((c) => c.id);
      const pos = curIds.indexOf(ratedId);
      if (pos !== -1) {
        curIds.splice(pos, 1);
        const reinsertPos = Math.min(curIds.length, pos + 2);
        curIds.splice(reinsertPos, 0, ratedId);
        setShuffledOrder(curIds);
      }
      await onSetMastery(ratedId, 'new');
      setFlipped(false);
      dragX.set(0);
      setCurrentIdx(Math.min(safeIdx, Math.max(0, filteredCards.length - 1)));
      return;
    }

    await onSetMastery(ratedId, status);
    setFlipped(false);
    dragX.set(0);

    if (willLeaveDueList) {
      const nextLen = Math.max(1, filteredCards.length - 1);
      setCurrentIdx((i) => Math.min(i, nextLen - 1));
    } else if (filteredCards.length > 1) {
      setCurrentIdx((i) => (i + 1) % filteredCards.length);
    }
  };

  useEffect(() => {
    if (viewMode !== 'deck' || !activeCard || showAddForm) return undefined;
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') {
        e.preventDefault();
        toggleFlip();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        playTap();
        setCurrentIdx((i) => (i + 1) % Math.max(1, filteredCards.length));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        playTap();
        setCurrentIdx((i) => (i - 1 + Math.max(1, filteredCards.length)) % Math.max(1, filteredCards.length));
      } else if (e.key === '1') {
        handleRate('new');
      } else if (e.key === '2') {
        handleRate('learning');
      } else if (e.key === '3') {
        handleRate('mastered');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewMode, activeCard, filteredCards, safeIdx, filterMode, dueCount, showAddForm]);

  const handleShuffle = () => {
    playTap();
    const ids = shuffleArrayFisherYates(filteredCards.map((c) => c.id));
    setShuffledOrder(ids);
    setCurrentIdx(0);
    setFlipped(false);
  };

  const handleTranslateFront = async (card, e) => {
    if (e) e.stopPropagation();
    if (!card?.front_de || translatingCardId === card.id) return;
    setTranslatingCardId(card.id);
    try {
      const res = await callGeminiApi('translate_phrase', { text: card.front_de });
      if (res?.translation_vn) {
        setFrontTranslations((prev) => ({ ...prev, [card.id]: res.translation_vn }));
        setShowFrontVn(true);
      }
    } catch {
      // ignore
    } finally {
      setTranslatingCardId(null);
    }
  };

  const handleCreateManual = async (e) => {
    e.preventDefault();
    if (!draft.front_de.trim() || !draft.back_de.trim() || !onAddManualCard) return;
    setSavingCard(true);
    try {
      await onAddManualCard(draft);
      setDraft({
        category: 'Fachbegriff',
        front_de: '',
        hint_vn: '',
        back_de: '',
        back_vn: '',
        example_de: '',
        example_vn: '',
      });
      setShowAddForm(false);
    } finally {
      setSavingCard(false);
    }
  };

  const handleGenerateAI = async () => {
    if (!onGenerateMoreCards || generating) return;
    setGenerating(true);
    try {
      await onGenerateMoreCards();
    } finally {
      setGenerating(false);
    }
  };

  const pct = cards.length ? Math.round((masteredCount / cards.length) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* Control Strip */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 studio-card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Thẻ ghi nhớ (SRS)
              </h2>
              <span className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                {masteredCount}/{cards.length} ({pct}%)
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Vuốt phải để đánh dấu đã thuộc, vuốt trái để ôn lại · Nhấn Space để lật thẻ.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              {[
                { id: 'due', label: `Đến hạn (${dueCount})` },
                { id: 'all', label: `Tất cả (${cards.length})` },
                { id: 'mastered', label: `Đã thuộc (${masteredCount})` },
              ].map((f) => {
                const active = filterMode === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      playTap();
                      setFilterMode(f.id);
                      setCurrentIdx(0);
                    }}
                    className={`relative px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                      active ? 'text-slate-900 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="flashcardFilterPill"
                        transition={SPRING_SNAPPY}
                        className="absolute inset-0 bg-white dark:bg-slate-900 rounded-lg shadow-sm"
                      />
                    )}
                    <span className="relative z-10 tabular-nums">{f.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleShuffle}
              title="Trộn thứ tự"
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition active:scale-95"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => {
                playTap();
                setViewMode((m) => (m === 'deck' ? 'list' : 'deck'));
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition active:scale-95"
            >
              {viewMode === 'deck' ? <List className="w-3.5 h-3.5" /> : <Layers className="w-3.5 h-3.5" />}
              {viewMode === 'deck' ? 'Danh sách' : 'Chế độ thẻ'}
            </button>
          </div>
        </div>

        {(isAdmin || (showVn && viewMode === 'deck')) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && onGenerateMoreCards && (
                <button
                  type="button"
                  disabled={generating}
                  onClick={handleGenerateAI}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                >
                  {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-indigo-500" />}
                  Tạo thêm 5 thẻ
                </button>
              )}
              {isAdmin && onAddManualCard && (
                <button
                  type="button"
                  onClick={() => setShowAddForm((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition"
                >
                  <Plus className="w-3.5 h-3.5" /> Thêm thẻ
                </button>
              )}
            </div>

            {showVn && viewMode === 'deck' && (
              <button
                type="button"
                onClick={() => {
                  playTap();
                  setShowFrontVn((v) => !v);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                  showFrontVn
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border-slate-300 dark:border-slate-700'
                    : 'bg-transparent text-slate-500 border-slate-200 dark:border-slate-800'
                }`}
              >
                {showFrontVn ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                Gợi ý VN: {showFrontVn ? 'Hiện' : 'Ẩn'}
              </button>
            )}
          </div>
        )}

        {/* Manual Add Card Form */}
        {isAdmin && showAddForm && (
          <form onSubmit={handleCreateManual} className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 dark:text-white">Tạo thẻ mới</span>
              <button type="button" onClick={() => setShowAddForm(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                value={draft.front_de}
                onChange={(e) => setDraft({ ...draft, front_de: e.target.value })}
                placeholder="Mặt trước tiếng Đức *"
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                required
              />
              <input
                value={draft.hint_vn}
                onChange={(e) => setDraft({ ...draft, hint_vn: e.target.value })}
                placeholder="Gợi ý tiếng Việt"
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
              />
              <textarea
                rows={2}
                value={draft.back_de}
                onChange={(e) => setDraft({ ...draft, back_de: e.target.value })}
                placeholder="Đáp án tiếng Đức *"
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
                required
              />
              <textarea
                rows={2}
                value={draft.back_vn}
                onChange={(e) => setDraft({ ...draft, back_vn: e.target.value })}
                placeholder="Giải thích tiếng Việt"
                className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
              />
            </div>
            <div className="flex justify-end">
              <button type="submit" disabled={savingCard} className="px-4 py-2 btn-studio-primary font-semibold rounded-xl">
                {savingCard ? 'Đang lưu...' : 'Lưu thẻ'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Empty State */}
      {filteredCards.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Không có thẻ trong mục này.</p>
          {cards.length > 0 && (
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Xem toàn bộ {cards.length} thẻ
            </button>
          )}
        </div>
      ) : viewMode === 'list' ? (
        /* LIST VIEW */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredCards.map((c) => {
            const prog = progressMap[c.id];
            const status = prog?.status || 'new';
            return (
              <div
                key={c.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 studio-card p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {c.category || 'Fachbegriff'}
                    </span>
                    {subjectMap && c.subject_id && subjectMap[c.subject_id] && (
                      <span className="text-[10px] font-mono text-slate-400 truncate max-w-[140px]">
                        {subjectMap[c.subject_id].split('·')[0].trim()}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => speakGerman(c.front_de, ttsRate)}
                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                    </button>
                    {isAdmin && onDeleteCard && (
                      <button
                        type="button"
                        onClick={() => onDeleteCard(c.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="text-sm font-bold text-slate-900 dark:text-white">
                  <RichContent text={c.front_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
                {showVn && (frontTranslations[c.id] || c.hint_vn) && (
                  <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                    {frontTranslations[c.id] || c.hint_vn}
                  </p>
                )}

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                  <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-200">
                    <RichContent text={c.back_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                  </div>
                  {showVn && c.back_vn && (
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      <RichContent text={c.back_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                    </div>
                  )}
                </div>
                <div className="text-[10px] font-mono text-slate-400">
                  {status === 'mastered' ? 'Đã thuộc' : status === 'learning' ? 'Tạm nhớ' : 'Chưa thuộc'} · {formatNextReviewLabel(prog)}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* GESTURE-DRIVEN 3D DECK VIEW */
        <div className="space-y-4">
          <div className="flex items-center justify-between text-xs px-1">
            <span className="font-mono font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
              {safeIdx + 1} / {filteredCards.length}
            </span>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                progressMap[activeCard.id]?.status === 'mastered'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                  : progressMap[activeCard.id]?.status === 'learning'
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {progressMap[activeCard.id]?.status === 'mastered'
                ? `Đã thuộc · ${formatNextReviewLabel(progressMap[activeCard.id])}`
                : progressMap[activeCard.id]?.status === 'learning'
                ? `Tạm nhớ · ${formatNextReviewLabel(progressMap[activeCard.id])}`
                : 'Chưa thuộc'}
            </span>
          </div>

          {/* Swipeable Spring Card Stage */}
          <div className="relative perspective-1000 select-none">
            {/* Swipe Directional Cues */}
            <motion.div
              style={{ opacity: leftCueOpacity }}
              className="pointer-events-none absolute top-5 left-5 z-20 px-3 py-1 rounded-full bg-rose-600 text-white text-xs font-bold shadow-lg flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" /> Ôn lại
            </motion.div>
            <motion.div
              style={{ opacity: rightCueOpacity }}
              className="pointer-events-none absolute top-5 right-5 z-20 px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-bold shadow-lg flex items-center gap-1"
            >
              <Check className="w-3.5 h-3.5" /> Đã thuộc
            </motion.div>

            <AnimatePresence mode="wait">
              <motion.div
                key={activeCard.id}
                style={{ x: dragX, rotate: cardRotate }}
                drag="x"
                dragConstraints={{ left: 0, right: 0 }}
                dragElastic={0.65}
                onDragStart={() => {
                  didDragRef.current = true;
                }}
                onDragEnd={(_, info) => {
                  setTimeout(() => {
                    didDragRef.current = false;
                  }, 60);
                  if (info.offset.x > 110 || info.velocity.x > 520) {
                    handleRate('mastered');
                  } else if (info.offset.x < -110 || info.velocity.x < -520) {
                    handleRate('new');
                  }
                }}
                initial={{ opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.14 } }}
                transition={SPRING_SMOOTH}
                onClick={() => {
                  if (didDragRef.current) return;
                  toggleFlip();
                }}
                className="min-h-[300px] sm:min-h-[340px] bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 studio-card p-6 sm:p-8 cursor-grab active:cursor-grabbing flex flex-col justify-between gap-5"
              >
                {/* Card Top Bar */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wider bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {activeCard.category || 'Fachbegriff'}
                    </span>
                    <span className="text-[11px] font-medium text-slate-400">
                      {flipped ? 'Đáp án' : 'Câu hỏi'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => {
                        playTap();
                        speakGerman(flipped ? activeCard.back_de : activeCard.front_de, ttsRate);
                      }}
                      title="Nghe phát âm"
                      className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition active:scale-95"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                    {isAdmin && onDeleteCard && (
                      <button
                        type="button"
                        onClick={() => onDeleteCard(activeCard.id)}
                        title="Xóa thẻ"
                        className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-rose-600 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Animated Face Switch */}
                <AnimatePresence mode="wait">
                  {!flipped ? (
                    <motion.div
                      key="front"
                      initial={{ opacity: 0, rotateX: -12, y: 6 }}
                      animate={{ opacity: 1, rotateX: 0, y: 0 }}
                      exit={{ opacity: 0, rotateX: 12, y: -6 }}
                      transition={{ duration: 0.16 }}
                      className="flex-1 flex flex-col items-center justify-center text-center space-y-4 py-3"
                    >
                      <div className="font-serif text-2xl sm:text-3xl font-medium text-slate-900 dark:text-white leading-snug max-w-2xl tracking-tight">
                        <RichContent text={activeCard.front_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                      </div>

                      {showVn && showFrontVn && (
                        <div className="max-w-xl w-full space-y-2" onClick={(e) => e.stopPropagation()}>
                          {(frontTranslations[activeCard.id] || activeCard.hint_vn) ? (
                            <div className="inline-block px-4 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200">
                              <RichContent
                                text={frontTranslations[activeCard.id] || activeCard.hint_vn}
                                mixedGerman
                                dictMode={dictMode}
                                onWordClick={onWordClick}
                              />
                            </div>
                          ) : null}

                          {!frontTranslations[activeCard.id] && (
                            <div>
                              <button
                                type="button"
                                disabled={translatingCardId === activeCard.id}
                                onClick={(e) => handleTranslateFront(activeCard, e)}
                                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100/80 dark:bg-slate-800/70 transition"
                              >
                                {translatingCardId === activeCard.id ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" /> Đang dịch...
                                  </>
                                ) : (
                                  <>
                                    <Languages className="w-3 h-3" />
                                    Dịch câu tiếng Đức
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </motion.div>
                  ) : (
                    <motion.div
                      key="back"
                      initial={{ opacity: 0, rotateX: 12, y: 6 }}
                      animate={{ opacity: 1, rotateX: 0, y: 0 }}
                      exit={{ opacity: 0, rotateX: -12, y: -6 }}
                      transition={{ duration: 0.16 }}
                      className="flex-1 flex flex-col justify-center space-y-4 py-2"
                    >
                      <div className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white leading-relaxed">
                        <RichContent text={activeCard.back_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                      </div>

                      {showVn && activeCard.back_vn && (
                        <div className="bg-slate-50 dark:bg-slate-800/70 border-l-2 border-indigo-500 rounded-r-xl px-4 py-3 text-sm text-slate-700 dark:text-slate-200">
                          <RichContent text={activeCard.back_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                        </div>
                      )}

                      {(activeCard.example_de || activeCard.example_vn) && (
                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                            Ví dụ
                          </span>
                          {activeCard.example_de && (
                            <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-200">
                              <RichContent text={activeCard.example_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                            </div>
                          )}
                          {showVn && activeCard.example_vn && (
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              <RichContent text={activeCard.example_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                            </div>
                          )}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Subtle Card Footer */}
                <div className="text-center text-[11px] text-slate-400">
                  Chạm thẻ để lật · Vuốt trái để ôn lại, vuốt phải nếu đã thuộc
                </div>
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Bottom Nav & SRS Rating Bar */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  playTap();
                  setCurrentIdx((i) => (i - 1 + filteredCards.length) % filteredCards.length);
                }}
                className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition active:scale-95"
                title="Thẻ trước"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={toggleFlip}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 text-xs font-semibold transition active:scale-95"
              >
                <RotateCw className="w-3.5 h-3.5" /> Lật thẻ
              </button>
              <button
                type="button"
                onClick={() => {
                  playTap();
                  setCurrentIdx((i) => (i + 1) % filteredCards.length);
                }}
                className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition active:scale-95"
                title="Thẻ sau"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 w-full sm:w-auto">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => handleRate('new')}
                className="px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-950/80 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/80 text-center transition"
              >
                <div className="text-xs font-bold">Chưa thuộc</div>
                <div className="text-[10px] opacity-75">Lặp lại sớm</div>
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => handleRate('learning')}
                className="px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/80 text-center transition"
              >
                <div className="text-xs font-bold">Tạm nhớ</div>
                <div className="text-[10px] opacity-75">Hẹn 1 ngày</div>
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => handleRate('mastered')}
                className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/80 text-center transition"
              >
                <div className="text-xs font-bold">Đã thuộc</div>
                <div className="text-[10px] opacity-75">Hẹn 3+ ngày</div>
              </motion.button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
