import {
  layoutPdfPagesToBlocks,
  normalizePdfTextItemToViewport,
  ocrBboxToPdfColumnBox,
  type OcrNormalizedBbox,
  type PdfColumnBox,
  type PdfPageInput,
} from '../shared/pdf/columnLayout';
import {
  isMarkdownFileName,
  looksLikeMarkdownOrMath,
  parseMarkdownBlocks,
  splitMarkdownSentences,
  type DocBlockKind,
  type MarkdownBlock,
  type TableAlign,
} from '../shared/markdown/index';
import {
  extractDocxBlocksFromZip,
  type DocxParagraphTarget,
  type GalleryImageItem,
  type JsZipLike,
  type TableCellSpan,
} from '../shared/export/index';
import {
  detectScannedPdfPage,
  type ExtractedWebArticle,
} from '../shared/doc/epubAndArticle';
import { detectTextLanguage, type SupportedLangCode } from '../shared/languages/index';
import { getDocAsset, putDocAsset } from '../shared/db/luminaDb';
import {
  normalizeOcrRichBlock,
  type DocTocItem,
  buildHeadingTocItems,
  flattenPdfOutlineToToc,
} from '../shared/doc/readerEnhancements';

export type { ExtractedWebArticle, DocTocItem };
export { buildHeadingTocItems, flattenPdfOutlineToToc };

// Lazy on-demand module loaders keep ~600 KB of PDF/DOCX parsers out of the initial JS bundle.
// Use the polyfilled `legacy` build so browsers without ES2026 APIs (e.g. Map.prototype.getOrInsertComputed,
// Math.sumPrecise, Uint8Array.fromBase64 in Chrome <= 144 / Safari) never crash during PDF parsing.
type PdfJsLegacyModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsLoaderPromise: Promise<PdfJsLegacyModule> | null = null;
export async function loadPdfJs(): Promise<PdfJsLegacyModule> {
  if (!pdfjsLoaderPromise) {
    pdfjsLoaderPromise = Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ])
      .then(([pdfjsLib, workerMod]) => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
        return pdfjsLib;
      })
      .catch((err) => {
        pdfjsLoaderPromise = null;
        throw err;
      });
  }
  return pdfjsLoaderPromise;
}

export function buildPdfDocumentOptions(
  pdfjsLib: PdfJsLegacyModule,
  buffer: ArrayBuffer,
  extra?: { disableFontFace?: boolean },
) {
  const hasHttpOrigin =
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string' &&
    /^https?:\/\//i.test(window.location.origin);

  return {
    // Always clone into an independent ArrayBuffer because PDF.js transfers `data.buffer`
    // to its Web Worker (detaching the underlying buffer).
    data: new Uint8Array(buffer.slice(0)),
    useSystemFonts: true,
    disableFontFace: extra?.disableFontFace ?? false,
    verbosity: pdfjsLib.VerbosityLevel?.ERRORS ?? 0,
    ...(hasHttpOrigin
      ? {
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          standardFontDataUrl: '/pdfjs/standard_fonts/',
        }
      : {}),
  };
}

function normalizePdfParseError(err: unknown): Error {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name || '') : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  if (name === 'PasswordException' || /password/i.test(msg)) {
    return new Error('该 PDF 已加密受密码保护，请先解除密码后再导入。');
  }
  if (name === 'InvalidPDFException' || /invalid pdf/i.test(msg)) {
    return new Error('无法识别该 PDF 文件，文件可能已损坏或并非标准 PDF 格式。');
  }
  if (name === 'MissingPDFException') {
    return new Error('PDF 文件读取失败或内容为空，请重新选择文件。');
  }
  if (/[\u4e00-\u9fff]/.test(msg)) {
    return err instanceof Error ? err : new Error(msg);
  }
  return new Error(msg ? `PDF 解析失败：${msg}` : 'PDF 文档解析失败，请检查文件是否完整。');
}

type JSZipStatic = typeof import('jszip');
let jszipLoaderPromise: Promise<JSZipStatic> | null = null;
export async function loadJsZip(): Promise<JSZipStatic> {
  if (!jszipLoaderPromise) {
    jszipLoaderPromise = import('jszip').then((m) => {
      const mod = m as unknown as { default?: JSZipStatic };
      return mod.default ?? (m as unknown as JSZipStatic);
    });
  }
  return jszipLoaderPromise;
}

export type DocumentFormat = 'pdf' | 'docx' | 'txt' | 'md' | 'web';

export interface DocSentence {
  id: string;
  paragraphId: string;
  index: number;
  text: string;
  /** Optional cell coordinates for Markdown/HTML/DOCX table cells */
  cellRow?: number;
  cellCol?: number;
  /** Optional label index inside a display math formula \text{...} template */
  mathLabelIndex?: number;
}

export interface DocParagraph {
  id: string;
  index: number;
  kind: DocBlockKind;
  pageNumber?: number;
  isScannedPlaceholder?: boolean;
  text: string;
  sentences: DocSentence[];
  headingLevel?: number;
  mathLatex?: string;
  mathTemplate?: string;
  mathLabels?: string[];
  codeLang?: string;
  listMarker?: string;
  listDepth?: number;
  tableRows?: string[][];
  tableAligns?: TableAlign[];
  tableHasHeader?: boolean;
  tableCellSpans?: TableCellSpan[][];
  imageSrc?: string;
  imageDataUrl?: string;
  imageAssetKey?: string;
  imageAlt?: string;
  imageCaption?: string;
  imageWidth?: number;
  imageHeight?: number;
  galleryImages?: GalleryImageItem[];
  skipTranslation?: boolean;
  isMarkdown?: boolean;
  docxTarget?: DocxParagraphTarget;
  docxCellTargets?: Array<Array<DocxParagraphTarget | null>>;
  pdfBoxes?: PdfColumnBox[];
}

