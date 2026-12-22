import { describe, it, expect, afterEach } from 'vitest';
import JSZip from 'jszip';
import katex from 'katex';
import {
  normalizePdfTextItemToViewport,
  ocrBboxToPdfColumnBox,
} from '../src/shared/pdf/columnLayout';
import { ommlXmlStringToLatex } from '../src/shared/doc/ommlToLatex';
import { extractArticleFromHtml } from '../src/shared/doc/epubAndArticle';
import {
  extractDocxBlocksFromZip,
  exportDocxInPlace,
  exportStandaloneHtml,
  exportMarkdownText,
  type ExportableDocument,
  type JsZipStaticLike,
} from '../src/shared/export/index';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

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

const origDOMParser = globalThis.DOMParser;
const origXMLSerializer = globalThis.XMLSerializer;

function installMiniXmlDom() {
  (globalThis as Record<string, unknown>).DOMParser = class {
    parseFromString(str: string) {
      return parseMiniXml(str);
    }
  };
  (globalThis as Record<string, unknown>).XMLSerializer = class {
    serializeToString(doc: { documentElement?: MiniNode } | MiniNode) {
      return serializeMiniXml(doc);
    }
  };
}

afterEach(() => {
  if (origDOMParser === undefined) delete (globalThis as Record<string, unknown>).DOMParser;
  else globalThis.DOMParser = origDOMParser;
  if (origXMLSerializer === undefined) delete (globalThis as Record<string, unknown>).XMLSerializer;
  else globalThis.XMLSerializer = origXMLSerializer;
});

describe('PDF Viewport Coordinate Normalization & OCR BBox Mapping', () => {
  it('normalizes 0° PDF items with non-zero CropBox origin accurately', () => {
    // CropBox [50, 20, 650, 820] -> width=600, height=800, viewport transform [1, 0, 0, -1, -50, 820]
    const vpTransform = [1, 0, 0, -1, -50, 820];
    const item = normalizePdfTextItemToViewport(
      { str: 'Hello CropBox', transform: [12, 0, 0, 12, 150, 720], width: 100, height: 12 },
      vpTransform,
      600,
      800,
    );
    expect(item).not.toBeNull();
    // x = 150 - 50 = 100; cssY = 820 - 720 = 100; bottom-up y = 800 - 100 = 700
    expect(item!.x).toBeCloseTo(100, 1);
    expect(item!.y).toBeCloseTo(700, 1);
    expect(item!.w).toBeCloseTo(100, 1);
    expect(item!.h).toBeCloseTo(12, 1);
  });

  it('normalizes 90°, 180°, and 270° rotated PDF pages into visual reading coordinates', () => {
    // 90° clockwise rotation of 600x800 page -> visual 800x600; viewport transform [0, 1, 1, 0, 0, 0]
    const vp90 = [0, 1, 1, 0, 0, 0];
    const item90 = normalizePdfTextItemToViewport(
      { str: 'Landscape Title', transform: [0, 14, -14, 0, 100, 200], width: 140, height: 14 },
      vp90,
      800,
      600,
    );
    expect(item90).not.toBeNull();
    expect(item90!.x).toBeGreaterThanOrEqual(0);
    expect(item90!.x + item90!.w).toBeLessThanOrEqual(800);
    expect(item90!.y).toBeGreaterThanOrEqual(0);
    expect(item90!.y + item90!.h).toBeLessThanOrEqual(600);
    expect(item90!.w).toBeGreaterThan(50);

    // 180° rotation of 600x800 page -> viewport transform [-1, 0, 0, 1, 600, 0]
    const vp180 = [-1, 0, 0, 1, 600, 0];
    const item180 = normalizePdfTextItemToViewport(
      { str: 'Upside Down', transform: [-12, 0, 0, -12, 500, 100], width: 90, height: 12 },
      vp180,
      600,
      800,
    );
    expect(item180).not.toBeNull();
    expect(item180!.x).toBeGreaterThanOrEqual(0);
    expect(item180!.y).toBeGreaterThan(650);

    // 270° rotation -> visual 800x600; viewport transform [0, -1, -1, 0, 800, 600]
    const vp270 = [0, -1, -1, 0, 800, 600];
    const item270 = normalizePdfTextItemToViewport(
      { str: 'Rotated 270', transform: [0, -12, 12, 0, 500, 150], width: 100, height: 12 },
      vp270,
      800,
      600,
    );
    expect(item270).not.toBeNull();
    expect(item270!.x).toBeGreaterThanOrEqual(0);
    expect(item270!.x + item270!.w).toBeLessThanOrEqual(800);
    expect(item270!.y).toBeGreaterThanOrEqual(0);
    expect(item270!.y + item270!.h).toBeLessThanOrEqual(600);
  });

  it('converts normalized top-left OCR bbox [ymin, xmin, ymax, xmax] into bottom-up PdfColumnBox', () => {
    const box = ocrBboxToPdfColumnBox([100, 50, 250, 480], 600, 800, 42);
    expect(box).not.toBeNull();
    expect(box!.x).toBeCloseTo(30, 1);
    expect(box!.w).toBeCloseTo(258, 1);
    // ymax=250 -> bottom-up y = 800 * (1 - 0.25) = 600; h = 800 * 0.15 = 120
    expect(box!.y).toBeCloseTo(600, 1);
    expect(box!.h).toBeCloseTo(120, 1);
    expect(box!.column).toBe('left');
    expect(box!.lineRects).toHaveLength(1);
    expect(box!.charWeight).toBe(42);

    // Right column detection
    const rightBox = ocrBboxToPdfColumnBox([100, 540, 220, 950], 600, 800);
    expect(rightBox!.column).toBe('right');

    // Invalid inverted bbox returns null
    expect(ocrBboxToPdfColumnBox([300, 200, 100, 400], 600, 800)).toBeNull();
  });
});

