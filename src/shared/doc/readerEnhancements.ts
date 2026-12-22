/**
 * Lumina Translate — Shared Document Reader Enhancements
 * Pure, dependency-free helpers shared by Web Studio and Chrome Extension (`LuminaCore.readerEnhancements`):
 * 1. Unified TOC extraction (PDF Outline tree + Heading/Page fallback)
 * 2. Multimodal OCR rich-block normalization (heading, paragraph, math_display, table, code, blockquote, list_item)
 * 3. Scanned-PDF OCR transparent TextLayer geometry builder (enables drag-select Deep Explain on scanned pages)
 * 4. Manual sentence translation edit / restore pure state transitions
 */

import { buildTranslatableMathPlan } from '../markdown/index';
import { ocrBboxToPdfColumnBox, type PdfColumnBox } from '../pdf/columnLayout';

export interface DocTocItem {
  id: string;
  title: string;
  level: number; // 1..4
  pageNumber?: number;
  paragraphId?: string;
}

export interface TocSourceParagraph {
  id: string;
  kind?: string;
  text: string;
  headingLevel?: number;
  pageNumber?: number;
  isScannedPlaceholder?: boolean;
}

/**
 * Derive a clean flat-with-level table of contents from parsed headings,
 * falling back to page anchors on multi-page PDFs when no headings exist.
 */
export function buildHeadingTocItems(
  paragraphs: readonly TocSourceParagraph[],
  options?: { format?: string; pageCount?: number },
): DocTocItem[] {
  const items: DocTocItem[] = [];
  for (const para of paragraphs) {
    if (!para || para.isScannedPlaceholder) continue;
    if (para.kind !== 'heading') continue;
    const title = String(para.text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!title || title.length > 160) continue;
    const level = Math.min(4, Math.max(1, Number(para.headingLevel) || 2));
    items.push({
      id: `toc-h-${para.id}`,
      title,
      level,
      ...(typeof para.pageNumber === 'number' && para.pageNumber >= 1 ? { pageNumber: para.pageNumber } : {}),
      paragraphId: para.id,
    });
  }

  if (items.length > 0) return items;

  const pageCount = Math.max(0, Math.floor(Number(options?.pageCount) || 0));
  if (options?.format === 'pdf' && pageCount > 1) {
    const step = pageCount > 120 ? 5 : pageCount > 60 ? 2 : 1;
    const firstParaByPage = new Map<number, string>();
    for (const p of paragraphs) {
      if (typeof p.pageNumber === 'number' && !firstParaByPage.has(p.pageNumber)) {
        firstParaByPage.set(p.pageNumber, p.id);
      }
    }
    for (let pg = 1; pg <= pageCount; pg += step) {
      items.push({
        id: `toc-p-${pg}`,
        title: `第 ${pg} 页`,
        level: 1,
        pageNumber: pg,
        ...(firstParaByPage.has(pg) ? { paragraphId: firstParaByPage.get(pg) } : {}),
      });
    }
    if (items.length > 0 && items[items.length - 1].pageNumber !== pageCount) {
      items.push({
        id: `toc-p-${pageCount}`,
        title: `第 ${pageCount} 页`,
        level: 1,
        pageNumber: pageCount,
        ...(firstParaByPage.has(pageCount) ? { paragraphId: firstParaByPage.get(pageCount) } : {}),
      });
    }
  }
  return items;
}

export interface RawPdfOutlineNode {
  title?: string;
  dest?: unknown;
  items?: RawPdfOutlineNode[];
}

/**
 * Flatten a PDF.js `pdfDoc.getOutline()` tree into `DocTocItem[]` with resolved 1-based page numbers.
 */
