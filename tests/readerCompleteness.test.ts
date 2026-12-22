import { describe, expect, it } from 'vitest';
import {
  applyManualTranslationEdit,
  buildHeadingTocItems,
  buildOcrPdfBox,
  buildOcrTextLayerSpans,
  flattenPdfOutlineToToc,
  normalizeOcrRichBlock,
  parseMarkdownPipeTable,
  restoreOriginalTranslation
} from '../src/shared/doc/readerEnhancements';
import { mergeOcrBlocksIntoDocument, type ParsedDocument } from '../src/lib/docParser';

describe('readerCompleteness — OCR rich blocks & pipe tables', () => {
  it('parses Markdown pipe tables with alignment markers', () => {
    const md = [
      '| Model | Accuracy | Latency |',
      '| :--- | :---: | ---: |',
      '| Baseline | 81.2% | 120ms |',
      '| Lumina | 94.6% | 42ms |'
    ].join('\n');
    const parsed = parseMarkdownPipeTable(md);
    expect(parsed).not.toBeNull();
    expect(parsed!.tableRows).toEqual([
      ['Model', 'Accuracy', 'Latency'],
      ['Baseline', '81.2%', '120ms'],
      ['Lumina', '94.6%', '42ms']
    ]);
    expect(parsed!.tableAligns).toEqual(['left', 'center', 'right']);
    expect(parsed!.tableHasHeader).toBe(true);
  });

  it('normalizes OCR math_display with \\text{} labels into translatable template', () => {
    const norm = normalizeOcrRichBlock({
      kind: 'math_display',
      text: '$$\\text{Attention}(Q,K,V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$'
    });
    expect(norm).not.toBeNull();
    expect(norm!.kind).toBe('math');
    expect(norm!.mathLatex).toContain('\\text{Attention}');
    expect(norm!.mathTemplate).toBeTruthy();
    expect(norm!.mathLabels && norm!.mathLabels.length).toBeGreaterThan(0);
    expect(norm!.skipTranslation).toBeUndefined();
  });

  it('normalizes pure symbol math_display as skipTranslation', () => {
    const norm = normalizeOcrRichBlock({
      kind: 'math_display',
      text: 'E = mc^2'
    });
    expect(norm).not.toBeNull();
    expect(norm!.kind).toBe('math');
    expect(norm!.mathLatex).toBe('E = mc^2');
    expect(norm!.skipTranslation).toBe(true);
  });

  it('normalizes OCR table blocks and auto-detects pipe tables inside paragraph kind', () => {
    const tableText = '| Key | Value |\n| --- | --- |\n| Alpha | 0.95 |';
    const norm = normalizeOcrRichBlock({ kind: 'paragraph', text: tableText });
    expect(norm).not.toBeNull();
    expect(norm!.kind).toBe('table');
    expect(norm!.tableRows).toEqual([
      ['Key', 'Value'],
      ['Alpha', '0.95']
    ]);
  });

  it('normalizes fenced code, blockquote, list_item, and heading with clamped level', () => {
    const code = normalizeOcrRichBlock({ kind: 'code', text: '```python\ndef f(x):\n  return x + 1\n```' });
    expect(code?.kind).toBe('code');
    expect(code?.codeLang).toBe('python');
    expect(code?.text).toBe('def f(x):\n  return x + 1');
    expect(code?.skipTranslation).toBe(true);

    const bq = normalizeOcrRichBlock({ kind: 'blockquote', text: '> Quoted insight here.' });
    expect(bq?.kind).toBe('blockquote');
    expect(bq?.text).toBe('Quoted insight here.');

    const li = normalizeOcrRichBlock({ kind: 'list_item', text: '2. Second step in pipeline.' });
    expect(li?.kind).toBe('list-item');
    expect(li?.listMarker).toBe('2.');
    expect(li?.text).toBe('Second step in pipeline.');

    const h = normalizeOcrRichBlock({ kind: 'heading', headingLevel: 9, text: '## 3.2 Experiments' });
    expect(h?.kind).toBe('heading');
    expect(h?.headingLevel).toBe(4);
    expect(h?.text).toBe('3.2 Experiments');
  });

  it('converts 0..1000 normalized OCR bbox into PDF coordinate box', () => {
    const box = buildOcrPdfBox([100, 200, 300, 800], 600, 800, 42);
    expect(box).not.toBeNull();
    expect(box!.x).toBeCloseTo(120);
    expect(box!.w).toBeCloseTo(360);
    expect(box!.h).toBeCloseTo(160);
    expect(box!.y).toBeCloseTo(800 - 240);
  });
});

