import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  ImageOff,
  Maximize2,
  Pencil,
  RefreshCw,
  RotateCw,
  Volume2,
} from 'lucide-react';
import type { DocParagraph } from '../../lib/docParser';
import type { ReaderLayout } from '../../lib/readerPrefs';
import type { ProviderId } from '../../types';
import { reassembleTranslatedMath } from '../../shared/markdown/index';
import { buildWebImageDisplayUrl } from '../../lib/docImageResolver';
import { MarkdownInline, MathNode } from '../MarkdownRichText';
import { InlineTranslationSentence } from './InlineTranslationSentence';

export const SAMPLE_DOC_TEXT = `Clear Reading Interfaces and Bilingual Speech Synthesis

Modern reading tools work best when interface chrome stays quiet and lets typography lead. With clean translucent surfaces and hairline borders, floating panels remain legible over dense technical pages without pulling focus away from the text.

In bilingual technical reading, sentence-level structural alignment eliminates the cognitive friction of hunting back and forth across two dense pages. When a reader selects an unfamiliar phrase in either the source or translated column, instant bidirectional highlighting anchors attention to the exact corresponding expression.

Furthermore, contextual deep explanation bridges the gap between literal dictionary lookup and real comprehension. Rather than isolating a single word, the language model inspects both the source sentence and its rendered translation to clarify register, domain-specific nuance, and idiomatic usage.

Paired with unified-persona neural speech synthesis, readers can audition both English technical terms and Mandarin commentary in a single coherent voice without jarring timbre shifts.`;

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  qwen: 'Qwen',
  youdao: '有道翻译',
  bing: '必应翻译',
  google: 'Google 翻译',
  'custom-openai': '自定义聚合',
};

export function isHighlightableQuery(phrase?: string): boolean {
  const t = (phrase || '').trim();
  if (!t) return false;
  return t.length >= 2 || /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t);
}

export function renderHighlightedText(text: string, spotlight: string): React.ReactNode {
  const trimmed = (spotlight || '').trim();
  if (!isHighlightableQuery(trimmed)) return text;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    const regex = new RegExp(`(${escaped})`, 'gi');
    const parts = text.split(regex);
    if (parts.length <= 1) return text;
    return parts.map((part, idx) =>
      idx % 2 === 1 ? (
        <mark
          key={`hl-${idx}`}
          className="rounded px-1 py-0.5 bg-amber-300/70 dark:bg-amber-400/35 text-slate-950 dark:text-amber-50 underline decoration-amber-500 decoration-2 underline-offset-4 font-medium"
        >
          {part}
        </mark>
      ) : (
        <React.Fragment key={`txt-${idx}`}>{part}</React.Fragment>
      ),
    );
  } catch {
    return text;
  }
}

export function getSelectedSentenceIds(selection: Selection, container: HTMLElement | null): {
  ids: string[];
  side: 'source' | 'target' | null;
} {
  if (!container || selection.rangeCount === 0) return { ids: [], side: null };
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return { ids: [], side: null };

  // Fast O(1) path: if selection is inside a single sentence span or single paragraph row, avoid scanning the whole document
  const ancestorEl =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement;
  const directSpan = ancestorEl?.closest<HTMLElement>('span[data-sid]');
  if (directSpan && container.contains(directSpan)) {
    const sid = directSpan.dataset.sid;
    const side = (directSpan.dataset.side as 'source' | 'target' | undefined) || null;
    return sid ? { ids: [sid], side } : { ids: [], side: null };
  }

  const scopeRoot = ancestorEl?.closest<HTMLElement>('.doc-para-row') || container;
  const spans = scopeRoot.querySelectorAll<HTMLElement>('span[data-sid]');
  const ids: string[] = [];
  let detectedSide: 'source' | 'target' | null = null;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    if (range.intersectsNode(span)) {
      const sid = span.dataset.sid;
      const side = span.dataset.side as 'source' | 'target' | undefined;
      if (sid && !ids.includes(sid)) {
        if (!detectedSide && side) detectedSide = side;
        if (!side || side === detectedSide) {
          ids.push(sid);
        }
      }
    }
  }
  return { ids, side: detectedSide };
}

export interface ImageLightboxPayload {
  src: string;
  alt: string;
  caption?: string;
  originalUrl?: string;
}