export interface ParsedDocument {
  id: string;
  fileName: string;
  format: DocumentFormat;
  fileSize: number;
  pageCount: number;
  charCount: number;
  sentenceCount: number;
  paragraphs: DocParagraph[];
  detectedLang: SupportedLangCode;
  richMarkdown?: boolean;
  /** Original binary buffer kept in local memory only (never uploaded) for PDF original-page view, lossless DOCX export & OCR */
  sourceBuffer?: ArrayBuffer;
  /** IndexedDB binary asset key for persisted original PDF/DOCX buffer */
  sourceAssetKey?: string;
  /** Source URL for web article imports */
  sourceUrl?: string;
  /** Detected low-text / image-only scanned PDF pages eligible for on-demand AI OCR */
  scannedPages?: number[];
  /** PDF pages that have already been recognized via AI OCR */
  ocrAppliedPages?: number[];
}

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc',
  'fig', 'eq', 'al', 'no', 'vol', 'ch', 'sec', 'inc', 'ltd', 'co',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'e.g', 'i.e', 'u.s', 'u.k', 'a.m', 'p.m', 'ph.d', 'cf', 'approx', 'ref',
]);

/**
 * Compute a fast deterministic content fingerprint (FNV-1a 64-bit hex) for IndexedDB caching.
 */