describe('readerCompleteness — full-page AI Vision re-OCR replacement', () => {
  it('replaces ALL paragraphs on a normal vector PDF page and reports removed/added sentence IDs', () => {
    const doc: ParsedDocument = {
      id: 'pdf-test',
      fileName: 'paper.pdf',
      format: 'pdf',
      fileSize: 2048,
      pageCount: 2,
      charCount: 120,
      sentenceCount: 3,
      detectedLang: 'en-US',
      paragraphs: [
        {
          id: 'p0',
          index: 0,
          kind: 'paragraph',
          pageNumber: 1,
          text: 'Page one stays untouched.',
          sentences: [{ id: 'p0-s0', paragraphId: 'p0', index: 0, text: 'Page one stays untouched.' }]
        },
        {
          id: 'p1',
          index: 1,
          kind: 'paragraph',
          pageNumber: 2,
          text: 'Garbled formula x 2 + y 2.',
          sentences: [
            { id: 'p1-s0', paragraphId: 'p1', index: 0, text: 'Garbled formula x 2 + y 2.' },
            { id: 'p1-s1', paragraphId: 'p1', index: 1, text: 'Second garbled line.' }
          ]
        }
      ]
    };

    const merged = mergeOcrBlocksIntoDocument(
      doc,
      2,
      [
        { kind: 'heading', headingLevel: 2, text: '2. Method', bbox: [50, 80, 100, 420] },
        { kind: 'math_display', text: 'x^2 + y^2 = r^2', bbox: [120, 100, 200, 500] },
        { kind: 'table', text: '| A | B |\n| --- | --- |\n| 1 | 2 |', bbox: [240, 80, 420, 700] }
      ],
      { width: 612, height: 792 }
    );

    expect(merged.removedSentenceIds).toEqual(['p1-s0', 'p1-s1']);
    expect(merged.addedSentenceIds.length).toBeGreaterThan(0);
    expect(merged.updatedDoc.richMarkdown).toBe(true);
    expect(merged.updatedDoc.ocrAppliedPages).toEqual([2]);
    expect(merged.updatedDoc.paragraphs[0].id).toBe('p0');
    const page2 = merged.updatedDoc.paragraphs.filter((p) => p.pageNumber === 2);
    expect(page2.map((p) => p.kind)).toEqual(['heading', 'math', 'table']);
    expect(page2[2].tableRows).toEqual([
      ['A', 'B'],
      ['1', '2']
    ]);
  });
});

