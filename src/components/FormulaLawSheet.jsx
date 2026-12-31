import React, { useState, useMemo } from 'react';
import {
  Scale,
  Calculator,
  Sigma,
  LayoutGrid,
  Search,
  ExternalLink,
  X,
  BookOpen,
} from 'lucide-react';
import RichContent from './RichContent';
import { SpotlightCard } from './StudioMotion';
import { playTap } from '../lib/sound';
import DiagramRenderer from './DiagramRenderer';

const LAW_REF_RE = /(?:§§?\s*\d+[a-z]?(?:\s*(?:Abs\.\s*\d+(?:\s*S\.\s*\d+)?)?)?\s*(?:BGB|HGB|EStG|UStG|KSVG|UrhG|AO|MVStättV|VStättV|GewO|ArbZG|JArbSchG|GG|BDSG|DSGVO)?)/g;
const CASIO_INLINE_RE = /`(\[\s*[^\n`]{2,120}\])`/g;
const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$/g;

export default function FormulaLawSheet({
  subjects = [],
  lessons = [],
  sections = [],
  dictMode = true,
  onWordClick = null,
  onOpenLesson = null,
}) {
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [tab, setTab] = useState('all'); // 'all' | 'formulas' | 'laws' | 'casio' | 'diagrams'
  const [search, setSearch] = useState('');

  const lessonMap = useMemo(() => {
    const m = {};
    lessons.forEach((l) => (m[l.id] = l));
    return m;
  }, [lessons]);

  const subjectMap = useMemo(() => {
    const m = {};
    subjects.forEach((s) => (m[s.id] = s));
    return m;
  }, [subjects]);

  // Tự trích xuất 0$ toàn bộ Công thức, Phím Casio, Điều luật (§) và Sơ đồ từ kho bài đã học
  const extracted = useMemo(() => {
    const formulas = [];
    const laws = [];
    const casioItems = [];
    const diagrams = [];

    const seenFormula = new Set();
    const seenLawLine = new Set();
    const seenCasio = new Set();

    sections.forEach((sec) => {
      const les = lessonMap[sec.lesson_id];
      if (!les) return;
      const sub = subjectMap[les.subject_id] || null;
      const meta = {
        sectionId: sec.id,
        lessonId: les.id,
        lessonTitle: les.title_de,
        sectionHeading: sec.heading_de || '',
        subjectId: les.subject_id,
        subjectCode: sub ? sub.title_de.split('·')[0].trim() : '',
      };

      const deText = String(sec.content_de || '');
      const vnText = String(sec.content_vn || '');
      const bothText = `${deText}\n${vnText}`;

      // 1. Công thức LaTeX $$...$$
      let m;
      const mathRe = new RegExp(DISPLAY_MATH_RE.source, 'g');
      while ((m = mathRe.exec(bothText)) !== null) {
        const expr = m[1].trim();
        if (expr.length < 3) continue;
        const k = `${les.id}:${expr.replace(/\s+/g, '')}`;
        if (seenFormula.has(k)) continue;
        seenFormula.add(k);
        formulas.push({ ...meta, expr: `$$${expr}$$`, raw: expr });
      }

      // 2. Phím bấm Casio fx-580VN X
      const casioRe = new RegExp(CASIO_INLINE_RE.source, 'g');
      while ((m = casioRe.exec(bothText)) !== null) {
        const keys = m[1].trim();
        if (!keys.includes('[') || !keys.includes(']')) continue;
        // Tìm câu ngữ cảnh ngay trên dòng đó
        const lineStart = bothText.lastIndexOf('\n', m.index) + 1;
        const lineEnd = bothText.indexOf('\n', m.index);
        const contextLine = bothText.slice(lineStart, lineEnd === -1 ? bothText.length : lineEnd).trim();
        const k = `${les.id}:${keys}`;
        if (seenCasio.has(k)) continue;
        seenCasio.add(k);
        casioItems.push({ ...meta, keys, contextLine });
      }

      // 3. Điều luật (§ ... BGB/EStG/KSVG/MVStättV/...)
      const deLines = deText.split('\n');
      deLines.forEach((ln) => {
        const trimmed = ln.trim();
        if (!trimmed || trimmed.length < 8) return;
        const matches = trimmed.match(LAW_REF_RE);
        if (!matches || matches.length === 0) return;
        const cleanTags = Array.from(
          new Set(matches.map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => /§\s*\d+/.test(x)))
        );
        if (cleanTags.length === 0) return;
        const k = `${les.id}:${cleanTags.join('|')}:${trimmed.slice(0, 60)}`;
        if (seenLawLine.has(k)) return;
        seenLawLine.add(k);
        laws.push({ ...meta, tags: cleanTags, lineDe: trimmed });
      });

      // 4. Sơ đồ kế toán / Break-even / Cung-Cầu / Quy trình
      if (sec.diagram_json && typeof sec.diagram_json === 'object' && sec.diagram_json.type) {
        diagrams.push({ ...meta, diagram: sec.diagram_json });
      }
    });

    return { formulas, laws, casioItems, diagrams };
  }, [sections, lessonMap, subjectMap]);

  const filterFn = (item, extraText = '') => {
    if (subjectFilter !== 'all' && item.subjectId !== subjectFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return `${item.lessonTitle} ${item.sectionHeading} ${item.subjectCode} ${extraText}`.toLowerCase().includes(q);
  };

  const visFormulas = useMemo(() => extracted.formulas.filter((f) => filterFn(f, f.raw)), [extracted.formulas, subjectFilter, search]);
  const visLaws = useMemo(() => extracted.laws.filter((l) => filterFn(l, `${l.tags.join(' ')} ${l.lineDe}`)), [extracted.laws, subjectFilter, search]);
  const visCasio = useMemo(() => extracted.casioItems.filter((c) => filterFn(c, `${c.keys} ${c.contextLine}`)), [extracted.casioItems, subjectFilter, search]);
  const visDiagrams = useMemo(() => extracted.diagrams.filter((d) => filterFn(d, JSON.stringify(d.diagram))), [extracted.diagrams, subjectFilter, search]);

  return (
    <div className="space-y-5">
      {/* Editorial Studio Header */}
      <SpotlightCard className="rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
              <Scale className="w-3.5 h-3.5" /> Sổ tay tra cứu
            </div>
            <h1 className="font-serif text-2xl sm:text-3xl font-medium text-slate-900 dark:text-white tracking-tight">
              Công thức, Điều luật & Sơ đồ
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Tự động tổng hợp công thức, điều luật (§), phím tính Casio và sơ đồ T-Konto từ các bài đã học.
            </p>
          </div>
        </div>

        {/* Search + Subject filter */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm § 50a, § 631, MVStättV, Break-even, KSK, Bilanz..."
              className="w-full pl-10 pr-8 py-2.5 text-xs sm:text-sm bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="px-3.5 py-2.5 text-xs font-semibold bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white"
          >
            <option value="all">Tất cả môn học ({subjects.length})</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title_de}
              </option>
            ))}
          </select>
        </div>

        {/* Category Tabs */}
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'all', label: 'Tất cả', count: visFormulas.length + visLaws.length + visCasio.length + visDiagrams.length },
            { id: 'formulas', label: 'Công thức', count: visFormulas.length, icon: Sigma },
            { id: 'laws', label: 'Điều luật (§)', count: visLaws.length, icon: Scale },
            { id: 'casio', label: 'Phím Casio', count: visCasio.length, icon: Calculator },
            { id: 'diagrams', label: 'T-Konto / Sơ đồ', count: visDiagrams.length, icon: LayoutGrid },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                playTap();
                setTab(t.id);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition inline-flex items-center gap-1.5 active:scale-95 ${
                tab === t.id
                  ? 'btn-studio-primary'
                  : 'bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <span>{t.label}</span>
              <span className="font-mono text-[10px] opacity-75 tabular-nums">{t.count}</span>
            </button>
          ))}
        </div>
      </SpotlightCard>

      {/* 1. Formulas */}
      {(tab === 'all' || tab === 'formulas') && visFormulas.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-extrabold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5 px-1">
            <Sigma className="w-4 h-4" /> Công thức tính toán ({visFormulas.length})
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {visFormulas.map((item, idx) => (
              <div
                key={`fm-${idx}`}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-extrabold text-indigo-600 dark:text-indigo-400 truncate">
                    {item.subjectCode ? `${item.subjectCode} · ` : ''}{item.sectionHeading || item.lessonTitle}
                  </span>
                  {onOpenLesson && (
                    <button
                      type="button"
                      onClick={() => onOpenLesson(item.lessonId)}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-indigo-600 font-bold shrink-0"
                    >
                      Mở bài <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <RichContent text={item.expr} />
                <p className="text-[11px] text-slate-400 truncate flex items-center gap-1">
                  <BookOpen className="w-3 h-3 shrink-0" /> {item.lessonTitle}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 2. Casio Keystrokes */}
      {(tab === 'all' || tab === 'casio') && visCasio.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 px-1">
            <Calculator className="w-4 h-4" /> Phím bấm Casio fx-580VN X ({visCasio.length})
          </h2>
          <div className="space-y-2.5">
            {visCasio.map((item, idx) => (
              <div
                key={`cs-${idx}`}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-extrabold text-emerald-700 dark:text-emerald-300 truncate">
                    {item.subjectCode ? `${item.subjectCode} · ` : ''}{item.lessonTitle}
                  </span>
                  {onOpenLesson && (
                    <button
                      type="button"
                      onClick={() => onOpenLesson(item.lessonId)}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-indigo-600 font-bold shrink-0"
                    >
                      Mở bài <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-100">
                  <RichContent text={item.contextLine} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3. Laws § */}
      {(tab === 'all' || tab === 'laws') && visLaws.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400 flex items-center gap-1.5 px-1">
            <Scale className="w-4 h-4" /> Điều luật & Quy định IHK ({visLaws.length})
          </h2>
          <div className="space-y-2.5">
            {visLaws.slice(0, 80).map((item, idx) => (
              <div
                key={`lw-${idx}`}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {item.subjectCode && (
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-indigo-600 text-white">
                        {item.subjectCode}
                      </span>
                    )}
                    {item.tags.map((tg, tIdx) => (
                      <span
                        key={tIdx}
                        className="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800"
                      >
                        {tg}
                      </span>
                    ))}
                  </div>
                  {onOpenLesson && (
                    <button
                      type="button"
                      onClick={() => onOpenLesson(item.lessonId)}
                      className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-400 font-bold hover:underline shrink-0"
                    >
                      {item.lessonTitle.slice(0, 32)} <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-100">
                  <RichContent text={item.lineDe} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Diagrams / T-Konto */}
      {(tab === 'all' || tab === 'diagrams') && visDiagrams.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-extrabold uppercase tracking-wider text-violet-600 dark:text-violet-400 flex items-center gap-1.5 px-1">
            <LayoutGrid className="w-4 h-4" /> Sơ đồ, T-Konto & Biểu đồ ({visDiagrams.length})
          </h2>
          <div className="space-y-4">
            {visDiagrams.map((item, idx) => (
              <div
                key={`dg-${idx}`}
                className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-2 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-extrabold text-slate-800 dark:text-white truncate">
                    {item.subjectCode ? `${item.subjectCode} · ` : ''}{item.lessonTitle} — {item.sectionHeading}
                  </span>
                  {onOpenLesson && (
                    <button
                      type="button"
                      onClick={() => onOpenLesson(item.lessonId)}
                      className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-bold hover:underline shrink-0"
                    >
                      Mở bài <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <DiagramRenderer diagram={item.diagram} />
              </div>
            ))}
          </div>
        </section>
      )}

      {visFormulas.length === 0 && visLaws.length === 0 && visCasio.length === 0 && visDiagrams.length === 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-10 text-center text-sm text-slate-500">
          Không tìm thấy công thức, điều luật hay sơ đồ nào khớp với bộ lọc hiện tại.
        </div>
      )}
    </div>
  );
}