export function computeDocumentHash(fileName: string, textSample: string, totalChars: number): string {
  let h1 = 0xdeadbeef ^ totalChars;
  let h2 = 0x41c6ce57 ^ fileName.length;
  const src = `${fileName}|${totalChars}|${textSample.slice(0, 8000)}|${textSample.slice(-4000)}`;
  for (let i = 0; i < src.length; i++) {
    const ch = src.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function detectDocumentLanguage(text: string): SupportedLangCode {
  return detectTextLanguage(text);
}

/**
 * Multilingual sentence splitter preserving abbreviations, decimals, version numbers, and quotes.
 */
export function splitIntoSentences(paragraphText: string): string[] {
  const clean = paragraphText.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= 24) return [clean];

  const results: string[] = [];
  let start = 0;
  const len = clean.length;

  for (let i = 0; i < len; i++) {
    const ch = clean[i];
    const isCjkEnd = ch === '。' || ch === '！' || ch === '？' || ch === '；';
    const isAsciiEnd = ch === '.' || ch === '!' || ch === '?';
    if (!isCjkEnd && !isAsciiEnd) continue;

    // Consume trailing punctuation & closing quotes/brackets
    let end = i + 1;
    while (end < len && /[.!?。！？"'”’）)\]】》」』]/.test(clean[end])) {
      end++;
    }

    if (isAsciiEnd) {
      // Skip decimals & version strings like 3.14 or v1.5
      if (ch === '.' && i > 0 && i + 1 < len && /\d/.test(clean[i - 1]) && /\d/.test(clean[i + 1])) {
        continue;
      }
      // Require whitespace or end-of-string after ASCII sentence terminator
      if (end < len && !/\s/.test(clean[end])) {
        continue;
      }
      // Avoid breaking common abbreviations (Dr., Fig., e.g., U.S.)
      if (ch === '.') {
        const before = clean.slice(start, i);
        const tokenMatch = before.match(/([A-Za-z]+(?:\.[A-Za-z]+)*)$/);
        if (tokenMatch) {
          const token = tokenMatch[1].toLowerCase();
          if (ABBREVIATIONS.has(token) || (token.length === 1 && /^[a-z]$/.test(token))) {
            continue;
          }
        }
      }
    }

    const piece = clean.slice(start, end).trim();
    if (piece) {
      if (piece.length < 4 && results.length > 0) {
        results[results.length - 1] = `${results[results.length - 1]} ${piece}`;
      } else {
        results.push(piece);
      }
    }
    start = end;
    while (start < len && /\s/.test(clean[start])) start++;
    i = start - 1;
  }

  if (start < len) {
    const tail = clean.slice(start).trim();
    if (tail) {
      if (tail.length < 4 && results.length > 0) {
        results[results.length - 1] = `${results[results.length - 1]} ${tail}`;
      } else {
        results.push(tail);
      }
    }
  }

  return results.length > 0 ? results : [clean];
}

interface RawDocBlockInput {
  text: string;
  kind: DocBlockKind;
  pageNumber?: number;
  headingLevel?: number;
  mathLatex?: string;
  mathTemplate?: string;
  mathLabels?: string[];
  codeLang?: string;
  listMarker?: string;
  listDepth?: number;
  tableRows?: string[][];
  tableAligns?: TableAlign[];
  tableHasHeader?: boolean;
  tableCellSpans?: TableCellSpan[][];
  imageSrc?: string;
  imageDataUrl?: string;
  imageAssetKey?: string;
  imageAlt?: string;
  imageCaption?: string;
  imageWidth?: number;
  imageHeight?: number;
  galleryImages?: GalleryImageItem[];
  isScannedPlaceholder?: boolean;
  skipTranslation?: boolean;
  docxTarget?: DocxParagraphTarget;
  docxCellTargets?: Array<Array<DocxParagraphTarget | null>>;
  pdfBoxes?: PdfColumnBox[];
}

function buildParagraphs(rawBlocks: RawDocBlockInput[], useMarkdownSentenceSplit = false): DocParagraph[] {
  const paragraphs: DocParagraph[] = [];
  const splitFn = useMarkdownSentenceSplit ? splitMarkdownSentences : splitIntoSentences;

  for (const block of rawBlocks) {
    const pIdx = paragraphs.length;
    const pId = `p${pIdx}`;

    if (block.kind === 'hr' || block.kind === 'code') {
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: block.kind,
        pageNumber: block.pageNumber,
        codeLang: block.codeLang,
        text: block.text,
        sentences: [],
        skipTranslation: true,
      });
      continue;
    }

    if (block.kind === 'math') {
      const labels = block.mathLabels || [];
      const sentences: DocSentence[] = labels.map((label, sIdx) => ({
        id: `${pId}-s${sIdx}`,
        paragraphId: pId,
        index: sIdx,
        text: label,
        mathLabelIndex: sIdx,
      }));
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: 'math',
        pageNumber: block.pageNumber,
        text: block.mathLatex || block.text,
        mathLatex: block.mathLatex || block.text,
        mathTemplate: block.mathTemplate,
        mathLabels: labels.length > 0 ? labels : undefined,
        sentences,
        skipTranslation: sentences.length === 0,
      });
      continue;
    }

    if (block.kind === 'image') {
      const cap = (block.imageCaption || '').replace(/\s+/g, ' ').trim();
      const sentences: DocSentence[] = cap
        ? splitFn(cap).map((sText, sIdx) => ({
            id: `${pId}-s${sIdx}`,
            paragraphId: pId,
            index: sIdx,
            text: sText,
          }))
        : [];
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: 'image',
        pageNumber: block.pageNumber,
        text: cap || block.imageAlt || '',
        imageSrc: block.imageSrc,
        imageDataUrl: block.imageDataUrl,
        imageAssetKey: block.imageAssetKey,
        imageAlt: block.imageAlt,
        imageCaption: cap || undefined,
        imageWidth: block.imageWidth,
        imageHeight: block.imageHeight,
        galleryImages: block.galleryImages,
        skipTranslation: sentences.length === 0,
        docxTarget: block.docxTarget,
        sentences,
      });
      continue;
    }

    if (block.kind === 'table' && block.tableRows && block.tableRows.length > 0) {
      const sentences: DocSentence[] = [];
      let sIdx = 0;
      block.tableRows.forEach((row, rIdx) => {
        row.forEach((cell, cIdx) => {
          if (block.tableCellSpans?.[rIdx]?.[cIdx]?.merged) return;
          const cleanCell = cell.trim();
          if (!cleanCell) return;
          sentences.push({
            id: `${pId}-s${sIdx}`,
            paragraphId: pId,
            index: sIdx,
            text: cleanCell,
            cellRow: rIdx,
            cellCol: cIdx,
          });
          sIdx++;
        });
      });
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: 'table',
        pageNumber: block.pageNumber,
        text: block.text || block.tableRows.map((r) => r.join(' | ')).join('\n'),
        tableRows: block.tableRows,
        tableAligns: block.tableAligns,
        tableHasHeader: block.tableHasHeader,
        tableCellSpans: block.tableCellSpans,
        docxCellTargets: block.docxCellTargets,
        sentences,
        skipTranslation: sentences.length === 0,
      });
      continue;
    }

    const trimmed = block.text.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const sentences: DocSentence[] = block.skipTranslation
      ? []
      : (block.kind === 'heading' ? [trimmed] : splitFn(trimmed)).map((sText, sIdx) => ({
          id: `${pId}-s${sIdx}`,
          paragraphId: pId,
          index: sIdx,
          text: sText,
        }));
    paragraphs.push({
      id: pId,
      index: pIdx,
      kind: block.kind,
      pageNumber: block.pageNumber,
      headingLevel: block.headingLevel,
      listMarker: block.listMarker,
      listDepth: block.listDepth,
      isScannedPlaceholder: block.isScannedPlaceholder,
      skipTranslation: block.skipTranslation,
      text: trimmed,
      sentences,
      docxTarget: block.docxTarget,
      pdfBoxes: block.pdfBoxes,
    });
  }
  return paragraphs;
}

function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

