import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  Link2,
  Link2Off,
  Loader2,
  Maximize,
  Pencil,
  RefreshCw,
  ScanEye,
  Volume2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  buildPdfDocumentOptions,
  flattenPdfOutlineToToc,
  loadPdfJs,
  type DocParagraph,
  type DocTocItem,
  type ParsedDocument,
} from '../../lib/docParser';
import type { PdfEyeFilter } from '../../lib/readerPrefs';
import { buildOcrTextLayerSpans } from '../../shared/doc/readerEnhancements';
import { reassembleTranslatedMath } from '../../shared/markdown/index';
import { MarkdownInline, MathNode } from '../MarkdownRichText';
import { InlineTranslationSentence } from './InlineTranslationSentence';
import { getHeadingSizeClass } from './ReaderParagraphRow';

export interface LeftPdfTextSelectPayload {
  selectedText: string;
  paragraphId: string;
  sentenceId: string;
  sentenceText: string;
  pairedSentenceText: string;
  x: number;
  y: number;
}

export interface PdfExternalJumpTarget {
  pageNumber?: number;
  paragraphId?: string;
  token: number;
}

interface PdfOriginalSplitViewProps {
  doc: ParsedDocument;
  filteredParagraphs: DocParagraph[];
  searchQuery: string;
  translations: Record<string, string>;
  editedOriginals?: Record<string, string>;
  translatingPids: Set<string>;
  activeSidSet: Set<string>;
  spotlight: { targetSide: 'source' | 'target'; sid: string; phrase: string } | null;
  floatingMode: boolean;
  embedHeight: number;
  ocrRunning: boolean;
  ocrRunningPage?: number | null;
  pdfEyeFilter?: PdfEyeFilter;
  onCyclePdfEyeFilter?: () => void;
  allowDoubleClickEdit?: boolean;
  editingRequest?: { sid: string; token: number } | null;
  externalJumpTarget?: PdfExternalJumpTarget | null;
  onPdfOutlineLoaded?: (items: DocTocItem[]) => void;
  onCurrentPageChange?: (pageNumber: number) => void;
  onSentenceClick: (sid: string, side: 'source' | 'target') => void;
  onEditTranslation?: (sid: string, nextText: string) => void;
  onRestoreTranslation?: (sid: string) => void;
  onRetranslateParagraph?: (para: DocParagraph) => void;
  onPrioritizeParagraph?: (para: DocParagraph) => void;
  onSpeakParagraph?: (text: string, side: 'source' | 'target', paraId: string) => void;
  onRequestEditSentence?: (sid: string) => void;
  onRightPaneMouseUp: (container: HTMLElement | null) => void;
  onLeftPdfTextSelect?: (payload: LeftPdfTextSelectPayload) => void;
  onRunOcrSinglePage: (pageNumber: number) => void;
  registerRow: (pid: string, el: HTMLDivElement | null) => void;
}

interface PageMeta {
  width: number;
  height: number;
}

interface PdfPageCanvasCardProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfDoc: any;
  pageNumber: number;
  displayWidth: number;
  defaultAspect: number;
  isNearVisible: boolean;
  paragraphsOnPage: DocParagraph[];
  searchQuery: string;
  isActiveSearchPage: boolean;
  hoveredPid: string | null;
  activePid: string | null;
  onHoverPid: (pid: string | null) => void;
  onClickPid: (para: DocParagraph) => void;
  onLeftTextSelect: (para: DocParagraph | null, selectedText: string, rect: DOMRect) => void;
  registerPageEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function multiplyAffine2d(
  m1: readonly number[],
  m2: readonly number[],
): [number, number, number, number, number, number] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Safely highlight all case-insensitive occurrences of `query` inside transparent TextLayer spans
 * using DOM nodes only (zero innerHTML).
 */
function applySearchHighlightToTextLayer(
  textLayerEl: HTMLDivElement | null,
  query: string,
  isActivePage: boolean,
): HTMLElement | null {
  if (!textLayerEl) return null;
  const q = query.trim().toLowerCase();
  let firstMark: HTMLElement | null = null;
  const spans = textLayerEl.querySelectorAll<HTMLSpanElement>('span[data-raw-text]');

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const raw = span.dataset.rawText || '';
    if (!q) {
      if (span.querySelector('mark')) {
        span.textContent = raw;
      }
      continue;
    }

    const lower = raw.toLowerCase();
    if (!lower.includes(q)) {
      if (span.querySelector('mark')) {
        span.textContent = raw;
      }
      continue;
    }

    const frag = document.createDocumentFragment();
    let cursor = 0;
    while (cursor < raw.length) {
      const idx = lower.indexOf(q, cursor);
      if (idx === -1) {
        frag.appendChild(document.createTextNode(raw.slice(cursor)));
        break;
      }
      if (idx > cursor) {
        frag.appendChild(document.createTextNode(raw.slice(cursor, idx)));
      }
      const mark = document.createElement('mark');
      mark.textContent = raw.slice(idx, idx + q.length);
      mark.className = isActivePage
        ? 'rounded-[2px] bg-amber-400/55 ring-1 ring-amber-500/80 text-transparent'
        : 'rounded-[2px] bg-amber-300/40 text-transparent';
      if (!firstMark) firstMark = mark;
      frag.appendChild(mark);
      cursor = idx + q.length;
    }
    span.replaceChildren(frag);
  }
  return firstMark;
}