export interface ParagraphRowProps {
  para: DocParagraph;
  layout?: ReaderLayout;
  richMarkdown: boolean;
  sourceUrl?: string;
  showPageDivider: boolean;
  isTranslating: boolean;
  paraTranslationsKey: string;
  translations: Record<string, string>;
  editedOriginals?: Record<string, string>;
  activeSidSet: Set<string>;
  spotlight: { targetSide: 'source' | 'target'; sid: string; phrase: string } | null;
  searchQuery?: string;
  allowDoubleClickEdit?: boolean;
  editingRequest?: { sid: string; token: number } | null;
  onSentenceClick: (sid: string, side: 'source' | 'target') => void;
  onEditTranslation?: (sid: string, nextText: string) => void;
  onRestoreTranslation?: (sid: string) => void;
  onRetranslateParagraph?: (para: DocParagraph) => void;
  onPrioritizeParagraph?: (para: DocParagraph) => void;
  onSpeakParagraph?: (text: string, side: 'source' | 'target', paraId: string) => void;
  onRequestEditSentence?: (sid: string) => void;
  onOpenImageLightbox?: (payload: ImageLightboxPayload) => void;
  onRunOcrSinglePage?: (pageNumber: number) => void;
  ocrRunning?: boolean;
  registerRow: (pid: string, el: HTMLDivElement | null) => void;
}

export function getHeadingSizeClass(level?: number): string {
  switch (level) {
    case 1:
      return 'text-[20px] font-bold leading-snug reader-heading-ink tracking-[-0.02em]';
    case 2:
      return 'text-[17.5px] font-semibold leading-snug reader-heading-ink tracking-[-0.018em]';
    case 3:
      return 'text-[15.5px] font-semibold leading-snug reader-heading-ink tracking-[-0.012em]';
    default:
      return 'text-[16px] font-semibold leading-snug reader-heading-ink tracking-[-0.015em]';
  }
}