describe('Word OMML to LaTeX Pure-TS Converter', () => {
  it('converts fractions, powers, radicals, n-ary sums, matrices, delimiters, and Greek symbols', () => {
    installMiniXmlDom();

    const fracXml = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <m:r><m:t>E</m:t></m:r><m:r><m:t>=</m:t></m:r>
      <m:f>
        <m:num><m:sSup><m:e><m:r><m:t>mc</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:num>
        <m:den><m:rad><m:deg/><m:e><m:r><m:t>1-α</m:t></m:r></m:e></m:rad></m:den>
      </m:f>
    </m:oMath>`;
    const latex = ommlXmlStringToLatex(fracXml);
    expect(latex).toContain('\\frac{');
    expect(latex).toMatch(/\^(\{2\}|2)/);
    expect(latex).toContain('\\sqrt{');
    expect(latex).toContain('\\alpha');

    const naryXml = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <m:nary>
        <m:naryPr><m:chr m:val="∑"/></m:naryPr>
        <m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>
        <m:sup><m:r><m:t>∞</m:t></m:r></m:sup>
        <m:e><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub></m:e>
      </m:nary>
    </m:oMath>`;
    const naryLatex = ommlXmlStringToLatex(naryXml);
    expect(naryLatex).toContain('\\sum');
    expect(naryLatex).toContain('_{i=1}');
    expect(naryLatex).toContain('^{\\infty}');

    const matrixXml = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>
        <m:e><m:m>
          <m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e><m:e><m:r><m:t>b</m:t></m:r></m:e></m:mr>
          <m:mr><m:e><m:r><m:t>c</m:t></m:r></m:e><m:e><m:r><m:t>d</m:t></m:r></m:e></m:mr>
        </m:m></m:e>
      </m:d>
    </m:oMath>`;
    const matLatex = ommlXmlStringToLatex(matrixXml);
    expect(matLatex).toContain('\\left[');
    expect(matLatex).toContain('\\begin{matrix}');
    expect(matLatex).toContain('a & b \\\\ c & d');
  });
});

describe('DOCX Merged Cells, Nested Tables, Multi-Image Galleries & OMML Preservation', () => {
  it('extracts merged cells, nested tables, multi-image gallery, and OMML math while preserving native XML on export', async () => {
    installMiniXmlDom();

    const zip = new JSZip();
    zip.file(
      'word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/>
  <Relationship Id="rIdB" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/b.png"/>
</Relationships>`,
    );
    zip.file('word/media/a.png', TINY_PNG_BASE64, { base64: true });
    zip.file('word/media/b.png', TINY_PNG_BASE64, { base64: true });
    zip.file(
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:r><w:t>Where energy satisfies </w:t></w:r>
      <m:oMath><m:r><m:t>E=mc</m:t></m:r><m:sSup><m:e><m:r><m:t/></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>
      <w:r><w:t> in vacuum.</w:t></w:r>
    </w:p>
    <w:p>
      <m:oMathPara>
        <m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>
      </m:oMathPara>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="1" name="Left" descr="Before"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rIdA"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
      <w:r><w:drawing><wp:inline><wp:docPr id="2" name="Right" descr="After"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rIdB"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Caption"/></w:pPr>
      <w:r><w:t>Figure 3: Side-by-side comparison.</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Merged Header</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Category A</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Row 1 Value</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc>
          <w:p><w:r><w:t>Row 2 Value</w:t></w:r></w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Nested Cell</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Nested Value</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
    );

    const buf = await zip.generateAsync({ type: 'arraybuffer' });
    const loadedZip = await JSZip.loadAsync(buf);
    const blocks = await extractDocxBlocksFromZip(loadedZip as unknown as Parameters<typeof extractDocxBlocksFromZip>[0]);

    // 1. Inline math & display math
    const inlinePara = blocks.find((b) => b.kind === 'paragraph' && b.text.includes('Where energy satisfies'));
    expect(inlinePara).toBeDefined();
    expect(inlinePara!.text).toContain('$');

    const mathBlock = blocks.find((b) => b.kind === 'math');
    expect(mathBlock).toBeDefined();
    expect(mathBlock!.mathLatex).toContain('\\frac{a}{b}');
    expect(mathBlock!.docxTarget).toBeUndefined();

    // 2. Multi-image gallery
    const galleryBlock = blocks.find((b) => b.kind === 'image');
    expect(galleryBlock).toBeDefined();
    expect(galleryBlock!.galleryImages).toHaveLength(2);
    expect(galleryBlock!.imageCaption).toContain('Side-by-side comparison');

    // 3. Merged table & nested table
    const tables = blocks.filter((b) => b.kind === 'table');
    expect(tables.length).toBeGreaterThanOrEqual(2);
    const mainTable = tables[0];
    expect(mainTable.tableCellSpans?.[0]?.[0]?.colSpan).toBe(2);
    expect(mainTable.tableCellSpans?.[0]?.[1]?.merged).toBe(true);
    expect(mainTable.tableCellSpans?.[1]?.[0]?.rowSpan).toBe(2);
    expect(mainTable.tableCellSpans?.[2]?.[0]?.merged).toBe(true);
    expect(tables[1].tableRows?.[0]?.[0]).toBe('Nested Cell');
    expect(tables[1].tableRows?.[0]?.[1]).toBe('Nested Value');

    // 4. Lossless in-place DOCX export preserves <m:oMath>, <m:oMathPara>, <w:gridSpan>, and <w:vMerge>
    const doc: ExportableDocument = {
      id: 'docx-upgrade-1',
      fileName: 'scientific.docx',
      format: 'docx',
      pageCount: 1,
      paragraphs: blocks.map((b, idx) => ({
        id: `p${idx}`,
        index: idx,
        kind: b.kind,
        text: b.text,
        mathLatex: b.mathLatex,
        tableRows: b.tableRows,
        tableCellSpans: b.tableCellSpans,
        imageDataUrl: b.imageDataUrl,
        imageCaption: b.imageCaption,
        galleryImages: b.galleryImages,
        docxTarget: b.docxTarget,
        docxCellTargets: b.docxCellTargets,
        sentences:
          b.kind === 'table' && b.tableRows
            ? b.tableRows.flatMap((row, rIdx) =>
                row.map((cell, cIdx) => ({
                  id: `p${idx}_r${rIdx}_c${cIdx}`,
                  paragraphId: `p${idx}`,
                  index: rIdx * row.length + cIdx,
                  text: cell,
                  cellRow: rIdx,
                  cellCol: cIdx,
                })),
              )
            : b.text
              ? [{ id: `p${idx}_s0`, paragraphId: `p${idx}`, index: 0, text: b.text }]
              : [],
      })),
    };
    const translations: Record<string, string> = {};
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) {
        if (s.text === 'Merged Header') translations[s.id] = '合并表头';
        else if (s.text === 'Category A') translations[s.id] = '分类 A';
        else if (s.text === 'Row 1 Value') translations[s.id] = '第一行数值';
        else if (s.text === 'Nested Cell') translations[s.id] = '嵌套单元格';
        else translations[s.id] = `译：${s.text}`;
      }
    }

    const outBytes = await exportDocxInPlace({
      JSZip: JSZip as unknown as JsZipStaticLike,
      sourceBuffer: buf,
      doc,
      translations,
      mode: 'translated',
    });
    const outZip = await JSZip.loadAsync(outBytes);
    const outXml = await outZip.file('word/document.xml')!.async('string');

    expect(outXml).toContain('<m:oMathPara>');
    expect(outXml).toContain('<m:oMath>');
    expect(outXml).toContain('w:gridSpan');
    expect(outXml).toContain('w:vMerge');
    expect(outXml).toContain('合并表头');
    expect(outXml).toContain('分类 A');
    expect(outXml).toContain('嵌套单元格');
  });
});