function buildMarkdownParagraphs(blocks: MarkdownBlock[]): DocParagraph[] {
  const paragraphs: DocParagraph[] = [];

  for (const block of blocks) {
    const pIdx = paragraphs.length;
    const pId = `p${pIdx}`;

    if (block.kind === 'hr' || block.kind === 'code') {
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: block.kind,
        codeLang: block.codeLang,
        text: block.text,
        sentences: [],
        skipTranslation: true,
      });
      continue;
    }

    if (block.kind === 'image') {
      const cap = (block.imageCaption || '').replace(/\s+/g, ' ').trim();
      const sentences: DocSentence[] = cap
        ? splitMarkdownSentences(cap).map((sText, sIdx) => ({
            id: `${pId}-s${sIdx}`,
            paragraphId: pId,
            index: sIdx,
            text: sText,
          }))
        : [];
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: 'image',
        text: cap || block.imageAlt || '',
        imageSrc: block.imageSrc,
        imageAlt: block.imageAlt,
        imageCaption: cap || undefined,
        imageWidth: block.imageWidth,
        imageHeight: block.imageHeight,
        sentences,
        skipTranslation: sentences.length === 0,
      });
      continue;
    }

    if (block.kind === 'math') {
      const labels = block.mathLabels || [];
      const sentences: DocSentence[] = labels.map((label, sIdx) => ({
        id: `${pId}-s${sIdx}`,
        paragraphId: pId,
        index: sIdx,
        text: label,
        mathLabelIndex: sIdx,
      }));
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: 'math',
        text: block.mathLatex || block.text,
        mathLatex: block.mathLatex || block.text,
        mathTemplate: block.mathTemplate,
        mathLabels: labels.length > 0 ? labels : undefined,
        sentences,
        skipTranslation: sentences.length === 0,
      });
      continue;
    }

    if (block.kind === 'table' && block.tableRows && block.tableRows.length > 0) {
      const sentences: DocSentence[] = [];
      let sIdx = 0;
      block.tableRows.forEach((row, rIdx) => {
        row.forEach((cell, cIdx) => {
          const cleanCell = cell.trim();
          if (!cleanCell) return;
          sentences.push({
            id: `${pId}-s${sIdx}`,
            paragraphId: pId,
            index: sIdx,
            text: cleanCell,
            cellRow: rIdx,
            cellCol: cIdx,
          });
          sIdx++;
        });
      });
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: 'table',
        text: block.text,
        tableRows: block.tableRows,
        tableAligns: block.tableAligns,
        tableHasHeader: block.tableHasHeader,
        sentences,
        skipTranslation: sentences.length === 0,
      });
      continue;
    }

    const trimmed = block.text.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const sentenceTexts = block.kind === 'heading' ? [trimmed] : splitMarkdownSentences(trimmed);
    const sentences: DocSentence[] = sentenceTexts.map((sText, sIdx) => ({
      id: `${pId}-s${sIdx}`,
      paragraphId: pId,
      index: sIdx,
      text: sText,
    }));
    paragraphs.push({
      id: pId,
      index: pIdx,
      kind: block.kind,
      headingLevel: block.headingLevel,
      listMarker: block.listMarker,
      listDepth: block.listDepth,
      text: trimmed,
      sentences,
    });
  }

  return paragraphs;
}

export function parseMarkdownText(
  text: string,
  fileName: string,
  fileSize = text.length,
): ParsedDocument {
  const blocks = parseMarkdownBlocks(text);
  const paragraphs = buildMarkdownParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

  return {
    id: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'md',
    fileSize,
    pageCount: 1,
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
    richMarkdown: true,
  };
}

