/**
 * Lumina Translate — Shared Balanced-Tree Rich-Media HTML Article Extractor & Scanned PDF Detector.
 * Preserves images/figures/captions, native HTML tables, and inline rich-text formatting
 * (**bold**, *italic*, `code`, ~~del~~, safe [links](url)).
 * Zero Node-only dependencies so it runs identically on Node server, Web browser, and Chrome Extension.
 */

import { buildTranslatableMathPlan, type DocBlockKind, type TableAlign } from '../markdown/index';

export interface StructuredDocBlock {
  kind: DocBlockKind;
  text: string;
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
  tableCellSpans?: Array<Array<{ colSpan: number; rowSpan: number; merged?: boolean }>>;
  imageSrc?: string;
  imageAlt?: string;
  imageCaption?: string;
  imageWidth?: number;
  imageHeight?: number;
  skipTranslation?: boolean;
}

export interface ExtractedWebArticle {
  title: string;
  author: string;
  siteName: string;
  sourceUrl: string;
  blocks: StructuredDocBlock[];
}

export interface ScannedPdfPageInfo {
  pageNumber: number;
  extractedChars: number;
  imageOpCount: number;
  isScanned: boolean;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  times: '×',
  divide: '÷',
  minus: '−',
  plusmn: '±',
  deg: '°',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

// ============================================================================
// Lightweight Zero-Dependency Balanced HTML Tree Builder
// ============================================================================

interface HtmlElementNode {
  type: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}

interface HtmlTextNode {
  type: 'text';
  text: string;
}

type HtmlNode = HtmlElementNode | HtmlTextNode;

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const RAW_TEXT_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'textarea', 'title',
]);

// Keep <picture> and <img> so responsive & lazy-loaded images are preserved
const ALWAYS_SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'canvas', 'iframe', 'object',
  'embed', 'template', 'button', 'select', 'textarea', 'dialog',
  'audio', 'video', 'map', 'datalist', 'menu', 'head',
]);

const P_CLOSING_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'dd',
  'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li',
  'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);

const BLOCK_ELEMENT_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'center', 'dd',
  'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hgroup', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre',
  'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

function parseTagAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!attrSource) return attrs;
  const attrRe = /([a-zA-Z0-9_:@.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrSource)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function findTagClose(html: string, startIndex: number): number {
  let quote: string | null = null;
  for (let i = startIndex; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function parseHtmlTree(rawHtml: string): HtmlElementNode {
  const html = String(rawHtml || '');
  const root: HtmlElementNode = { type: 'element', tag: '#root', attrs: {}, children: [] };
  const stack: HtmlElementNode[] = [root];
  const len = html.length;
  let pos = 0;

  const currentParent = () => stack[stack.length - 1];

  const closeTagIfOpen = (tagName: string, stopAt?: Set<string>) => {
    for (let i = stack.length - 1; i >= 1; i--) {
      const t = stack[i].tag;
      if (t === tagName) {
        stack.length = i;
        return true;
      }
      if (stopAt && stopAt.has(t)) {
        return false;
      }
    }
    return false;
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      if (pos < len) {
        currentParent().children.push({ type: 'text', text: html.slice(pos) });
      }
      break;
    }
    if (lt > pos) {
      currentParent().children.push({ type: 'text', text: html.slice(pos, lt) });
    }

    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }

    if (html.startsWith('<![CDATA[', lt)) {
      const endCdata = html.indexOf(']]>', lt + 9);
      const text = endCdata === -1 ? html.slice(lt + 9) : html.slice(lt + 9, endCdata);
      if (text) currentParent().children.push({ type: 'text', text });
      pos = endCdata === -1 ? len : endCdata + 3;
      continue;
    }

    const nextChar = html[lt + 1];
    if (nextChar === '!' || nextChar === '?') {
      const gt = html.indexOf('>', lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    if (nextChar === '/') {
      const gt = html.indexOf('>', lt + 2);
      if (gt === -1) {
        pos = len;
        break;
      }
      const closeName = html.slice(lt + 2, gt).trim().split(/\s+/)[0]?.toLowerCase() || '';
      if (closeName) {
        closeTagIfOpen(closeName);
      }
      pos = gt + 1;
      continue;
    }

    if (!nextChar || !/[a-zA-Z]/.test(nextChar)) {
      currentParent().children.push({ type: 'text', text: '<' });
      pos = lt + 1;
      continue;
    }

    const gt = findTagClose(html, lt + 1);
    if (gt === -1) {
      currentParent().children.push({ type: 'text', text: html.slice(lt) });
      break;
    }

    const rawTagContent = html.slice(lt + 1, gt).trim();
    const selfClosing = rawTagContent.endsWith('/');
    const cleanTagContent = selfClosing ? rawTagContent.slice(0, -1).trim() : rawTagContent;
    const spaceIdx = cleanTagContent.search(/[\s/]/);
    const tagName = (spaceIdx === -1 ? cleanTagContent : cleanTagContent.slice(0, spaceIdx)).toLowerCase();
    const attrStr = spaceIdx === -1 ? '' : cleanTagContent.slice(spaceIdx + 1);

    if (RAW_TEXT_TAGS.has(tagName) && !selfClosing) {
      const attrs = parseTagAttributes(attrStr);
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
      closeRe.lastIndex = 0;
      const tail = html.slice(gt + 1);
      const closeMatch = closeRe.exec(tail);
      const rawInner = closeMatch ? tail.slice(0, closeMatch.index) : tail;
      const elem: HtmlElementNode = {
        type: 'element',
        tag: tagName,
        attrs,
        children: rawInner ? [{ type: 'text', text: rawInner }] : [],
      };
      currentParent().children.push(elem);
      pos = closeMatch ? gt + 1 + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    if (P_CLOSING_TAGS.has(tagName) && currentParent().tag === 'p') {
      stack.pop();
    } else if (tagName === 'li') {
      closeTagIfOpen('li', new Set(['ul', 'ol', 'menu']));
    } else if (tagName === 'dt' || tagName === 'dd') {
      if (currentParent().tag === 'dt' || currentParent().tag === 'dd') stack.pop();
    } else if (tagName === 'td' || tagName === 'th') {
      closeTagIfOpen('td', new Set(['tr', 'table']));
      closeTagIfOpen('th', new Set(['tr', 'table']));
    } else if (tagName === 'tr') {
      closeTagIfOpen('tr', new Set(['table', 'tbody', 'thead', 'tfoot']));
    }

    const attrs = parseTagAttributes(attrStr);
    const node: HtmlElementNode = {
      type: 'element',
      tag: tagName,
      attrs,
      children: [],
    };
    currentParent().children.push(node);

    if (!selfClosing && !VOID_TAGS.has(tagName)) {
      stack.push(node);
    }
    pos = gt + 1;
  }

  return root;
}

// ============================================================================
// Subtree Text, Image, Table & Rich-Inline Helpers
// ============================================================================

const POSITIVE_CONTENT_HINT_RE =
  /(?:^|[\s_-])(article|content|post|entry|main|story|markdown|rich_media|js_content|prose|body|chapter|essay|reader|text|blog|news|document)(?:$|[\s_-])/i;

const STRICT_BOILERPLATE_HINT_RE =
  /(?:^|[\s_-])(ambox|tmbox|ombox|cmbox|fmbox|imbox|navbox|vertical-navbox|sistersitebox|mw-editsection|catlinks|printfooter|noprint|hatnote|shortdescription|mw-jump-link|vector-page-toolbar|mw-indicators|mwe-math-fallback-image-inline|mwe-math-fallback-image-display)(?:$|[\s_-])/i;

const NEGATIVE_BOILERPLATE_HINT_RE =
  /(?:^|[\s_-])(comment|comments|disqus|related|recommend|recommendations|sidebar|widget|share|social|newsletter|subscribe|subscription|cookie|consent|breadcrumb|breadcrumbs|pagination|pager|ad|ads|advert|advertisement|sponsor|sponsored|promo|banner|popup|modal|toc|table-of-contents|author-bio|footer|navbar|masthead|menu|toolbar|topbar|site-header|site-footer)(?:$|[\s_-])/i;

const GENERIC_ALT_RE =
  /^(?:image|img|photo|picture|pic|screenshot|figure|icon|logo|avatar|banner|cover|placeholder|loading)[_\-\s\d]*(\.(?:png|jpe?g|gif|webp|avif|svg|bmp))?$/i;

const SAFE_RASTER_DATA_URI_RE = /^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,[a-zA-Z0-9+/=\s]+$/i;

function getCombinedHint(node: HtmlElementNode): string {
  const parts = [node.attrs.id || '', node.attrs.class || '', node.attrs.role || '', node.attrs.itemprop || ''];
  return parts.join(' ').trim();
}

function isWeChatContentNode(node: HtmlElementNode): boolean {
  const id = (node.attrs.id || '').toLowerCase();
  const cls = (node.attrs.class || '').toLowerCase();
  return id === 'js_content' || cls.includes('rich_media_content');
}

function isAccessibleMathWrapper(node: HtmlElementNode): boolean {
  const cls = (node.attrs.class || '').toLowerCase();
  return cls.includes('mwe-math-mathml') || cls.includes('katex-mathml');
}

function isHiddenNode(node: HtmlElementNode): boolean {
  if (isWeChatContentNode(node) || isAccessibleMathWrapper(node)) return false;
  if ('hidden' in node.attrs && node.attrs.hidden !== 'false') return true;
  if ((node.attrs['aria-hidden'] || '').toLowerCase() === 'true') return true;
  const style = (node.attrs.style || '').toLowerCase();
  if (/display\s*:\s*none/i.test(style)) return true;
  if (/visibility\s*:\s*hidden/i.test(style)) return true;
  return false;
}

function resolveSafeUrl(raw: string, baseUrl: string, allowRasterDataUri = false): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (allowRasterDataUri && SAFE_RASTER_DATA_URI_RE.test(trimmed)) {
    return trimmed;
  }
  if (/^(?:javascript|vbscript|data|file):/i.test(trimmed)) {
    return '';
  }
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function resolveSafeLinkUrl(raw: string, baseUrl: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.startsWith('#')) return '';
  if (/^(?:javascript|vbscript|data|file):/i.test(trimmed)) return '';
  if (/^mailto:/i.test(trimmed)) return trimmed;
  return resolveSafeUrl(trimmed, baseUrl, false);
}

function pickBestSrcFromSrcset(srcset: string): string {
  if (!srcset) return '';
  const candidates = srcset
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(/\s+/);
      const url = parts[0] || '';
      const desc = parts[1] || '';
      const widthMatch = desc.match(/^(\d+)w$/i);
      const densityMatch = desc.match(/^([\d.]+)x$/i);
      const weight = widthMatch
        ? Number(widthMatch[1])
        : densityMatch
          ? Number(densityMatch[1]) * 1000
          : 500;
      return { url, weight };
    })
    .filter((c) => Boolean(c.url));
  if (candidates.length === 0) return '';
  candidates.sort((a, b) => b.weight - a.weight);
  return candidates[0].url;
}

function parsePositiveIntAttr(val?: string): number | undefined {
  if (!val) return undefined;
  const m = String(val).trim().match(/^(\d{1,5})(?:px)?$/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function isMeaningfulCaption(raw: string): string {
  const cleaned = normalizeInlineText(raw);
  if (cleaned.length < 3) return '';
  if (GENERIC_ALT_RE.test(cleaned)) return '';
  if (/^https?:\/\//i.test(cleaned)) return '';
  return cleaned;
}

function extractImageFromElement(
  node: HtmlElementNode,
  baseUrl: string,
  explicitCaption = '',
): StructuredDocBlock | null {
  let imgNode: HtmlElementNode | null = node.tag === 'img' ? node : findFirstByTag(node, 'img');
  let sourceSrc = '';

  if (node.tag === 'picture') {
    for (const child of node.children) {
      if (child.type === 'element' && child.tag === 'source') {
        const cand = pickBestSrcFromSrcset(child.attrs.srcset || child.attrs['data-srcset'] || '');
        if (cand) {
          sourceSrc = cand;
          break;
        }
      }
    }
  }

  if (!imgNode && !sourceSrc) return null;
  const attrs = imgNode?.attrs || {};

  // Prioritize lazy-load real image attributes (WeChat MP data-src, Zhihu data-actualsrc, etc.)
  const rawCandidates = [
    attrs['data-src'],
    attrs['data-actualsrc'],
    attrs['data-original'],
    attrs['data-lazy-src'],
    attrs['data-url'],
    attrs['data-img'],
    pickBestSrcFromSrcset(attrs['data-srcset'] || ''),
    pickBestSrcFromSrcset(attrs.srcset || ''),
    sourceSrc,
    attrs.src,
  ].filter((v): v is string => Boolean(v && v.trim()));

  let resolvedSrc = '';
  for (const cand of rawCandidates) {
    // Skip obvious 1x1 spacer placeholders
    if (/^data:image\/(?:gif|svg\+xml)/i.test(cand) && cand.length < 180) continue;
    const safe = resolveSafeUrl(cand, baseUrl, true);
    if (safe) {
      resolvedSrc = safe;
      break;
    }
  }
  if (!resolvedSrc) return null;

  const width = parsePositiveIntAttr(attrs.width || attrs['data-w']);
  const height = parsePositiveIntAttr(attrs.height || attrs['data-h']);

  // Skip tiny tracking pixels, icons, and emoji sprites
  if ((width !== undefined && width <= 28) || (height !== undefined && height <= 28)) {
    return null;
  }
  const lowerSrc = resolvedSrc.toLowerCase();
  if (
    /(?:\/spacer\.gif|\/pixel\.gif|\/1x1\.|\/tracking|\/beacon|\/emoji\/|gravatar\.com\/avatar)/i.test(lowerSrc)
  ) {
    return null;
  }
  const cls = (attrs.class || '').toLowerCase();
  if (/(?:^|\s)(?:emoji|avatar|icon-sm|favicon|badge-icon|mwe-math-fallback-image-inline|mwe-math-fallback-image-display)(?:\s|$)/.test(cls)) {
    return null;
  }

  const alt = normalizeInlineText(attrs.alt || '');
  const title = normalizeInlineText(attrs.title || '');
  const caption =
    normalizeInlineText(explicitCaption) ||
    isMeaningfulCaption(title) ||
    isMeaningfulCaption(alt);

  return {
    kind: 'image',
    text: caption || alt || '',
    imageSrc: resolvedSrc,
    imageAlt: alt || undefined,
    imageCaption: caption || undefined,
    imageWidth: width,
    imageHeight: height,
    skipTranslation: !caption,
  };
}

function getRawTextLength(node: HtmlNode, skipNonContent = true): number {
  if (node.type === 'text') {
    return decodeHtmlEntities(node.text).replace(/\s+/g, ' ').trim().length;
  }
  if (ALWAYS_SKIP_TAGS.has(node.tag)) return 0;
  if (skipNonContent && isHiddenNode(node)) return 0;
  let total = 0;
  for (const child of node.children) {
    total += getRawTextLength(child, skipNonContent);
  }
  return total;
}

function getLinkTextLength(node: HtmlNode): number {
  if (node.type === 'text') return 0;
  if (ALWAYS_SKIP_TAGS.has(node.tag) || isHiddenNode(node)) return 0;
  if (node.tag === 'a') return getRawTextLength(node, true);
  let total = 0;
  for (const child of node.children) {
    total += getLinkTextLength(child);
  }
  return total;
}

function cleanExtractedLatex(raw: string): string {
  let s = decodeHtmlEntities(String(raw || '')).replace(/\u00a0/g, ' ').trim();
  if (!s) return '';
  // Strip outer $$...$$ or $...$
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }
  // Unwrap Wikipedia {\displaystyle ...} / {\textstyle ...}
  const styleWrap = s.match(/^\{\s*\\(?:displaystyle|textstyle|scriptstyle|scriptscriptstyle)\s+([\s\S]*)\}$/);
  if (styleWrap) {
    s = styleWrap[1].trim();
  }
  s = s.replace(/^\\(?:displaystyle|textstyle)\s+/, '').trim();
  if (!s.includes('\\\\') && !s.includes('\\begin{')) {
    s = s.replace(/\s+/g, ' ').trim();
  }
  return s;
}

function extractLatexFromMathNode(mathNode: HtmlElementNode): string {
  // 1. Wikipedia Parsoid modern MathML: data-mw='{"body":{"extsrc":"..."}}'
  const dataMw = mathNode.attrs['data-mw'];
  if (dataMw) {
    try {
      const parsed = JSON.parse(dataMw) as { body?: { extsrc?: string } };
      if (parsed?.body?.extsrc) {
        const cleaned = cleanExtractedLatex(parsed.body.extsrc);
        if (cleaned) return cleaned;
      }
    } catch {
      // ignore malformed data-mw
    }
  }
  // 2. arXiv LaTeXML & classic Wikipedia MathML: alttext attribute
  if (mathNode.attrs.alttext) {
    const cleaned = cleanExtractedLatex(mathNode.attrs.alttext);
    if (cleaned) return cleaned;
  }
  // 3. <annotation encoding="application/x-tex"> child
  const annotations = findAllElements(mathNode, (el) => el.tag === 'annotation');
  for (const ann of annotations) {
    const enc = (ann.attrs.encoding || '').toLowerCase();
    if (!enc || enc.includes('tex') || enc.includes('latex')) {
      const rawText = ann.children.map((c) => (c.type === 'text' ? c.text : '')).join('');
      const cleaned = cleanExtractedLatex(rawText);
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function isDisplayMathNode(node: HtmlElementNode): boolean {
  if (node.tag !== 'math') return false;
  if ((node.attrs.display || '').toLowerCase() === 'block') return true;
  const cls = (node.attrs.class || '').toLowerCase();
  if (cls.includes('mwe-math-element-block') || cls.includes('display')) return true;
  const dataMw = node.attrs['data-mw'] || '';
  if (/"display"\s*:\s*"block"/i.test(dataMw)) return true;
  const alt = node.attrs.alttext || '';
  if (/^\{\s*\\displaystyle\b/.test(alt.trim())) return true;
  return false;
}

function buildMathBlockFromLatex(rawLatex: string): StructuredDocBlock | null {
  const latex = cleanExtractedLatex(rawLatex);
  if (!latex) return null;
  const plan = buildTranslatableMathPlan(latex);
  const hasLabels = Boolean(plan && plan.labels.length > 0);
  return {
    kind: 'math',
    text: latex,
    mathLatex: latex,
    ...(hasLabels && plan ? { mathTemplate: plan.template, mathLabels: plan.labels } : {}),
    skipTranslation: !hasLabels,
  };
}

function extractMathBlocksFromEquationTable(tableNode: HtmlElementNode): StructuredDocBlock[] {
  const hint = `${tableNode.attrs.class || ''} ${tableNode.attrs.id || ''}`;
  const isExplicitEqnTable =
    /\b(?:ltx_equation|ltx_eqn_table|ltx_equationgroup|ltx_eqn_align|equation-table)\b/i.test(hint);
  const mathNodes = findAllElements(tableNode, (el) => el.tag === 'math');
  if (mathNodes.length === 0) return [];

  if (!isExplicitEqnTable) {
    const thNodes = findAllElements(tableNode, (el) => el.tag === 'th');
    const trNodes = findAllElements(tableNode, (el) => el.tag === 'tr');
    if (thNodes.length > 0 || trNodes.length > 3) return [];
    // Ensure non-math text in table is only equation numbers / whitespace
    const nonMathText = collectNonMathText(tableNode).replace(/\s+/g, ' ').trim();
    if (nonMathText && !/^(?:\(?[0-9a-zA-Z.]+\)?|\[\d+\]|\s)+$/.test(nonMathText)) {
      return [];
    }
  }

  const out: StructuredDocBlock[] = [];
  for (const m of mathNodes) {
    const blk = buildMathBlockFromLatex(extractLatexFromMathNode(m));
    if (blk && (out.length === 0 || out[out.length - 1].mathLatex !== blk.mathLatex)) {
      out.push(blk);
    }
  }
  return out;
}

function collectNonMathText(node: HtmlNode): string {
  if (node.type === 'text') return decodeHtmlEntities(node.text);
  if (ALWAYS_SKIP_TAGS.has(node.tag) || isHiddenNode(node)) return '';
  if (node.tag === 'math' || node.tag === 'annotation' || node.tag === 'annotation-xml') return '';
  return node.children.map((c) => collectNonMathText(c)).join('');
}

function findStandaloneDisplayMath(node: HtmlElementNode): HtmlElementNode | null {
  if (node.tag === 'math' && isDisplayMathNode(node)) return node;
  const cls = (node.attrs.class || '').toLowerCase();
  if (
    cls.includes('mwe-math-element') ||
    cls.includes('ltx_equation') ||
    cls.includes('katex-display') ||
    cls.includes('math-display') ||
    node.tag === 'dd' ||
    node.tag === 'p' ||
    node.tag === 'div'
  ) {
    const maths = findAllElements(node, (el) => el.tag === 'math');
    if (maths.length === 1 && isDisplayMathNode(maths[0])) {
      const outside = collectNonMathText(node).replace(/\s+/g, ' ').trim();
      if (outside.length <= 10 && (!outside || /^[:.,;()[\]0-9\s]+$/.test(outside))) {
        return maths[0];
      }
    }
  }
  return null;
}

function hasDisplayMathDescendant(node: HtmlElementNode): boolean {
  for (const child of node.children) {
    if (child.type === 'element') {
      if (ALWAYS_SKIP_TAGS.has(child.tag) || isHiddenNode(child)) continue;
      if (child.tag === 'math' && isDisplayMathNode(child)) return true;
      if (hasDisplayMathDescendant(child)) return true;
    }
  }
  return false;
}

function collectPlainText(node: HtmlNode, preserveNewlines = false): string {
  if (node.type === 'text') {
    return decodeHtmlEntities(node.text);
  }
  if (ALWAYS_SKIP_TAGS.has(node.tag) || isHiddenNode(node)) return '';
  if (node.tag === 'annotation' || node.tag === 'annotation-xml') return '';
  if (node.tag === 'math') {
    const latex = extractLatexFromMathNode(node);
    if (latex) return latex;
  }
  if (node.tag === 'br') return '\n';
  if (node.tag === 'hr') return '\n\n';
  const parts: string[] = [];
  for (const child of node.children) {
    const t = collectPlainText(child, preserveNewlines);
    if (t) parts.push(t);
  }
  return parts.join('');
}

function wrapMarkdownDelimiter(raw: string, open: string, close: string): string {
  const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!m || !m[2]) return raw;
  const [, lead, core, trail] = m;
  return `${lead}${open}${core}${close}${trail}`;
}

/**
 * Converts inline HTML phrasing nodes into safe lightweight Markdown markers
 * (**bold**, *italic*, `code`, ~~del~~, $math$, [label](https://...)) without emitting raw HTML.
 */
function collectRichInlineText(
  node: HtmlNode,
  baseUrl: string,
  preserveNewlines = false,
  insideLink = false,
): string {
  if (node.type === 'text') {
    return decodeHtmlEntities(node.text);
  }
  if (ALWAYS_SKIP_TAGS.has(node.tag) || isHiddenNode(node)) return '';
  if (node.tag === 'annotation' || node.tag === 'annotation-xml') return '';
  if (node.tag === 'img' || node.tag === 'picture') return '';
  if (node.tag === 'br') return '\n';
  if (node.tag === 'hr') return '\n\n';

  const tag = node.tag;
  if (tag === 'math') {
    const latex = extractLatexFromMathNode(node).replace(/\s*\n\s*/g, ' ').trim();
    if (latex) return `$${latex}$`;
    // Fallback: MathML visual text without <annotation>
    const fallback = collectPlainText(node, false).replace(/\s+/g, ' ').trim();
    return fallback;
  }
  if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
    const codeText = collectPlainText(node, false).replace(/\s+/g, ' ').trim();
    if (!codeText) return '';
    const escaped = codeText.replace(/`/g, "'");
    return `\`${escaped}\``;
  }

  const innerParts: string[] = [];
  for (const child of node.children) {
    const seg = collectRichInlineText(child, baseUrl, preserveNewlines, insideLink || tag === 'a');
    if (seg) innerParts.push(seg);
  }
  const inner = innerParts.join('');
  if (!inner.trim()) return inner;

  if (tag === 'strong' || tag === 'b') {
    if (inner.includes('**')) return inner;
    return wrapMarkdownDelimiter(inner, '**', '**');
  }
  if (tag === 'em' || tag === 'i') {
    if (inner.includes('*')) return inner;
    return wrapMarkdownDelimiter(inner, '*', '*');
  }
  if (tag === 'del' || tag === 's' || tag === 'strike') {
    if (inner.includes('~~')) return inner;
    return wrapMarkdownDelimiter(inner, '~~', '~~');
  }
  if (tag === 'a' && !insideLink) {
    const safeHref = resolveSafeLinkUrl(node.attrs.href || '', baseUrl);
    const label = inner.replace(/\s+/g, ' ').trim();
    if (safeHref && label && label !== safeHref && !label.includes('](')) {
      const safeLabel = label.replace(/\[/g, '(').replace(/\]/g, ')');
      const lead = /^\s/.test(inner) ? ' ' : '';
      const trail = /\s$/.test(inner) ? ' ' : '';
      return `${lead}[${safeLabel}](${safeHref})${trail}`;
    }
    return inner;
  }

  return inner;
}

function normalizeInlineText(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
}

function splitParagraphOnDoubleBreaks(raw: string): string[] {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((chunk) => chunk.replace(/[ \t\n]+/g, ' ').trim())
    .filter((chunk) => chunk.length > 0 && !/^[\s\-_=*•·|]+$/.test(chunk));
}

function shouldSkipSubtree(
  node: HtmlElementNode,
  containerTextLen: number,
  isContainerRoot: boolean,
): boolean {
  if (ALWAYS_SKIP_TAGS.has(node.tag)) return true;
  if (!isContainerRoot && isHiddenNode(node)) return true;
  if (isContainerRoot) return false;

  if (isWeChatContentNode(node)) return false;

  const tag = node.tag;
  const hint = getCombinedHint(node);
  const nodeTextLen = getRawTextLength(node, true);

  if (tag === 'nav' || tag === 'footer' || tag === 'aside') {
    if (containerTextLen > 0 && nodeTextLen >= 1200 && nodeTextLen / containerTextLen > 0.5) {
      return false;
    }
    return true;
  }

  if (tag === 'form') {
    if (nodeTextLen >= 500 && (containerTextLen === 0 || nodeTextLen / containerTextLen > 0.35)) {
      return false;
    }
    return true;
  }

  if (tag === 'header') {
    const hasH1 = findFirstByTag(node, 'h1') !== null;
    if (hasH1) return false;
    const linkLen = getLinkTextLength(node);
    if (nodeTextLen < 400 || (nodeTextLen > 0 && linkLen / nodeTextLen > 0.45)) {
      return true;
    }
  }

  if (
    hint &&
    STRICT_BOILERPLATE_HINT_RE.test(hint) &&
    (containerTextLen === 0 || nodeTextLen / containerTextLen < 0.35)
  ) {
    return true;
  }

  if (
    hint &&
    NEGATIVE_BOILERPLATE_HINT_RE.test(hint) &&
    !POSITIVE_CONTENT_HINT_RE.test(hint) &&
    (containerTextLen === 0 || nodeTextLen / containerTextLen < 0.35)
  ) {
    return true;
  }

  return false;
}

function hasBlockDescendant(node: HtmlElementNode): boolean {
  for (const child of node.children) {
    if (child.type === 'element') {
      if (ALWAYS_SKIP_TAGS.has(child.tag) || isHiddenNode(child)) continue;
      if (BLOCK_ELEMENT_TAGS.has(child.tag)) return true;
      if (hasBlockDescendant(child)) return true;
    }
  }
  return false;
}

function hasImageDescendant(node: HtmlElementNode): boolean {
  for (const child of node.children) {
    if (child.type === 'element') {
      if (ALWAYS_SKIP_TAGS.has(child.tag) || isHiddenNode(child)) continue;
      if (child.tag === 'img' || child.tag === 'picture') return true;
      if (hasImageDescendant(child)) return true;
    }
  }
  return false;
}

function findFirstByTag(node: HtmlElementNode, tagName: string): HtmlElementNode | null {
  if (node.tag === tagName) return node;
  for (const child of node.children) {
    if (child.type === 'element') {
      const found = findFirstByTag(child, tagName);
      if (found) return found;
    }
  }
  return null;
}

function findAllElements(
  node: HtmlElementNode,
  predicate: (el: HtmlElementNode) => boolean,
  out: HtmlElementNode[] = [],
): HtmlElementNode[] {
  if (predicate(node)) out.push(node);
  for (const child of node.children) {
    if (child.type === 'element') {
      findAllElements(child, predicate, out);
    }
  }
  return out;
}

function detectCellAlign(cell: HtmlElementNode): TableAlign {
  const alignAttr = (cell.attrs.align || '').toLowerCase();
  if (alignAttr === 'center' || alignAttr === 'right' || alignAttr === 'left') return alignAttr;
  const style = (cell.attrs.style || '').toLowerCase();
  const m = style.match(/text-align\s*:\s*(left|center|right)/);
  if (m) return m[1] as TableAlign;
  return 'left';
}

function extractHtmlTableBlock(
  tableNode: HtmlElementNode,
  baseUrl: string,
): StructuredDocBlock | null {
  // Collect direct rows (not descending into nested tables)
  const trNodes: Array<{ tr: HtmlElementNode; inThead: boolean }> = [];
  const collectRows = (node: HtmlElementNode, inThead: boolean) => {
    for (const child of node.children) {
      if (child.type !== 'element') continue;
      if (ALWAYS_SKIP_TAGS.has(child.tag) || isHiddenNode(child)) continue;
      if (child.tag === 'table') continue; // skip nested tables
      if (child.tag === 'tr') {
        trNodes.push({ tr: child, inThead });
      } else if (child.tag === 'thead') {
        collectRows(child, true);
      } else if (child.tag === 'tbody' || child.tag === 'tfoot') {
        collectRows(child, false);
      }
    }
  };
  collectRows(tableNode, false);
  if (trNodes.length === 0) return null;

  const rawRows: string[][] = [];
  const rawSpans: Array<Array<{ colSpan: number; rowSpan: number; merged?: boolean }>> = [];
  const aligns: TableAlign[] = [];
  let firstRowIsHeader = false;
  let totalThCount = 0;
  let hasAnyMerge = false;
  let hasNestedTableOrMultiParaCell = false;
  let maxCellLength = 0;
  let totalTableChars = 0;

  // Track occupied slots from vertical rowspans originating in earlier rows
  const occupied = new Map<string, boolean>();
  const slotKey = (r: number, c: number) => `${r}:${c}`;

  trNodes.forEach(({ tr, inThead }, rowIdx) => {
    const cells: string[] = [];
    const spans: Array<{ colSpan: number; rowSpan: number; merged?: boolean }> = [];
    let thCount = 0;
    let totalCells = 0;
    let colCursor = 0;

    const advancePastOccupied = () => {
      while (occupied.get(slotKey(rowIdx, colCursor))) {
        cells.push('');
        spans.push({ colSpan: 1, rowSpan: 1, merged: true });
        colCursor++;
      }
    };

    for (const child of tr.children) {
      if (child.type !== 'element') continue;
      if (child.tag !== 'td' && child.tag !== 'th') continue;
      advancePastOccupied();
      totalCells++;
      if (child.tag === 'th') {
        thCount++;
        totalThCount++;
      }
      if (!hasNestedTableOrMultiParaCell) {
        if (findFirstByTag(child, 'table') !== null) {
          hasNestedTableOrMultiParaCell = true;
        } else {
          const pCount = findAllElements(child, (el) => el.tag === 'p' || /^h[1-6]$/.test(el.tag)).length;
          const brCount = findAllElements(child, (el) => el.tag === 'br').length;
          if (pCount >= 2 || brCount >= 3) {
            hasNestedTableOrMultiParaCell = true;
          }
        }
      }
      const cellText = normalizeInlineText(collectRichInlineText(child, baseUrl, false));
      maxCellLength = Math.max(maxCellLength, cellText.length);
      totalTableChars += cellText.length;
      const colSpan = Math.min(12, Math.max(1, parsePositiveIntAttr(child.attrs.colspan) || 1));
      const rowSpan = Math.min(24, Math.max(1, parsePositiveIntAttr(child.attrs.rowspan) || 1));
      if (colSpan > 1 || rowSpan > 1) hasAnyMerge = true;

      if (rowIdx === 0 && aligns.length === cells.length) {
        aligns.push(detectCellAlign(child));
      }
      cells.push(cellText);
      spans.push({ colSpan, rowSpan });

      // Mark subsequent columns covered by colSpan
      for (let dc = 1; dc < colSpan; dc++) {
        cells.push('');
        spans.push({ colSpan: 1, rowSpan: 1, merged: true });
      }
      // Mark subsequent rows covered by rowSpan
      if (rowSpan > 1) {
        for (let dr = 1; dr < rowSpan; dr++) {
          for (let dc = 0; dc < colSpan; dc++) {
            occupied.set(slotKey(rowIdx + dr, colCursor + dc), true);
          }
        }
      }
      colCursor += colSpan;
    }
    advancePastOccupied();

    if (cells.some((c) => c.length > 0) || spans.some((s) => s.merged)) {
      if (rowIdx === 0 && (inThead || (totalCells > 0 && thCount >= Math.ceil(totalCells / 2)))) {
        firstRowIsHeader = true;
      }
      rawRows.push(cells);
      rawSpans.push(spans);
    }
  });

  if (rawRows.length === 0) return null;
  const maxCols = rawRows.reduce((m, r) => Math.max(m, r.length), 0);
  // Single-column layout wrapper table (not a real data table) -> let caller descend normally
  if (maxCols <= 1 && rawRows.length <= 2) return null;

  // Classic HTML layout wrapper table detection (e.g. Paul Graham essays, 90s 2-column table layouts):
  // If a table has no <th>/<thead> headers AND contains nested tables, multi-paragraph cells, or giant prose blocks,
  // unwrap it so all article paragraphs are extracted cleanly instead of collapsing into 1 giant table block.
  const isLikelyLayoutTable =
    !firstRowIsHeader &&
    totalThCount === 0 &&
    (hasNestedTableOrMultiParaCell ||
      maxCellLength > 600 ||
      (rawRows.length <= 2 && totalTableChars > 400));
  if (isLikelyLayoutTable) return null;

  const normalizedRows = rawRows.map((r) => {
    const padded = r.slice(0, maxCols);
    while (padded.length < maxCols) padded.push('');
    return padded;
  });
  const normalizedSpans = rawSpans.map((r) => {
    const padded = r.slice(0, maxCols);
    while (padded.length < maxCols) padded.push({ colSpan: 1, rowSpan: 1 });
    return padded;
  });
  // Clamp rowSpan so it never overflows the table's final row count
  for (let r = 0; r < normalizedSpans.length; r++) {
    for (let c = 0; c < maxCols; c++) {
      const sp = normalizedSpans[r][c];
      if (!sp.merged && sp.rowSpan > normalizedSpans.length - r) {
        sp.rowSpan = Math.max(1, normalizedSpans.length - r);
      }
    }
  }
  while (aligns.length < maxCols) aligns.push('left');

  return {
    kind: 'table',
    tableRows: normalizedRows,
    tableAligns: aligns.slice(0, maxCols),
    tableHasHeader: firstRowIsHeader || normalizedRows.length >= 2,
    ...(hasAnyMerge ? { tableCellSpans: normalizedSpans } : {}),
    text: normalizedRows.map((r) => r.join(' | ')).join('\n'),
  };
}

function extractBlocksFromTreeNode(
  rootNode: HtmlElementNode,
  baseUrl = '',
): StructuredDocBlock[] {
  const blocks: StructuredDocBlock[] = [];
  const containerTextLen = getRawTextLength(rootNode, true);

  const pushParagraphChunks = (raw: string, kind: 'paragraph' | 'blockquote' = 'paragraph') => {
    const chunks = splitParagraphOnDoubleBreaks(raw);
    for (const chunk of chunks) {
      if (chunk.length < 2) continue;
      if (kind === 'blockquote' && chunk.length < 3) continue;
      blocks.push({ kind, text: chunk });
    }
  };

  const walk = (node: HtmlElementNode, isRoot: boolean, insideBlockquote = false) => {
    if (shouldSkipSubtree(node, containerTextLen, isRoot)) return;

    const tag = node.tag;

    if (tag === 'pre') {
      const rawCode = collectPlainText(node, true)
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (rawCode.length < 2) return;
      const codeChild = findFirstByTag(node, 'code');
      const cls = `${node.attrs.class || ''} ${codeChild?.attrs.class || ''}`;
      const langMatch = /language-([a-z0-9_+-]+)/i.exec(cls);
      blocks.push({
        kind: 'code',
        text: rawCode,
        codeLang: langMatch?.[1] || '',
        skipTranslation: true,
      });
      return;
    }

    if (tag === 'figure') {
      const figcaptionNode = findFirstByTag(node, 'figcaption');
      const captionText = figcaptionNode
        ? normalizeInlineText(collectRichInlineText(figcaptionNode, baseUrl, false))
        : '';
      const imgOrPic = findFirstByTag(node, 'picture') || findFirstByTag(node, 'img');
      if (imgOrPic) {
        const imgBlock = extractImageFromElement(imgOrPic, baseUrl, captionText);
        if (imgBlock) {
          blocks.push(imgBlock);
          return;
        }
      }
      // Figure without usable image (e.g. code/table figure): walk children normally
      walkContainerChildren(node, insideBlockquote);
      return;
    }

    if (tag === 'img' || tag === 'picture') {
      const imgBlock = extractImageFromElement(node, baseUrl);
      if (imgBlock) blocks.push(imgBlock);
      return;
    }

    if (tag === 'table') {
      const mathBlocks = extractMathBlocksFromEquationTable(node);
      if (mathBlocks.length > 0) {
        blocks.push(...mathBlocks);
        return;
      }
      const tableBlock = extractHtmlTableBlock(node, baseUrl);
      if (tableBlock) {
        blocks.push(tableBlock);
        return;
      }
      // Layout table fallback: walk children so no article content is lost
      walkContainerChildren(node, insideBlockquote);
      return;
    }

    if (tag === 'math' && isDisplayMathNode(node)) {
      const mathBlock = buildMathBlockFromLatex(extractLatexFromMathNode(node));
      if (mathBlock) blocks.push(mathBlock);
      return;
    }

    if (/^h[1-6]$/.test(tag)) {
      const text = normalizeInlineText(collectPlainText(node, false));
      if (!text || /^[\s\-_=*•·|]+$/.test(text)) return;
      const level = Math.min(6, Math.max(1, Number(tag.slice(1)) || 2));
      blocks.push({
        kind: 'heading',
        headingLevel: level,
        text,
      });
      return;
    }

    if (tag === 'blockquote') {
      if (hasBlockDescendant(node) || hasImageDescendant(node)) {
        for (const child of node.children) {
          if (child.type === 'element') {
            walk(child, false, true);
          } else {
            const t = normalizeInlineText(decodeHtmlEntities(child.text));
            if (t.length >= 3) {
              blocks.push({ kind: 'blockquote', text: t });
            }
          }
        }
      } else {
        pushParagraphChunks(collectRichInlineText(node, baseUrl, true), 'blockquote');
      }
      return;
    }

    if (tag === 'li') {
      let inlineBuf = '';
      const flushLiBuf = () => {
        const cleaned = normalizeInlineText(inlineBuf);
        inlineBuf = '';
        if (cleaned.length >= 2 && !/^[\s\-_=*•·|]+$/.test(cleaned)) {
          blocks.push({
            kind: insideBlockquote ? 'blockquote' : 'list-item',
            ...(insideBlockquote ? {} : { listMarker: '•' }),
            text: cleaned,
          });
        }
      };

      for (const child of node.children) {
        if (child.type === 'text') {
          inlineBuf += decodeHtmlEntities(child.text);
        } else if (ALWAYS_SKIP_TAGS.has(child.tag) || isHiddenNode(child)) {
          continue;
        } else if (
          child.tag === 'ul' ||
          child.tag === 'ol' ||
          child.tag === 'pre' ||
          child.tag === 'blockquote' ||
          child.tag === 'table' ||
          child.tag === 'figure' ||
          child.tag === 'img' ||
          child.tag === 'picture'
        ) {
          flushLiBuf();
          walk(child, false, insideBlockquote);
        } else if (child.tag === 'p' || child.tag === 'div') {
          if (hasBlockDescendant(child) || hasImageDescendant(child)) {
            flushLiBuf();
            walk(child, false, insideBlockquote);
          } else {
            const seg = normalizeInlineText(collectRichInlineText(child, baseUrl, false));
            if (seg) inlineBuf += (inlineBuf ? ' ' : '') + seg;
          }
        } else if (child.tag === 'br') {
          inlineBuf += ' ';
        } else {
          inlineBuf += collectRichInlineText(child, baseUrl, false);
        }
      }
      flushLiBuf();
      return;
    }

    if (tag === 'p' || tag === 'dt' || tag === 'dd' || tag === 'figcaption' || tag === 'summary') {
      const standaloneMath = findStandaloneDisplayMath(node);
      if (standaloneMath) {
        const mathBlock = buildMathBlockFromLatex(extractLatexFromMathNode(standaloneMath));
        if (mathBlock) {
          blocks.push(mathBlock);
          return;
        }
      }
      if (hasBlockDescendant(node) || hasImageDescendant(node) || hasDisplayMathDescendant(node)) {
        walkContainerChildren(node, insideBlockquote);
      } else {
        pushParagraphChunks(
          collectRichInlineText(node, baseUrl, true),
          insideBlockquote ? 'blockquote' : 'paragraph',
        );
      }
      return;
    }

    const standaloneMath = findStandaloneDisplayMath(node);
    if (standaloneMath) {
      const mathBlock = buildMathBlockFromLatex(extractLatexFromMathNode(standaloneMath));
      if (mathBlock) {
        blocks.push(mathBlock);
        return;
      }
    }

    walkContainerChildren(node, insideBlockquote);
  };

  const walkContainerChildren = (node: HtmlElementNode, insideBlockquote: boolean) => {
    let inlineBuf = '';
    const flushInlineBuf = () => {
      if (!inlineBuf) return;
      const raw = inlineBuf;
      inlineBuf = '';
      pushParagraphChunks(raw, insideBlockquote ? 'blockquote' : 'paragraph');
    };

    for (const child of node.children) {
      if (child.type === 'text') {
        inlineBuf += decodeHtmlEntities(child.text);
      } else if (ALWAYS_SKIP_TAGS.has(child.tag) || isHiddenNode(child)) {
        continue;
      } else if (child.tag === 'br') {
        inlineBuf += '\n';
      } else if (child.tag === 'hr') {
        flushInlineBuf();
        blocks.push({ kind: 'hr', text: '---', skipTranslation: true });
      } else if (child.tag === 'img' || child.tag === 'picture') {
        flushInlineBuf();
        const imgBlock = extractImageFromElement(child, baseUrl);
        if (imgBlock) blocks.push(imgBlock);
      } else if (child.tag === 'math' && isDisplayMathNode(child)) {
        flushInlineBuf();
        const mathBlock = buildMathBlockFromLatex(extractLatexFromMathNode(child));
        if (mathBlock) blocks.push(mathBlock);
      } else if (BLOCK_ELEMENT_TAGS.has(child.tag)) {
        flushInlineBuf();
        walk(child, false, insideBlockquote);
      } else {
        const standaloneChildMath = findStandaloneDisplayMath(child);
        if (standaloneChildMath) {
          flushInlineBuf();
          const mathBlock = buildMathBlockFromLatex(extractLatexFromMathNode(standaloneChildMath));
          if (mathBlock) blocks.push(mathBlock);
        } else if (hasBlockDescendant(child) || hasImageDescendant(child) || hasDisplayMathDescendant(child)) {
          flushInlineBuf();
          walkContainerChildren(child, insideBlockquote);
        } else {
          inlineBuf += collectRichInlineText(child, baseUrl, true);
        }
      }
    }
    flushInlineBuf();
  };

  walk(rootNode, true, false);

  // Deduplicate adjacent identical blocks (compare imageSrc for images so two captionless images aren't merged!)
  const deduped: StructuredDocBlock[] = [];
  for (const b of blocks) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.kind === b.kind) {
      if (b.kind === 'image' && prev.imageSrc === b.imageSrc) continue;
      if (b.kind !== 'image' && prev.text === b.text) continue;
    }
    deduped.push(b);
  }
  return deduped;
}

/**
 * Extracts clean rich-media structured blocks (headings, paragraphs, images+captions,
 * native tables, list items, quotes, code) from an HTML/XHTML fragment without DOM APIs.
 */
export function extractStructuredBlocksFromHtml(
  htmlFragment: string,
  sourceUrl = '',
): StructuredDocBlock[] {
  const tree = parseHtmlTree(htmlFragment);
  return extractBlocksFromTreeNode(tree, sourceUrl);
}

// ============================================================================
// JSON-LD Article Fallback Extractor
// ============================================================================

function extractJsonLdArticleBody(tree: HtmlElementNode): {
  articleBody: string;
  headline: string;
  author: string;
} {
  let bestBody = '';
  let headline = '';
  let author = '';

  const scripts = findAllElements(
    tree,
    (el) => el.tag === 'script' && (el.attrs.type || '').toLowerCase().includes('ld+json'),
  );

  const inspectObj = (obj: unknown) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) inspectObj(item);
      return;
    }
    const rec = obj as Record<string, unknown>;
    if (typeof rec.articleBody === 'string' && rec.articleBody.trim().length > bestBody.length) {
      bestBody = rec.articleBody.trim();
    }
    if (!headline && typeof rec.headline === 'string' && rec.headline.trim()) {
      headline = rec.headline.trim();
    }
    if (!author && rec.author) {
      if (typeof rec.author === 'string') {
        author = rec.author.trim();
      } else if (Array.isArray(rec.author)) {
        const first = rec.author[0] as Record<string, unknown> | string | undefined;
        if (typeof first === 'string') author = first.trim();
        else if (first && typeof first.name === 'string') author = first.name.trim();
      } else if (typeof rec.author === 'object' && typeof (rec.author as Record<string, unknown>).name === 'string') {
        author = String((rec.author as Record<string, unknown>).name).trim();
      }
    }
    if (rec['@graph']) inspectObj(rec['@graph']);
    if (rec.mainEntity) inspectObj(rec.mainEntity);
  };

  for (const script of scripts) {
    const raw = script.children.map((c) => (c.type === 'text' ? c.text : '')).join('').trim();
    if (!raw) continue;
    try {
      inspectObj(JSON.parse(raw));
    } catch {
      // ignore malformed JSON-LD
    }
  }

  return {
    articleBody: decodeHtmlEntities(bestBody),
    headline: decodeHtmlEntities(headline),
    author: decodeHtmlEntities(author),
  };
}

function splitArticleBodyToBlocks(articleBody: string): StructuredDocBlock[] {
  const normalized = articleBody.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  let rawParagraphs = normalized
    .split(/\n{2,}/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 2);
  if (rawParagraphs.length <= 1 && normalized.includes('\n')) {
    rawParagraphs = normalized
      .split(/\n+/)
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter((s) => s.length >= 2);
  }
  return rawParagraphs.map((text) => ({ kind: 'paragraph' as const, text }));
}

// ============================================================================
// Main Article Extractor (Balanced Container Scoring + Anti-Truncation Guards)
// ============================================================================

const EXPLICIT_ARTICLE_BODY_RE =
  /(?:^|[\s_-])(js_content|rich_media_content|markdown-body|article-content|article-body|article__body|post-content|post-body|entry-content|story-body|rich-text|post-richtext|prose|content-body|reader-content)(?:$|[\s_-])/i;

function isExplicitArticleBodyContainer(el: HtmlElementNode): boolean {
  if ((el.attrs.itemprop || '').toLowerCase() === 'articlebody') return true;
  if ((el.attrs.id || '').toLowerCase() === 'js_content') return true;
  const combined = `${el.attrs.id || ''} ${el.attrs.class || ''}`;
  return EXPLICIT_ARTICLE_BODY_RE.test(combined);
}

function scoreExtractedBlocks(blocks: StructuredDocBlock[], node: HtmlElementNode): {
  chars: number;
  score: number;
} {
  let chars = 0;
  let proseChars = 0;
  for (const b of blocks) {
    if (b.kind === 'image') continue;
    chars += b.text.length;
    if (b.kind === 'paragraph' || b.kind === 'blockquote' || b.kind === 'heading') {
      proseChars += b.text.length;
    }
  }
  if (chars === 0) return { chars: 0, score: 0 };
  const rawLen = Math.max(1, getRawTextLength(node, true));
  const linkLen = getLinkTextLength(node);
  const linkDensity = Math.min(1, linkLen / rawLen);
  const densityMultiplier = linkDensity > 0.72 ? 0.35 : linkDensity > 0.55 ? 0.7 : 1;
  const score = (proseChars * 1.15 + (chars - proseChars) * 0.85) * densityMultiplier;
  return { chars, score };
}

function collectTopLevelByTag(
  node: HtmlElementNode,
  tagName: string,
  out: HtmlElementNode[] = [],
): HtmlElementNode[] {
  if (ALWAYS_SKIP_TAGS.has(node.tag) || isHiddenNode(node)) return out;
  if (node.tag === tagName) {
    out.push(node);
    return out;
  }
  for (const child of node.children) {
    if (child.type === 'element') {
      collectTopLevelByTag(child, tagName, out);
    }
  }
  return out;
}

/**
 * Extracts readable rich-media main article content from raw webpage HTML.
 */
export function extractArticleFromHtml(
  rawHtml: string,
  sourceUrl = '',
): ExtractedWebArticle {
  const html = String(rawHtml || '');
  const tree = parseHtmlTree(html);

  const metas = findAllElements(tree, (el) => el.tag === 'meta');
  const getMeta = (attrKey: 'property' | 'name', attrVal: string): string => {
    const target = attrVal.toLowerCase();
    for (const m of metas) {
      if ((m.attrs[attrKey] || '').toLowerCase() === target && m.attrs.content) {
        return m.attrs.content.trim();
      }
    }
    return '';
  };

  const ogTitle = getMeta('property', 'og:title') || getMeta('name', 'twitter:title');
  const ogSiteName = getMeta('property', 'og:site_name');
  const metaAuthor = getMeta('name', 'author') || getMeta('property', 'article:author');
  const titleEl = findFirstByTag(tree, 'title');
  const docTitle = titleEl ? normalizeInlineText(collectPlainText(titleEl, false)) : '';

  const jsonLd = extractJsonLdArticleBody(tree);

  let hostname = '';
  if (sourceUrl) {
    try {
      hostname = new URL(sourceUrl).hostname.replace(/^www\./, '');
    } catch {
      hostname = '';
    }
  }

  const bodyNode = findFirstByTag(tree, 'body') || tree;
  const bodyBlocks = extractBlocksFromTreeNode(bodyNode, sourceUrl);
  const bodyStats = scoreExtractedBlocks(bodyBlocks, bodyNode);

  const explicitBodies = findAllElements(bodyNode, (el) => isExplicitArticleBodyContainer(el));
  const topArticles = collectTopLevelByTag(bodyNode, 'article');
  const allMains = findAllElements(
    bodyNode,
    (el) => el.tag === 'main' || (el.attrs.role || '').toLowerCase() === 'main',
  );

  interface CandidateResult {
    blocks: StructuredDocBlock[];
    chars: number;
    score: number;
    priority: number;
  }

  const evaluated: CandidateResult[] = [];
  const seenNodes = new Set<HtmlElementNode>();
  const addCandidate = (el: HtmlElementNode, priority: number) => {
    if (seenNodes.has(el)) return;
    seenNodes.add(el);
    const blks = extractBlocksFromTreeNode(el, sourceUrl);
    const { chars, score } = scoreExtractedBlocks(blks, el);
    if (chars >= 120) {
      evaluated.push({ blocks: blks, chars, score, priority });
    }
  };

  for (const el of explicitBodies) addCandidate(el, 3);
  for (const el of topArticles) addCandidate(el, 2);
  for (const el of allMains) addCandidate(el, 1);

  if (topArticles.length >= 2) {
    const combinedBlocks: StructuredDocBlock[] = [];
    let combinedChars = 0;
    for (const art of topArticles) {
      const blks = extractBlocksFromTreeNode(art, sourceUrl);
      const { chars } = scoreExtractedBlocks(blks, art);
      if (chars >= 80) {
        combinedBlocks.push(...blks);
        combinedChars += chars;
      }
    }
    const maxSingleArticleChars = Math.max(
      0,
      ...topArticles.map((art) => scoreExtractedBlocks(extractBlocksFromTreeNode(art, sourceUrl), art).chars),
    );
    if (combinedChars > maxSingleArticleChars * 1.35 && combinedChars >= 240) {
      evaluated.push({
        blocks: combinedBlocks,
        chars: combinedChars,
        score: combinedChars * 1.05,
        priority: 2,
      });
    }
  }

  let chosenBlocks = bodyBlocks;
  let chosenChars = bodyStats.chars;

  if (evaluated.length > 0) {
    evaluated.sort((a, b) => {
      if (Math.abs(b.score - a.score) > Math.max(a.score, b.score) * 0.15) {
        return b.score - a.score;
      }
      return b.priority - a.priority;
    });

    const best = evaluated[0];
    const coverageRatio = bodyStats.chars > 0 ? best.chars / bodyStats.chars : 1;
    const minCoverage = best.priority >= 3 ? 0.3 : 0.45;
    const remainderChars = Math.max(0, bodyStats.chars - best.chars);

    if (best.chars >= 200 && (coverageRatio >= minCoverage || remainderChars < 1200)) {
      chosenBlocks = best.blocks;
      chosenChars = best.chars;
    }
  }

  if (jsonLd.articleBody.length >= 400 && chosenChars < jsonLd.articleBody.length * 0.55) {
    const jsonBlocks = splitArticleBodyToBlocks(jsonLd.articleBody);
    if (jsonBlocks.length > 0) {
      chosenBlocks = jsonBlocks;
      chosenChars = jsonLd.articleBody.length;
    }
  }

  const firstH1 =
    chosenBlocks.find((b) => b.kind === 'heading' && b.headingLevel === 1)?.text ||
    bodyBlocks.find((b) => b.kind === 'heading' && b.headingLevel === 1)?.text ||
    '';
  const title = decodeHtmlEntities(
    ogTitle || jsonLd.headline || firstH1 || docTitle || hostname || '网页精读文章',
  ).trim();

  const finalBlocks =
    title && chosenBlocks.length > 0 && chosenBlocks[0]?.text !== title
      ? [{ kind: 'heading' as const, headingLevel: 1, text: title }, ...chosenBlocks]
      : chosenBlocks;

  return {
    title,
    author: decodeHtmlEntities(metaAuthor || jsonLd.author).trim(),
    siteName: decodeHtmlEntities(ogSiteName || hostname).trim(),
    sourceUrl,
    blocks: finalBlocks,
  };
}

/**
 * Classifies whether a PDF page appears to be a scanned / image-only page
 * eligible for on-demand multimodal AI OCR.
 */
export function detectScannedPdfPage(params: {
  pageNumber: number;
  extractedChars: number;
  imageOpCount: number;
}): ScannedPdfPageInfo {
  const chars = Math.max(0, Math.floor(params.extractedChars));
  const images = Math.max(0, Math.floor(params.imageOpCount));
  const isScanned = (chars < 45 && images > 0) || chars < 12;
  return {
    pageNumber: params.pageNumber,
    extractedChars: chars,
    imageOpCount: images,
    isScanned,
  };
}
