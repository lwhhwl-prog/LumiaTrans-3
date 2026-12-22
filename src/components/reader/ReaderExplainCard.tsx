import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowLeft, BookOpen, Check, ChevronDown, Loader2, Volume2, X } from 'lucide-react';
import { extractLookupEnglishWord, extractYoudaoDictQuery, isWordEtymologyEligible } from '../../lib/wordLookup';
import { normalizeVocabKey } from '../../lib/vocab';
import { parseEcdictTags, type WordbookSummary } from '../../lib/vocabPrefs';
import type { WordDictBadgeInfo, WordEtymology } from '../../types';
import { PhoneticAccentStrip, WordEtymologyBlock } from '../WordEtymologyBlock';
import { CrystalBookmarkIcon } from '../CrystalBookmarkIcon';
import { BorderBeamOverlay } from '../GlassMotionPrimitives';

export interface DeepExplainResult {
  word: string;
  alignedSpan: string;
  phonetic: string;
  phoneticUk?: string;
  phoneticUs?: string;
  lookupWord?: string;
  etymologyEligible?: boolean;
  etymology?: WordEtymology | null;
  dictInfo?: WordDictBadgeInfo | null;
  partOfSpeech: string;
  contextualMeaning: string;
  nuance: string;
  examples: Array<{ en: string; zh: string }>;
  speakText: string;
  speakLang: string;
  provider?: string;
  model?: string;
}

export interface ExplainTrailItem {
  selectedText: string;
  side: 'source' | 'target';
  sentenceId: string;
  sentenceText: string;
  pairedSentenceText: string;
  standaloneWord?: boolean;
}

export interface ExplainCardState {
  open: boolean;
  x: number;
  y: number;
  selectedText: string;
  side: 'source' | 'target';
  sentenceId: string;
  sentenceText: string;
  pairedSentenceText: string;
  standaloneWord?: boolean;
  loading: boolean;
  error: string | null;
  data: DeepExplainResult | null;
}

export interface ReaderVocabSavePayload {
  word: string;
  translation: string;
  phoneticUs?: string;
  phoneticUk?: string;
  etymologySummary?: string;
  etymologyMnemonic?: string;
  contextSentence?: string;
  contextSentenceZh?: string;
  sourceTitle?: string;
  tags?: string[];
}

export interface ReaderExplainCardProps {
  explainCard: ExplainCardState;
  explainCardRef: React.RefObject<HTMLDivElement | null>;
  explainSize: { width: number; height: number | null };
  explainTrail: ExplainTrailItem[];
  targetLang: string;
  detectedLang: string;
  speakingKey: string | null;
  onSpeakText: (text: string, lang: string, key?: string) => void;
  readerExplainVocabCandidate: ReaderVocabSavePayload | null;
  wordbooks: WordbookSummary[];
  sortedReaderWordbooks: WordbookSummary[];
  defaultTargetBookId: string;
  defaultTargetBookName: string;
  isExplainWordSaved: boolean;
  vocabSavedIds?: Set<string>;
  readerBookMenuOpen: boolean;
  readerBookMenuRef: React.RefObject<HTMLDivElement | null>;
  onSetReaderBookMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onToggleVocabEntry?: (
    payload: ReaderVocabSavePayload,
    targetBookId?: string,
    isCurrentlyInBook?: boolean,
  ) => void;
  onReaderBookToggle: (targetBookId?: string) => void;
  onSetDefaultFavoriteBook?: (bookId: string) => void;
  onInspectInDict?: (word: string) => void;
  etymologyExpanded: boolean;
  etymologyLoading: boolean;
  onToggleExplainEtymology: () => void;
  onJumpExplainCognate: (word: string) => void;
  onBackExplainTrail: () => void;
  onClose: () => void;
  onHeaderPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeStart: (dir: 'e' | 'w' | 's' | 'se' | 'sw') => (e: React.PointerEvent<HTMLDivElement>) => void;
  onResetExplainSize: () => void;
}