export function parsePlainText(
  text: string,
  fileName: string,
  fileSize = text.length,
): ParsedDocument {
  if (isMarkdownFileName(fileName) || looksLikeMarkdownOrMath(text)) {
    return parseMarkdownText(text, fileName, fileSize);
  }
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const rawChunks = normalized.split(/\n{2,}/).map((c) => c.trim()).filter(Boolean);

  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph' }> = [];
  for (const chunk of rawChunks) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (
      lines.length === 1 &&
      (/^#{1,6}\s+/.test(lines[0]) || (lines[0].length <= 72 && !/[。.!?]$/.test(lines[0]) && blocks.length === 0))
    ) {
      blocks.push({ text: lines[0].replace(/^#{1,6}\s+/, ''), kind: 'heading' });
      continue;
    }
    let buffer: string[] = [];
    const flushBuffer = () => {
      if (buffer.length === 0) return;
      const joined = buffer.reduce((acc, line) => {
        if (!acc) return line;
        if (acc.endsWith('-') && /^[a-z]/.test(line)) return acc.slice(0, -1) + line;
        const cjkJoin = /[\u4e00-\u9fff]$/.test(acc) && /^[\u4e00-\u9fff]/.test(line);
        return cjkJoin ? `${acc}${line}` : `${acc} ${line}`;
      }, '');
      blocks.push({ text: joined, kind: 'paragraph' });
      buffer = [];
    };

    for (const line of lines) {
      if (/^#{1,6}\s+/.test(line)) {
        flushBuffer();
        blocks.push({ text: line.replace(/^#{1,6}\s+/, ''), kind: 'heading' });
      } else if (/^([-*•]|\d+[.)、])\s+/.test(line) && buffer.length > 0) {
        flushBuffer();
        buffer.push(line);
      } else {
        buffer.push(line);
      }
    }
    flushBuffer();
  }

  const paragraphs = buildParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

  return {
    id: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'txt',
    fileSize,
    pageCount: 1,
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
  };
}

export async function parseDocxBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): Promise<ParsedDocument> {
  const JSZip = await loadJsZip();
  const zip = await JSZip.loadAsync(buffer);
  const blocks = await extractDocxBlocksFromZip(zip as unknown as JsZipLike);

  if (blocks.length === 0) {
    throw new Error('未在 Word 文档中提取到可读文本内容。');
  }

  const paragraphs = buildParagraphs(blocks, true);
  const fullText = paragraphs.map((p) => p.text).filter(Boolean).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);
  const docId = computeDocumentHash(fileName, fullText || fileName, Math.max(fullText.length, buffer.byteLength));

  // Tag embedded DOCX images & gallery items with deterministic asset keys for offline IndexedDB persistence
  let imgSeq = 0;
  for (const para of paragraphs) {
    if (para.kind === 'image') {
      if (para.imageDataUrl) {
        para.imageAssetKey = `${docId}:img:${imgSeq++}`;
      }
      if (para.galleryImages && para.galleryImages.length > 0) {
        para.galleryImages = para.galleryImages.map((item) =>
          item.dataUrl ? { ...item, assetKey: `${docId}:img:${imgSeq++}` } : item,
        );
      }
    }
  }

  return {
    id: docId,
    fileName,
    format: 'docx',
    fileSize: buffer.byteLength,
    pageCount: Math.max(1, Math.ceil(fullText.length / 1800)),
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
    richMarkdown: true,
    sourceBuffer: buffer.slice(0),
    sourceAssetKey: `${docId}:source-docx`,
  };
}

export function buildParsedDocumentFromArticle(article: ExtractedWebArticle): ParsedDocument {
  const displayName = article.title || article.siteName || '网页正文';
  const paragraphs = buildParagraphs(
    article.blocks.map((b) => {
      const isDataImage = typeof b.imageSrc === 'string' && b.imageSrc.startsWith('data:image/');
      return {
        text: b.text,
        kind: b.kind,
        headingLevel: b.headingLevel,
        mathLatex: b.mathLatex,
        mathTemplate: b.mathTemplate,
        mathLabels: b.mathLabels,
        codeLang: b.codeLang,
        listMarker: b.listMarker,
        listDepth: b.listDepth,
        tableRows: b.tableRows,
        tableAligns: b.tableAligns,
        tableHasHeader: b.tableHasHeader,
        tableCellSpans: b.tableCellSpans,
        imageSrc: isDataImage ? undefined : b.imageSrc,
        imageDataUrl: isDataImage ? b.imageSrc : undefined,
        imageAlt: b.imageAlt,
        imageCaption: b.imageCaption,
        imageWidth: b.imageWidth,
        imageHeight: b.imageHeight,
        skipTranslation: b.skipTranslation,
      };
    }),
    true,
  );
  const fullText = paragraphs.map((p) => p.text).filter(Boolean).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

  return {
    id: computeDocumentHash(article.sourceUrl || displayName, fullText, fullText.length),
    fileName: displayName,
    format: 'web',
    fileSize: fullText.length,
    pageCount: 1,
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
    richMarkdown: true,
    sourceUrl: article.sourceUrl,
  };
}

export async function parsePdfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress?: (page: number, total: number) => void,
): Promise<ParsedDocument> {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
    throw new Error('PDF 文件内容为空或无法读取，请重新选择有效的 .pdf 文件。');
  }

  // Clone upfront BEFORE pdfjs transfers data to its Worker (which detaches the passed ArrayBuffer).
  const originalByteLength = buffer.byteLength;
  const sourceBufferCopy = buffer.slice(0);

  const pdfjsLib = await loadPdfJs();
  let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;

  try {
    loadingTask = pdfjsLib.getDocument(
      buildPdfDocumentOptions(pdfjsLib, sourceBufferCopy, { disableFontFace: true }),
    );
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages;

    const pages: PdfPageInput[] = [];
    const scannedPages: number[] = [];
    const opsEnum = (pdfjsLib.OPS || {}) as Record<string, number>;
    const imageOpCodes = new Set<number>(
      [
        opsEnum.paintImageXObject,
        opsEnum.paintInlineImageXObject,
        opsEnum.paintImageMaskXObject,
        opsEnum.paintJpegXObject,
      ].filter((v): v is number => typeof v === 'number'),
    );

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      onProgress?.(pageNum, totalPages);
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();

      const items: PdfPageInput['items'] = [];
      let extractedChars = 0;
      const vpW = viewport?.width || 612;
      const vpH = viewport?.height || 792;
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const str = raw.str;
        if (!str || !str.trim()) continue;
        extractedChars += str.trim().length;
        items.push(normalizePdfTextItemToViewport(raw, viewport?.transform, vpW, vpH));
      }

      // Inspect operator list only on low-text pages to detect scanned/image-only pages with zero overhead on text PDFs
      let imageOpCount = 0;
      if (extractedChars < 60 && imageOpCodes.size > 0) {
        try {
          const opList = await page.getOperatorList();
          for (const fn of opList.fnArray || []) {
            if (imageOpCodes.has(fn)) imageOpCount++;
          }
        } catch {
          // Non-fatal fallback: rely on extractedChars === 0
        }
      }

      const scanCheck = detectScannedPdfPage({ pageNumber: pageNum, extractedChars, imageOpCount });
      if (scanCheck.isScanned) {
        scannedPages.push(pageNum);
      }

      if (items.length > 0) {
        pages.push({
          pageNumber: pageNum,
          width: viewport?.width || 612,
          height: viewport?.height || 792,
          items,
        });
      }
    }

    const layoutBlocks = layoutPdfPagesToBlocks(pages);
    const scannedSet = new Set(scannedPages);
    const blocksByPage = new Map<number, typeof layoutBlocks>();
    for (const blk of layoutBlocks) {
      const p = blk.pageNumber || 1;
      const arr = blocksByPage.get(p) || [];
      arr.push(blk);
      blocksByPage.set(p, arr);
    }

    const mergedRawBlocks: Array<{
      text: string;
      kind: 'heading' | 'paragraph';
      pageNumber?: number;
      isScannedPlaceholder?: boolean;
      skipTranslation?: boolean;
      pdfBoxes?: PdfColumnBox[];
    }> = [];

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const pageBlocks = blocksByPage.get(pageNum) || [];
      if (pageBlocks.length > 0) {
        for (const blk of pageBlocks) {
          mergedRawBlocks.push(blk);
        }
      } else if (scannedSet.has(pageNum)) {
        mergedRawBlocks.push({
          text: `第 ${pageNum} 页检测到为扫描图片页，可在上方点击「AI 识别扫描页」提取双语正文。`,
          kind: 'paragraph',
          pageNumber: pageNum,
          isScannedPlaceholder: true,
          skipTranslation: true,
        });
      }
    }

    if (mergedRawBlocks.length === 0) {
      throw new Error('未在该 PDF 中检测到可提取文本或图像内容。');
    }

    const paragraphs = buildParagraphs(mergedRawBlocks);
    const nonPlaceholderText = paragraphs
      .filter((p) => !p.isScannedPlaceholder)
      .map((p) => p.text)
      .join('\n');
    const hashSample = nonPlaceholderText || `${fileName}|pages:${totalPages}|size:${originalByteLength}`;
    const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

    const pdfDocId = computeDocumentHash(fileName, hashSample, Math.max(nonPlaceholderText.length, originalByteLength));

    return {
      id: pdfDocId,
      fileName,
      format: 'pdf',
      fileSize: originalByteLength,
      pageCount: totalPages,
      charCount: nonPlaceholderText.length,
      sentenceCount,
      paragraphs,
      detectedLang: nonPlaceholderText.length > 0 ? detectDocumentLanguage(nonPlaceholderText) : 'en-US',
      sourceBuffer: sourceBufferCopy,
      sourceAssetKey: `${pdfDocId}:source-pdf`,
      scannedPages: scannedPages.length > 0 ? scannedPages : undefined,
      ocrAppliedPages: [],
    };
  } catch (err) {
    throw normalizePdfParseError(err);
  } finally {
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {});
    }
  }
}

