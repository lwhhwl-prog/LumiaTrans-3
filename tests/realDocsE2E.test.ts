import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildParsedDocumentFromArticle,
  loadPdfJs,
  mergeOcrBlocksIntoDocument,
  parseDocxBuffer,
  parseMarkdownText,
  parsePdfBuffer,
} from '../src/lib/docParser';
import { extractArticleFromHtml } from '../src/shared/doc/epubAndArticle';
import {
  applyManualTranslationEdit,
  buildHeadingTocItems,
  buildOcrTextLayerSpans,
  flattenPdfOutlineToToc,
  restoreOriginalTranslation,
} from '../src/shared/doc/readerEnhancements';
import {
  exportDocxInPlace,
  exportFreshDocx,
  exportMarkdownText,
  exportStandaloneHtml,
} from '../src/shared/export/index';

const ROOT = path.resolve(__dirname, '..');

const NODE_PDF_WORKER_URL = pathToFileURL(
  path.resolve(ROOT, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'),
).href;

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_BYTES = Buffer.from(TINY_PNG_BASE64, 'base64');

// Lightweight XML DOMParser & XMLSerializer for Node Vitest environment
interface MiniNode {
  nodeType: number;
  tagName: string;
  localName: string;
  attrs: Record<string, string>;
  childNodes: MiniNode[];
  parentNode: MiniNode | null;
  textData: string;
  readonly children: MiniNode[];
  textContent: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, val: string): void;
  setAttributeNS(_ns: string | null, name: string, val: string): void;
  appendChild(child: MiniNode): MiniNode;
  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode;
  removeChild(child: MiniNode): MiniNode;
  cloneNode(deep?: boolean): MiniNode;
  getElementsByTagName(name: string): MiniNode[];
  getElementsByTagNameNS(_ns: string, local: string): MiniNode[];
}

function makeMiniNode(nodeType: number, tagName: string, textData = ''): MiniNode {
  const localName = tagName.includes(':') ? tagName.split(':')[1] : tagName;
  const node: MiniNode = {
    nodeType,
    tagName,
    localName,
    attrs: {},
    childNodes: [],
    parentNode: null,
    textData,
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    },
    get textContent() {
      if (this.nodeType === 3) return this.textData;
      return this.childNodes.map((c) => c.textContent).join('');
    },
    set textContent(val: string) {
      if (this.nodeType === 3) {
        this.textData = String(val ?? '');
        return;
      }
      this.childNodes = [];
      if (val) {
        const t = makeMiniNode(3, '#text', String(val));
        t.parentNode = this;
        this.childNodes.push(t);
      }
    },
    getAttribute(name: string) {
      if (name in this.attrs) return this.attrs[name];
      const suffix = name.includes(':') ? name.split(':')[1] : name;
      for (const [k, v] of Object.entries(this.attrs)) {
        if (k === name || k.endsWith(`:${suffix}`)) return v;
      }
      return null;
    },
    setAttribute(name: string, val: string) {
      this.attrs[name] = String(val);
    },
    setAttributeNS(_ns: string | null, name: string, val: string) {
      this.attrs[name] = String(val);
    },
    appendChild(child: MiniNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    },
    insertBefore(child: MiniNode, ref: MiniNode | null) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx === -1) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    },
    removeChild(child: MiniNode) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    cloneNode(deep = false) {
      const clone = makeMiniNode(this.nodeType, this.tagName, this.textData);
      clone.attrs = { ...this.attrs };
      if (deep) {
        for (const ch of this.childNodes) clone.appendChild(ch.cloneNode(true));
      }
      return clone;
    },
    getElementsByTagName(name: string) {
      const res: MiniNode[] = [];
      const walk = (n: MiniNode) => {
        for (const ch of n.childNodes) {
          if (ch.nodeType === 1) {
            if (name === '*' || ch.tagName === name || ch.localName === name) res.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return res;
    },
    getElementsByTagNameNS(_ns: string, local: string) {
      const res: MiniNode[] = [];
      const walk = (n: MiniNode) => {
        for (const ch of n.childNodes) {
          if (ch.nodeType === 1) {
            if (local === '*' || ch.localName === local) res.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return res;
    },
  };
  return node;
}

function parseMiniXml(xml: string) {
  const root = makeMiniNode(9, '#document');
  const stack: MiniNode[] = [root];
  const tokenRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(xml)) !== null) {
    if (m[1]) {
      if (stack.length > 1) stack.pop();
    } else if (m[2]) {
      const el = makeMiniNode(1, m[2]);
      const attrStr = m[3] || '';
      const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrStr)) !== null) {
        el.attrs[am[1]] = am[2];
      }
      stack[stack.length - 1].appendChild(el);
      if (!m[4]) stack.push(el);
    } else if (m[5]) {
      const t = makeMiniNode(3, '#text', m[5]);
      stack[stack.length - 1].appendChild(t);
    }
  }
  return {
    documentElement: root.children[0] || root,
    getElementsByTagName: (name: string) => root.getElementsByTagName(name),
    getElementsByTagNameNS: (ns: string, local: string) => root.getElementsByTagNameNS(ns, local),
    createElementNS: (_ns: string, tag: string) => makeMiniNode(1, tag),
  };
}