export const ParagraphRow = React.memo(
  function ParagraphRow({
    para,
    layout = 'split',
    richMarkdown,
    sourceUrl,
    showPageDivider,
    isTranslating,
    translations,
    editedOriginals,
    activeSidSet,
    spotlight,
    searchQuery = '',
    allowDoubleClickEdit = false,
    editingRequest = null,
    onSentenceClick,
    onEditTranslation,
    onRestoreTranslation,
    onRetranslateParagraph,
    onPrioritizeParagraph,
    onSpeakParagraph,
    onRequestEditSentence,
    onOpenImageLightbox,
    onRunOcrSinglePage,
    ocrRunning = false,
    registerRow,
  }: ParagraphRowProps) {
    const rowRef = useRef<HTMLDivElement | null>(null);
    const [imgFailed, setImgFailed] = useState(false);
    const [imgRetryTick, setImgRetryTick] = useState(0);
    const [failedGalleryMap, setFailedGalleryMap] = useState<Record<number, boolean>>({});
    const [copied, setCopied] = useState(false);

    useEffect(() => {
      setImgFailed(false);
      setFailedGalleryMap({});
    }, [para.id, para.imageSrc, para.imageDataUrl, para.galleryImages]);

    useEffect(() => {
      const el = rowRef.current;
      registerRow(para.id, el);
      return () => registerRow(para.id, null);
    }, [para.id, registerRow]);

    const handleCopyParagraph = (e: React.MouseEvent) => {
      e.stopPropagation();
      const targetJoined = para.sentences
        .map((s) => translations[s.id] || '')
        .filter(Boolean)
        .join(' ');
      const payload =
        layout === 'source-only'
          ? para.text
          : targetJoined || para.text;
      if (!payload) return;
      void navigator.clipboard?.writeText(payload).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      });
    };

    const renderParagraphActions = () => {
      if (para.skipTranslation || para.sentences.length === 0) return null;
      const translatedText = para.sentences
        .map((s) => translations[s.id] || '')
        .filter(Boolean)
        .join(' ');
      const activeInPara = para.sentences.find((s) => activeSidSet.has(s.id));
      const firstTranslated =
        (activeInPara && translations[activeInPara.id] ? activeInPara : null) ||
        para.sentences.find((s) => Boolean(translations[s.id])) ||
        null;

      const useSourceCopy = layout === 'source-only' || !translatedText;
      const copyTitle = copied ? '已复制' : useSourceCopy ? '复制段落原文' : '复制段落译文';
      const speakTitle = useSourceCopy ? '朗读此段原文' : '朗读此段译文';

      return (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute top-2 right-3 z-10 inline-flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-white/92 dark:bg-slate-900/92 border border-slate-900/[0.08] dark:border-white/[0.12] shadow-sm opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity duration-150"
        >
          {onSpeakParagraph && (
            <button
              type="button"
              onClick={() => {
                onSpeakParagraph(useSourceCopy ? para.text : translatedText, useSourceCopy ? 'source' : 'target', para.id);
              }}
              title={speakTitle}
              aria-label={speakTitle}
              className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
            </button>
          )}
          {onRetranslateParagraph && layout !== 'source-only' && (
            <button
              type="button"
              disabled={isTranslating}
              onClick={() => onRetranslateParagraph(para)}
              title="用当前引擎重新翻译此段"
              aria-label="重新翻译此段"
              className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isTranslating ? 'animate-spin' : ''}`} />
            </button>
          )}
          {onRequestEditSentence && firstTranslated && layout !== 'source-only' && (
            <button
              type="button"
              onClick={() => onRequestEditSentence(firstTranslated.id)}
              title="手动微调译文（快捷键 E）"
              aria-label="微调译文"
              className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyParagraph}
            title={copyTitle}
            aria-label={copyTitle}
            className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>
      );
    };

    const renderPageDivider = (inset = false) =>
      showPageDivider ? (
        inset ? (
          <div className="mb-2.5 text-[11px] font-medium reader-muted-ink tabular-nums">
            第 {para.pageNumber} 页 · Page {para.pageNumber}
          </div>
        ) : (
          <div
            style={{ borderColor: 'var(--reader-border)' }}
            className="px-6 py-1.5 text-[11px] font-medium reader-muted-ink bg-slate-900/[0.02] dark:bg-white/[0.02] border-y tabular-nums"
          >
            第 {para.pageNumber} 页 · Page {para.pageNumber}
          </div>
        )
      ) : null;

    // Scanned PDF placeholder block (Hybrid OCR mode)
    if (para.isScannedPlaceholder) {
      return (
        <div data-pid={para.id} className="doc-para-row px-6 py-4 bg-amber-500/[0.03] dark:bg-amber-400/[0.04]" ref={rowRef}>
          {renderPageDivider(true)}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="reader-muted-ink">{para.text}</span>
            {para.pageNumber && onRunOcrSinglePage && (
              <button
                type="button"
                disabled={ocrRunning}
                onClick={() => onRunOcrSinglePage(para.pageNumber!)}
                className="liquid-btn-glass px-3 py-1 rounded-lg text-[11.5px] font-medium text-[#0071e3] dark:text-[#60aeff] whitespace-nowrap cursor-pointer disabled:opacity-45"
              >
                {ocrRunning ? '识别中…' : `AI 识别第 ${para.pageNumber} 页`}
              </button>
            )}
          </div>
        </div>
      );
    }

    // Horizontal rule block (Markdown ---)
    if (para.kind === 'hr') {
      return (
        <div data-pid={para.id} className="doc-para-row px-6 py-2.5" ref={rowRef}>
          {renderPageDivider(true)}
          <hr style={{ borderColor: 'var(--reader-border)' }} className="border-t" />
        </div>
      );
    }

    // Fenced code block (spans cleanly across full width without translation)
    if (para.kind === 'code') {
      return (
        <div data-pid={para.id} className="doc-para-row px-6 py-3.5" ref={rowRef}>
          {renderPageDivider(true)}
          <div className={`rounded-2xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-slate-950/[0.035] dark:bg-slate-950/55 overflow-hidden ${layout !== 'split' ? 'max-w-[780px] mx-auto' : ''}`}>
            {para.codeLang && (
              <div className="px-3.5 py-1.5 text-[11px] font-mono font-medium text-slate-500 dark:text-slate-400 border-b border-slate-900/[0.06] dark:border-white/[0.08] flex items-center justify-between">
                <span>{para.codeLang}</span>
                <span className="text-[10px] opacity-75">代码块 · 保持原样</span>
              </div>
            )}
            <pre className="p-3.5 overflow-x-auto text-[13px] leading-[1.65] font-mono text-slate-800 dark:text-slate-200">
              <code>{para.text}</code>
            </pre>
          </div>
        </div>
      );
    }

    // Display Math block (KaTeX)
    if (para.kind === 'math') {
      const rawLatex = para.mathLatex || para.text;
      const hasTranslatableLabels = Boolean(para.mathTemplate && para.sentences.length > 0);

      if (!hasTranslatableLabels) {
        return (
          <div data-pid={para.id} className="doc-para-row px-6 py-3.5" ref={rowRef}>
            {renderPageDivider(true)}
            <div className={`rounded-2xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-slate-50/75 dark:bg-white/[0.03] px-5 py-4 text-center reader-heading-ink ${layout !== 'split' ? 'max-w-[780px] mx-auto' : ''}`}>
              <MathNode latex={rawLatex} display />
            </div>
          </div>
        );
      }

      const allTranslated = para.sentences.every((s) => Boolean(translations[s.id]));
      const translatedLatex =
        allTranslated && para.mathTemplate
          ? reassembleTranslatedMath(
              para.mathTemplate,
              para.mathLabels || para.sentences.map((s) => s.text),
              para.sentences.map((s) => translations[s.id]),
            )
          : '';

      if (layout !== 'split') {
        return (
          <div data-pid={para.id} className="doc-para-row px-6 py-3.5" ref={rowRef}>
            {renderPageDivider(true)}
            <div className="max-w-[780px] mx-auto space-y-2.5">
              {layout !== 'target-only' && (
                <div className="rounded-2xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-slate-50/80 dark:bg-white/[0.03] px-4 py-3.5 reader-heading-ink">
                  <MathNode latex={rawLatex} display />
                </div>
              )}
              {layout !== 'source-only' && (
                <div className="rounded-2xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-white/70 dark:bg-white/[0.035] px-4 py-3.5 reader-heading-ink">
                  {translatedLatex ? (
                    <MathNode latex={translatedLatex} display />
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPrioritizeParagraph?.(para)}
                      className="w-full py-2 flex items-center justify-center cursor-pointer"
                      title="点击立即优先翻译公式标签"
                    >
                      <span className="inline-block h-5 w-48 rounded-md crystal-shimmer" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      }

      return (
        <div data-pid={para.id} className="doc-para-row reader-row-soft" ref={rowRef}>
          {renderPageDivider(false)}
          <div className="doc-split-grid">
            <div style={{ borderColor: 'var(--reader-border)' }} className="px-6 py-3.5 lg:border-r">
              <div className="rounded-2xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-slate-50/80 dark:bg-white/[0.03] px-4 py-3.5 reader-heading-ink">
                <MathNode latex={rawLatex} display />
              </div>
            </div>
            <div style={{ backgroundColor: 'var(--reader-target-bg)' }} className="px-6 py-3.5">
              <div className="rounded-2xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-white/70 dark:bg-white/[0.035] px-4 py-3.5 reader-heading-ink">
                {translatedLatex ? (
                  <MathNode latex={translatedLatex} display />
                ) : (
                  <button
                    type="button"
                    onClick={() => onPrioritizeParagraph?.(para)}
                    className="w-full py-2 flex items-center justify-center cursor-pointer"
                    title={isTranslating ? '正在翻译公式标签…' : '点击立即优先翻译公式标签'}
                  >
                    <span className="inline-block h-5 w-48 rounded-md crystal-shimmer" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    // Markdown Table block (cell-by-cell bilingual alignment)
    if (para.kind === 'table' && para.tableRows && para.tableRows.length > 0) {
      const cellSentenceMap = new Map<string, typeof para.sentences[number]>();
      for (const s of para.sentences) {
        if (typeof s.cellRow === 'number' && typeof s.cellCol === 'number') {
          cellSentenceMap.set(`${s.cellRow}:${s.cellCol}`, s);
        }
      }
      const aligns = para.tableAligns || [];
      const spans = para.tableCellSpans;
      const hasHeader = para.tableHasHeader !== false;
      const alignClass = (colIdx: number) =>
        aligns[colIdx] === 'center' ? 'text-center' : aligns[colIdx] === 'right' ? 'text-right' : 'text-left';

      const activeSearchPhrase = isHighlightableQuery(searchQuery) ? searchQuery.trim() : '';

      const renderCellInner = (
        cellText: string,
        rIdx: number,
        cIdx: number,
        side: 'source' | 'target',
        shimmerW: string,
      ) => {
        const s = cellSentenceMap.get(`${rIdx}:${cIdx}`);
        const isActive = s ? activeSidSet.has(s.id) : false;
        const textVal = side === 'source' ? cellText : s ? translations[s.id] : cellText;
        const cellPhrase =
          s && spotlight && spotlight.targetSide === side && spotlight.sid === s.id
            ? spotlight.phrase
            : activeSearchPhrase;
        if (!s) {
          return <MarkdownInline text={cellText} spotlightPhrase={activeSearchPhrase} enabled />;
        }
        if (side === 'target') {
          if (!textVal) {
            return (
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  onPrioritizeParagraph?.(para);
                }}
                title="点击优先翻译该表格"
                className={`inline-block align-middle h-3.5 ${shimmerW} rounded crystal-shimmer cursor-pointer`}
              />
            );
          }
          return (
            <InlineTranslationSentence
              sentenceId={s.id}
              translated={textVal}
              originalAiText={editedOriginals?.[s.id]}
              isActive={isActive}
              spotlightPhrase={cellPhrase}
              richMarkdown
              compact
              allowDoubleClickEdit={allowDoubleClickEdit}
              externalEditToken={editingRequest?.sid === s.id ? editingRequest.token : 0}
              onSentenceClick={onSentenceClick}
              onEditTranslation={onEditTranslation}
              onRestoreTranslation={onRestoreTranslation}
            />
          );
        }
        return (
          <span
            data-sid={s.id}
            data-side={side}
            onClick={() => onSentenceClick(s.id, side)}
            className={`rounded px-0.5 transition-colors cursor-text ${
              isActive
                ? 'bg-sky-500/20 dark:bg-sky-400/24 ring-1 ring-sky-500/40 text-slate-950 dark:text-white'
                : ''
            }`}
          >
            <MarkdownInline text={textVal || ''} spotlightPhrase={cellPhrase} enabled />
          </span>
        );
      };

      const renderTableSide = (side: 'source' | 'target') => (
        <div className="overflow-x-auto rounded-xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-white/55 dark:bg-white/[0.02]">
          <table className="doc-md-table tabular-nums reader-prose-target">
            {hasHeader && (
              <thead>
                <tr>
                  {para.tableRows![0].map((cellText, cIdx) => {
                    const sp = spans?.[0]?.[cIdx];
                    if (sp?.merged) return null;
                    return (
                      <th
                        key={`h-${cIdx}`}
                        colSpan={sp && sp.colSpan > 1 ? sp.colSpan : undefined}
                        rowSpan={sp && sp.rowSpan > 1 ? sp.rowSpan : undefined}
                        className={alignClass(cIdx)}
                      >
                        {renderCellInner(cellText, 0, cIdx, side, 'w-20')}
                      </th>
                    );
                  })}
                </tr>
              </thead>
            )}
            <tbody>
              {(hasHeader ? para.tableRows!.slice(1) : para.tableRows!).map((row, rOffset) => {
                const rIdx = hasHeader ? rOffset + 1 : rOffset;
                return (
                  <tr key={`r-${rIdx}`}>
                    {row.map((cellText, cIdx) => {
                      const sp = spans?.[rIdx]?.[cIdx];
                      if (sp?.merged) return null;
                      return (
                        <td
                          key={`c-${rIdx}-${cIdx}`}
                          colSpan={sp && sp.colSpan > 1 ? sp.colSpan : undefined}
                          rowSpan={sp && sp.rowSpan > 1 ? sp.rowSpan : undefined}
                          className={alignClass(cIdx)}
                        >
                          {renderCellInner(cellText, rIdx, cIdx, side, 'w-24')}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );

      if (layout !== 'split') {
        return (
          <div data-pid={para.id} className="doc-para-row group/row relative px-6 py-3.5 reader-row-soft" ref={rowRef}>
            {renderPageDivider(true)}
            {renderParagraphActions()}
            <div className="max-w-[780px] mx-auto space-y-2.5">
              {layout !== 'target-only' && renderTableSide('source')}
              {layout !== 'source-only' && renderTableSide('target')}
            </div>
          </div>
        );
      }

      return (
        <div data-pid={para.id} className="doc-para-row group/row relative reader-row-soft" ref={rowRef}>
          {renderPageDivider(false)}
          {renderParagraphActions()}
          <div className="doc-split-grid">
            <div style={{ borderColor: 'var(--reader-border)' }} className="px-6 py-3.5 lg:border-r">
              {renderTableSide('source')}
            </div>
            <div style={{ backgroundColor: 'var(--reader-target-bg)' }} className="px-6 py-3.5">
              {renderTableSide('target')}
            </div>
          </div>
        </div>
      );
    }

    const activeSearchPhrase = isHighlightableQuery(searchQuery) ? searchQuery.trim() : '';

    const renderSentences = (side: 'source' | 'target') =>
      para.sentences.map((s) => {
        const isActive = activeSidSet.has(s.id);
        const phrase =
          spotlight && spotlight.targetSide === side && spotlight.sid === s.id
            ? spotlight.phrase
            : activeSearchPhrase;

        if (side === 'target') {
          const translated = translations[s.id];
          if (!translated) {
            return (
              <span
                key={s.id}
                data-sid={s.id}
                data-side="target"
                onClick={(e) => {
                  e.stopPropagation();
                  onPrioritizeParagraph?.(para);
                }}
                className="inline-block align-middle mr-1.5 my-1 h-4 w-32 rounded-md crystal-shimmer cursor-pointer hover:ring-1 hover:ring-[#0071e3]/45"
                title={isTranslating ? '正在优先对齐翻译…' : '点击立即优先翻译此段'}
              />
            );
          }
          return (
            <InlineTranslationSentence
              key={s.id}
              sentenceId={s.id}
              translated={translated}
              originalAiText={editedOriginals?.[s.id]}
              isActive={isActive}
              spotlightPhrase={phrase}
              richMarkdown={richMarkdown}
              allowDoubleClickEdit={allowDoubleClickEdit}
              externalEditToken={editingRequest?.sid === s.id ? editingRequest.token : 0}
              onSentenceClick={onSentenceClick}
              onEditTranslation={onEditTranslation}
              onRestoreTranslation={onRestoreTranslation}
            />
          );
        }

        return (
          <span
            key={s.id}
            data-sid={s.id}
            data-side="source"
            onClick={() => onSentenceClick(s.id, 'source')}
            className={`rounded-[6px] px-0.5 py-0.5 transition-colors duration-150 cursor-text ${
              isActive
                ? 'bg-sky-500/20 dark:bg-sky-400/24 ring-1 ring-sky-500/40 dark:ring-sky-400/45 text-slate-950 dark:text-white'
                : ''
            }`}
          >
            {richMarkdown ? (
              <MarkdownInline text={s.text} spotlightPhrase={phrase} enabled />
            ) : (
              renderHighlightedText(s.text, phrase)
            )}{' '}
          </span>
        );
      });

    // Rich-media Image / Multi-Image Gallery block
    if (para.kind === 'image') {
      const displayUrl = buildWebImageDisplayUrl(para.imageSrc, para.imageDataUrl, sourceUrl);
      const effectiveUrl =
        displayUrl && imgRetryTick > 0 && !displayUrl.startsWith('data:')
          ? `${displayUrl}${displayUrl.includes('?') ? '&' : '?'}_r=${imgRetryTick}`
          : displayUrl;
      const safeExternalUrl =
        para.imageSrc && /^https?:\/\//i.test(para.imageSrc) ? para.imageSrc : '';
      const altText = para.imageAlt || para.imageCaption || '文档插图';
      const hasCaptionSentences = para.sentences.length > 0;
      const gallery = para.galleryImages && para.galleryImages.length > 1 ? para.galleryImages : null;

      const figureBlock = (
        <figure className="space-y-2.5">
          {gallery ? (
            <div
              className={`grid gap-2.5 ${
                gallery.length >= 3 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2'
              }`}
            >
              {gallery.map((item, gIdx) => {
                const itemUrl = buildWebImageDisplayUrl(item.src, item.dataUrl, sourceUrl);
                const itemFailed = Boolean(failedGalleryMap[gIdx]);
                const itemAlt = item.alt || `${altText} (${gIdx + 1})`;
                const itemExternal = item.src && /^https?:\/\//i.test(item.src) ? item.src : undefined;
                return (
                  <div
                    key={`${para.id}-g${gIdx}`}
                    className="group relative rounded-xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-slate-50/75 dark:bg-white/[0.025] p-2 flex items-center justify-center overflow-hidden min-h-[120px]"
                  >
                    {itemUrl && !itemFailed ? (
                      <>
                        <img
                          src={itemUrl}
                          alt={itemAlt}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={() => setFailedGalleryMap((prev) => ({ ...prev, [gIdx]: true }))}
                          onClick={() =>
                            onOpenImageLightbox?.({
                              src: itemUrl,
                              alt: itemAlt,
                              caption: para.imageCaption || item.alt || undefined,
                              originalUrl: itemExternal,
                            })
                          }
                          className="max-h-[260px] max-w-full w-auto h-auto object-contain rounded-lg cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.01]"
                        />
                        {onOpenImageLightbox && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenImageLightbox({
                                src: itemUrl,
                                alt: itemAlt,
                                caption: para.imageCaption || item.alt || undefined,
                                originalUrl: itemExternal,
                              })
                            }
                            title="放大查看该图"
                            className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity p-1.5 rounded-lg bg-slate-900/75 text-white cursor-pointer"
                          >
                            <Maximize2 className="w-3 h-3" />
                          </button>
                        )}
                      </>
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 text-center p-2 text-[11px] text-slate-400">
                        <ImageOff className="w-4 h-4" />
                        <span className="truncate max-w-full">{itemAlt}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : effectiveUrl && !imgFailed ? (
            <div className="group relative rounded-xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-slate-50/75 dark:bg-white/[0.025] p-2.5 flex items-center justify-center overflow-hidden">
              <img
                src={effectiveUrl}
                alt={altText}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                onClick={() =>
                  onOpenImageLightbox?.({
                    src: effectiveUrl,
                    alt: altText,
                    caption: para.imageCaption || para.text || undefined,
                    originalUrl: safeExternalUrl || undefined,
                  })
                }
                className="max-h-[460px] max-w-full w-auto h-auto object-contain rounded-lg cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.005]"
              />
              {onOpenImageLightbox && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenImageLightbox({
                      src: effectiveUrl,
                      alt: altText,
                      caption: para.imageCaption || para.text || undefined,
                      originalUrl: safeExternalUrl || undefined,
                    })
                  }
                  title="点击放大查看原图"
                  className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity px-2 py-1 rounded-lg bg-slate-900/75 text-white text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>查看大图</span>
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-white/15 bg-slate-50/60 dark:bg-white/[0.02] px-4 py-5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-2.5 min-w-0">
                <ImageOff className="w-4 h-4 shrink-0 text-slate-400" />
                <div className="min-w-0">
                  <p className="font-medium text-slate-600 dark:text-slate-300 truncate">
                    {altText || '插图加载失败'}
                  </p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500">
                    图片资源暂时无法加载或受原站防盗链限制
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {displayUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setImgFailed(false);
                      setImgRetryTick((n) => n + 1);
                    }}
                    className="liquid-btn-glass px-2.5 py-1 rounded-lg text-[11px] text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3" />
                    <span>重试</span>
                  </button>
                )}
                {safeExternalUrl && (
                  <a
                    href={safeExternalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="liquid-btn-glass px-2.5 py-1 rounded-lg text-[11px] text-[#0071e3] dark:text-[#60aeff] inline-flex items-center gap-1"
                  >
                    <span>查看原图</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )}

          {hasCaptionSentences && layout !== 'target-only' && (
            <figcaption className="text-[13px] leading-[1.68] reader-muted-ink pl-1">
              {renderSentences('source')}
            </figcaption>
          )}
        </figure>
      );

      if (layout !== 'split') {
        return (
          <div data-pid={para.id} className="doc-para-row px-6 py-4 reader-row-soft" ref={rowRef}>
            {showPageDivider && (
              <div className="mb-3 text-[11px] font-medium reader-muted-ink tabular-nums">
                第 {para.pageNumber} 页 · Page {para.pageNumber}
              </div>
            )}
            <div className="max-w-[780px] mx-auto space-y-2.5">
              {figureBlock}
              {hasCaptionSentences && layout !== 'source-only' && (
                <p
                  style={{ backgroundColor: 'var(--reader-interleaved-bg)' }}
                  className="rounded-xl px-3.5 py-2.5 text-[13.5px] leading-[1.78] reader-prose-target"
                >
                  {renderSentences('target')}
                </p>
              )}
            </div>
          </div>
        );
      }

      return (
        <div data-pid={para.id} className="doc-para-row reader-row-soft" ref={rowRef}>
          {showPageDivider && (
            <div style={{ borderColor: 'var(--reader-border)' }} className="px-6 py-1.5 text-[11px] font-medium reader-muted-ink bg-slate-900/[0.02] dark:bg-white/[0.02] border-y tabular-nums">
              第 {para.pageNumber} 页 · Page {para.pageNumber}
            </div>
          )}
          <div className="doc-split-grid">
            <div style={{ borderColor: 'var(--reader-border)' }} className="px-6 py-4 lg:border-r">
              {figureBlock}
            </div>
            <div style={{ backgroundColor: 'var(--reader-target-bg)' }} className="px-6 py-4 flex flex-col justify-start">
              {hasCaptionSentences ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium reader-muted-ink">图注译文</div>
                  <p className="text-[13.5px] leading-[1.78] reader-prose-target">{renderSentences('target')}</p>
                </div>
              ) : (
                <div className="text-[12px] reader-muted-ink italic select-none">图示（无文字图注）</div>
              )}
            </div>
          </div>
        </div>
      );
    }

    const renderBlockContent = (side: 'source' | 'target') => {
      if (para.kind === 'heading') {
        return (
          <p className={`${getHeadingSizeClass(para.headingLevel)} ${side === 'source' ? 'font-display' : ''}`}>
            {renderSentences(side)}
          </p>
        );
      }
      if (para.kind === 'blockquote') {
        return (
          <blockquote
            style={{ borderColor: 'var(--reader-border)', backgroundColor: 'var(--reader-interleaved-bg)' }}
            className={`px-3.5 py-2 rounded-xl border ${side === 'source' ? 'reader-prose-source' : 'reader-prose-target'}`}
          >
            {renderSentences(side)}
          </blockquote>
        );
      }
      if (para.kind === 'list-item') {
        const padLeft = (para.listDepth || 0) * 18;
        return (
          <div
            style={padLeft > 0 ? { paddingLeft: `${padLeft}px` } : undefined}
            className={`flex items-start gap-2.5 ${side === 'source' ? 'reader-prose-source' : 'reader-prose-target'}`}
          >
            <span className="shrink-0 mt-[1px] min-w-[14px] text-[#0071e3] dark:text-[#60aeff] font-semibold select-none">
              {para.listMarker || '•'}
            </span>
            <p className="flex-1 min-w-0">{renderSentences(side)}</p>
          </div>
        );
      }
      return (
        <p className={side === 'source' ? 'reader-prose-source' : 'reader-prose-target'}>
          {renderSentences(side)}
        </p>
      );
    };

    const verticalPad = para.kind === 'list-item' ? 'py-2' : para.kind === 'heading' ? 'pt-5 pb-2.5' : 'py-3.5';

    // Non-split reading layouts: Interleaved (top-bottom per paragraph), Target-Only, Source-Only
    if (layout !== 'split') {
      return (
        <div
          data-pid={para.id}
          className={`doc-para-row group/row relative reader-row-soft px-6 ${verticalPad}`}
          ref={rowRef}
        >
          {showPageDivider && (
            <div className="max-w-[760px] mx-auto mb-3 pt-1 text-[11px] font-medium reader-muted-ink tabular-nums flex items-center gap-3">
              <span>第 {para.pageNumber} 页 · Page {para.pageNumber}</span>
              <span style={{ borderColor: 'var(--reader-border)' }} className="flex-1 border-t" />
            </div>
          )}
          {renderParagraphActions()}
          <div className="max-w-[760px] mx-auto space-y-2">
            {layout !== 'target-only' && <div>{renderBlockContent('source')}</div>}
            {layout === 'interleaved' && (
              <div
                style={{ backgroundColor: 'var(--reader-interleaved-bg)' }}
                className="rounded-xl px-4 py-2.5"
              >
                {renderBlockContent('target')}
              </div>
            )}
            {layout === 'target-only' && <div>{renderBlockContent('target')}</div>}
          </div>
        </div>
      );
    }

    return (
      <div data-pid={para.id} className="doc-para-row group/row relative reader-row-soft" ref={rowRef}>
        {showPageDivider && (
          <div
            style={{ borderColor: 'var(--reader-border)' }}
            className="px-6 py-1.5 text-[11px] font-medium reader-muted-ink bg-slate-900/[0.02] dark:bg-white/[0.02] border-y tabular-nums"
          >
            第 {para.pageNumber} 页 · Page {para.pageNumber}
          </div>
        )}
        {renderParagraphActions()}
        <div className="doc-split-grid">
          {/* Left: Source Column */}
          <div style={{ borderColor: 'var(--reader-border)' }} className={`px-6 ${verticalPad} lg:border-r`}>
            {renderBlockContent('source')}
          </div>

          {/* Right: Translation Column */}
          <div style={{ backgroundColor: 'var(--reader-target-bg)' }} className={`px-6 ${verticalPad}`}>
            {renderBlockContent('target')}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) => {
    if (
      prev.para !== next.para ||
      prev.layout !== next.layout ||
      prev.richMarkdown !== next.richMarkdown ||
      prev.sourceUrl !== next.sourceUrl ||
      prev.showPageDivider !== next.showPageDivider ||
      prev.isTranslating !== next.isTranslating ||
      prev.paraTranslationsKey !== next.paraTranslationsKey ||
      prev.searchQuery !== next.searchQuery ||
      prev.allowDoubleClickEdit !== next.allowDoubleClickEdit ||
      prev.onSentenceClick !== next.onSentenceClick ||
      prev.onEditTranslation !== next.onEditTranslation ||
      prev.onRestoreTranslation !== next.onRestoreTranslation ||
      prev.onRetranslateParagraph !== next.onRetranslateParagraph ||
      prev.onPrioritizeParagraph !== next.onPrioritizeParagraph ||
      prev.onSpeakParagraph !== next.onSpeakParagraph ||
      prev.onRequestEditSentence !== next.onRequestEditSentence ||
      prev.onOpenImageLightbox !== next.onOpenImageLightbox ||
      prev.ocrRunning !== next.ocrRunning
    ) {
      return false;
    }
    const prevEditInPara =
      prev.editingRequest && prev.para.sentences.some((s) => s.id === prev.editingRequest?.sid)
        ? prev.editingRequest
        : null;
    const nextEditInPara =
      next.editingRequest && next.para.sentences.some((s) => s.id === next.editingRequest?.sid)
        ? next.editingRequest
        : null;
    if (prevEditInPara !== nextEditInPara) return false;

    for (const s of prev.para.sentences) {
      if (prev.activeSidSet.has(s.id) !== next.activeSidSet.has(s.id)) return false;
      if ((prev.editedOriginals?.[s.id] || '') !== (next.editedOriginals?.[s.id] || '')) return false;
    }
    const prevSpotInPara = prev.spotlight && prev.spotlight.sid.startsWith(`${prev.para.id}-`) ? prev.spotlight : null;
    const nextSpotInPara = next.spotlight && next.spotlight.sid.startsWith(`${next.para.id}-`) ? next.spotlight : null;
    if (prevSpotInPara !== nextSpotInPara) {
      if (!prevSpotInPara || !nextSpotInPara) return false;
      if (
        prevSpotInPara.sid !== nextSpotInPara.sid ||
        prevSpotInPara.targetSide !== nextSpotInPara.targetSide ||
        prevSpotInPara.phrase !== nextSpotInPara.phrase
      ) {
        return false;
      }
    }
    return true;
  },
);