/**
 * Render a single PDF page to a compressed JPEG Base64 string on an offscreen canvas
 * for on-demand server-side multimodal AI OCR.
 */
export async function renderPdfPageToJpegBase64(
  sourceBuffer: ArrayBuffer,
  pageNumber: number,
  maxWidth = 1500,
): Promise<{ imageBase64: string; mimeType: 'image/jpeg'; pageWidth: number; pageHeight: number }> {
  const pdfjsLib = await loadPdfJs();
  const loadingTask = pdfjsLib.getDocument(
    buildPdfDocumentOptions(pdfjsLib, sourceBuffer, { disableFontFace: false }),
  );
  try {
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetScale = Math.min(2.2, Math.max(1.2, maxWidth / Math.max(baseViewport.width, 1)));
    const viewport = page.getViewport({ scale: targetScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器画布初始化失败，无法渲染扫描页。');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({ canvasContext: ctx, viewport, canvas } as unknown as Parameters<typeof page.render>[0]);
    await renderTask.promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    const base64 = dataUrl.split(',')[1] || '';
    canvas.width = 0;
    canvas.height = 0;
    if (!base64) throw new Error('扫描页图像编码为空。');
    return {
      imageBase64: base64,
      mimeType: 'image/jpeg',
      pageWidth: baseViewport.width || 612,
      pageHeight: baseViewport.height || 792,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export interface PdfOcrBlockInput {
  kind: 'heading' | 'paragraph' | 'list_item' | 'blockquote' | 'math_display' | 'table' | 'code' | string;
  text: string;
  headingLevel?: number;
  bbox?: OcrNormalizedBbox;
}

/**
 * Replace a scanned PDF page's placeholder with OCR-recognized paragraphs in-place
 * while keeping stable paragraph IDs for all other pages and mapping optional OCR bboxes to pdfBoxes.
 */
export function mergeOcrBlocksIntoDocument(
  doc: ParsedDocument,
  pageNumber: number,
  ocrBlocks: PdfOcrBlockInput[],
  pageSize?: { width: number; height: number },
): { updatedDoc: ParsedDocument; addedSentenceIds: string[]; removedSentenceIds: string[] } {
  const newParagraphs: DocParagraph[] = [];
  const addedSentenceIds: string[] = [];
  const removedSentenceIds: string[] = [];
  let inserted = false;
  const pageW = pageSize?.width || 612;
  const pageH = pageSize?.height || 792;

  const makeOcrParagraphs = (): DocParagraph[] => {
    const out: DocParagraph[] = [];
    for (let i = 0; i < ocrBlocks.length; i++) {
      const norm = normalizeOcrRichBlock(ocrBlocks[i]);
      if (!norm) continue;
      const idx = out.length;
      const pId = `ocr-p${pageNumber}-${idx}`;
      const box = norm.bbox ? ocrBboxToPdfColumnBox(norm.bbox, pageW, pageH, norm.text.length) : null;
      const sentences: DocSentence[] = [];

      if (norm.kind === 'math') {
        if (norm.mathLabels && norm.mathLabels.length > 0) {
          norm.mathLabels.forEach((label, mIdx) => {
            const sId = `${pId}-m${mIdx}`;
            addedSentenceIds.push(sId);
            sentences.push({ id: sId, paragraphId: pId, index: mIdx, text: label, mathLabelIndex: mIdx });
          });
        }
      } else if (norm.kind === 'table' && norm.tableRows && norm.tableRows.length > 0) {
        let sIdx = 0;
        for (let r = 0; r < norm.tableRows.length; r++) {
          for (let c = 0; c < norm.tableRows[r].length; c++) {
            const cellText = norm.tableRows[r][c]?.trim();
            if (!cellText) continue;
            const sId = `${pId}-c${r}_${c}`;
            addedSentenceIds.push(sId);
            sentences.push({
              id: sId,
              paragraphId: pId,
              index: sIdx++,
              text: cellText,
              cellRow: r,
              cellCol: c,
            });
          }
        }
      } else if (norm.kind === 'code' || norm.skipTranslation) {
        // Keep code verbatim without translation
      } else {
        const sentenceTexts =
          norm.kind === 'heading' ? [norm.text] : splitMarkdownSentences(norm.text);
        sentenceTexts.forEach((sText, sIdx) => {
          const sId = `${pId}-s${sIdx}`;
          addedSentenceIds.push(sId);
          sentences.push({ id: sId, paragraphId: pId, index: sIdx, text: sText });
        });
      }

      out.push({
        id: pId,
        index: 0,
        kind: norm.kind,
        pageNumber,
        text: norm.text,
        sentences,
        ...(norm.headingLevel ? { headingLevel: norm.headingLevel } : {}),
        ...(norm.mathLatex ? { mathLatex: norm.mathLatex } : {}),
        ...(norm.mathTemplate ? { mathTemplate: norm.mathTemplate } : {}),
        ...(norm.mathLabels ? { mathLabels: norm.mathLabels } : {}),
        ...(norm.tableRows ? { tableRows: norm.tableRows } : {}),
        ...(norm.tableAligns ? { tableAligns: norm.tableAligns } : {}),
        ...(norm.tableHasHeader !== undefined ? { tableHasHeader: norm.tableHasHeader } : {}),
        ...(norm.codeLang ? { codeLang: norm.codeLang } : {}),
        ...(norm.listMarker ? { listMarker: norm.listMarker } : {}),
        ...(norm.skipTranslation ? { skipTranslation: true } : {}),
        ...(norm.kind === 'paragraph' && norm.text.includes('$') ? { isMarkdown: true } : {}),
        ...(box ? { pdfBoxes: [box] } : {}),
      });
    }
    return out;
  };

  const replacementParagraphs = makeOcrParagraphs();
  // Replace ALL existing paragraphs on `pageNumber` (both scanned placeholders and normal vector pages)
  for (const para of doc.paragraphs) {
    if (para.pageNumber === pageNumber) {
      for (const s of para.sentences) {
        removedSentenceIds.push(s.id);
      }
      if (!inserted) {
        newParagraphs.push(...replacementParagraphs);
        inserted = true;
      }
      continue;
    }
    newParagraphs.push(para);
  }

  if (!inserted) {
    // Insert in pageNumber order rather than always appending to the end
    const insertAt = newParagraphs.findIndex((p) => (p.pageNumber ?? Number.MAX_SAFE_INTEGER) > pageNumber);
    if (insertAt === -1) {
      newParagraphs.push(...replacementParagraphs);
    } else {
      newParagraphs.splice(insertAt, 0, ...replacementParagraphs);
    }
  }

  const reindexed = newParagraphs.map((p, idx) => ({ ...p, index: idx }));
  const fullText = reindexed
    .filter((p) => !p.isScannedPlaceholder)
    .map((p) => p.text)
    .join('\n');
  const sentenceCount = reindexed.reduce((sum, p) => sum + p.sentences.length, 0);
  const remainingScanned = (doc.scannedPages || []).filter((p) => p !== pageNumber);
  const applied = Array.from(new Set([...(doc.ocrAppliedPages || []), pageNumber])).sort((a, b) => a - b);
  const hasRichBlock = reindexed.some(
    (p) => p.kind === 'math' || p.kind === 'table' || p.kind === 'code' || p.isMarkdown,
  );

  return {
    updatedDoc: {
      ...doc,
      paragraphs: reindexed,
      charCount: fullText.length,
      sentenceCount,
      detectedLang: fullText.length > 0 ? detectDocumentLanguage(fullText) : doc.detectedLang,
      richMarkdown: doc.richMarkdown || hasRichBlock,
      scannedPages: remainingScanned.length > 0 ? remainingScanned : undefined,
      ocrAppliedPages: applied,
    },
    addedSentenceIds,
    removedSentenceIds,
  };
}

export async function parseUploadedFile(
  file: File,
  onProgress?: (page: number, total: number) => void,
): Promise<ParsedDocument> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.doc')) {
    throw new Error('暂不支持旧版二进制 .doc 格式，请在 Word/WPS 中另存为 .docx 后拖入。');
  }
  const buffer = await file.arrayBuffer();
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    return parsePdfBuffer(buffer, file.name, onProgress);
  }
  if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return parseDocxBuffer(buffer, file.name);
  }
  if (
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.markdown') ||
    lower.endsWith('.mdx') ||
    file.type.startsWith('text/')
  ) {
    const decoded = decodeTextBuffer(buffer);
    if (isMarkdownFileName(file.name) || looksLikeMarkdownOrMath(decoded)) {
      return parseMarkdownText(decoded, file.name, file.size);
    }
    return parsePlainText(decoded, file.name, file.size);
  }
  throw new Error('目前支持拖拽 PDF (.pdf)、Word (.docx)、Markdown (.md) 与纯文本 (.txt) 文件。');
}

// ---------------------------------------------------------------------------
// Offline Document Binary Asset Persistence (PDF/DOCX buffers & embedded images)
// ---------------------------------------------------------------------------
export function dataUrlToBytes(dataUrl: string): { mimeType: string; buffer: ArrayBuffer } | null {
  const m = String(dataUrl || '').match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
  if (!m) return null;
  try {
    const mimeType = m[1].toLowerCase();
    const binStr = atob(m[2].replace(/\s+/g, ''));
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return { mimeType, buffer: bytes.buffer };
  } catch {
    return null;
  }
}

export function bytesToDataUrl(buffer: ArrayBuffer, mimeType: string): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

export async function persistDocumentAssets(doc: ParsedDocument): Promise<void> {
  try {
    if (doc.sourceBuffer && doc.sourceAssetKey && (doc.format === 'pdf' || doc.format === 'docx')) {
      await putDocAsset({
        assetKey: doc.sourceAssetKey,
        docId: doc.id,
        kind: doc.format === 'pdf' ? 'source-pdf' : 'source-docx',
        mimeType:
          doc.format === 'pdf'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        data: doc.sourceBuffer.slice(0),
      });
    }
    for (const para of doc.paragraphs) {
      if (para.kind === 'image') {
        if (para.imageDataUrl && para.imageAssetKey) {
          const parsed = dataUrlToBytes(para.imageDataUrl);
          if (parsed) {
            await putDocAsset({
              assetKey: para.imageAssetKey,
              docId: doc.id,
              kind: 'image',
              mimeType: parsed.mimeType,
              data: parsed.buffer,
            });
          }
        }
        if (para.galleryImages && para.galleryImages.length > 0) {
          for (const item of para.galleryImages) {
            if (item.dataUrl && item.assetKey) {
              const parsed = dataUrlToBytes(item.dataUrl);
              if (parsed) {
                await putDocAsset({
                  assetKey: item.assetKey,
                  docId: doc.id,
                  kind: 'image',
                  mimeType: parsed.mimeType,
                  data: parsed.buffer,
                });
              }
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: storage quota errors should never block reading
  }
}

export async function hydrateDocumentAssets(doc: ParsedDocument): Promise<ParsedDocument> {
  let sourceBuffer = doc.sourceBuffer;
  if (!sourceBuffer && doc.sourceAssetKey) {
    const rec = await getDocAsset(doc.sourceAssetKey);
    if (rec?.data instanceof ArrayBuffer && rec.data.byteLength > 0) {
      sourceBuffer = rec.data.slice(0);
    }
  }

  let anyImgHydrated = false;
  const paragraphs = await Promise.all(
    doc.paragraphs.map(async (para) => {
      if (para.kind !== 'image') return para;
      let nextPara = para;
      if (!para.imageDataUrl && para.imageAssetKey) {
        const rec = await getDocAsset(para.imageAssetKey);
        if (rec?.data instanceof ArrayBuffer && rec.data.byteLength > 0) {
          anyImgHydrated = true;
          nextPara = {
            ...nextPara,
            imageDataUrl: bytesToDataUrl(rec.data, rec.mimeType || 'image/png'),
          };
        }
      }
      if (nextPara.galleryImages && nextPara.galleryImages.length > 0) {
        let galleryChanged = false;
        const hydratedGallery = await Promise.all(
          nextPara.galleryImages.map(async (item) => {
            if (item.dataUrl || !item.assetKey) return item;
            const rec = await getDocAsset(item.assetKey);
            if (rec?.data instanceof ArrayBuffer && rec.data.byteLength > 0) {
              galleryChanged = true;
              anyImgHydrated = true;
              return { ...item, dataUrl: bytesToDataUrl(rec.data, rec.mimeType || 'image/png') };
            }
            return item;
          }),
        );
        if (galleryChanged) {
          nextPara = { ...nextPara, galleryImages: hydratedGallery };
        }
      }
      return nextPara;
    }),
  );

  if (sourceBuffer === doc.sourceBuffer && !anyImgHydrated) {
    return doc;
  }
  return {
    ...doc,
    sourceBuffer,
    paragraphs,
  };
}

// ---------------------------------------------------------------------------
// IndexedDB Translation & OCR Cache for Instant 0ms Reloads on Repeat Documents
// ---------------------------------------------------------------------------
const IDB_NAME = 'lumina_doc_reader_v1';
const IDB_STORE = 'doc_translations';

function openReaderDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadCachedDocTranslations(cacheKey: string): Promise<Record<string, string>> {
  try {
    const db = await openReaderDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(cacheKey);
      req.onsuccess = () => resolve((req.result as Record<string, string>) || {});
      req.onerror = () => resolve({});
    });
  } catch {
    return {};
  }
}

export async function saveCachedDocTranslations(
  cacheKey: string,
  map: Record<string, string>,
): Promise<void> {
  try {
    const db = await openReaderDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(map, cacheKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore quota errors gracefully
  }
}

export async function loadCachedPdfOcrPage(
  docId: string,
  pageNumber: number,
): Promise<PdfOcrBlockInput[] | null> {
  try {
    const db = await openReaderDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(`ocr:${docId}:p${pageNumber}`);
      req.onsuccess = () => {
        const res = req.result;
        resolve(Array.isArray(res) ? res : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveCachedPdfOcrPage(
  docId: string,
  pageNumber: number,
  blocks: PdfOcrBlockInput[],
): Promise<void> {
  try {
    const db = await openReaderDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blocks, `ocr:${docId}:p${pageNumber}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore quota errors gracefully
  }
}