export async function flattenPdfOutlineToToc(
  rawOutline: RawPdfOutlineNode[] | null | undefined,
  resolveDestToPageNumber: (dest: unknown) => Promise<number | null>,
  maxItems = 400,
): Promise<DocTocItem[]> {
  if (!Array.isArray(rawOutline) || rawOutline.length === 0) return [];
  const result: DocTocItem[] = [];
  let seq = 0;

  const walk = async (nodes: RawPdfOutlineNode[], depth: number) => {
    for (const node of nodes) {
      if (result.length >= maxItems) return;
      if (!node || typeof node !== 'object') continue;
      const title = String(node.title || '')
        .replace(/\s+/g, ' ')
        .trim();
      let pageNumber: number | null = null;
      if (node.dest !== undefined && node.dest !== null) {
        try {
          pageNumber = await resolveDestToPageNumber(node.dest);
        } catch {
          pageNumber = null;
        }
      }
      if (title) {
        seq += 1;
        result.push({
          id: `toc-pdf-${seq}`,
          title: title.slice(0, 160),
          level: Math.min(4, Math.max(1, depth)),
          ...(pageNumber && pageNumber >= 1 ? { pageNumber } : {}),
        });
      }
      if (Array.isArray(node.items) && node.items.length > 0 && depth < 4) {
        await walk(node.items, depth + 1);
      }
    }
  };

  await walk(rawOutline, 1);
  return result;
}

export interface ParsedOcrTable {
  tableRows: string[][];
  tableAligns: Array<'left' | 'center' | 'right'>;
  tableHasHeader: boolean;
}

/**
 * Parse a Markdown pipe table string into structured rows & alignments.
 */
export function parseMarkdownPipeTable(rawText: string): ParsedOcrTable | null {
  const lines = String(rawText || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l.includes('|'));
  if (lines.length < 2) return null;

  const splitRow = (line: string): string[] => {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map((c) => c.trim());
  };

  const isSeparatorRow = (cells: string[]): boolean =>
    cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));

  const rawRows = lines.map(splitRow).filter((r) => r.some((c) => c.length > 0));
  if (rawRows.length < 2) return null;

  let aligns: Array<'left' | 'center' | 'right'> = [];
  let hasHeader = false;
  const dataRows: string[][] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (i === 1 && isSeparatorRow(row)) {
      hasHeader = true;
      aligns = row.map((c) => {
        const clean = c.replace(/\s+/g, '');
        if (clean.startsWith(':') && clean.endsWith(':')) return 'center';
        if (clean.endsWith(':')) return 'right';
        return 'left';
      });
      continue;
    }
    if (isSeparatorRow(row)) continue;
    dataRows.push(row);
  }

  if (dataRows.length === 0) return null;
  const colCount = dataRows.reduce((m, r) => Math.max(m, r.length), 0);
  if (colCount < 2 && dataRows.length < 2) return null;

  const paddedRows = dataRows.map((r) => {
    const copy = r.slice(0, colCount);
    while (copy.length < colCount) copy.push('');
    return copy;
  });
  while (aligns.length < colCount) aligns.push('left');

  return {
    tableRows: paddedRows,
    tableAligns: aligns.slice(0, colCount),
    tableHasHeader: hasHeader || paddedRows.length >= 2,
  };
}

export interface RawOcrBlockInput {
  kind?: string;
  text?: string;
  headingLevel?: number;
  bbox?: [number, number, number, number];
  tableRows?: string[][];
}

export interface NormalizedOcrRichBlock {
  kind: 'heading' | 'paragraph' | 'math' | 'table' | 'code' | 'blockquote' | 'list-item';
  text: string;
  headingLevel?: number;
  mathLatex?: string;
  mathTemplate?: string;
  mathLabels?: string[];
  tableRows?: string[][];
  tableAligns?: Array<'left' | 'center' | 'right'>;
  tableHasHeader?: boolean;
  codeLang?: string;
  listMarker?: string;
  skipTranslation?: boolean;
  bbox?: [number, number, number, number];
}