export const ReaderExplainCard = React.memo(function ReaderExplainCard({
  explainCard,
  explainCardRef,
  explainSize,
  explainTrail,
  targetLang,
  detectedLang,
  speakingKey,
  onSpeakText,
  readerExplainVocabCandidate,
  wordbooks,
  sortedReaderWordbooks,
  defaultTargetBookId,
  defaultTargetBookName,
  isExplainWordSaved,
  vocabSavedIds,
  readerBookMenuOpen,
  readerBookMenuRef,
  onSetReaderBookMenuOpen,
  onToggleVocabEntry,
  onReaderBookToggle,
  onSetDefaultFavoriteBook,
  onInspectInDict,
  etymologyExpanded,
  etymologyLoading,
  onToggleExplainEtymology,
  onJumpExplainCognate,
  onBackExplainTrail,
  onClose,
  onHeaderPointerDown,
  onResizeStart,
  onResetExplainSize,
}: ReaderExplainCardProps) {
  return (
    <AnimatePresence>
      {explainCard.open && (
        <motion.div
          ref={explainCardRef}
          initial={{ opacity: 0, scale: 0.92, y: 6 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: 4 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="crystal-popover fixed z-50 flex flex-col max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] rounded-[22px] overflow-visible"
          style={{
            left: `${explainCard.x}px`,
            top: `${explainCard.y}px`,
            width: `${explainSize.width}px`,
            height: explainSize.height ? `${explainSize.height}px` : undefined,
            transformOrigin: 'top center',
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {/* State-driven orbiting border beam strictly while fetching deep explanation */}
          <BorderBeamOverlay active={explainCard.loading} />

          {/* Card Header (drag handle — fixed title only, never places translatable text here) */}
          <div
            onPointerDown={onHeaderPointerDown}
            title="按住拖动精讲窗口位置"
            className="px-4 py-2.5 shrink-0 border-b border-slate-900/[0.07] dark:border-white/[0.1] flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none"
          >
            <div className="min-w-0 flex items-center gap-2">
              {explainTrail.length > 0 && (
                <button
                  type="button"
                  onClick={onBackExplainTrail}
                  title={`返回：${explainTrail[explainTrail.length - 1].selectedText}`}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 -ml-1 rounded-md text-[11.5px] text-slate-600 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>返回</span>
                </button>
              )}
              <span className="font-display text-[13px] font-semibold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
                {explainCard.standaloneWord ? '词典精讲' : '语境精讲'}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {readerExplainVocabCandidate && onToggleVocabEntry && (
                <div ref={readerBookMenuRef} className="relative inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => onReaderBookToggle(defaultTargetBookId)}
                    title={
                      isExplainWordSaved
                        ? `已收入「${defaultTargetBookName}」（点击移出 · 快捷键 S）`
                        : `收入「${defaultTargetBookName}」并关联当前文档（快捷键 S）`
                    }
                    aria-label={isExplainWordSaved ? `已收入「${defaultTargetBookName}」` : `收入「${defaultTargetBookName}」`}
                    className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                      isExplainWordSaved
                        ? 'bg-sky-500/[0.12] dark:bg-sky-400/[0.18] ring-1 ring-sky-500/25'
                        : 'text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.06] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    <CrystalBookmarkIcon filled={isExplainWordSaved} className="w-4 h-4" />
                  </button>
                  {wordbooks.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onSetReaderBookMenuOpen((v) => !v)}
                      title="选择收藏到指定单词本"
                      aria-label="选择收藏到指定单词本"
                      className="w-4 h-7 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.06] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.1] transition-colors cursor-pointer"
                    >
                      <ChevronDown className={`w-3 h-3 transition-transform ${readerBookMenuOpen ? 'rotate-180' : ''}`} />
                    </button>
                  )}
                  {readerBookMenuOpen && wordbooks.length > 0 && (
                    <div className="crystal-popover absolute right-0 top-8 z-40 w-60 rounded-2xl p-2 text-[12px]">
                      <div className="px-2 py-1 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                        收藏到单词本
                      </div>
                      <div className="max-h-52 overflow-y-auto crystal-scroll divide-y divide-slate-900/[0.05] dark:divide-white/[0.06]">
                        {sortedReaderWordbooks.map((book) => {
                          const memberIds = explainCard.data?.dictInfo?.inBooks?.map((b) => b.id) || [];
                          const key = normalizeVocabKey(readerExplainVocabCandidate.word);
                          const isInBook =
                            memberIds.includes(book.id) ||
                            (book.id === defaultTargetBookId && Boolean(vocabSavedIds?.has(key)));
                          const isDefaultBook = book.id === defaultTargetBookId;
                          return (
                            <div
                              key={book.id}
                              className="group/row flex items-center gap-1 rounded-lg hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.06] transition-colors"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  onReaderBookToggle(book.id);
                                  onSetReaderBookMenuOpen(false);
                                }}
                                className="flex-1 min-w-0 px-2 py-1.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                              >
                                <span className="min-w-0 flex items-center gap-1.5 truncate">
                                  <span className="truncate text-slate-700 dark:text-slate-200">{book.name}</span>
                                  {isDefaultBook && (
                                    <span className="text-[10px] font-semibold text-[#0071e3] dark:text-[#60aeff] shrink-0">
                                      默认
                                    </span>
                                  )}
                                </span>
                                {isInBook ? (
                                  <Check className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#60aeff] shrink-0" />
                                ) : (
                                  <span className="text-[10.5px] text-slate-400 shrink-0 tabular-nums">{book.totalCount}</span>
                                )}
                              </button>
                              {!isDefaultBook && onSetDefaultFavoriteBook && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSetDefaultFavoriteBook(book.id);
                                  }}
                                  title={`将「${book.name}」设为默认收藏词本`}
                                  className="mr-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium text-slate-400 hover:text-[#0071e3] hover:bg-[#0071e3]/10 dark:hover:text-[#60aeff] dark:hover:bg-[#60aeff]/15 opacity-0 group-hover/row:opacity-100 focus:opacity-100 transition-all whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  设为默认
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {(() => {
                const youdaoQuery =
                  extractYoudaoDictQuery(explainCard.data?.lookupWord) ||
                  extractYoudaoDictQuery(explainCard.selectedText) ||
                  extractYoudaoDictQuery(explainCard.data?.alignedSpan);
                if (!youdaoQuery) return null;
                return (
                  <a
                    href={`https://dict.youdao.com/w/${encodeURIComponent(youdaoQuery)}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="前往网页版有道词典查询"
                    className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-rose-500/12 text-rose-600 dark:bg-rose-400/18 dark:text-rose-300 hover:bg-rose-500/20 transition-colors"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                  </a>
                );
              })()}
              <button
                type="button"
                onClick={onClose}
                title="关闭"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-500 dark:text-slate-300 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Card Body */}
          <div
            className={`px-4 py-3.5 flex-1 min-h-0 space-y-3 overflow-y-auto text-[13px] ${
              explainSize.height ? '' : 'max-h-[420px]'
            }`}
          >
            {/* Dedicated full-wrap Selected Content block — never truncated in header */}
            {explainCard.selectedText && (() => {
              const hasCjk = /[\u4e00-\u9fff]/.test(explainCard.selectedText);
              const sourceSpeakLang = hasCjk
                ? 'zh-CN'
                : explainCard.side === 'target'
                  ? targetLang.startsWith('zh')
                    ? 'en-US'
                    : targetLang
                  : detectedLang && !detectedLang.startsWith('zh')
                    ? detectedLang
                    : 'en-US';
              const sourceLabel = explainCard.standaloneWord
                ? '查询词条'
                : explainCard.side === 'target'
                  ? '所选译文'
                  : '所选原文';
              return (
                <div className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 shrink-0">
                      {sourceLabel}
                    </span>
                    {explainCard.data?.partOfSpeech && (
                      <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 text-right break-words">
                        {explainCard.data.partOfSpeech}
                      </span>
                    )}
                  </div>
                  <div className="flex items-start justify-between gap-2.5">
                    <p className="text-[13.5px] font-medium text-slate-800 dark:text-slate-100 leading-relaxed break-words whitespace-pre-wrap flex-1 min-w-0 select-text">
                      {explainCard.selectedText}
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        onSpeakText(
                          explainCard.selectedText,
                          sourceSpeakLang,
                          `explain-sel-${explainCard.selectedText}`,
                        )
                      }
                      title="朗读所选词句"
                      aria-label="朗读所选词句"
                      className={`w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                        speakingKey === `explain-sel-${explainCard.selectedText}`
                          ? 'bg-[#0071e3] text-white'
                          : 'text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.06] dark:text-slate-400 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.1]'
                      }`}
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })()}

            <div className="h-px bg-gradient-to-r from-transparent via-slate-900/[0.08] dark:via-white/[0.1] to-transparent" />

            {explainCard.loading ? (
              <div className="flex items-center gap-2.5 py-2.5 text-slate-500 dark:text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-[#0071e3] dark:text-[#4ea5ff] shrink-0" />
                <span>
                  {explainCard.standaloneWord
                    ? '正在解析词条释义与音标…'
                    : '正在结合上下文生成深度释义并定位对应表达…'}
                </span>
              </div>
            ) : explainCard.error ? (
              <div className="text-rose-600 dark:text-rose-300 text-xs py-1">{explainCard.error}</div>
            ) : explainCard.data ? (
              (() => {
                const d = explainCard.data;
                const lookupWord =
                  d.lookupWord ||
                  extractLookupEnglishWord(explainCard.selectedText) ||
                  extractLookupEnglishWord(d.alignedSpan) ||
                  extractLookupEnglishWord(d.speakText) ||
                  '';
                const etymEligible =
                  typeof d.etymologyEligible === 'boolean'
                    ? d.etymologyEligible
                    : isWordEtymologyEligible(lookupWord);
                const hasDualPhonetics = Boolean(lookupWord && (d.phoneticUs || d.phoneticUk || d.phonetic));
                const activeAccent: 'en-US' | 'en-GB' | null =
                  speakingKey === `explain-accent-en-US-${lookupWord}`
                    ? 'en-US'
                    : speakingKey === `explain-accent-en-GB-${lookupWord}`
                      ? 'en-GB'
                      : null;
                const isOppositeHighlighted = Boolean(
                  !explainCard.standaloneWord &&
                    explainCard.sentenceId &&
                    explainCard.pairedSentenceText &&
                    d.alignedSpan &&
                    explainCard.pairedSentenceText.toLowerCase().includes(d.alignedSpan.toLowerCase()),
                );
                const alignedHeading = explainCard.standaloneWord
                  ? '核心中文对应义'
                  : isOppositeHighlighted
                    ? explainCard.side === 'target'
                      ? '对应原文表达（左侧已高亮）'
                      : '对应译文表达（右侧已高亮）'
                    : '参考译文';

                return (
                  <>
                    {/* Quiet unboxed SQLite ECDICT dictionary metadata strip */}
                    {d.dictInfo && (() => {
                      const di = d.dictInfo;
                      const tags = parseEcdictTags(di.tag);
                      const parts: string[] = [];
                      if (di.matchedViaLemma) parts.push(`原形 ${di.canonicalWord}`);
                      if (tags.length > 0) parts.push(tags.slice(0, 4).map((t) => t.label).join(' / '));
                      if (di.collins && di.collins > 0) parts.push(`柯林斯 ${'★'.repeat(Math.min(5, di.collins))}`);
                      if (di.oxford === 1) parts.push('牛津 3000');
                      const hasBooks = di.inBooks && di.inBooks.length > 0;
                      if (parts.length === 0 && !hasBooks) return null;
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <div className="flex flex-wrap items-center gap-x-1.5 min-w-0">
                            {parts.map((p, i) => (
                              <React.Fragment key={i}>
                                {i > 0 && <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>}
                                <span className={p.startsWith('原形 ') ? 'text-[#0071e3] dark:text-[#60aeff] font-medium' : ''}>
                                  {p}
                                </span>
                              </React.Fragment>
                            ))}
                            {hasBooks && (
                              <>
                                {parts.length > 0 && <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>}
                                <span className="text-emerald-700 dark:text-emerald-400">
                                  已收录：{di.inBooks.slice(0, 2).map((b) => b.name).join(' / ')}
                                  {di.inBooks.length > 2 ? ` 等 ${di.inBooks.length} 本` : ''}
                                </span>
                              </>
                            )}
                          </div>
                          {onInspectInDict && (
                            <button
                              type="button"
                              onClick={() => onInspectInDict(di.canonicalWord)}
                              className="text-[#0071e3] dark:text-[#60aeff] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              词典详情 →
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    {/* Top Expression + US-first Clickable Dual Phonetics */}
                    {(d.alignedSpan || hasDualPhonetics) && (
                      <div className="liquid-well rounded-xl px-3 py-2 space-y-1.5">
                        {d.alignedSpan && (
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <span className="text-[10.5px] uppercase tracking-wider text-slate-400 block">
                                {alignedHeading}
                              </span>
                              <div className="flex items-baseline gap-2 flex-wrap mt-0.5">
                                <span className="font-semibold text-[13.5px] text-slate-950 dark:text-white break-words">
                                  {d.alignedSpan}
                                </span>
                                {!hasDualPhonetics && d.phonetic && (
                                  <span className="text-[11.5px] text-slate-500 dark:text-slate-400 font-mono">
                                    {d.phonetic}
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const alignedLang = /[\u4e00-\u9fff]/.test(d.alignedSpan)
                                  ? 'zh-CN'
                                  : d.speakLang && !d.speakLang.startsWith('zh')
                                    ? d.speakLang
                                    : 'en-US';
                                onSpeakText(
                                  d.alignedSpan,
                                  alignedLang,
                                  `explain-aligned-${d.alignedSpan}`,
                                );
                              }}
                              title="朗读对应表达"
                              className={`w-8 h-8 rounded-xl inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                speakingKey === `explain-aligned-${d.alignedSpan}`
                                  ? 'bg-[#0071e3] text-white'
                                  : 'liquid-btn-glass text-[#0071e3] dark:text-[#4ea5ff]'
                              }`}
                            >
                              <Volume2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                        {hasDualPhonetics && (
                          <PhoneticAccentStrip
                            word={lookupWord}
                            phoneticUs={d.phoneticUs}
                            phoneticUk={d.phoneticUk}
                            fallbackPhonetic={d.phonetic}
                            activeAccent={activeAccent}
                            onSpeakAccent={(w, accent) =>
                              onSpeakText(w, accent, `explain-accent-${accent}-${w}`)
                            }
                          />
                        )}
                      </div>
                    )}

                    {/* Collapsible Etymology & Cognates — AT TOP right below phonetics, BEFORE 语境深度释义 */}
                    {lookupWord && etymEligible && (
                      <WordEtymologyBlock
                        word={lookupWord}
                        eligible={etymEligible}
                        expanded={etymologyExpanded}
                        loading={etymologyLoading}
                        etymology={d.etymology ?? null}
                        onToggleExpand={onToggleExplainEtymology}
                        onSelectCognate={onJumpExplainCognate}
                        variant="reader"
                      />
                    )}

                    {/* Contextual Deep Meaning (suppressed if empty or identical to alignedSpan) */}
                    {(() => {
                      const meaning = (d.contextualMeaning || '').trim();
                      const alignedNorm = (d.alignedSpan || '').trim().toLowerCase();
                      if (!meaning || (alignedNorm && meaning.toLowerCase() === alignedNorm)) return null;
                      return (
                        <div>
                          <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-1">
                            {explainCard.standaloneWord ? '核心释义' : '语境深度释义'}
                          </div>
                          <p className="text-slate-800 dark:text-slate-100 leading-relaxed break-words">
                            {meaning}
                          </p>
                        </div>
                      );
                    })()}

                    {/* Nuance */}
                    {d.nuance && (
                      <div>
                        <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-1">
                          辨析与搭配
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed text-[12.5px] break-words">
                          {d.nuance}
                        </p>
                      </div>
                    )}

                    {/* Bilingual Examples */}
                    {d.examples.length > 0 && (
                      <div className="space-y-1.5 pt-1 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                        <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                          语境例句
                        </div>
                        {d.examples.map((ex, i) => (
                          <div key={i} className="liquid-well rounded-xl px-3 py-2 flex items-start justify-between gap-2">
                            <div className="min-w-0 text-[12px] leading-relaxed">
                              {ex.en && <p className="text-slate-800 dark:text-slate-100">{ex.en}</p>}
                              {ex.zh && <p className="text-slate-500 dark:text-slate-400 mt-0.5">{ex.zh}</p>}
                            </div>
                            {ex.en && (
                              <button
                                type="button"
                                onClick={() => onSpeakText(ex.en, 'en-US', `explain-ex-${i}-${ex.en.slice(0, 12)}`)}
                                title="朗读例句"
                                className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] dark:hover:text-[#4ea5ff] shrink-0 cursor-pointer"
                              >
                                <Volume2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Quiet footnote strictly for free dictionary fallback mode */}
                    {['google-gtx-free', 'bing-web-free', 'gtx-free'].includes(d.model || '') && (
                      <div className="pt-2 border-t border-slate-900/[0.06] dark:border-white/[0.08] text-[11px] leading-relaxed text-slate-400 dark:text-slate-500">
                        当前为免 Key 基础词典（{d.provider === 'bing' ? '必应' : 'Google'}），配置大模型密钥后可解锁语境深度辨析与例句。
                      </div>
                    )}
                  </>
                );
              })()
            ) : null}
          </div>

          {/* Deep-Explain Edge & Corner Resize Handles */}
          <div onPointerDown={onResizeStart('e')} title="拖动调整宽度" className="absolute top-4 bottom-4 right-0 w-1.5 z-20 cursor-ew-resize" />
          <div onPointerDown={onResizeStart('w')} title="拖动调整宽度" className="absolute top-4 bottom-4 left-0 w-1.5 z-20 cursor-ew-resize" />
          <div onPointerDown={onResizeStart('s')} title="拖动调整高度" className="absolute left-4 right-4 bottom-0 h-1.5 z-20 cursor-ns-resize" />
          <div onPointerDown={onResizeStart('sw')} title="拖动调整窗口大小" className="absolute left-0 bottom-0 w-3.5 h-3.5 z-20 cursor-nesw-resize" />
          <div
            onPointerDown={onResizeStart('se')}
            onDoubleClick={onResetExplainSize}
            title="拖动调整大小（双击还原默认尺寸）"
            className="absolute right-0 bottom-0 w-3.5 h-3.5 z-20 cursor-nwse-resize"
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
});