describe('HTML Colspan/Rowspan Extraction & Rich Offline Gallery/Table Export', () => {
  it('extracts HTML colspan/rowspan into tableCellSpans and exports merged HTML tables & galleries', () => {
    const html = `<!doctype html><html><body><article>
      <h1>Quarterly Matrix</h1>
      <p>Introductory paragraph with plenty of characters so article extraction picks this clean article body cleanly.</p>
      <table>
        <tr><th colspan="2">Summary</th></tr>
        <tr><td rowspan="2">Region</td><td>North</td></tr>
        <tr><td>South</td></tr>
      </table>
    </article></body></html>`;

    const article = extractArticleFromHtml(html, 'https://example.com/report');
    const tbl = article.blocks.find((b) => b.kind === 'table');
    expect(tbl).toBeDefined();
    expect(tbl!.tableCellSpans?.[0]?.[0]?.colSpan).toBe(2);
    expect(tbl!.tableCellSpans?.[0]?.[1]?.merged).toBe(true);
    expect(tbl!.tableCellSpans?.[1]?.[0]?.rowSpan).toBe(2);
    expect(tbl!.tableCellSpans?.[2]?.[0]?.merged).toBe(true);
    expect(tbl!.tableRows?.[2]?.[1]).toBe('South');

    const dataUrlA = `data:image/png;base64,${TINY_PNG_BASE64}`;
    const doc: ExportableDocument = {
      id: 'html-rich-1',
      fileName: 'report.html',
      format: 'web',
      pageCount: 1,
      paragraphs: [
        {
          id: 'p_tbl',
          index: 0,
          kind: 'table',
          text: 'Summary',
          tableRows: tbl!.tableRows,
          tableCellSpans: tbl!.tableCellSpans,
          tableHasHeader: true,
          sentences: [
            { id: 's0', paragraphId: 'p_tbl', index: 0, text: 'Summary', cellRow: 0, cellCol: 0 },
            { id: 's1', paragraphId: 'p_tbl', index: 1, text: 'Region', cellRow: 1, cellCol: 0 },
            { id: 's2', paragraphId: 'p_tbl', index: 2, text: 'North', cellRow: 1, cellCol: 1 },
            { id: 's3', paragraphId: 'p_tbl', index: 3, text: 'South', cellRow: 2, cellCol: 1 },
          ],
        },
        {
          id: 'p_gal',
          index: 1,
          kind: 'image',
          text: 'Two charts',
          imageCaption: 'Two charts',
          galleryImages: [
            { src: 'https://cdn.example.com/1.png', alt: 'Chart 1' },
            { src: 'https://cdn.example.com/2.png', alt: 'Chart 2' },
          ],
          sentences: [{ id: 'sg', paragraphId: 'p_gal', index: 0, text: 'Two charts' }],
        },
      ],
    };

    const translations = {
      s0: '总览',
      s1: '区域',
      s2: '北区',
      s3: '南区',
      sg: '双图对比',
    };

    const standaloneHtml = exportStandaloneHtml({
      doc,
      translations,
      mode: 'bilingual-side',
      katex,
      resolvedImageDataUrls: {
        'p_gal:g0': dataUrlA,
        'p_gal:g1': dataUrlA,
      },
    });
    expect(standaloneHtml).toContain('colspan="2"');
    expect(standaloneHtml).toContain('rowspan="2"');
    expect(standaloneHtml).toContain('doc-gallery');
    expect(standaloneHtml).toContain('双图对比');
    expect(standaloneHtml).toContain('总览');

    const md = exportMarkdownText({
      doc,
      translations,
      mode: 'bilingual-stacked',
    });
    expect(md).toContain('![Chart 1](https://cdn.example.com/1.png)');
    expect(md).toContain('![Chart 2](https://cdn.example.com/2.png)');
    expect(md).toContain('双图对比');
  });
});