function stripLatexDisplayDelimiters(raw: string): string {
  let s = String(raw || '').trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('\\[') && s.endsWith('\\]') && s.length > 4) {
    s = s.slice(2, -2).trim();
  }
  return s;
}

/**
 * Convert raw multimodal OCR output into a structured rich block preserving
 * math (LaTeX + translatable label plan), tables, code, blockquotes, list items, headings, and bboxes.
 */
export function normalizeOcrRichBlock(raw: RawOcrBlockInput): NormalizedOcrRichBlock | null {
  const rawText = String(raw?.text || '').trim();
  if (!rawText && (!Array.isArray(raw?.tableRows) || raw.tableRows.length === 0)) {
    return null;
  }

  let bbox: [number, number, number, number] | undefined;
  if (Array.isArray(raw?.bbox) && raw.bbox.length === 4) {
    const floats = raw.bbox.map((v) => Number(v));
    if (floats.every((n) => Number.isFinite(n))) {
      const isUnitFraction =
        floats.every((n) => n >= 0 && n <= 1) &&
        (floats[2] - floats[0] > 0.002 || floats[3] - floats[1] > 0.002);
      const nums = floats.map((n) => Math.round(isUnitFraction ? n * 1000 : n));
      if (nums[2] > nums[0] + 2 && nums[3] > nums[1] + 2) {
        bbox = [
          Math.max(0, Math.min(1000, nums[0])),
          Math.max(0, Math.min(1000, nums[1])),
          Math.max(0, Math.min(1000, nums[2])),
          Math.max(0, Math.min(1000, nums[3])),
        ];
      }
    }
  }

  const rawKind = String(raw?.kind || 'paragraph').toLowerCase().trim();

  if (rawKind === 'math_display' || rawKind === 'math') {
    const latex = stripLatexDisplayDelimiters(rawText);
    if (!latex) return null;
    const plan = buildTranslatableMathPlan(latex);
    return {
      kind: 'math',
      text: latex,
      mathLatex: latex,
      ...(plan ? { mathTemplate: plan.template, mathLabels: plan.labels } : { skipTranslation: true }),
      ...(bbox ? { bbox } : {}),
    };
  }

  if (rawKind === 'table') {
    let parsedTable: ParsedOcrTable | null = null;
    if (Array.isArray(raw?.tableRows) && raw.tableRows.length > 0) {
      const cleaned = raw.tableRows
        .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
        .filter((r) => r.length > 0);
      const cols = cleaned.reduce((m, r) => Math.max(m, r.length), 0);
      if (cols >= 1 && cleaned.length >= 1) {
        parsedTable = {
          tableRows: cleaned.map((r) => {
            const copy = r.slice(0, cols);
            while (copy.length < cols) copy.push('');
            return copy;
          }),
          tableAligns: Array.from({ length: cols }, () => 'left'),
          tableHasHeader: cleaned.length >= 2,
        };
      }
    }
    if (!parsedTable && rawText) {
      parsedTable = parseMarkdownPipeTable(rawText);
    }
    if (parsedTable) {
      return {
        kind: 'table',
        text: parsedTable.tableRows.map((r) => r.join(' | ')).join('\n'),
        tableRows: parsedTable.tableRows,
        tableAligns: parsedTable.tableAligns,
        tableHasHeader: parsedTable.tableHasHeader,
        ...(bbox ? { bbox } : {}),
      };
    }
  }

  if (rawKind === 'code') {
    const fenced = /^```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```$/.exec(rawText);
    const codeText = fenced ? fenced[2].trimEnd() : rawText;
    const codeLang = fenced?.[1] || '';
    if (!codeText) return null;
    return {
      kind: 'code',
      text: codeText,
      ...(codeLang ? { codeLang } : {}),
      skipTranslation: true,
      ...(bbox ? { bbox } : {}),
    };
  }

  if (rawKind === 'blockquote') {
    const clean = rawText.replace(/^>\s*/gm, '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    return {
      kind: 'blockquote',
      text: clean,
      ...(bbox ? { bbox } : {}),
    };
  }

  if (rawKind === 'list_item' || rawKind === 'list-item') {
    const markerMatch = /^([-*•]|\d+[.)])\s+([\s\S]+)$/.exec(rawText);
    const listMarker = markerMatch ? markerMatch[1] : '•';
    const clean = (markerMatch ? markerMatch[2] : rawText).replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    return {
      kind: 'list-item',
      text: clean,
      listMarker,
      ...(bbox ? { bbox } : {}),
    };
  }

  if (rawKind === 'heading') {
    const clean = rawText.replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    const level = Math.min(4, Math.max(1, Number(raw?.headingLevel) || 2));
    return {
      kind: 'heading',
      text: clean,
      headingLevel: level,
      ...(bbox ? { bbox } : {}),
    };
  }

  // Auto-detect pipe table if model returned a table inside paragraph
  if (rawText.includes('|') && rawText.includes('\n')) {
    const autoTable = parseMarkdownPipeTable(rawText);
    if (autoTable && autoTable.tableRows.length >= 2 && autoTable.tableRows[0].length >= 2) {
      return {
        kind: 'table',
        text: autoTable.tableRows.map((r) => r.join(' | ')).join('\n'),
        tableRows: autoTable.tableRows,
        tableAligns: autoTable.tableAligns,
        tableHasHeader: autoTable.tableHasHeader,
        ...(bbox ? { bbox } : {}),
      };
    }
  }

  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return {
    kind: 'paragraph',
    text: clean,
    ...(bbox ? { bbox } : {}),
  };
}

