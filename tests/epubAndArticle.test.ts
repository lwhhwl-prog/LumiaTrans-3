import { describe, it, expect, afterEach } from 'vitest';
import JSZip from 'jszip';
import {
  extractArticleFromHtml,
  detectScannedPdfPage,
} from '../src/shared/doc/epubAndArticle';
import {
  parseMarkdownBlocks,
  protectInlineMarkdown,
  restoreInlineMarkdown,
} from '../src/shared/markdown/index';
import {
  extractDocxBlocksFromZip,
  exportDocxInPlace,
  exportFreshDocx,
  exportStandaloneHtml,
  exportMarkdownText,
  type ExportableDocument,
  type JsZipStaticLike,
} from '../src/shared/export/index';
import { fetchSafeRemoteImage } from '../src/server/services/webArticleFetcher';

// 1x1 transparent PNG bytes
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// Minimal XML DOMParser/XMLSerializer shim for running browser OOXML helpers in Vitest Node env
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

async function buildRichSampleDocxBuffer(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/>
</Relationships>`,
  );
  zip.file('word/media/chart.png', TINY_PNG_BASE64, { base64: true });
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Quarterly Architecture Review</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Key finding</w:t></w:r>
      <w:r><w:t>: latency dropped by 42%.</w:t></w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:docPr id="1" name="Chart 1" descr="Latency distribution histogram"/>
            <a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>
            </pic:pic></a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Caption"/></w:pPr>
      <w:r><w:t>Figure 1: P99 latency before and after caching.</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Result</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Throughput</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>12,400 req/s</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: 'arraybuffer' });
}

const origDOMParser = globalThis.DOMParser;
const origXMLSerializer = globalThis.XMLSerializer;

afterEach(() => {
  if (origDOMParser === undefined) delete (globalThis as Record<string, unknown>).DOMParser;
  else globalThis.DOMParser = origDOMParser;
  if (origXMLSerializer === undefined) delete (globalThis as Record<string, unknown>).XMLSerializer;
  else globalThis.XMLSerializer = origXMLSerializer;
});

describe('HTML article rich-media extractor, DOCX/Markdown parsers, exports & scanned PDF detector', () => {
  it('extracts clean article content while stripping nav, footer, scripts, and styles', () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>Ignored Site Suffix - Example</title>
    <meta property="og:title" content="Multilingual Reading in Practice" />
    <meta name="author" content="Jane Doe" />
    <style>.hidden { display: none; }</style>
    <script>alert('xss')</script>
  </head>
  <body>
    <nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav>
    <article>
      <h1>Multilingual Reading in Practice</h1>
      <p>Reading <strong>technical essays</strong> in their <em>original language</em> builds deep domain vocabulary over time.</p>
      <figure>
        <img src="/assets/diagram.png" alt="Reading Flow" width="640" height="360" />
        <figcaption>Figure 1: Side-by-side bilingual alignment keeps visual focus steady.</figcaption>
      </figure>
      <table>
        <tr><th>Mode</th><th>Benefit</th></tr>
        <tr><td>Side-by-side</td><td>Instant comparison</td></tr>
      </table>
      <p>Modern browser tools make this workflow fast, private, and offline-friendly across desktop devices.</p>
    </article>
    <footer>Copyright 2026 Example Corp</footer>
  </body>
</html>`;
    const article = extractArticleFromHtml(html, 'https://example.com/posts/multilingual');
    expect(article.title).toBe('Multilingual Reading in Practice');
    expect(article.author).toBe('Jane Doe');
    expect(article.siteName).toBe('example.com');

    const imgBlock = article.blocks.find((b) => b.kind === 'image');
    expect(imgBlock).toBeDefined();
    expect(imgBlock?.imageSrc).toBe('https://example.com/assets/diagram.png');
    expect(imgBlock?.imageCaption).toContain('Side-by-side bilingual alignment');

    const tableBlock = article.blocks.find((b) => b.kind === 'table');
    expect(tableBlock).toBeDefined();
    expect(tableBlock?.tableRows).toEqual([
      ['Mode', 'Benefit'],
      ['Side-by-side', 'Instant comparison'],
    ]);

    const joined = article.blocks.map((b) => b.text).join('\n');
    expect(joined).toContain('**technical essays**');
    expect(joined).toContain('*original language*');
    expect(joined).not.toContain('alert(');
    expect(joined).not.toContain('Copyright 2026');
    expect(joined).not.toContain('Pricing');
  });

  it('detects scanned/image-only PDF pages accurately', () => {
    expect(detectScannedPdfPage({ pageNumber: 1, extractedChars: 0, imageOpCount: 2 }).isScanned).toBe(true);
    expect(detectScannedPdfPage({ pageNumber: 2, extractedChars: 18, imageOpCount: 1 }).isScanned).toBe(true);
    expect(detectScannedPdfPage({ pageNumber: 3, extractedChars: 8, imageOpCount: 0 }).isScanned).toBe(true);
    expect(detectScannedPdfPage({ pageNumber: 4, extractedChars: 650, imageOpCount: 3 }).isScanned).toBe(false);
  });

  it('does NOT truncate when an <article> contains nested <article> cards or scripts mentioning </article> / </body>', () => {
    const html = `<!doctype html>
<html>
  <head>
    <meta property="og:title" content="Deep Dive Into Distributed Consensus" />
  </head>
  <body>
    <script>window.__BOOT__ = "</body></article>";</script>
    <article class="post-main">
      <h1>Deep Dive Into Distributed Consensus</h1>
      <p>Introduction paragraph explaining why consensus protocols remain foundational for reliable storage systems across data centers worldwide.</p>
      <p>Second introductory paragraph adding over two hundred characters so that naive non-greedy regexes used to accept the truncated prefix right here.</p>
      <article class="embedded-card">
        <p>Embedded quote card inside the article body.</p>
      </article>
      <h2>Section 2: Leader Election</h2>
      <p>After the embedded card, the real technical body continues with leader election invariants, randomized timeouts, and split-vote recovery.</p>
      <h2>Section 3: Log Replication</h2>
      <p>Finally, log replication ensures every committed entry survives single-node crashes and network partitions cleanly.</p>
    </article>
  </body>
</html>`;
    const article = extractArticleFromHtml(html, 'https://engineering.example.org/consensus');
    const joined = article.blocks.map((b) => b.text).join('\n');
    expect(joined).toContain('Introduction paragraph');
    expect(joined).toContain('Section 2: Leader Election');
    expect(joined).toContain('randomized timeouts');
    expect(joined).toContain('Section 3: Log Replication');
    expect(joined).toContain('network partitions cleanly');
  });

  it('extracts full body and lazy data-src images on WeChat / div-section pages', () => {
    const html = `<!doctype html>
<html>
  <head><title>微信公众号长文测试</title></head>
  <body>
    <h1 class="rich_media_title">从单机架构演进看系统稳定性设计</h1>
    <p class="meta">作者：技术专栏</p>
    <div class="rich_media_content" id="js_content" style="visibility: hidden;">
      <section><span>第一部分：在真实生产环境中，很多网页正文并不使用标准 p 标签，而是嵌套在大量 section 和 div 容器中。</span></section>
      <section><img data-src="https://mmbiz.qpic.cn/mmbiz_png/demo123/640?wx_fmt=png" alt="系统架构图" /></section>
      <section><div><span>第二部分：通过树结构流式解析，所有嵌套段落、图片与表格都能按原始阅读顺序完整保留下来。</span></div></section>
    </div>
  </body>
</html>`;
    const article = extractArticleFromHtml(html, 'https://mp.weixin.qq.com/s/demo123');
    const joined = article.blocks.map((b) => b.text).join('\n');
    expect(joined).toContain('第一部分');
    expect(joined).toContain('第二部分');
    const wechatImg = article.blocks.find((b) => b.kind === 'image');
    expect(wechatImg?.imageSrc).toBe('https://mmbiz.qpic.cn/mmbiz_png/demo123/640?wx_fmt=png');
  });

  it('handles unclosed HTML5 <p>/<li> tags and selects the richest <article>', () => {
    const html = `<!doctype html>
<html>
  <body>
    <article class="hero-teaser">
      <p>Featured teaser card at the top of the page with enough text to easily exceed 240 characters so a first-match regex would mistakenly pick this teaser card and drop the entire main essay that follows below in the second article element.</p>
    </article>
    <article class="main-essay">
      <h1>Essays on Software Craft</h1>
      <p>First unclosed paragraph discussing clarity in system interfaces and long-term maintainability.
      <p>Second unclosed paragraph exploring how small composable modules reduce debugging overhead across releases.
      <p>Third unclosed paragraph detailing empirical testing strategies for parsers and network clients.
      <ul>
        <li>First unclosed list item about determinism
        <li>Second unclosed list item about observability
      </ul>
      <p>Closing paragraph confirming the very end of the article is preserved completely.
    </article>
  </body>
</html>`;
    const article = extractArticleFromHtml(html, 'https://essays.example.com/craft');
    const joined = article.blocks.map((b) => b.text).join('\n');
    expect(joined).toContain('First unclosed paragraph');
    expect(joined).toContain('First unclosed list item');
    expect(joined).toContain('Closing paragraph confirming the very end');
  });

  it('falls back to JSON-LD articleBody when static DOM only contains a teaser', () => {
    const fullBody = [
      'Paragraph one of the full article stored in structured JSON-LD metadata for search engines and readers.',
      'Paragraph two explains the architecture in detail with concrete performance measurements and latency curves.',
      'Paragraph three covers failure modes, recovery protocols, and practical deployment lessons learned in production.',
      'Paragraph four concludes with actionable recommendations for engineering teams adopting the new workflow.',
    ].join('\n\n');
    const html = `<!doctype html>
<html>
  <head>
    <title>News Site</title>
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'NewsArticle',
      headline: 'Full Story From Structured Data',
      author: { '@type': 'Person', name: 'Linus Park' },
      articleBody: fullBody,
    })}</script>
  </head>
  <body>
    <article>
      <h1>Full Story From Structured Data</h1>
      <p>Short preview snippet before client hydration.</p>
    </article>
  </body>
</html>`;
    const article = extractArticleFromHtml(html, 'https://news.example.com/story');
    const joined = article.blocks.map((b) => b.text).join('\n');
    expect(article.author).toBe('Linus Park');
    expect(joined).toContain('Paragraph one of the full article');
    expect(joined).toContain('Paragraph four concludes with actionable recommendations');
  });

  it('extracts DOCX images, captions, native tables, and supports in-place table round-trip export', async () => {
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

    const buf = await buildRichSampleDocxBuffer();
    const zip = await JSZip.loadAsync(buf);
    const blocks = await extractDocxBlocksFromZip(zip as unknown as Parameters<typeof extractDocxBlocksFromZip>[0]);

    expect(blocks.some((b) => b.kind === 'heading' && b.text.includes('Quarterly Architecture Review'))).toBe(true);
    expect(blocks.some((b) => b.kind === 'paragraph' && b.text.includes('**Key finding**'))).toBe(true);

    const imgBlock = blocks.find((b) => b.kind === 'image');
    expect(imgBlock).toBeDefined();
    expect(imgBlock?.imageDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(imgBlock?.imageCaption).toContain('Figure 1: P99 latency');

    const tblBlock = blocks.find((b) => b.kind === 'table');
    expect(tblBlock).toBeDefined();
    expect(tblBlock?.tableRows).toEqual([
      ['Metric', 'Result'],
      ['Throughput', '12,400 req/s'],
    ]);
    expect(tblBlock?.docxCellTargets?.flat().filter(Boolean).length).toBe(4);

    const doc: ExportableDocument = {
      id: 'docx-rich-1',
      fileName: 'review.docx',
      format: 'docx',
      pageCount: 1,
      paragraphs: blocks.map((b, idx) => ({
        id: `p${idx}`,
        index: idx,
        kind: b.kind,
        text: b.text,
        headingLevel: b.headingLevel,
        tableRows: b.tableRows,
        imageDataUrl: b.imageDataUrl,
        imageCaption: b.imageCaption,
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
        if (s.text === 'Throughput') translations[s.id] = '吞吐量';
        else if (s.text.includes('Key finding')) translations[s.id] = '**核心发现**：延迟降低 42%。';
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
    expect(outXml).toContain('吞吐量');
    expect(outXml).toContain('核心发现：延迟降低 42%。');
    expect(outXml).not.toContain('**核心发现**');
    expect(outZip.file('word/media/chart.png')).not.toBeNull();

    // Also verify fresh DOCX export succeeds with image/table blocks
    const freshBytes = await exportFreshDocx({
      JSZip: JSZip as unknown as JsZipStaticLike,
      doc,
      translations,
      mode: 'bilingual-stacked',
    });
    expect(freshBytes.byteLength).toBeGreaterThan(1000);
  });

  it('parses standalone Markdown images with captions and protects link URLs during translation', () => {
    const md = `# Visual Guide\n\n![System Diagram](https://cdn.example.com/sys.png)\n*Figure 2: Request pipeline overview.*\n\nSee [our docs](https://docs.example.com/guide) for details.`;
    const blocks = parseMarkdownBlocks(md);
    const img = blocks.find((b) => b.kind === 'image');
    expect(img).toBeDefined();
    expect(img?.imageSrc).toBe('https://cdn.example.com/sys.png');
    expect(img?.imageCaption).toBe('Figure 2: Request pipeline overview.');

    const prot = protectInlineMarkdown('See [our docs](https://docs.example.com/guide) for details.');
    expect(prot.protectedText).toContain('[[U0]]');
    expect(prot.protectedText).not.toContain('https://docs.example.com/guide');
    const restored = restoreInlineMarkdown('请参阅 [我们的文档]([[U0]]) 了解详情。', prot.placeholders);
    expect(restored).toBe('请参阅 [我们的文档](https://docs.example.com/guide) 了解详情。');
  });

  it('exports offline HTML with embedded images (left figure + right translated caption) and clean Markdown links', () => {
    const doc: ExportableDocument = {
      id: 'web-img-1',
      fileName: 'article.html',
      format: 'web',
      pageCount: 1,
      richMarkdown: true,
      paragraphs: [
        {
          id: 'p_img',
          index: 0,
          kind: 'image',
          text: 'Figure 1: Pipeline architecture.',
          imageSrc: 'https://cdn.example.com/pipeline.png',
          imageAlt: 'Pipeline diagram',
          imageCaption: 'Figure 1: Pipeline architecture.',
          sentences: [{ id: 's_img', paragraphId: 'p_img', index: 0, text: 'Figure 1: Pipeline architecture.' }],
        },
      ],
    };
    const translations = { s_img: '图 1：流水线架构。' };
    const dataUrl = `data:image/png;base64,${TINY_PNG_BASE64}`;

    const html = exportStandaloneHtml({
      doc,
      translations,
      mode: 'bilingual-side',
      resolvedImageDataUrls: { p_img: dataUrl },
    });
    expect(html).toContain(dataUrl);
    expect(html).toContain('图 1：流水线架构。');
    expect(html).toContain('doc-figcaption');
    // Left figure appears once (not duplicated on the right)
    expect(html.split(dataUrl).length - 1).toBe(1);

    const md = exportMarkdownText({
      doc,
      translations,
      mode: 'bilingual-stacked',
    });
    expect(md).toContain('![Pipeline diagram](https://cdn.example.com/pipeline.png)');
    expect(md).toContain('Figure 1: Pipeline architecture.');
    expect(md).toContain('图 1：流水线架构。');
    expect(md).not.toContain('data:image/');
  });

  it('blocks private/loopback SSRF URLs in fetchSafeRemoteImage', async () => {
    await expect(fetchSafeRemoteImage('http://127.0.0.1/secret.png')).rejects.toThrow();
    await expect(fetchSafeRemoteImage('http://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(fetchSafeRemoteImage('file:///etc/passwd')).rejects.toThrow();
  });
});
