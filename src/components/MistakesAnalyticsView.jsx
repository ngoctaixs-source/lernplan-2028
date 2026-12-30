import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  BarChart3,
  Volume2,
  RotateCcw,
  Award,
  Play,
  ArrowLeft,
  XCircle,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { speakGerman } from '../lib/tts';
import { callGeminiApi } from '../lib/api';
import RichContent from './RichContent';

export default function MistakesAnalyticsView({
  wrongQuestions = [],
  subjects = [],
  lessons = [],
  flashcards = [],
  progressMap = {},
  quizAttempts = [],
  showVn = true,
  ttsRate = 1.0,
  dictMode = true,
  onWordClick = null,
  onToggleResolveMistake = null,
  onOpenLesson = null,
}) {
  const [subjectFilter, setSubjectFilter] = useState('all');
  // Interactive Retest Mode
  const [drillMode, setDrillMode] = useState(false);
  const [drillIdx, setDrillIdx] = useState(0);
  const [drillMcPick, setDrillMcPick] = useState(null);
  const [drillEssayText, setDrillEssayText] = useState('');
  const [drillGrading, setDrillGrading] = useState(false);
  const [drillChecked, setDrillChecked] = useState(null); // null | { passed, score, feedback }

  const activeMistakesAll = useMemo(() => wrongQuestions.filter((m) => !m.resolved), [wrongQuestions]);
  const resolvedMistakes = useMemo(() => wrongQuestions.filter((m) => m.resolved), [wrongQuestions]);

  const activeMistakes = useMemo(() => {
    if (subjectFilter === 'all') return activeMistakesAll;
    return activeMistakesAll.filter((m) => m.subject_id === subjectFilter);
  }, [activeMistakesAll, subjectFilter]);

  const subjectStats = useMemo(() => {
    return subjects
      .map((s) => {
        const subLessonIds = new Set(lessons.filter((l) => l.subject_id === s.id).map((l) => l.id));
        const subCards = flashcards.filter((c) => c.subject_id === s.id);
        const mastered = subCards.filter((c) => progressMap[c.id]?.status === 'mastered').length;
        const cardPct = subCards.length ? Math.round((mastered / subCards.length) * 100) : 0;

        const subAttempts = quizAttempts.filter((a) => subLessonIds.has(a.lesson_id));
        const avgQuiz = subAttempts.length
          ? Math.round(subAttempts.reduce((acc, a) => acc + Number(a.score_percent || 0), 0) / subAttempts.length)
          : null;

        const subMistakes = activeMistakesAll.filter((m) => m.subject_id === s.id).length;
        const readiness = avgQuiz !== null ? Math.round((cardPct + avgQuiz) / 2) : cardPct;
        return { subject: s, cardPct, mastered, totalCards: subCards.length, avgQuiz, subMistakes, readiness };
      })
      .sort((a, b) => a.readiness - b.readiness);
  }, [subjects, lessons, flashcards, progressMap, quizAttempts, activeMistakesAll]);

  const startDrill = () => {
    if (activeMistakes.length === 0) return;
    setDrillMode(true);
    setDrillIdx(0);
    setDrillMcPick(null);
    setDrillEssayText('');
    setDrillChecked(null);
  };

  const resetDrillCard = (nextIdx) => {
    setDrillIdx(nextIdx);
    setDrillMcPick(null);
    setDrillEssayText('');
    setDrillChecked(null);
  };

  const handleCheckDrillAnswer = async (mistakeObj) => {
    const q = mistakeObj.question_snapshot || {};
    if (q.q_type === 'mc') {
      if (drillMcPick === null) return;
      const passed = Number(drillMcPick) === Number(q.correct_index);
      setDrillChecked({
        passed,
        score: passed ? 100 : 0,
        feedback: q.explanation_vn || q.explanation_de || (passed ? 'Chính xác!' : 'Chưa đúng, xem lại đáp án chuẩn bên dưới.'),
      });
      if (passed) {
        await onToggleResolveMistake?.(mistakeObj.id, true);
      }
      return;
    }

    // Essay retest -> chấm AI nhanh!
    if (!drillEssayText.trim()) return;
    setDrillGrading(true);
    try {
      const res = await callGeminiApi('grade_quiz', {
        essays: [
          {
            question_id: String(mistakeObj.id),
            question_de: q.question_de || '',
            model_answer_de: q.model_answer_de || '',
            user_answer: drillEssayText.trim(),
          },
        ],
      });
      const item = res?.results?.[0];
      const sc = Math.max(0, Math.min(100, Math.round(Number(item?.score || 0))));
      const passed = sc >= 75;
      setDrillChecked({
        passed,
        score: sc,
        feedback: item?.feedback_vn || item?.feedback_de || '',
      });
      if (passed) {
        await onToggleResolveMistake?.(mistakeObj.id, true);
      }
    } catch {
      setDrillChecked({
        passed: false,
        score: 0,
        feedback: 'Không gọi được AI lúc này — hãy đối chiếu trực tiếp với đáp án chuẩn IHK bên dưới.',
      });
    } finally {
      setDrillGrading(false);
    }
  };

  // ==================== INTERACTIVE MISTAKE RETEST DRILL ====================
  if (drillMode) {
    const safeIdx = Math.min(drillIdx, Math.max(0, activeMistakes.length - 1));
    const cur = activeMistakes[safeIdx];

    if (!cur) {
      return (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border-2 border-emerald-400 dark:border-emerald-700 p-10 text-center space-y-4">
          <Award className="w-14 h-14 text-emerald-500 mx-auto" />
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Xuất sắc! Bạn đã giải sạch toàn bộ câu sai trong bộ lọc này!
          </h2>
          <button
            type="button"
            onClick={() => setDrillMode(false)}
            className="px-5 py-2.5 bg-indigo-600 text-white text-xs font-bold rounded-xl"
          >
            Quay lại Thống kê & Kho câu sai
          </button>
        </div>
      );
    }

    const q = cur.question_snapshot || {};
    const isMc = q.q_type === 'mc';

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
          <button
            type="button"
            onClick={() => setDrillMode(false)}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300"
          >
            <ArrowLeft className="w-4 h-4" /> Thoát luyện câu sai
          </button>
          <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300">
            Còn {activeMistakes.length} câu cần chinh phục · Câu {safeIdx + 1}/{activeMistakes.length}
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-3xl border-2 border-indigo-200 dark:border-indigo-800 p-5 sm:p-6 space-y-4 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1.5 flex-1">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                {isMc ? 'Luyện lại Trắc nghiệm (đúng = tự gỡ khỏi kho sai)' : 'Luyện lại Tự luận (≥ 75% = tự gỡ khỏi kho sai)'}
              </span>
              <div className="text-base font-extrabold text-slate-900 dark:text-white pt-1">
                <RichContent text={q.question_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
              </div>
              {showVn && q.question_vn && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{q.question_vn}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => speakGerman(q.question_de, ttsRate)}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-indigo-600 shrink-0"
            >
              <Volume2 className="w-4 h-4" />
            </button>
          </div>

          {isMc ? (
            <div className="space-y-2">
              {(q.options || []).map((opt, oIdx) => {
                const selected = drillMcPick === oIdx;
                let cls = 'border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60';
                if (drillChecked) {
                  if (oIdx === Number(q.correct_index)) cls = 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50';
                  else if (selected) cls = 'border-rose-500 bg-rose-50 dark:bg-rose-950/50';
                } else if (selected) {
                  cls = 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/60';
                }
                return (
                  <button
                    key={oIdx}
                    type="button"
                    disabled={Boolean(drillChecked)}
                    onClick={() => setDrillMcPick(oIdx)}
                    className={`w-full text-left p-3.5 rounded-xl border-2 transition flex items-start gap-3 ${cls}`}
                  >
                    <span className={`w-6 h-6 rounded-lg text-xs font-extrabold flex items-center justify-center shrink-0 ${selected ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700'}`}>
                      {String.fromCharCode(65 + oIdx)}
                    </span>
                    <div className="text-xs sm:text-sm">
                      <p className="font-bold text-slate-900 dark:text-white">{opt.de}</p>
                      {showVn && opt.vn && <p className="text-slate-500 dark:text-slate-400 text-xs">{opt.vn}</p>}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <textarea
              rows={4}
              disabled={Boolean(drillChecked) || drillGrading}
              value={drillEssayText}
              onChange={(e) => setDrillEssayText(e.target.value)}
              placeholder="Gõ lại câu trả lời chuẩn của bạn (tiếng Đức/Việt hoặc bước tính)..."
              className="w-full p-3.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl"
            />
          )}

          {drillChecked && (
            <div
              className={`rounded-2xl p-4 border text-xs space-y-2 ${
                drillChecked.passed
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800'
              }`}
            >
              <p className={`font-extrabold flex items-center gap-1.5 ${drillChecked.passed ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>
                {drillChecked.passed ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" /> Đạt {drillChecked.score}% — Đã tự động đánh dấu khắc phục câu này!
                  </>
                ) : (
                  <>
                    <XCircle className="w-4 h-4" /> Chưa đạt ({drillChecked.score}%) — Giữ lại trong kho câu sai để ôn tiếp!
                  </>
                )}
              </p>
              {drillChecked.feedback && (
                <RichContent text={drillChecked.feedback} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
              )}
              {!isMc && q.model_answer_de && (
                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                  <p className="font-bold text-indigo-700 dark:text-indigo-300 mb-1">Đáp án chuẩn IHK:</p>
                  <RichContent text={q.model_answer_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2">
            {!drillChecked ? (
              <button
                type="button"
                disabled={drillGrading || (isMc ? drillMcPick === null : !drillEssayText.trim())}
                onClick={() => handleCheckDrillAnswer(cur)}
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-2 ml-auto"
              >
                {drillGrading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {drillGrading ? 'AI đang chấm...' : 'Kiểm tra đáp án'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  // Nếu vừa passed, câu hiện tại đã rút khỏi activeMistakes -> giữ nguyên safeIdx
                  const nextI = drillChecked.passed ? Math.min(safeIdx, Math.max(0, activeMistakes.length - 1)) : (safeIdx + 1) % Math.max(1, activeMistakes.length);
                  resetDrillCard(nextI);
                }}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold rounded-xl ml-auto"
              >
                Câu tiếp theo →
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Analytics Section: Weakest Subjects First */}
      <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              Thống kê độ vững kiến thức theo môn (Môn yếu xếp trên)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Tự động tổng hợp từ tỷ lệ thuộc Flashcard SRS và điểm Bài Test từng môn để biết cần ưu tiên cày môn nào trước ngày 10/02.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {subjectStats.map((st) => {
            const barColor =
              st.readiness >= 75 ? 'bg-emerald-500' : st.readiness >= 45 ? 'bg-amber-500' : 'bg-rose-500';
            return (
              <div
                key={st.subject.id}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">{st.subject.title_de}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{st.subject.title_vn}</p>
                  </div>
                  <span className="text-sm font-black text-indigo-700 dark:text-indigo-300">{st.readiness}%</span>
                </div>
                <div className="w-full h-2.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full ${barColor}`} style={{ width: `${st.readiness}%` }} />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                  <span>Flashcard: {st.mastered}/{st.totalCards} ({st.cardPct}%)</span>
                  <span>Test TB: {st.avgQuiz !== null ? `${st.avgQuiz}%` : 'Chưa thi'}</span>
                  <span className={st.subMistakes > 0 ? 'text-rose-600 dark:text-rose-400 font-bold' : ''}>
                    Câu sai: {st.subMistakes}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Mistake Bank */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-rose-500" />
              Kho câu từng làm sai ({activeMistakes.length} câu cần ôn lại)
            </h2>
            {resolvedMistakes.length > 0 && (
              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                Đã khắc phục: {resolvedMistakes.length} câu
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {subjects.length > 0 && (
              <select
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                className="px-3 py-2 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl"
              >
                <option value="all">Tất cả môn ({activeMistakesAll.length})</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title_de.split('·')[0].trim()} ({activeMistakesAll.filter((m) => m.subject_id === s.id).length})
                  </option>
                ))}
              </select>
            )}

            {activeMistakes.length > 0 && (
              <button
                type="button"
                onClick={startDrill}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" /> Thi lại {activeMistakes.length} câu sai
              </button>
            )}
          </div>
        </div>

        {activeMistakes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2">
            <Award className="w-12 h-12 text-emerald-500 mx-auto" />
            <p className="text-base font-bold text-slate-900 dark:text-white">Kho câu sai đang trống sạch!</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Mỗi khi bạn làm sai câu trắc nghiệm hoặc tự luận dưới 70% trong Bài Test / Phòng thi thử, câu đó sẽ tự động được gom về đây để ôn dồn trước kỳ thi.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {activeMistakes.map((m) => {
              const q = m.question_snapshot || {};
              return (
                <div
                  key={m.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/60 p-5 space-y-3 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1.5 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300">
                          {q.q_type === 'mc' ? 'Trắc nghiệm sai' : 'Tự luận < 70%'}
                        </span>
                        {m.lesson_id && onOpenLesson && (
                          <button
                            onClick={() => onOpenLesson(m.lesson_id)}
                            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            Mở lại bài học gốc →
                          </button>
                        )}
                      </div>
                      <div className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                        <RichContent text={q.question_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                      </div>
                      {showVn && q.question_vn && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{q.question_vn}</p>
                      )}
                    </div>
                    <button
                      onClick={() => speakGerman(q.question_de, ttsRate)}
                      className="p-2 text-slate-400 hover:text-indigo-600 shrink-0"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="bg-rose-50 dark:bg-rose-950/40 rounded-xl p-3 border border-rose-100 dark:border-rose-900">
                      <p className="font-bold text-rose-700 dark:text-rose-300 mb-1">Lần trước bạn trả lời:</p>
                      <p className="text-slate-800 dark:text-slate-200">{m.user_answer || '(Bỏ trống)'}</p>
                    </div>
                    <div className="bg-emerald-50 dark:bg-emerald-950/40 rounded-xl p-3 border border-emerald-100 dark:border-emerald-900">
                      <p className="font-bold text-emerald-700 dark:text-emerald-300 mb-1">Đáp án chuẩn IHK:</p>
                      <div className="text-slate-800 dark:text-slate-200">
                        <RichContent
                          text={q.q_type === 'mc' ? q.options?.[q.correct_index]?.de || '' : q.model_answer_de || ''}
                          isGerman
                          dictMode={dictMode}
                          onWordClick={onWordClick}
                        />
                      </div>
                    </div>
                  </div>

                  {m.feedback_vn && (
                    <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 px-3.5 py-2.5 rounded-xl">
                      <strong className="block mb-1">Ghi chú sửa lỗi:</strong>
                      <RichContent text={m.feedback_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      onClick={() => onToggleResolveMistake?.(m.id, true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Đánh dấu đã hiểu & thuộc câu này
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {resolvedMistakes.length > 0 && (
          <details className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <summary className="text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
              Xem {resolvedMistakes.length} câu sai đã khắc phục
            </summary>
            <div className="mt-3 space-y-2">
              {resolvedMistakes.map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-2 text-xs py-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="text-slate-600 dark:text-slate-400 truncate">{m.question_snapshot?.question_de}</span>
                  <button
                    onClick={() => onToggleResolveMistake?.(m.id, false)}
                    className="inline-flex items-center gap-1 text-indigo-600 hover:underline shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" /> Đưa lại vào kho ôn
                  </button>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