/**
 * Helper used by `mergeOcrBlocksIntoDocument` to build a `PdfColumnBox` when a bbox exists.
 */
export function buildOcrPdfBox(
  bbox: [number, number, number, number] | undefined,
  pageWidth: number,
  pageHeight: number,
  textLength: number,
): PdfColumnBox | null {
  if (!bbox) return null;
  return ocrBboxToPdfColumnBox(bbox, pageWidth, pageHeight, textLength);
}

export interface OcrOverlaySpanDescriptor {
  paragraphId: string;
  text: string;
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
  fontSizePx: number;
}

/**
 * Compute transparent selectable text span descriptors for a scanned PDF page
 * using its OCR `pdfBoxes`, enabling native drag-select Deep Explain over scanned images.
 */
export function buildOcrTextLayerSpans(
  paragraphsOnPage: ReadonlyArray<{
    id: string;
    text: string;
    pdfBoxes?: PdfColumnBox[];
    isScannedPlaceholder?: boolean;
  }>,
  displayWidth: number,
  displayHeight: number,
): OcrOverlaySpanDescriptor[] {
  if (!displayWidth || !displayHeight || !Array.isArray(paragraphsOnPage)) return [];
  const spans: OcrOverlaySpanDescriptor[] = [];

  for (const para of paragraphsOnPage) {
    if (!para || para.isScannedPlaceholder || !para.text?.trim()) continue;
    const box = para.pdfBoxes?.[0];
    if (!box || box.w <= 0 || box.h <= 0) continue;

    const pw = Math.max(1, box.pageWidth || 612);
    const ph = Math.max(1, box.pageHeight || 792);
    const leftPx = (box.x / pw) * displayWidth;
    const widthPx = Math.max(16, (box.w / pw) * displayWidth);
    const topPx = (1 - (box.y + box.h) / ph) * displayHeight;
    const heightPx = Math.max(12, (box.h / ph) * displayHeight);

    const text = para.text.replace(/\s+/g, ' ').trim();
    const isCjkHeavy = (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length > text.length * 0.25;
    const approxCharAspect = isCjkHeavy ? 1.0 : 0.52;

    // Estimate line count from area so each line spans the box naturally
    const rawEstLines = Math.max(
      1,
      Math.min(
        24,
        Math.round(Math.sqrt((Math.max(1, text.length) * approxCharAspect * heightPx) / Math.max(24, widthPx * 1.25))),
      ),
    );
    const lineHeightPx = heightPx / rawEstLines;
    const fontSizePx = Math.max(8, Math.min(28, lineHeightPx * 0.82));

    if (rawEstLines <= 1) {
      spans.push({
        paragraphId: para.id,
        text,
        leftPx,
        topPx,
        widthPx,
        heightPx,
        fontSizePx,
      });
      continue;
    }

    // Partition text cleanly across lines (word-boundary aware for Latin text)
    const lines: string[] = [];
    const targetCharsPerLine = Math.max(6, Math.ceil(text.length / rawEstLines));
    let cursor = 0;
    for (let li = 0; li < rawEstLines && cursor < text.length; li++) {
      if (li === rawEstLines - 1) {
        lines.push(text.slice(cursor).trim());
        break;
      }
      let end = Math.min(text.length, cursor + targetCharsPerLine);
      if (!isCjkHeavy && end < text.length) {
        const spaceAfter = text.indexOf(' ', end);
        const spaceBefore = text.lastIndexOf(' ', end);
        if (spaceBefore > cursor + targetCharsPerLine * 0.55) {
          end = spaceBefore;
        } else if (spaceAfter !== -1 && spaceAfter < cursor + targetCharsPerLine * 1.35) {
          end = spaceAfter;
        }
      }
      const chunk = text.slice(cursor, end).trim();
      if (chunk) lines.push(chunk);
      cursor = end;
      while (cursor < text.length && text[cursor] === ' ') cursor++;
    }

    const actualLineCount = Math.max(1, lines.length);
    const stepY = heightPx / actualLineCount;
    for (let i = 0; i < lines.length; i++) {
      spans.push({
        paragraphId: para.id,
        text: lines[i],
        leftPx,
        topPx: topPx + i * stepY,
        widthPx,
        heightPx: stepY,
        fontSizePx: Math.max(8, Math.min(28, stepY * 0.82)),
      });
    }
  }

  return spans;
}

/**
 * Pure state transition for saving a manual sentence translation edit.
 * Preserves the first AI translation in `editedOriginals[sid]` so users can restore anytime.
 */
export function applyManualTranslationEdit(
  translations: Record<string, string>,
  editedOriginals: Record<string, string>,
  sid: string,
  rawNextText: string,
): {
  changed: boolean;
  translations: Record<string, string>;
  editedOriginals: Record<string, string>;
} {
  const nextText = String(rawNextText || '').trim();
  if (!sid || !nextText) {
    return { changed: false, translations, editedOriginals };
  }
  const current = translations[sid] || '';
  if (nextText === current) {
    return { changed: false, translations, editedOriginals };
  }
  const nextOriginals = { ...editedOriginals };
  if (!(sid in nextOriginals) && current) {
    nextOriginals[sid] = current;
  }
  // If user manually edits back to the original AI translation, clean up the edited flag
  if (sid in nextOriginals && nextOriginals[sid] === nextText) {
    delete nextOriginals[sid];
  }
  return {
    changed: true,
    translations: { ...translations, [sid]: nextText },
    editedOriginals: nextOriginals,
  };
}

/**
 * Pure state transition to restore a manually edited sentence back to its original AI translation.
 */
export function restoreOriginalTranslation(
  translations: Record<string, string>,
  editedOriginals: Record<string, string>,
  sid: string,
): {
  restored: boolean;
  translations: Record<string, string>;
  editedOriginals: Record<string, string>;
} {
  if (!sid || !(sid in editedOriginals)) {
    return { restored: false, translations, editedOriginals };
  }
  const orig = editedOriginals[sid];
  const nextOriginals = { ...editedOriginals };
  delete nextOriginals[sid];
  return {
    restored: true,
    translations: { ...translations, [sid]: orig },
    editedOriginals: nextOriginals,
  };
}