function serializeMiniXml(doc: { documentElement?: MiniNode } | MiniNode): string {
  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const render = (n: MiniNode): string => {
    if (n.nodeType === 3) return escapeXml(n.textData);
    const attrs = Object.entries(n.attrs)
      .map(([k, v]) => ` ${k}="${escapeXml(v)}"`)
      .join('');
    if (n.childNodes.length === 0) return `<${n.tagName}${attrs}/>`;
    return `<${n.tagName}${attrs}>${n.childNodes.map(render).join('')}</${n.tagName}>`;
  };
  const target = 'documentElement' in doc && doc.documentElement ? doc.documentElement : (doc as MiniNode);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${render(target)}`;
}

class MiniDOMParser {
  parseFromString(str: string) {
    return parseMiniXml(str);
  }
}

class MiniXMLSerializer {
  serializeToString(doc: { documentElement?: MiniNode } | MiniNode) {
    return serializeMiniXml(doc);
  }
}

const origDOMParser = globalThis.DOMParser;
const origXMLSerializer = globalThis.XMLSerializer;

beforeAll(async () => {
  const pdfjs = await loadPdfJs();
  pdfjs.GlobalWorkerOptions.workerSrc = NODE_PDF_WORKER_URL;
  (globalThis as Record<string, unknown>).DOMParser = MiniDOMParser;
  (globalThis as Record<string, unknown>).XMLSerializer = MiniXMLSerializer;
});

afterAll(() => {
  if (origDOMParser === undefined) delete (globalThis as Record<string, unknown>).DOMParser;
  else globalThis.DOMParser = origDOMParser;
  if (origXMLSerializer === undefined) delete (globalThis as Record<string, unknown>).XMLSerializer;
  else globalThis.XMLSerializer = origXMLSerializer;
});

function escapePdfString(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Builds a valid multi-page binary PDF with optional embedded /Outlines bookmark tree
 * and optional blank/scanned pages (zero text operators).
 */
function buildRealPdfWithOutlines(
  pagesSpec: Array<{ lines: string[]; outlineTitle?: string; childOutlineTitle?: string }>,
): ArrayBuffer {
  const objects: string[] = [];
  objects.push('');
  objects.push('');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const pageObjNums: number[] = [];
  for (const page of pagesSpec) {
    const contentOps =
      page.lines.length > 0
        ? page.lines
            .map(
              (line, idx) =>
                `BT /F1 ${idx === 0 ? 18 : 12} Tf 72 ${720 - idx * 28} Td (${escapePdfString(line)}) Tj ET`,
            )
            .join('\n')
        : 'q 0.95 0.95 0.95 rg 40 40 532 712 re f Q';
    const contentObjNum = objects.length + 1;
    objects.push(`<< /Length ${Buffer.byteLength(contentOps, 'utf8')} >>\nstream\n${contentOps}\nendstream`);

    const pageObjNum = objects.length + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >>`,
    );
    pageObjNums.push(pageObjNum);
  }

  const outlineEntries = pagesSpec
    .map((p, idx) => ({ ...p, pageObjNum: pageObjNums[idx] }))
    .filter((p) => Boolean(p.outlineTitle));

  let outlinesRootNum = 0;
  if (outlineEntries.length > 0) {
    outlinesRootNum = objects.length + 1;
    objects.push('');

    const topItemNums: number[] = [];
    for (const entry of outlineEntries) {
      const itemNum = objects.length + 1;
      topItemNums.push(itemNum);
      objects.push('');
      if (entry.childOutlineTitle) {
        const childNum = objects.length + 1;
        objects.push(
          `<< /Title (${escapePdfString(entry.childOutlineTitle)}) /Parent ${itemNum} 0 R /Dest [${entry.pageObjNum} 0 R /Fit] >>`,
        );
        (entry as { _childNum?: number })._childNum = childNum;
      }
    }

    outlineEntries.forEach((entry, i) => {
      const itemNum = topItemNums[i];
      const prev = i > 0 ? `/Prev ${topItemNums[i - 1]} 0 R` : '';
      const next = i < topItemNums.length - 1 ? `/Next ${topItemNums[i + 1]} 0 R` : '';
      const childNum = (entry as { _childNum?: number })._childNum;
      const childStr = childNum ? `/First ${childNum} 0 R /Last ${childNum} 0 R /Count 1` : '';
      objects[itemNum - 1] =
        `<< /Title (${escapePdfString(entry.outlineTitle!)}) /Parent ${outlinesRootNum} 0 R ${prev} ${next} ${childStr} /Dest [${entry.pageObjNum} 0 R /Fit] >>`;
    });

    objects[outlinesRootNum - 1] =
      `<< /Type /Outlines /First ${topItemNums[0]} 0 R /Last ${topItemNums[topItemNums.length - 1]} 0 R /Count ${topItemNums.length} >>`;
  }

  objects[0] = `<< /Type /Catalog /Pages 2 0 R${outlinesRootNum ? ` /Outlines ${outlinesRootNum} 0 R` : ''} >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const buf = Buffer.from(pdf, 'utf8');
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/**
 * Builds a real complex OpenXML .docx containing:
 * - Heading 1 & Heading 2
 * - Body paragraph with multiple sentences
 * - OMML <m:oMathPara> equation
 * - Merged-cell table (w:gridSpan=2 + w:vMerge restart/continue)
 * - Embedded PNG image + caption
 */
async function buildComplexDocxBuffer(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>`,
  );
  zip.file('word/media/image1.png', TINY_PNG_BYTES);

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Transformer Architecture Report</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Self-attention allows direct interaction between distant tokens. It eliminates recurrence bottlenecks in sequence modeling.</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Scaled Dot-Product Formula</w:t></w:r>
    </w:p>
    <w:p>
      <m:oMathPara>
        <m:oMath>
          <m:r><m:t>E=</m:t></m:r>
          <m:f>
            <m:num><m:r><m:t>Q K</m:t></m:r></m:num>
            <m:den><m:rad><m:deg/><m:e><m:r><m:t>d</m:t></m:r></m:e></m:rad></m:den>
          </m:f>
        </m:oMath>
      </m:oMathPara>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc>
          <w:tcPr><w:gridSpan w:val="2"/></w:tcPr>
          <w:p><w:r><w:t>Model Overview</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>BLEU Score</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tcPr><w:vMerge w:val="restart"/></w:tcPr>
          <w:p><w:r><w:t>Transformer</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>Base</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>27.3</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tcPr><w:vMerge/></w:tcPr>
          <w:p><w:r><w:t></w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>Big</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:p><w:r><w:t>28.4</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:extent cx="914400" cy="457200"/>
            <wp:docPr id="1" name="Architecture Diagram" descr="Figure 1: Multi-head attention overview"/>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Figure 1: Encoder-decoder attention stack.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

  zip.file('word/document.xml', documentXml);
  const u8 = await zip.generateAsync({ type: 'uint8array' });
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function loadExtensionSandbox() {
  const coreCode = fs.readFileSync(path.join(ROOT, 'chrome-extension/lumina-core.js'), 'utf8');
  const parserCode = fs.readFileSync(path.join(ROOT, 'chrome-extension/doc-parser.js'), 'utf8');
  const richRenderCode = fs.readFileSync(path.join(ROOT, 'chrome-extension/reader-rich-render.js'), 'utf8');
  const pdfViewCode = fs.readFileSync(path.join(ROOT, 'chrome-extension/reader-pdf-view.js'), 'utf8');
  const bgOcrCode = fs.readFileSync(path.join(ROOT, 'chrome-extension/bg-snapshot-ocr.js'), 'utf8');

  const sandbox: Record<string, unknown> = {
    console,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    URL,
    Set,
    Map,
    Math,
    Promise,
    Date,
    RegExp,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Error,
    JSZip,
    DOMParser: MiniDOMParser,
    XMLSerializer: MiniXMLSerializer,
    atob: (str: string) => Buffer.from(str, 'base64').toString('binary'),
    btoa: (str: string) => Buffer.from(str, 'binary').toString('base64'),
    chrome: {
      runtime: { getURL: (p: string) => `chrome-extension://test/${p}` },
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(coreCode, sandbox, { filename: 'lumina-core.js' });
  vm.runInContext(parserCode, sandbox, { filename: 'doc-parser.js' });
  vm.runInContext(richRenderCode, sandbox, { filename: 'reader-rich-render.js' });
  vm.runInContext(pdfViewCode, sandbox, { filename: 'reader-pdf-view.js' });
  vm.runInContext(bgOcrCode, sandbox, { filename: 'bg-snapshot-ocr.js' });
  return sandbox as {
    LuminaCore: Record<string, Record<string, (...args: unknown[]) => unknown>>;
    LuminaDocParser: {
      parseDocxBuffer: (buf: ArrayBuffer, name: string) => Promise<Record<string, unknown>>;
      buildParsedDocumentFromArticle: (article: Record<string, unknown>) => Record<string, unknown>;
      mergeOcrBlocksIntoDocument: (
        doc: Record<string, unknown>,
        pageNumber: number,
        blocks: unknown[],
        pageSize?: { width: number; height: number },
      ) => Record<string, unknown>;
    };
    LuminaReaderRichRender: Record<string, (...args: unknown[]) => unknown>;
    LuminaReaderPdfView: Record<string, (...args: unknown[]) => unknown>;
    parseRichOcrBlocksFromModelText?: (raw: string) => unknown[];
  };
}

describe('Real-World Documents & Websites 100% E2E Verification', () => {
  it('1. Multi-page PDF with embedded /Outlines TOC + Arbitrary-page AI Vision Re-OCR', async () => {
    const pdfBuf = buildRealPdfWithOutlines([
      {
        outlineTitle: 'Chapter 1: Introduction',
        lines: [
          'Chapter 1: Introduction',
          'Neural sequence transduction models dominate modern translation.',
          'Recurrent layers process tokens sequentially along input positions.',
        ],
      },
      {
        outlineTitle: 'Chapter 2: Methodology',
        childOutlineTitle: '2.1 Scaled Attention',
        lines: [
          'Chapter 2: Methodology',
          'Attention maps queries and key-value pairs to weighted outputs.',
        ],
      },
      {
        outlineTitle: 'Chapter 3: Conclusion',
        lines: [
          'Chapter 3: Conclusion',
          'The Transformer achieves state of the art BLEU scores in less time.',
        ],
      },
    ]);

    const parsed = await parsePdfBuffer(pdfBuf, 'transformer_paper.pdf');
    expect(parsed.format).toBe('pdf');
    expect(parsed.pageCount).toBe(3);
    expect(parsed.scannedPages).toBeUndefined();
    expect(parsed.paragraphs.some((p) => p.pageNumber === 1 && p.text.includes('Neural sequence'))).toBe(true);
    expect(parsed.paragraphs.some((p) => p.pageNumber === 2 && p.text.includes('Attention maps'))).toBe(true);
    expect(parsed.paragraphs.some((p) => p.pageNumber === 3 && p.text.includes('BLEU scores'))).toBe(true);

    // Extract real PDF /Outlines using pdfjs-dist & flattenPdfOutlineToToc
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(pdfBuf.slice(0)),
      useSystemFonts: true,
      isEvalSupported: false,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    const pdfDoc = await loadingTask.promise;
    const rawOutline = await pdfDoc.getOutline();
    expect(Array.isArray(rawOutline)).toBe(true);
    expect(rawOutline!.length).toBe(3);

    const resolvePage = async (dest: unknown): Promise<number | null> => {
      if (!dest) return null;
      const arr = typeof dest === 'string' ? await pdfDoc.getDestination(dest) : dest;
      if (!Array.isArray(arr) || !arr[0]) return null;
      try {
        const idx = await pdfDoc.getPageIndex(arr[0]);
        return idx + 1;
      } catch {
        return null;
      }
    };
    const tocItems = await flattenPdfOutlineToToc(rawOutline as never[], resolvePage);
    await loadingTask.destroy();

    expect(tocItems.map((t) => [t.title, t.level, t.pageNumber])).toEqual([
      ['Chapter 1: Introduction', 1, 1],
      ['Chapter 2: Methodology', 1, 2],
      ['2.1 Scaled Attention', 2, 2],
      ['Chapter 3: Conclusion', 1, 3],
    ]);

    // Arbitrary-page AI Vision Re-OCR on Page 2 (already vector text!)
    const page2OldSentenceIds = parsed.paragraphs
      .filter((p) => p.pageNumber === 2)
      .flatMap((p) => p.sentences.map((s) => s.id));
    expect(page2OldSentenceIds.length).toBeGreaterThan(0);

    const reOcr = mergeOcrBlocksIntoDocument(
      parsed,
      2,
      [
        { kind: 'heading', headingLevel: 2, text: '2.1 Scaled Dot-Product Attention', bbox: [0.1, 0.08, 0.85, 0.14] },
        {
          kind: 'math_display',
          text: '\\text{Attention}(Q,K,V) = \\operatorname{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V',
          bbox: [0.15, 0.2, 0.85, 0.34],
        },
        {
          kind: 'table',
          text: '| Layer | Complexity |\n| --- | --- |\n| Self-Attention | O(n^2 d) |',
          bbox: [0.1, 0.4, 0.9, 0.62],
        },
        { kind: 'code', text: '```python\nscores = q @ k.T / math.sqrt(d_k)\n```', bbox: [0.1, 0.68, 0.9, 0.8] },
      ],
      { width: 612, height: 792 },
    );

    expect(reOcr.removedSentenceIds).toEqual(page2OldSentenceIds);
    expect(reOcr.updatedDoc.ocrAppliedPages).toEqual([2]);
    expect(reOcr.updatedDoc.paragraphs.some((p) => p.pageNumber === 1 && p.text.includes('Neural sequence'))).toBe(true);
    expect(reOcr.updatedDoc.paragraphs.some((p) => p.pageNumber === 3 && p.text.includes('BLEU scores'))).toBe(true);
    const p2Blocks = reOcr.updatedDoc.paragraphs.filter((p) => p.pageNumber === 2);
    expect(p2Blocks.map((p) => p.kind)).toEqual(['heading', 'math', 'table', 'code']);
    expect(p2Blocks[1].mathLabels).toContain('Attention');
    expect(p2Blocks[2].tableRows?.[1]?.[0]).toBe('Self-Attention');
  });

  it('2. Scanned PDF Detection + Transparent Selectable OCR TextLayer Spans', async () => {
    const scannedPdfBuf = buildRealPdfWithOutlines([{ lines: [] }]);
    const parsed = await parsePdfBuffer(scannedPdfBuf, 'scanned_contract.pdf');

    expect(parsed.scannedPages).toEqual([1]);
    expect(parsed.paragraphs[0].isScannedPlaceholder).toBe(true);

    const ocrMerged = mergeOcrBlocksIntoDocument(
      parsed,
      1,
      [
        { kind: 'heading', headingLevel: 1, text: 'Non-Disclosure Agreement', bbox: [80, 100, 140, 900] },
        {
          kind: 'paragraph',
          text: 'Confidential information shall not be disclosed to unauthorized third parties.',
          bbox: [0.2, 0.1, 0.34, 0.9],
        },
      ],
      { width: 612, height: 792 },
    );

    expect(ocrMerged.updatedDoc.scannedPages).toBeUndefined();
    expect(ocrMerged.updatedDoc.ocrAppliedPages).toEqual([1]);

    const page1Paras = ocrMerged.updatedDoc.paragraphs.filter((p) => p.pageNumber === 1);
    const spans = buildOcrTextLayerSpans(page1Paras, 612, 792);
    expect(spans.length).toBeGreaterThanOrEqual(2);
    expect(spans[0].text).toBe('Non-Disclosure Agreement');
    expect(spans[0].leftPx).toBeCloseTo(61.2, 0);
    expect(spans[0].widthPx).toBeCloseTo(489.6, 0);
    expect(spans[1].topPx).toBeGreaterThan(spans[0].topPx);
    expect(spans[1].fontSizePx).toBeGreaterThanOrEqual(8);
  });

  it('3. Complex Word .docx (OMML Math + Merged Cells + Embedded Image) — Parse, Edit, Restore & All 4 Exporters', async () => {
    const docxBuf = await buildComplexDocxBuffer();

    const doc = await parseDocxBuffer(docxBuf, 'architecture_report.docx');
    expect(doc.format).toBe('docx');

    const kinds = doc.paragraphs.map((p) => p.kind);
    expect(kinds).toContain('heading');
    expect(kinds).toContain('paragraph');
    expect(kinds).toContain('math');
    expect(kinds).toContain('table');
    expect(kinds).toContain('image');

    const mathPara = doc.paragraphs.find((p) => p.kind === 'math')!;
    expect(mathPara.mathLatex).toContain('\\frac');
    expect(mathPara.mathLatex).toContain('\\sqrt');

    const tablePara = doc.paragraphs.find((p) => p.kind === 'table')!;
    expect(tablePara.tableCellSpans?.[0]?.[0]?.colSpan).toBe(2);
    expect(tablePara.tableCellSpans?.[0]?.[1]?.merged).toBe(true);
    expect(tablePara.tableCellSpans?.[1]?.[0]?.rowSpan).toBe(2);
    expect(tablePara.tableCellSpans?.[2]?.[0]?.merged).toBe(true);

    const imgPara = doc.paragraphs.find((p) => p.kind === 'image')!;
    expect(imgPara.imageDataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    const toc = buildHeadingTocItems(doc.paragraphs);
    expect(toc.map((t) => [t.title, t.level])).toEqual([
      ['Transformer Architecture Report', 1],
      ['Scaled Dot-Product Formula', 2],
    ]);

    // Also parse the exact same binary .docx in Chrome Extension doc-parser.js!
    const ext = loadExtensionSandbox();
    const extDoc = (await ext.LuminaDocParser.parseDocxBuffer(docxBuf, 'architecture_report.docx')) as {
      paragraphs: Array<{
        kind: string;
        mathLatex?: string;
        tableCellSpans?: Array<Array<{ colSpan: number; rowSpan: number }>>;
        imageDataUrl?: string;
      }>;
    };
    expect(extDoc.paragraphs.some((p) => p.kind === 'math' && p.mathLatex?.includes('\\frac'))).toBe(true);
    expect(extDoc.paragraphs.some((p) => p.kind === 'table' && p.tableCellSpans?.[0]?.[0]?.colSpan === 2)).toBe(true);
    expect(extDoc.paragraphs.some((p) => p.kind === 'image' && p.imageDataUrl?.startsWith('data:image/png'))).toBe(true);

    // Simulate AI translations + Inline Micro-Edit + Restore
    const translations: Record<string, string> = {};
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) {
        translations[s.id] = `AI译文：${s.text}`;
      }
    }
    const targetSentence = doc.paragraphs.find((p) => p.kind === 'paragraph')!.sentences[0];
    const editedState = applyManualTranslationEdit(
      translations,
      {},
      targetSentence.id,
      '人工精校译文：自注意力机制允许远距离词元直接交互。',
    );
    expect(editedState.translations[targetSentence.id]).toBe('人工精校译文：自注意力机制允许远距离词元直接交互。');
    expect(editedState.editedOriginals[targetSentence.id]).toBe(`AI译文：${targetSentence.text}`);

    // Export 1: In-Place DOCX (must preserve edited text + original OMML + gridSpan/vMerge + media/image1.png!)
    const inPlaceBuf = await exportDocxInPlace({
      JSZip: JSZip as never,
      sourceBuffer: docxBuf,
      doc,
      translations: editedState.translations,
      mode: 'bilingual-stacked',
    });
    const inPlaceZip = await JSZip.loadAsync(inPlaceBuf);
    const inPlaceXml = await inPlaceZip.file('word/document.xml')!.async('string');
    expect(inPlaceXml).toContain('人工精校译文：自注意力机制允许远距离词元直接交互。');
    expect(inPlaceXml).toContain('<m:oMath');
    expect(inPlaceXml).toContain('w:gridSpan w:val="2"');
    expect(inPlaceXml).toContain('w:vMerge');
    expect(inPlaceZip.file('word/media/image1.png')).not.toBeNull();

    // Export 2: Fresh DOCX (must preserve edited text + gridSpan/vMerge)
    const freshBuf = await exportFreshDocx({
      JSZip: JSZip as never,
      doc,
      translations: editedState.translations,
      mode: 'bilingual-stacked',
    });
    const freshZip = await JSZip.loadAsync(freshBuf);
    const freshXml = await freshZip.file('word/document.xml')!.async('string');
    expect(freshXml).toContain('人工精校译文：自注意力机制允许远距离词元直接交互。');
    expect(freshXml).toContain('w:gridSpan w:val="2"');
    expect(freshXml).toContain('w:vMerge');

    // Export 3: Standalone HTML (offline image + merged table + edited text + math)
    const html = exportStandaloneHtml({
      doc,
      translations: editedState.translations,
      mode: 'bilingual-stacked',
    });
    expect(html).toContain('人工精校译文：自注意力机制允许远距离词元直接交互。');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('colspan="2"');
    expect(html).toContain('rowspan="2"');
    expect(html).toContain('\\frac');

    // Export 4: Markdown
    const md = exportMarkdownText({
      doc,
      translations: editedState.translations,
      mode: 'bilingual-stacked',
    });
    expect(md).toContain('人工精校译文：自注意力机制允许远距离词元直接交互。');
    expect(md).toContain('Transformer Architecture Report');
    expect(md).toContain('$$');

    // Restore original AI translation
    const restored = restoreOriginalTranslation(
      editedState.translations,
      editedState.editedOriginals,
      targetSentence.id,
    );
    expect(restored.translations[targetSentence.id]).toBe(`AI译文：${targetSentence.text}`);
    expect(restored.editedOriginals[targetSentence.id]).toBeUndefined();
  });

  it('4. Complex Markdown .md — Headings, KaTeX Math, Aligned Table, Code, Quote, List, Image', () => {
    const mdSource = [
      '# Quantum Computing Primer',
      '',
      '## 1. Superposition',
      '',
      'A qubit exists in a linear combination $\\alpha |0\\rangle + \\beta |1\\rangle$.',
      '',
      '$$',
      '\\text{Probability} = |\\alpha|^2 + |\\beta|^2 = 1',
      '$$',
      '',
      '> Quantum interference amplifies correct measurement outcomes.',
      '',
      '- Gate fidelity exceeds 99.5%.',
      '- Error correction requires logical qubits.',
      '',
      '| Gate | Matrix Size | Role |',
      '| :--- | :---: | ---: |',
      '| Hadamard | 2x2 | Superposition |',
      '| CNOT | 4x4 | Entanglement |',
      '',
      '```ts',
      'const prob = alpha ** 2 + beta ** 2;',
      '```',
      '',
      '![Bloch Sphere Diagram](https://example.com/bloch.png)',
    ].join('\n');

    const doc = parseMarkdownText(mdSource, 'quantum_primer.md');
    expect(doc.format).toBe('md');
    expect(doc.paragraphs.map((p) => p.kind)).toEqual([
      'heading',
      'heading',
      'paragraph',
      'math',
      'blockquote',
      'list-item',
      'list-item',
      'table',
      'code',
      'image',
    ]);
    const mathBlk = doc.paragraphs.find((p) => p.kind === 'math')!;
    expect(mathBlk.mathLabels).toEqual(['Probability']);
    const toc = buildHeadingTocItems(doc.paragraphs);
    expect(toc.map((t) => [t.title, t.level])).toEqual([
      ['Quantum Computing Primer', 1],
      ['1. Superposition', 2],
    ]);
  });

  it('5. Real-World Web HTML Regressions: arXiv LaTeXML, Wikipedia Parsoid Math & ambox, Paul Graham Layout Table, Live DOM Data-URI', () => {
    // 5a. arXiv HTML5 equation table + inline MathML
    const arxivHtml = `<!doctype html><html><head><title>Attention Is All You Need</title></head><body><article class="ltx_document">
      <h1>Attention Is All You Need</h1>
      <p>The queries and keys have dimension <math alttext="d_{k}"><semantics><msub><mi>d</mi><mi>k</mi></msub><annotation encoding="application/x-tex">d_{k}</annotation></semantics></math> in every head.</p>
      <table id="S3.E1" class="ltx_equation ltx_eqn_table"><tbody>
        <tr class="ltx_equation ltx_eqn_row">
          <td class="ltx_eqn_cell ltx_eqn_center_padleft"></td>
          <td class="ltx_eqn_cell ltx_align_center">
            <math alttext="\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}(\\frac{QK^{T}}{\\sqrt{d_{k}}})V" display="block">
              <semantics><mrow><mi>Attention</mi></mrow><annotation encoding="application/x-tex">\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}(\\frac{QK^{T}}{\\sqrt{d_{k}}})V</annotation></semantics>
            </math>
          </td>
          <td class="ltx_eqn_cell ltx_eqn_eqno">(1)</td>
        </tr>
      </tbody></table>
      <p>Multi-head attention projects the queries multiple times in parallel.</p>
    </article></body></html>`;

    const arxivArticle = extractArticleFromHtml(arxivHtml, 'https://arxiv.org/html/1706.03762v7');
    expect(arxivArticle.blocks.filter((b) => b.kind === 'table')).toHaveLength(0);
    const arxivMath = arxivArticle.blocks.find((b) => b.kind === 'math');
    expect(arxivMath?.mathLatex).toContain('\\mathrm{Attention}(Q,K,V)');
    const inlinePara = arxivArticle.blocks.find((b) => b.kind === 'paragraph' && b.text.includes('dimension'))!;
    expect(inlinePara.text).toContain('$d_{k}$');
    expect(inlinePara.text).not.toContain('d_{k}d_{k}');
    const arxivDoc = buildParsedDocumentFromArticle(arxivArticle);
    expect(arxivDoc.paragraphs.some((p) => p.kind === 'math' && p.mathLatex?.includes('softmax'))).toBe(true);

    // 5b. Wikipedia Parsoid modern MathML (data-mw) + ambox maintenance banner filtering
    const wikiHtml = `<!doctype html><html><head><title>Transformer - Wikipedia</title></head><body><main>
      <table class="box-Multiple_issues plainlinks metadata ambox ambox-content"><tbody><tr><td>This article has multiple issues.</td></tr></tbody></table>
      <p>The loss function for masked tokens is:
        <math class="mwe-math-element mwe-math-element-block" display="block" data-mw='{"name":"math","attrs":{"display":"block"},"body":{"extsrc":"\\\\text{Loss} = -\\\\sum_{t} \\\\ln P(t)"}}'>
          <mrow><mtext>Loss</mtext><mo>=</mo></mrow>
        </math>
      </p>
      <p>Self-attention scales quadratically with sequence length.</p>
    </main></body></html>`;

    const wikiArticle = extractArticleFromHtml(wikiHtml, 'https://en.wikipedia.org/wiki/Transformer');
    expect(wikiArticle.blocks.some((b) => b.text.includes('multiple issues'))).toBe(false);
    const wikiMath = wikiArticle.blocks.find((b) => b.kind === 'math');
    expect(wikiMath?.mathLatex).toContain('\\text{Loss}');
    expect(wikiMath?.mathLabels).toContain('Loss');

    // 5c. Paul Graham 2-column HTML layout table essay (must unwrap into paragraphs, NOT 1 giant table)
    const pgHtml = `<!doctype html><html><head><title>The Need to Read</title></head><body>
      <table border="0" cellspacing="0" cellpadding="0"><tr valign="top">
        <td><map name="nav"><area href="index.html"></map></td>
        <td><table width="435"><tr><td><font size="2">
          March 2022<br><br>
          In the middle of the twentieth century, writing well became essential for clear thinking across every discipline and industry.<br><br>
          Good writers are almost always voracious readers who study structure, rhythm, and clarity over decades of deliberate practice.<br><br>
          If you want to think clearly about hard problems, you should read widely and write essays regularly to test your ideas.
        </font></td></tr></table></td>
      </tr></table>
    </body></html>`;

    const pgArticle = extractArticleFromHtml(pgHtml, 'https://paulgraham.com/read.html');
    expect(pgArticle.blocks.filter((b) => b.kind === 'table')).toHaveLength(0);
    expect(pgArticle.blocks.filter((b) => b.kind === 'paragraph').length).toBeGreaterThanOrEqual(3);

    // 5d. Chrome Extension live-captured DOM with inlined data:image/png promotes to imageDataUrl + imageAssetKey
    const ext = loadExtensionSandbox();
    const liveHtml = `<article><h1>WeChat Protected Article</h1><figure><img src="data:image/png;base64,${TINY_PNG_BASE64}" width="400" height="200" alt="Inlined Diagram"/><figcaption>Figure 2: Protected chart captured in-browser.</figcaption></figure><p>Protected content captured with active login session.</p></article>`;
    const extractedLive = (ext.LuminaCore.epubAndArticle.extractArticleFromHtml as (h: string, u: string) => Record<string, unknown>)(
      liveHtml,
      'https://mp.weixin.qq.com/s/test',
    );
    const extWebDoc = ext.LuminaDocParser.buildParsedDocumentFromArticle(extractedLive) as {
      paragraphs: Array<{ kind: string; imageDataUrl?: string; imageAssetKey?: string; imageSrc?: string }>;
    };
    const imgP = extWebDoc.paragraphs.find((p) => p.kind === 'image');
    expect(imgP?.imageDataUrl).toBe(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(imgP?.imageSrc).toBeUndefined();
    expect(imgP?.imageAssetKey).toBeTruthy();
  });

  it('6. Chrome Extension Rich OCR Parser & Reader Rich-Render / PDF-View Module Exports', () => {
    const ext = loadExtensionSandbox();
    expect(typeof ext.LuminaReaderRichRender.renderRightSideRichBlock).toBe('function');
    expect(typeof ext.LuminaReaderRichRender.openInlineSentenceEditor).toBe('function');
    expect(typeof ext.LuminaReaderRichRender.renderKatexInto).toBe('function');
    expect(typeof ext.LuminaReaderRichRender.buildTableParagraphRow).toBe('function');
    expect(typeof ext.LuminaReaderRichRender.buildMathParagraphRow).toBe('function');
    expect(typeof ext.LuminaReaderRichRender.buildImageParagraphRow).toBe('function');
    expect(typeof ext.LuminaReaderPdfView.createPdfOriginalViewController).toBe('function');
    expect(typeof (ext as unknown as Record<string, unknown>).handleOcrPdfPage).toBe('function');
    expect(typeof (ext as unknown as Record<string, unknown>).handleFetchWebArticle).toBe('function');
    expect(typeof (ext as unknown as Record<string, unknown>).handleFetchDocImage).toBe('function');
    expect(typeof ext.LuminaCore.readerEnhancements.normalizeOcrRichBlock).toBe('function');

    const normMath = ext.LuminaCore.readerEnhancements.normalizeOcrRichBlock({
      kind: 'math_display',
      text: '\\text{Energy} = mc^2',
      bbox: [0.1, 0.2, 0.8, 0.3],
    }) as { kind: string; mathLabels?: string[] };
    expect(normMath.kind).toBe('math');
    expect(normMath.mathLabels).toEqual(['Energy']);

    const normTable = ext.LuminaCore.readerEnhancements.normalizeOcrRichBlock({
      kind: 'table',
      text: '| A | B |\n|---|---|\n| 1 | 2 |',
    }) as { kind: string; tableRows?: string[][] };
    expect(normTable.kind).toBe('table');
    expect(normTable.tableRows).toEqual([
      ['A', 'B'],
      ['1', '2'],
    ]);
  });
});