const PdfPageCanvasCard = React.memo(function PdfPageCanvasCard({
  pdfDoc,
  pageNumber,
  displayWidth,
  defaultAspect,
  isNearVisible,
  paragraphsOnPage,
  searchQuery,
  isActiveSearchPage,
  hoveredPid,
  activePid,
  onHoverPid,
  onClickPid,
  onLeftTextSelect,
  registerPageEl,
}: PdfPageCanvasCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const pageWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const hasNativeTextRef = useRef<boolean>(false);
  const suppressClickUntilRef = useRef<number>(0);
  const [pageMeta, setPageMeta] = useState<PageMeta | null>(null);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    registerPageEl(pageNumber, cardRef.current);
    return () => registerPageEl(pageNumber, null);
  }, [pageNumber, registerPageEl]);

  const aspect = pageMeta ? pageMeta.height / Math.max(1, pageMeta.width) : defaultAspect;
  const displayHeight = Math.max(180, Math.round(displayWidth * aspect));

  // Stable signature of OCR/paragraph boxes on this page so scanned pages refresh TextLayer right after OCR
  const ocrBoxesSig = useMemo(
    () =>
      paragraphsOnPage
        .filter((p) => !p.isScannedPlaceholder && p.pdfBoxes && p.pdfBoxes.length > 0)
        .map((p) => `${p.id}:${p.text.length}`)
        .join('|'),
    [paragraphsOnPage],
  );

  const hitTestParagraphAtClientPoint = useCallback(
    (clientX: number, clientY: number): DocParagraph | null => {
      const wrap = pageWrapRef.current;
      if (!wrap || paragraphsOnPage.length === 0) return null;
      const rect = wrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const rx = (clientX - rect.left) / rect.width;
      const ry = (clientY - rect.top) / rect.height;
      if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;

      // Pass 1: exact lineRects hit-test (tight line bounds, avoids blank whitespace)
      for (const para of paragraphsOnPage) {
        if (!para.pdfBoxes || para.pdfBoxes.length === 0) continue;
        for (const box of para.pdfBoxes) {
          const pw = box.pageWidth || pageMeta?.width || 612;
          const ph = box.pageHeight || pageMeta?.height || 792;
          const px = rx * pw;
          const py = (1 - ry) * ph;
          const rects = box.lineRects && box.lineRects.length > 0 ? box.lineRects : [box];
          for (const lr of rects) {
            if (px >= lr.x - 4 && px <= lr.x + lr.w + 4 && py >= lr.y - 3 && py <= lr.y + lr.h + 3) {
              return para;
            }
          }
        }
      }

      // Pass 2: outer box hit-test fallback
      for (const para of paragraphsOnPage) {
        if (!para.pdfBoxes || para.pdfBoxes.length === 0) continue;
        for (const box of para.pdfBoxes) {
          const pw = box.pageWidth || pageMeta?.width || 612;
          const ph = box.pageHeight || pageMeta?.height || 792;
          const px = rx * pw;
          const py = (1 - ry) * ph;
          if (px >= box.x - 4 && px <= box.x + box.w + 4 && py >= box.y - 4 && py <= box.y + box.h + 4) {
            return para;
          }
        }
      }
      return null;
    },
    [pageMeta?.height, pageMeta?.width, paragraphsOnPage],
  );

  // Helper to populate OCR transparent selectable TextLayer on scanned pages
  const populateOcrFallbackTextLayer = useCallback(
    (tl: HTMLDivElement, widthPx: number, heightPx: number) => {
      const descriptors = buildOcrTextLayerSpans(paragraphsOnPage, widthPx, heightPx);
      if (descriptors.length === 0) {
        tl.replaceChildren();
        return;
      }
      const frag = document.createDocumentFragment();
      const measureCanvas = document.createElement('canvas');
      const measureCtx = measureCanvas.getContext('2d');

      for (const d of descriptors) {
        const span = document.createElement('span');
        span.textContent = d.text;
        span.dataset.rawText = d.text;
        span.dataset.ocrPid = d.paragraphId;
        span.style.position = 'absolute';
        span.style.left = `${d.leftPx.toFixed(1)}px`;
        span.style.top = `${d.topPx.toFixed(1)}px`;
        span.style.fontSize = `${d.fontSizePx.toFixed(1)}px`;
        span.style.fontFamily = 'sans-serif';
        span.style.lineHeight = '1';
        span.style.whiteSpace = 'pre';
        span.style.color = 'transparent';
        span.style.transformOrigin = '0% 0%';

        if (measureCtx && d.widthPx > 4 && d.text.trim()) {
          measureCtx.font = `${d.fontSizePx.toFixed(1)}px sans-serif`;
          const measured = measureCtx.measureText(d.text).width;
          if (measured > 2) {
            const scaleX = Math.max(0.45, Math.min(2.2, d.widthPx / measured));
            if (Math.abs(scaleX - 1) > 0.03) {
              span.style.transform = `scaleX(${scaleX.toFixed(3)})`;
            }
          }
        }
        frag.appendChild(span);
      }
      tl.replaceChildren(frag);
      applySearchHighlightToTextLayer(tl, searchQuery, isActiveSearchPage);
    },
    [isActiveSearchPage, paragraphsOnPage, searchQuery],
  );

  useEffect(() => {
    if (!pdfDoc || !isNearVisible || displayWidth < 120) {
      const canvas = canvasRef.current;
      if (canvas && !isNearVisible && (canvas.width > 0 || canvas.height > 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      const tl = textLayerRef.current;
      if (tl && !isNearVisible && tl.childNodes.length > 0) {
        tl.replaceChildren();
      }
      return;
    }

    let cancelled = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let renderTask: any = null;

    const renderPage = async () => {
      try {
        setRendering(true);
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1 });
        setPageMeta((prev) =>
          prev && Math.abs(prev.width - baseVp.width) < 0.5 && Math.abs(prev.height - baseVp.height) < 0.5
            ? prev
            : { width: baseVp.width, height: baseVp.height },
        );

        const cssScale = displayWidth / Math.max(1, baseVp.width);
        const cssViewport = page.getViewport({ scale: cssScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${Math.round(displayWidth)}px`;
        canvas.style.height = `${Math.round(baseVp.height * cssScale)}px`;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        await renderTask.promise;
        if (cancelled) return;

        // Build transparent selectable TextLayer (native PDF text, or OCR fallback on scanned pages)
        const tl = textLayerRef.current;
        if (tl) {
          try {
            const textContent = await page.getTextContent();
            if (cancelled || !textLayerRef.current) return;
            const rawItems = Array.isArray(textContent.items) ? textContent.items : [];
            const nonEmptyCount = rawItems.filter(
              (it: { str?: unknown }) => typeof it?.str === 'string' && it.str.trim().length > 0,
            ).length;

            if (nonEmptyCount >= 2) {
              hasNativeTextRef.current = true;
              const frag = document.createDocumentFragment();
              const vt = cssViewport.transform as number[];
              const styles = (textContent.styles || {}) as Record<string, { fontFamily?: string; ascent?: number }>;

              const measureCanvas = document.createElement('canvas');
              const measureCtx = measureCanvas.getContext('2d');

              for (const raw of rawItems) {
                if (!raw || typeof raw.str !== 'string' || !raw.str) continue;
                const tr = raw.transform as number[] | undefined;
                if (!tr || tr.length < 6) continue;
                const tx = multiplyAffine2d(vt, tr);
                const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10;
                if (fontHeight < 2) continue;

                const styleObj = styles[raw.fontName || ''] || {};
                const fontFamily = styleObj.fontFamily || 'sans-serif';
                const ascent = typeof styleObj.ascent === 'number' && styleObj.ascent > 0 ? styleObj.ascent : 0.86;
                let angle = Math.atan2(tx[1], tx[0]);
                if (Math.abs(angle) < 0.005) angle = 0;

                const span = document.createElement('span');
                span.textContent = raw.str;
                span.dataset.rawText = raw.str;
                span.style.position = 'absolute';
                span.style.left = `${tx[4]}px`;
                span.style.top = `${tx[5] - fontHeight * ascent}px`;
                span.style.fontSize = `${fontHeight}px`;
                span.style.fontFamily = fontFamily;
                span.style.lineHeight = '1';
                span.style.whiteSpace = 'pre';
                span.style.color = 'transparent';
                span.style.transformOrigin = '0% 0%';

                const targetW = (Number(raw.width) || 0) * cssScale;
                let scaleX = 1;
                if (measureCtx && targetW > 1 && raw.str.trim()) {
                  measureCtx.font = `${fontHeight}px ${fontFamily}`;
                  const measured = measureCtx.measureText(raw.str).width;
                  if (measured > 1) {
                    scaleX = Math.max(0.4, Math.min(2.4, targetW / measured));
                  }
                }

                const transforms: string[] = [];
                if (angle !== 0) transforms.push(`rotate(${angle}rad)`);
                if (Math.abs(scaleX - 1) > 0.02) transforms.push(`scaleX(${scaleX.toFixed(3)})`);
                if (transforms.length > 0) {
                  span.style.transform = transforms.join(' ');
                }

                frag.appendChild(span);
              }
              textLayerRef.current.replaceChildren(frag);
              applySearchHighlightToTextLayer(textLayerRef.current, searchQuery, isActiveSearchPage);
            } else {
              hasNativeTextRef.current = false;
              populateOcrFallbackTextLayer(
                textLayerRef.current,
                Math.round(displayWidth),
                Math.round(baseVp.height * cssScale),
              );
            }
          } catch {
            hasNativeTextRef.current = false;
          }
        }
      } catch (err) {
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
        if (name !== 'RenderingCancelledException' && !cancelled) {
          // keep placeholder gracefully
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel?.();
      } catch {
        // ignore
      }
    };
  }, [displayWidth, isNearVisible, pageNumber, pdfDoc]);

  // Refresh OCR transparent TextLayer dynamically right after scanned-page OCR finishes
  useEffect(() => {
    if (!isNearVisible || hasNativeTextRef.current || !textLayerRef.current || !ocrBoxesSig) return;
    populateOcrFallbackTextLayer(textLayerRef.current, Math.round(displayWidth), displayHeight);
  }, [displayHeight, displayWidth, isNearVisible, ocrBoxesSig, populateOcrFallbackTextLayer]);

  // Update live search highlights on rendered TextLayer whenever searchQuery or active page changes
  useEffect(() => {
    if (!isNearVisible || !textLayerRef.current) return;
    const firstMark = applySearchHighlightToTextLayer(textLayerRef.current, searchQuery, isActiveSearchPage);
    if (isActiveSearchPage && firstMark) {
      firstMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isActiveSearchPage, isNearVisible, searchQuery]);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const hit = hitTestParagraphAtClientPoint(e.clientX, e.clientY);
      const nextId = hit ? hit.id : null;
      if (nextId !== hoveredPid) {
        onHoverPid(nextId);
      }
    },
    [hitTestParagraphAtClientPoint, hoveredPid, onHoverPid],
  );

  const handleMouseUp = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const tl = textLayerRef.current;
    if (!tl) return;
    const range = sel.getRangeAt(0);
    if (!tl.contains(range.commonAncestorContainer)) return;
    const selectedText = sel.toString().replace(/\s+/g, ' ').trim();
    if (!selectedText || selectedText.length > 360) return;

    suppressClickUntilRef.current = Date.now() + 260;
    const rect = range.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const hitPara =
      hitTestParagraphAtClientPoint(centerX, centerY) ||
      paragraphsOnPage.find((p) => p.text.toLowerCase().includes(selectedText.toLowerCase())) ||
      paragraphsOnPage[0] ||
      null;
    onLeftTextSelect(hitPara, selectedText, rect);
  }, [hitTestParagraphAtClientPoint, onLeftTextSelect, paragraphsOnPage]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (Date.now() < suppressClickUntilRef.current) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
      const hit = hitTestParagraphAtClientPoint(e.clientX, e.clientY);
      if (hit) {
        onClickPid(hit);
      }
    },
    [hitTestParagraphAtClientPoint, onClickPid],
  );

  return (
    <div ref={cardRef} data-pdf-page={pageNumber} className="mx-auto flex flex-col items-center">
      <div
        ref={pageWrapRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => onHoverPid(null)}
        onMouseUp={handleMouseUp}
        onClick={handleClick}
        className="relative bg-white rounded-lg shadow-[0_6px_24px_-8px_rgba(15,23,42,0.22)] ring-1 ring-slate-900/[0.08] dark:ring-white/[0.12] overflow-hidden"
        style={{ width: `${Math.round(displayWidth)}px`, height: `${displayHeight}px` }}
      >
        <canvas ref={canvasRef} className="block w-full h-full pointer-events-none select-none" />

        {(!isNearVisible || rendering) && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/55 dark:bg-slate-900/20">
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {rendering ? `渲染第 ${pageNumber} 页…` : `第 ${pageNumber} 页`}
            </span>
          </div>
        )}

        {/* Non-blocking visual highlight layer aligned to exact PDF lineRects / OCR boxes */}
        <div className="pointer-events-none absolute inset-0 z-[1]">
          {paragraphsOnPage.map((para) => {
            if (!para.pdfBoxes || para.pdfBoxes.length === 0) return null;
            const isHovered = hoveredPid === para.id;
            const isActive = activePid === para.id;
            if (!isHovered && !isActive) return null;

            return para.pdfBoxes.flatMap((box, bIdx) => {
              const pw = box.pageWidth || pageMeta?.width || 612;
              const ph = box.pageHeight || pageMeta?.height || 792;
              const rects = box.lineRects && box.lineRects.length > 0 ? box.lineRects : [box];
              return rects.map((lr, lIdx) => {
                const leftPct = Math.max(0, Math.min(100, (lr.x / pw) * 100));
                const topPct = Math.max(0, Math.min(100, ((ph - (lr.y + lr.h)) / ph) * 100));
                const widthPct = Math.max(0.8, Math.min(100 - leftPct, (lr.w / pw) * 100));
                const heightPct = Math.max(0.8, Math.min(100 - topPct, (lr.h / ph) * 100));

                return (
                  <div
                    key={`${para.id}-b${bIdx}-l${lIdx}`}
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                    }}
                    className={`absolute rounded-[2px] transition-colors duration-100 ${
                      isActive
                        ? 'bg-[#0071e3]/20 ring-1 ring-[#0071e3]/65'
                        : 'bg-sky-400/18 ring-1 ring-sky-500/45'
                    }`}
                  />
                );
              });
            });
          })}
        </div>

        {/* Transparent selectable PDF TextLayer (native text OR scanned OCR bbox text) */}
        <div
          ref={textLayerRef}
          className="absolute inset-0 z-[2] overflow-hidden select-text cursor-text [&>span::selection]:bg-[#0071e3]/30 [&>span::selection]:text-transparent [&>span>mark::selection]:bg-[#0071e3]/35 [&>span>mark::selection]:text-transparent"
          title="拖拽划词精讲，单击段落定位右侧译文"
        />
      </div>
      <div className="mt-1.5 text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
        Page {pageNumber}
      </div>
    </div>
  );
});

export const PdfOriginalSplitView: React.FC<PdfOriginalSplitViewProps> = ({
  doc,
  filteredParagraphs,
  searchQuery,
  translations,
  editedOriginals,
  translatingPids,
  activeSidSet,
  spotlight,
  floatingMode,
  embedHeight,
  ocrRunning,
  ocrRunningPage,
  pdfEyeFilter = 'none',
  onCyclePdfEyeFilter,
  allowDoubleClickEdit = false,
  editingRequest = null,
  externalJumpTarget,
  onPdfOutlineLoaded,
  onCurrentPageChange,
  onSentenceClick,
  onEditTranslation,
  onRestoreTranslation,
  onRetranslateParagraph,
  onPrioritizeParagraph,
  onSpeakParagraph,
  onRequestEditSentence,
  onRightPaneMouseUp,
  onLeftPdfTextSelect,
  onRunOcrSinglePage,
  registerRow,
}) => {
  const [copiedPid, setCopiedPid] = useState<string | null>(null);
  const leftPaneRef = useRef<HTMLDivElement | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const rightPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const rightParaElsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [numPages, setNumPages] = useState<number>(doc.pageCount || 1);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState(true);
  const [defaultAspect, setDefaultAspect] = useState<number>(1.294);
  const [paneWidth, setPaneWidth] = useState<number>(520);
  const [zoomScale, setZoomScale] = useState<number>(1.0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageInput, setPageInput] = useState<string>('1');
  const [syncScroll, setSyncScroll] = useState<boolean>(true);
  const [hoveredPid, setHoveredPid] = useState<string | null>(null);
  const [activePid, setActivePid] = useState<string | null>(null);
  const [visiblePageSet, setVisiblePageSet] = useState<Set<number>>(() => new Set([1, 2, 3]));
  const [activeSearchIdx, setActiveSearchIdx] = useState<number>(0);

  const scrollLockRef = useRef<'left' | 'right' | null>(null);
  const scrollLockTimerRef = useRef<number | null>(null);
  const ocrAppliedSet = useMemo(() => new Set(doc.ocrAppliedPages || []), [doc.ocrAppliedPages]);

  const lockScrollSource = useCallback((source: 'left' | 'right') => {
    scrollLockRef.current = source;
    if (scrollLockTimerRef.current !== null) window.clearTimeout(scrollLockTimerRef.current);
    scrollLockTimerRef.current = window.setTimeout(() => {
      scrollLockRef.current = null;
      scrollLockTimerRef.current = null;
    }, 360);
  }, []);

  useEffect(() => {
    return () => {
      if (scrollLockTimerRef.current !== null) window.clearTimeout(scrollLockTimerRef.current);
    };
  }, []);

  useEffect(() => {
    onCurrentPageChange?.(currentPage);
  }, [currentPage, onCurrentPageChange]);

  // Load PDF.js document from doc.sourceBuffer + extract PDF built-in outline for TOC Drawer
  useEffect(() => {
    if (!doc.sourceBuffer) {
      setPdfDoc(null);
      setPdfLoading(false);
      onPdfOutlineLoaded?.([]);
      setPdfLoadError('当前历史书架记录缺少原始 PDF 二进制文件，请切换为「双栏文本」视图或重新拖入原 PDF 文件。');
      return;
    }

    let cancelled = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let loadedDoc: any = null;
    setPdfLoading(true);
    setPdfLoadError(null);
    setCurrentPage(1);
    setPageInput('1');

    (async () => {
      try {
        const pdfjsLib = await loadPdfJs();
        const loadingTask = pdfjsLib.getDocument(buildPdfDocumentOptions(pdfjsLib, doc.sourceBuffer!));
        loadedDoc = await loadingTask.promise;
        if (cancelled) {
          void loadedDoc.destroy?.();
          return;
        }
        setNumPages(loadedDoc.numPages || doc.pageCount || 1);
        try {
          const p1 = await loadedDoc.getPage(1);
          const vp = p1.getViewport({ scale: 1 });
          if (!cancelled && vp.width > 0 && vp.height > 0) {
            setDefaultAspect(vp.height / vp.width);
          }
        } catch {
          // keep default aspect
        }
        setPdfDoc(loadedDoc);

        // Extract built-in PDF bookmark outline asynchronously
        if (onPdfOutlineLoaded && typeof loadedDoc.getOutline === 'function') {
          try {
            const rawOutline = await loadedDoc.getOutline();
            if (!cancelled && Array.isArray(rawOutline) && rawOutline.length > 0) {
              const items = await flattenPdfOutlineToToc(rawOutline, async (dest) => {
                let explicit = dest;
                if (typeof explicit === 'string' && typeof loadedDoc.getDestination === 'function') {
                  explicit = await loadedDoc.getDestination(explicit);
                }
                if (Array.isArray(explicit) && explicit[0]) {
                  if (typeof explicit[0] === 'number') return explicit[0] + 1;
                  if (typeof loadedDoc.getPageIndex === 'function') {
                    const idx = await loadedDoc.getPageIndex(explicit[0]);
                    return idx + 1;
                  }
                }
                return null;
              });
              if (!cancelled) onPdfOutlineLoaded(items);
            } else if (!cancelled) {
              onPdfOutlineLoaded([]);
            }
          } catch {
            if (!cancelled) onPdfOutlineLoaded([]);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setPdfLoadError(err instanceof Error ? err.message : 'PDF 原版页面渲染失败，请切换为双栏文本视图。');
        }
      } finally {
        if (!cancelled) setPdfLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        void loadedDoc.destroy?.();
      }
    };
  }, [doc.id, doc.pageCount, doc.sourceBuffer, onPdfOutlineLoaded]);

  useEffect(() => {
    const el = leftPaneRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 120) setPaneWidth(w);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Group ALL paragraphs by pageNumber for left hit-boxes/OCR TextLayer, and filteredParagraphs for right stream
  const allParagraphsByPage = useMemo(() => {
    const map = new Map<number, DocParagraph[]>();
    for (const p of doc.paragraphs) {
      const pg = p.pageNumber || 1;
      const arr = map.get(pg);
      if (arr) arr.push(p);
      else map.set(pg, [p]);
    }
    return map;
  }, [doc.paragraphs]);

  const paragraphsByPage = useMemo(() => {
    const map = new Map<number, DocParagraph[]>();
    for (const p of filteredParagraphs) {
      const pg = p.pageNumber || 1;
      const arr = map.get(pg);
      if (arr) arr.push(p);
      else map.set(pg, [p]);
    }
    return map;
  }, [filteredParagraphs]);

  const pageNumbers = useMemo(
    () => Array.from({ length: Math.max(1, numPages) }, (_, idx) => idx + 1),
    [numPages],
  );

  // Ordered list of PDF pages matching searchQuery (matches either source text or translation)
  const searchMatchedPages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [] as number[];
    const pages = new Set<number>();
    for (const p of filteredParagraphs) {
      if (p.pageNumber) pages.add(p.pageNumber);
    }
    return Array.from(pages).sort((a, b) => a - b);
  }, [filteredParagraphs, searchQuery]);

  const activeSearchPage = searchMatchedPages.length > 0 ? searchMatchedPages[activeSearchIdx % searchMatchedPages.length] : null;

  useEffect(() => {
    if (activeSidSet.size === 0) return;
    const firstSid = Array.from(activeSidSet)[0];
    const matchedPara = doc.paragraphs.find((p) => p.sentences.some((s) => s.id === firstSid));
    if (matchedPara) {
      setActivePid(matchedPara.id);
    }
  }, [activeSidSet, doc.paragraphs]);

  const registerPageEl = useCallback((pg: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(pg, el);
    else pageElsRef.current.delete(pg);
  }, []);

  useEffect(() => {
    const root = leftPaneRef.current;
    if (!root || !pdfDoc) return;
    const visible = new Set<number>();

    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const pg = Number((entry.target as HTMLElement).dataset.pdfPage || 0);
          if (!pg) continue;
          if (entry.isIntersecting) {
            if (!visible.has(pg)) {
              visible.add(pg);
              changed = true;
            }
          } else if (visible.delete(pg)) {
            changed = true;
          }
        }
        if (changed) {
          const expanded = new Set<number>();
          let minPg = Infinity;
          visible.forEach((pg) => {
            if (pg < minPg) minPg = pg;
            for (let d = -2; d <= 2; d++) {
              const near = pg + d;
              if (near >= 1 && near <= numPages) expanded.add(near);
            }
          });
          if (expanded.size > 0) setVisiblePageSet(expanded);
          if (minPg !== Infinity) {
            setCurrentPage(minPg);
            setPageInput(String(minPg));
          }
        }
      },
      { root, rootMargin: '320px 0px', threshold: 0.05 },
    );

    pageElsRef.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [numPages, pdfDoc]);

  const scrollToPage = useCallback(
    (targetPage: number, alsoSyncRight = true) => {
      const clamped = Math.max(1, Math.min(numPages, Math.round(targetPage)));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const leftEl = pageElsRef.current.get(clamped);
      if (leftEl) {
        lockScrollSource('left');
        leftEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (alsoSyncRight) {
        const rightEl = rightPageElsRef.current.get(clamped);
        if (rightEl) {
          rightEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    },
    [lockScrollSource, numPages],
  );

  // Jump automatically to first matching PDF page only when search query changes
  const lastSearchedQueryRef = useRef('');
  useEffect(() => {
    const normalized = searchQuery.trim();
    if (normalized === lastSearchedQueryRef.current) {
      setActiveSearchIdx((prev) =>
        searchMatchedPages.length === 0 ? 0 : Math.min(prev, searchMatchedPages.length - 1),
      );
      return;
    }
    lastSearchedQueryRef.current = normalized;
    setActiveSearchIdx(0);
    if (searchMatchedPages.length > 0 && normalized.length > 0) {
      scrollToPage(searchMatchedPages[0], true);
    }
  }, [searchMatchedPages, searchQuery, scrollToPage]);

  // Respond to TOC Drawer external jump requests
  useEffect(() => {
    if (!externalJumpTarget) return;
    if (externalJumpTarget.pageNumber) {
      scrollToPage(externalJumpTarget.pageNumber, !externalJumpTarget.paragraphId);
    }
    if (externalJumpTarget.paragraphId) {
      setActivePid(externalJumpTarget.paragraphId);
      const rightEl = rightParaElsRef.current.get(externalJumpTarget.paragraphId);
      if (rightEl) {
        lockScrollSource('left');
        rightEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [externalJumpTarget, lockScrollSource, scrollToPage]);

  const jumpSearchMatch = useCallback(
    (delta: number) => {
      if (searchMatchedPages.length === 0) return;
      const nextIdx = (activeSearchIdx + delta + searchMatchedPages.length) % searchMatchedPages.length;
      setActiveSearchIdx(nextIdx);
      scrollToPage(searchMatchedPages[nextIdx], true);
    },
    [activeSearchIdx, scrollToPage, searchMatchedPages],
  );

  const handleLeftScroll = useCallback(() => {
    if (!syncScroll || scrollLockRef.current === 'right') return;
    const root = leftPaneRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    let bestPage = currentPage;
    let bestDist = Infinity;
    pageElsRef.current.forEach((el, pg) => {
      const rect = el.getBoundingClientRect();
      const dist = Math.abs(rect.top - rootRect.top - 16);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = pg;
      }
    });
    if (bestPage !== currentPage) {
      setCurrentPage(bestPage);
      setPageInput(String(bestPage));
      const rightPgEl = rightPageElsRef.current.get(bestPage);
      const rightPane = rightPaneRef.current;
      if (rightPgEl && rightPane) {
        lockScrollSource('left');
        const targetTop = rightPgEl.offsetTop - 8;
        rightPane.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
    }
  }, [currentPage, lockScrollSource, syncScroll]);

  const handleRightScroll = useCallback(() => {
    if (!syncScroll || scrollLockRef.current === 'left') return;
    const root = rightPaneRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    let bestPage = currentPage;
    let bestDist = Infinity;
    rightPageElsRef.current.forEach((el, pg) => {
      const rect = el.getBoundingClientRect();
      const dist = Math.abs(rect.top - rootRect.top - 16);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = pg;
      }
    });
    if (bestPage !== currentPage) {
      setCurrentPage(bestPage);
      setPageInput(String(bestPage));
      const leftPgEl = pageElsRef.current.get(bestPage);
      const leftPane = leftPaneRef.current;
      if (leftPgEl && leftPane) {
        lockScrollSource('right');
        const targetTop = leftPgEl.offsetTop - 12;
        leftPane.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
    }
  }, [currentPage, lockScrollSource, syncScroll]);

  const handleClickLeftBox = useCallback(
    (para: DocParagraph) => {
      setActivePid(para.id);
      if (para.sentences[0]) {
        onSentenceClick(para.sentences[0].id, 'source');
      }
      const rightEl = rightParaElsRef.current.get(para.id);
      if (rightEl) {
        lockScrollSource('left');
        rightEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    },
    [lockScrollSource, onSentenceClick],
  );

  const handleLeftTextSelect = useCallback(
    (para: DocParagraph | null, selectedText: string, rect: DOMRect) => {
      if (para) {
        setActivePid(para.id);
        const rightEl = rightParaElsRef.current.get(para.id);
        if (rightEl) {
          lockScrollSource('left');
          rightEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      if (!onLeftPdfTextSelect) return;
      const lowerSel = selectedText.toLowerCase();
      const matchedSent =
        para?.sentences.find((s) => s.text.toLowerCase().includes(lowerSel)) ||
        para?.sentences[0] ||
        null;
      const sentenceId = matchedSent?.id || para?.id || 'pdf-sel';
      const sentenceText = matchedSent?.text || para?.text || selectedText;
      const pairedSentenceText = matchedSent ? translations[matchedSent.id] || '' : '';
      onLeftPdfTextSelect({
        selectedText,
        paragraphId: para?.id || '',
        sentenceId,
        sentenceText,
        pairedSentenceText,
        x: rect.left + rect.width / 2,
        y: rect.bottom,
      });
    },
    [lockScrollSource, onLeftPdfTextSelect, translations],
  );

  const handleClickRightPara = useCallback(
    (para: DocParagraph) => {
      setActivePid(para.id);
      if (para.pageNumber) {
        const leftPgEl = pageElsRef.current.get(para.pageNumber);
        const leftPane = leftPaneRef.current;
        if (leftPgEl && leftPane) {
          const paneRect = leftPane.getBoundingClientRect();
          const pgRect = leftPgEl.getBoundingClientRect();
          const isVisible = pgRect.bottom > paneRect.top + 40 && pgRect.top < paneRect.bottom - 40;
          if (!isVisible) {
            lockScrollSource('right');
            leftPgEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }
      }
    },
    [lockScrollSource],
  );

  const renderRightRichParagraph = (para: DocParagraph, isTranslating: boolean) => {
    if (para.isScannedPlaceholder) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-slate-600 dark:text-slate-300">{para.text}</span>
          {para.pageNumber && (
            <button
              type="button"
              disabled={ocrRunning}
              onClick={(e) => {
                e.stopPropagation();
                onRunOcrSinglePage(para.pageNumber!);
              }}
              className="liquid-btn-glass px-3 py-1 rounded-lg text-[11.5px] font-medium text-[#0071e3] dark:text-[#60aeff] cursor-pointer disabled:opacity-45 whitespace-nowrap"
            >
              {ocrRunning ? '识别中…' : `AI 识别第 ${para.pageNumber} 页`}
            </button>
          )}
        </div>
      );
    }

    if (para.kind === 'hr') {
      return <hr className="border-t border-slate-900/[0.1] dark:border-white/[0.12] my-1" />;
    }

    // Code block (verbatim, single-elevation subtle border)
    if (para.kind === 'code') {
      return (
        <div className="rounded-xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-slate-950/[0.035] dark:bg-slate-950/55 overflow-hidden">
          {para.codeLang && (
            <div className="px-3 py-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 border-b border-slate-900/[0.06] dark:border-white/[0.08] flex items-center justify-between">
              <span>{para.codeLang}</span>
              <span className="text-[10px] opacity-75">代码块 · 保持原样</span>
            </div>
          )}
          <pre className="p-3 overflow-x-auto text-[12.5px] leading-[1.6] font-mono text-slate-800 dark:text-slate-200">
            <code>{para.text}</code>
          </pre>
        </div>
      );
    }

    // Display Math block (KaTeX with optional translated labels)
    if (para.kind === 'math') {
      const rawLatex = para.mathLatex || para.text;
      const hasLabels = Boolean(para.mathTemplate && para.sentences.length > 0);
      const allReady = hasLabels && para.sentences.every((s) => Boolean(translations[s.id]));
      const displayLatex =
        allReady && para.mathTemplate
          ? reassembleTranslatedMath(
              para.mathTemplate,
              para.mathLabels || para.sentences.map((s) => s.text),
              para.sentences.map((s) => translations[s.id]),
            )
          : rawLatex;
      return (
        <div className="rounded-xl border border-slate-900/[0.07] dark:border-white/[0.09] bg-slate-50/75 dark:bg-white/[0.03] px-4 py-3 text-center text-slate-900 dark:text-slate-100 overflow-x-auto">
          <MathNode latex={displayLatex} display />
        </div>
      );
    }

    // Structured Table block (supports merged cells, tabular-nums, and inline editable cell translations)
    if (para.kind === 'table' && para.tableRows && para.tableRows.length > 0) {
      const cellSentenceMap = new Map<string, (typeof para.sentences)[number]>();
      for (const s of para.sentences) {
        const r = s.cellRow;
        const c = s.cellCol;
        if (typeof r === 'number' && typeof c === 'number') {
          cellSentenceMap.set(`${r}:${c}`, s);
        }
      }
      const aligns = para.tableAligns || [];
      const spans = para.tableCellSpans;
      const hasHeader = para.tableHasHeader !== false;
      const alignClass = (colIdx: number) =>
        aligns[colIdx] === 'center' ? 'text-center' : aligns[colIdx] === 'right' ? 'text-right' : 'text-left';

      const activeSearchPhrase =
        searchQuery.trim().length >= 2 || /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(searchQuery.trim())
          ? searchQuery.trim()
          : '';

      const renderCell = (cellText: string, rIdx: number, cIdx: number) => {
        const s = cellSentenceMap.get(`${rIdx}:${cIdx}`);
        if (!s) return <MarkdownInline text={cellText} spotlightPhrase={activeSearchPhrase} enabled />;
        const translated = translations[s.id];
        if (!translated) {
          return <span className="inline-block align-middle h-3.5 w-20 rounded crystal-shimmer" />;
        }
        const cellPhrase =
          spotlight && spotlight.targetSide === 'target' && spotlight.sid === s.id
            ? spotlight.phrase
            : activeSearchPhrase;
        return (
          <InlineTranslationSentence
            sentenceId={s.id}
            translated={translated}
            originalAiText={editedOriginals?.[s.id]}
            isActive={activeSidSet.has(s.id)}
            spotlightPhrase={cellPhrase}
            richMarkdown
            compact
            allowDoubleClickEdit={allowDoubleClickEdit}
            externalEditToken={editingRequest?.sid === s.id ? editingRequest.token : 0}
            onSentenceClick={(sid, side) => {
              setActivePid(para.id);
              onSentenceClick(sid, side);
            }}
            onEditTranslation={onEditTranslation}
            onRestoreTranslation={onRestoreTranslation}
          />
        );
      };

      return (
        <div className="overflow-x-auto rounded-xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-white/60 dark:bg-white/[0.02]">
          <table className="doc-md-table tabular-nums text-slate-800 dark:text-slate-200">
            {hasHeader && (
              <thead>
                <tr>
                  {para.tableRows[0].map((cellText, cIdx) => {
                    const sp = spans?.[0]?.[cIdx];
                    if (sp?.merged) return null;
                    return (
                      <th
                        key={`pdf-th-${cIdx}`}
                        colSpan={sp && sp.colSpan > 1 ? sp.colSpan : undefined}
                        rowSpan={sp && sp.rowSpan > 1 ? sp.rowSpan : undefined}
                        className={alignClass(cIdx)}
                      >
                        {renderCell(cellText, 0, cIdx)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
            )}
            <tbody>
              {(hasHeader ? para.tableRows.slice(1) : para.tableRows).map((row, rOffset) => {
                const rIdx = hasHeader ? rOffset + 1 : rOffset;
                return (
                  <tr key={`pdf-tr-${rIdx}`}>
                    {row.map((cellText, cIdx) => {
                      const sp = spans?.[rIdx]?.[cIdx];
                      if (sp?.merged) return null;
                      return (
                        <td
                          key={`pdf-td-${rIdx}-${cIdx}`}
                          colSpan={sp && sp.colSpan > 1 ? sp.colSpan : undefined}
                          rowSpan={sp && sp.rowSpan > 1 ? sp.rowSpan : undefined}
                          className={alignClass(cIdx)}
                        >
                          {renderCell(cellText, rIdx, cIdx)}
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
    }

    const useRichInline = Boolean(doc.richMarkdown || para.isMarkdown || para.text.includes('$'));
    const sentenceNodes = para.sentences.map((s) => {
      const translated = translations[s.id];
      const isSentActive = activeSidSet.has(s.id);
      const trimmedSearch = searchQuery.trim();
      const phrase =
        spotlight && spotlight.targetSide === 'target' && spotlight.sid === s.id
          ? spotlight.phrase
          : trimmedSearch.length >= 2 || /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(trimmedSearch)
            ? trimmedSearch
            : '';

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
          isActive={isSentActive}
          spotlightPhrase={phrase}
          richMarkdown={useRichInline}
          allowDoubleClickEdit={allowDoubleClickEdit}
          externalEditToken={editingRequest?.sid === s.id ? editingRequest.token : 0}
          onSentenceClick={(sid, side) => {
            setActivePid(para.id);
            onSentenceClick(sid, side);
          }}
          onEditTranslation={onEditTranslation}
          onRestoreTranslation={onRestoreTranslation}
        />
      );
    });

    if (para.kind === 'blockquote') {
      return (
        <blockquote className="rounded-xl border border-slate-900/[0.08] dark:border-white/[0.1] bg-slate-900/[0.02] dark:bg-white/[0.03] px-3.5 py-2 text-[14px] leading-[1.82] text-slate-700 dark:text-slate-200">
          {sentenceNodes}
        </blockquote>
      );
    }

    if (para.kind === 'list-item') {
      const padLeft = (para.listDepth || 0) * 16;
      return (
        <div
          style={padLeft > 0 ? { paddingLeft: `${padLeft}px` } : undefined}
          className="flex items-start gap-2 text-[14.5px] leading-[1.84] text-slate-900 dark:text-slate-100"
        >
          <span className="shrink-0 mt-[1px] min-w-[14px] text-[#0071e3] dark:text-[#60aeff] font-semibold select-none">
            {para.listMarker || '•'}
          </span>
          <p className="flex-1 min-w-0">{sentenceNodes}</p>
        </div>
      );
    }

    if (para.kind === 'image') {
      return para.sentences.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">图注译文</div>
          <p className="text-[13.5px] leading-[1.78] text-slate-900 dark:text-slate-100">{sentenceNodes}</p>
        </div>
      ) : (
        <div className="text-[12px] text-slate-400 dark:text-slate-500 italic">图示（无文字图注）</div>
      );
    }

    return (
      <p
        className={
          para.kind === 'heading'
            ? getHeadingSizeClass(para.headingLevel)
            : 'reader-prose-target'
        }
      >
        {sentenceNodes}
      </p>
    );
  };

  const baseFitWidth = Math.max(240, paneWidth - 40);
  const effectiveDisplayWidth = Math.max(220, Math.round(baseFitWidth * zoomScale));
  const bodyHeightStyle = floatingMode ? undefined : { height: `${embedHeight}px` };
  const pdfFilterClass =
    pdfEyeFilter === 'warm'
      ? 'pdf-canvas-filter-warm'
      : pdfEyeFilter === 'dark'
        ? 'pdf-canvas-filter-dark'
        : '';
  const pdfFilterLabel =
    pdfEyeFilter === 'warm' ? '暖纸' : pdfEyeFilter === 'dark' ? '夜读' : '原色';

  return (
    <div className={floatingMode ? 'flex flex-col flex-1 min-h-0' : ''}>
      {/* Synchronized Split Deck: Left = Original PDF Canvas Pages + Floating Bottom Dock, Right = Synced Rich Translation */}
      <div style={bodyHeightStyle} className={`doc-split-grid ${floatingMode ? 'flex-1 min-h-0' : ''}`}>
        {/* Left Pane Wrapper: Relative container for Bottom Floating PDF Dock */}
        <div
          style={{ borderColor: 'var(--reader-border)' }}
          className="relative h-full min-h-0 lg:border-r bg-slate-100/75 dark:bg-slate-950/45 overflow-hidden"
        >
          <div
            ref={leftPaneRef}
            onScroll={handleLeftScroll}
            className={`crystal-scroll h-full overflow-auto px-5 pt-4 pb-20 space-y-5 ${pdfFilterClass}`}
          >
            {pdfLoading ? (
              <div className="h-full min-h-[300px] flex flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Loader2 className="w-5 h-5 text-[#0071e3] animate-spin" />
                <span>正在渲染原版 PDF 页面…</span>
              </div>
            ) : pdfLoadError ? (
              <div className="h-full min-h-[300px] flex items-center justify-center p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                {pdfLoadError}
              </div>
            ) : (
              pageNumbers.map((pg) => (
                <PdfPageCanvasCard
                  key={pg}
                  pdfDoc={pdfDoc}
                  pageNumber={pg}
                  displayWidth={effectiveDisplayWidth}
                  defaultAspect={defaultAspect}
                  isNearVisible={visiblePageSet.has(pg)}
                  paragraphsOnPage={allParagraphsByPage.get(pg) || []}
                  searchQuery={searchQuery}
                  isActiveSearchPage={activeSearchPage === pg}
                  hoveredPid={hoveredPid}
                  activePid={activePid}
                  onHoverPid={setHoveredPid}
                  onClickPid={handleClickLeftBox}
                  onLeftTextSelect={handleLeftTextSelect}
                  registerPageEl={registerPageEl}
                />
              ))
            )}
          </div>

          {/* Floating Translucent Bottom PDF Control Dock (eliminates stacked top toolbars) */}
          <div
            aria-label="PDF 页面与缩放控制条"
            className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-24px)] px-2.5 py-1.5 rounded-2xl crystal-popover flex items-center gap-1.5 text-xs opacity-85 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150"
          >
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => scrollToPage(currentPage - 1)}
              aria-label="上一页"
              className="p-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number.parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) scrollToPage(parsed);
              }}
              className="inline-flex items-center gap-1"
            >
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
                onBlur={() => {
                  const parsed = Number.parseInt(pageInput, 10);
                  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numPages) {
                    if (parsed !== currentPage) scrollToPage(parsed);
                  } else {
                    setPageInput(String(currentPage));
                  }
                }}
                aria-label="跳转页码"
                className="liquid-input w-10 px-1 py-0.5 rounded-lg text-center text-[11.5px] font-mono tabular-nums text-slate-800 dark:text-slate-100"
              />
              <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap">
                / {numPages}
              </span>
            </form>
            <button
              type="button"
              disabled={currentPage >= numPages}
              onClick={() => scrollToPage(currentPage + 1)}
              aria-label="下一页"
              className="p-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            {searchQuery.trim().length > 0 && (
              <div className="pl-1.5 ml-0.5 border-l border-slate-900/[0.1] dark:border-white/[0.12] inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                <span>
                  {searchMatchedPages.length > 0
                    ? `${activeSearchIdx + 1}/${searchMatchedPages.length}`
                    : '0'}
                </span>
                {searchMatchedPages.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => jumpSearchMatch(-1)}
                      aria-label="上一处命中"
                      className="p-1 rounded-md hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
                    >
                      <ChevronUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => jumpSearchMatch(1)}
                      aria-label="下一处命中"
                      className="p-1 rounded-md hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
                    >
                      <ChevronDown className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            )}

            <span className="h-4 w-px bg-slate-900/[0.1] dark:bg-white/[0.12] mx-0.5 shrink-0" />

            <button
              type="button"
              onClick={() => setZoomScale((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))}
              title="缩小"
              aria-label="缩小"
              className="p-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoomScale(1.0)}
              title="点击还原适配宽度"
              className="px-1.5 py-0.5 rounded-md font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer whitespace-nowrap"
            >
              {Math.round(zoomScale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoomScale((z) => Math.min(2.2, Math.round((z + 0.15) * 100) / 100))}
              title="放大"
              aria-label="放大"
              className="p-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoomScale(1.0)}
              title="适配宽度"
              aria-label="适配宽度"
              className="hidden sm:inline-flex p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              <Maximize className="w-3.5 h-3.5" />
            </button>

            <span className="h-4 w-px bg-slate-900/[0.1] dark:bg-white/[0.12] mx-0.5 shrink-0" />

            <button
              type="button"
              onClick={() => setSyncScroll((v) => !v)}
              title={syncScroll ? '已开启左右页码同步翻页' : '自由独立滚动'}
              aria-label={syncScroll ? '同步翻页' : '自由滚动'}
              className={`px-1.5 py-1 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                syncScroll
                  ? 'text-[#0071e3] dark:text-[#60aeff] bg-[#0071e3]/[0.08] dark:bg-[#60aeff]/[0.14]'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08]'
              }`}
            >
              {syncScroll ? <Link2 className="w-3 h-3" /> : <Link2Off className="w-3 h-3" />}
              <span className="hidden md:inline">{syncScroll ? '同步' : '自由'}</span>
            </button>

            {onCyclePdfEyeFilter && (
              <button
                type="button"
                onClick={onCyclePdfEyeFilter}
                title="切换 PDF 页面护眼滤镜（原色 / 暖纸柔光 / 夜间深色反色）"
                className={`px-1.5 py-1 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                  pdfEyeFilter !== 'none'
                    ? 'text-[#0071e3] dark:text-[#60aeff] bg-[#0071e3]/[0.08] dark:bg-[#60aeff]/[0.14]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08]'
                }`}
              >
                <Eye className="w-3 h-3" />
                <span>{pdfFilterLabel}</span>
              </button>
            )}
          </div>
        </div>

        {/* Right Pane: Synchronized Rich Translation Stream */}
        <div
          ref={rightPaneRef}
          onScroll={handleRightScroll}
          onMouseUp={() => onRightPaneMouseUp(rightPaneRef.current)}
          style={{ backgroundColor: 'var(--reader-target-bg)' }}
          className="crystal-scroll h-full overflow-y-auto px-6 py-4 space-y-5"
        >
          {filteredParagraphs.length === 0 ? (
            <div className="py-12 text-center text-sm reader-muted-ink">
              未找到包含「{searchQuery}」的原文或译文段落
            </div>
          ) : (
            pageNumbers.map((pg) => {
              const pageParas = paragraphsByPage.get(pg);
              if (!pageParas || pageParas.length === 0) return null;
              const isOcrPageActive = ocrRunning && ocrRunningPage === pg;
              const wasOcrApplied = ocrAppliedSet.has(pg);
              return (
                <div
                  key={`tr-page-${pg}`}
                  ref={(el) => {
                    if (el) rightPageElsRef.current.set(pg, el);
                    else rightPageElsRef.current.delete(pg);
                  }}
                  className="space-y-2.5"
                >
                  <div
                    style={{ borderColor: 'var(--reader-border)', backgroundColor: 'var(--reader-bar-bg)' }}
                    className="sticky top-0 z-10 -mx-2 px-2.5 py-1 rounded-lg backdrop-blur-md border-b flex items-center justify-between gap-2 text-[11px] font-medium reader-muted-ink"
                  >
                    <span className="tabular-nums">
                      第 {pg} 页{wasOcrApplied ? ' · AI 视觉已识' : ''}
                    </span>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        disabled={ocrRunning}
                        onClick={() => onRunOcrSinglePage(pg)}
                        title="用多模态 AI 视觉重识本页（适合复杂公式、跨栏表格或扫描页）"
                        className="inline-flex items-center gap-1 hover:text-[#0071e3] dark:hover:text-[#60aeff] transition-colors cursor-pointer disabled:opacity-45 whitespace-nowrap"
                      >
                        <ScanEye className="w-3 h-3" />
                        <span>{isOcrPageActive ? '重识中…' : 'AI 重识'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => scrollToPage(pg, false)}
                        className="text-[#0071e3] dark:text-[#60aeff] hover:underline cursor-pointer whitespace-nowrap"
                      >
                        定位左页
                      </button>
                    </div>
                  </div>

                  {pageParas.map((para) => {
                    const isHovered = hoveredPid === para.id;
                    const isActive =
                      activePid === para.id || para.sentences.some((s) => activeSidSet.has(s.id));
                    const isTranslating = translatingPids.has(para.id);
                    const translatedJoined = para.sentences
                      .map((s) => translations[s.id] || '')
                      .filter(Boolean)
                      .join(' ');
                    const firstTranslatedSent = para.sentences.find((s) => Boolean(translations[s.id]));

                    return (
                      <div
                        key={para.id}
                        data-pid={para.id}
                        ref={(el) => {
                          registerRow(para.id, el);
                          if (el) rightParaElsRef.current.set(para.id, el);
                          else rightParaElsRef.current.delete(para.id);
                        }}
                        onMouseEnter={() => setHoveredPid(para.id)}
                        onMouseLeave={() => setHoveredPid(null)}
                        onClick={() => handleClickRightPara(para)}
                        className={`doc-para-row group/pdfcard relative rounded-xl px-3.5 py-2.5 transition-colors duration-150 ${
                          isActive
                            ? 'bg-sky-500/[0.09] dark:bg-sky-400/[0.12] ring-1 ring-sky-500/35'
                            : isHovered
                              ? 'bg-slate-900/[0.03] dark:bg-white/[0.04]'
                              : ''
                        }`}
                      >
                        {!para.skipTranslation && para.sentences.length > 0 && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute top-1.5 right-2 z-10 inline-flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-white/92 dark:bg-slate-900/92 border border-slate-900/[0.08] dark:border-white/[0.12] shadow-sm opacity-0 group-hover/pdfcard:opacity-100 focus-within:opacity-100 transition-opacity duration-150"
                          >
                            {onSpeakParagraph && (
                              <button
                                type="button"
                                onClick={() =>
                                  onSpeakParagraph(
                                    translatedJoined || para.text,
                                    translatedJoined ? 'target' : 'source',
                                    para.id,
                                  )
                                }
                                title="朗读此段"
                                aria-label="朗读此段"
                                className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] cursor-pointer"
                              >
                                <Volume2 className="w-3 h-3" />
                              </button>
                            )}
                            {onRetranslateParagraph && (
                              <button
                                type="button"
                                disabled={isTranslating}
                                onClick={() => onRetranslateParagraph(para)}
                                title="用当前引擎重新翻译此段"
                                aria-label="重新翻译此段"
                                className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] cursor-pointer disabled:opacity-40"
                              >
                                <RefreshCw className={`w-3 h-3 ${isTranslating ? 'animate-spin' : ''}`} />
                              </button>
                            )}
                            {onRequestEditSentence && firstTranslatedSent && (
                              <button
                                type="button"
                                onClick={() => onRequestEditSentence(firstTranslatedSent.id)}
                                title="微调译文"
                                aria-label="微调译文"
                                className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const txt = translatedJoined || para.text;
                                if (!txt) return;
                                void navigator.clipboard?.writeText(txt).then(() => {
                                  setCopiedPid(para.id);
                                  window.setTimeout(() => setCopiedPid((cur) => (cur === para.id ? null : cur)), 1400);
                                });
                              }}
                              title="复制译文"
                              aria-label="复制译文"
                              className="p-1 rounded-md text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] cursor-pointer"
                            >
                              {copiedPid === para.id ? (
                                <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        )}
                        {renderRightRichParagraph(para, isTranslating)}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