describe('readerCompleteness — TOC outline & OCR transparent TextLayer spans', () => {
  it('builds TOC from heading paragraphs and falls back to pages for headingless multi-page PDFs', () => {
    const items = buildHeadingTocItems(
      [
        { id: 'p0', kind: 'heading', headingLevel: 1, pageNumber: 1, text: 'Introduction' },
        { id: 'p1', kind: 'paragraph', pageNumber: 1, text: 'Body text' },
        { id: 'p2', kind: 'heading', headingLevel: 2, pageNumber: 3, text: 'Related Work' }
      ],
      { format: 'pdf', pageCount: 3 }
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ title: 'Introduction', level: 1, paragraphId: 'p0', pageNumber: 1 });
    expect(items[1]).toMatchObject({ title: 'Related Work', level: 2, paragraphId: 'p2', pageNumber: 3 });

    const pageFallback = buildHeadingTocItems(
      [{ id: 'p0', kind: 'paragraph', pageNumber: 1, text: 'Only prose' }],
      { format: 'pdf', pageCount: 3 }
    );
    expect(pageFallback).toHaveLength(3);
    expect(pageFallback[2]).toMatchObject({ title: '第 3 页', pageNumber: 3 });
  });

  it('flattens nested PDF outline items with async destination resolution', async () => {
    const raw = [
      {
        title: 'Chapter 1',
        dest: 'ch1',
        items: [{ title: '1.1 Motivation', dest: 'ch1_1', items: [] }]
      }
    ];
    const items = await flattenPdfOutlineToToc(raw, async (dest) => (dest === 'ch1' ? 1 : 2));
    expect(items).toEqual([
      { id: 'toc-pdf-1', title: 'Chapter 1', level: 1, pageNumber: 1 },
      { id: 'toc-pdf-2', title: '1.1 Motivation', level: 2, pageNumber: 2 }
    ]);
  });

  it('generates positioned multi-line transparent OCR TextLayer spans for scanned PDFs', () => {
    const longParagraph =
      'Large language models have revolutionized bilingual document reading workflows by preserving complex mathematical expressions, structured tables, and original academic layouts across multiple pages.';
    const spans = buildOcrTextLayerSpans(
      [
        {
          id: 'ocr-p1-0',
          text: longParagraph,
          pdfBoxes: [
            {
              x: 60,
              y: 550,
              w: 480,
              h: 160,
              pageWidth: 600,
              pageHeight: 800,
              fontSize: 12,
              column: 'span',
              charWeight: longParagraph.length,
              lineRects: []
            }
          ]
        }
      ],
      600,
      800
    );
    expect(spans.length).toBeGreaterThanOrEqual(2);
    expect(spans[0].leftPx).toBeCloseTo(60);
    expect(spans[0].topPx).toBeCloseTo(90);
    expect(spans[1].topPx).toBeGreaterThan(spans[0].topPx);
    expect(spans.map((s) => s.text).join(' ')).toBe(longParagraph);
  });
});

describe('readerCompleteness — inline translation micro-editing & restore', () => {
  it('records original AI translation on first edit, preserves it on re-edit, and cleans flag on restore', () => {
    const tr0 = { 'p0-s0': '初始 AI 译文' };
    const orig0 = {};

    const step1 = applyManualTranslationEdit(tr0, orig0, 'p0-s0', '人工润色译文一');
    expect(step1.changed).toBe(true);
    expect(step1.translations['p0-s0']).toBe('人工润色译文一');
    expect(step1.editedOriginals['p0-s0']).toBe('初始 AI 译文');

    const step2 = applyManualTranslationEdit(step1.translations, step1.editedOriginals, 'p0-s0', '人工润色译文二');
    expect(step2.changed).toBe(true);
    expect(step2.translations['p0-s0']).toBe('人工润色译文二');
    expect(step2.editedOriginals['p0-s0']).toBe('初始 AI 译文');

    const emptyAttempt = applyManualTranslationEdit(step2.translations, step2.editedOriginals, 'p0-s0', '   ');
    expect(emptyAttempt.changed).toBe(false);

    const restored = restoreOriginalTranslation(step2.translations, step2.editedOriginals, 'p0-s0');
    expect(restored.restored).toBe(true);
    expect(restored.translations['p0-s0']).toBe('初始 AI 译文');
    expect(restored.editedOriginals['p0-s0']).toBeUndefined();
  });

  it('clears edited flag automatically if user edits text back to exact original AI translation', () => {
    const step1 = applyManualTranslationEdit({ s1: '原译' }, {}, 's1', '修改后');
    const step2 = applyManualTranslationEdit(step1.translations, step1.editedOriginals, 's1', '原译');
    expect(step2.changed).toBe(true);
    expect(step2.translations.s1).toBe('原译');
    expect(step2.editedOriginals.s1).toBeUndefined();
  });
});
