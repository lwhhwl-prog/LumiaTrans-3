// Lumina Translate — Offline Document Parser (PDF / DOCX / TXT) & IndexedDB Store
// Runs 100% locally inside Chrome Extension reader.html (MV3 CSP compliant)

(function initLuminaDocParser(global) {
  const ABBREVIATIONS = new Set([
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc',
    'fig', 'eq', 'al', 'no', 'vol', 'ch', 'sec', 'inc', 'ltd', 'co',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
    'e.g', 'i.e', 'u.s', 'u.k', 'a.m', 'p.m', 'ph.d', 'cf', 'approx', 'ref'
  ]);

  function computeDocumentHash(fileName, textSample, totalChars) {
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

  function detectDocumentLanguage(text) {
    const langApi = global.LuminaCore?.languages;
    if (langApi?.detectTextLanguage) {
      return langApi.detectTextLanguage(text.slice(0, 4000));
    }
    const sample = text.slice(0, 4000);
    const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    return cjk * 2.2 >= latin ? 'zh-CN' : 'en-US';
  }

  function splitIntoSentences(paragraphText) {
    const clean = String(paragraphText || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= 24) return [clean];

    const results = [];
    let start = 0;
    const len = clean.length;

    for (let i = 0; i < len; i++) {
      const ch = clean[i];
      const isCjkEnd = ch === '。' || ch === '！' || ch === '？' || ch === '；';
      const isAsciiEnd = ch === '.' || ch === '!' || ch === '?';
      if (!isCjkEnd && !isAsciiEnd) continue;

      let end = i + 1;
      while (end < len && /[.!?。！？"'”’）)\]】》]/.test(clean[end])) {
        end++;
      }

      if (isAsciiEnd) {
        if (ch === '.' && i > 0 && i + 1 < len && /\d/.test(clean[i - 1]) && /\d/.test(clean[i + 1])) {
          continue;
        }
        if (end < len && !/\s/.test(clean[end])) {
          continue;
        }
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

  function buildParagraphs(rawBlocks) {
    const mdCore = global.LuminaCore?.markdown;
    const splitFn = mdCore?.splitMarkdownSentences || splitIntoSentences;
    const paragraphs = [];
    for (const block of rawBlocks) {
      const pIdx = paragraphs.length;
      const pId = `p${pIdx}`;

      if (block.kind === 'hr' || block.kind === 'code') {
        paragraphs.push({
          id: pId,
          index: pIdx,
          kind: block.kind,
          codeLang: block.codeLang,
          text: String(block.text || ''),
          sentences: [],
          skipTranslation: true
        });
        continue;
      }

      if (block.kind === 'math') {
        const labels = Array.isArray(block.mathLabels) ? block.mathLabels : [];
        const sentences = labels.map((label, sIdx) => ({
          id: `${pId}-s${sIdx}`,
          paragraphId: pId,
          index: sIdx,
          text: String(label || ''),
          mathLabelIndex: sIdx
        }));
        paragraphs.push({
          id: pId,
          index: pIdx,
          kind: 'math',
          pageNumber: block.pageNumber,
          text: String(block.mathLatex || block.text || ''),
          mathLatex: String(block.mathLatex || block.text || ''),
          mathTemplate: block.mathTemplate,
          mathLabels: labels.length > 0 ? labels : undefined,
          sentences,
          skipTranslation: sentences.length === 0
        });
        continue;
      }

      if (block.kind === 'image') {
        const captionText = String(block.imageCaption || block.text || '').replace(/\s+/g, ' ').trim();
        const sentenceTexts = captionText ? splitFn(captionText) : [];
        const sentences = sentenceTexts.map((sText, sIdx) => ({
          id: `${pId}-s${sIdx}`,
          paragraphId: pId,
          index: sIdx,
          text: sText
        }));
        const rawSrc = typeof block.imageSrc === 'string' ? block.imageSrc : undefined;
        const promotedDataUrl =
          block.imageDataUrl || (rawSrc && rawSrc.startsWith('data:image/') ? rawSrc : undefined);
        const cleanSrc = rawSrc && rawSrc.startsWith('data:image/') ? undefined : rawSrc;
        const cleanGallery = Array.isArray(block.galleryImages)
          ? block.galleryImages.map((g) => {
              if (!g) return g;
              const gSrc = typeof g.src === 'string' ? g.src : undefined;
              if (!g.dataUrl && gSrc && gSrc.startsWith('data:image/')) {
                return { ...g, dataUrl: gSrc, src: undefined };
              }
              return g;
            })
          : undefined;
        paragraphs.push({
          id: pId,
          index: pIdx,
          kind: 'image',
          pageNumber: block.pageNumber,
          text: captionText || String(block.imageAlt || ''),
          imageSrc: cleanSrc,
          imageDataUrl: promotedDataUrl,
          imageAlt: block.imageAlt,
          imageCaption: captionText || undefined,
          imageWidth: block.imageWidth,
          imageHeight: block.imageHeight,
          galleryImages: cleanGallery,
          docxTarget: block.docxTarget,
          sentences,
          skipTranslation: sentences.length === 0
        });
        continue;
      }

      if (block.kind === 'table' && Array.isArray(block.tableRows) && block.tableRows.length > 0) {
        const sentences = [];
        let sIdx = 0;
        block.tableRows.forEach((row, rIdx) => {
          row.forEach((cell, cIdx) => {
            if (block.tableCellSpans?.[rIdx]?.[cIdx]?.merged) return;
            const cleanCell = String(cell || '').trim();
            if (!cleanCell) return;
            sentences.push({
              id: `${pId}-s${sIdx}`,
              paragraphId: pId,
              index: sIdx,
              text: cleanCell,
              cellRow: rIdx,
              cellCol: cIdx
            });
            sIdx++;
          });
        });
        paragraphs.push({
          id: pId,
          index: pIdx,
          kind: 'table',
          pageNumber: block.pageNumber,
          text: String(block.text || ''),
          tableRows: block.tableRows,
          tableAligns: block.tableAligns,
          tableHasHeader: block.tableHasHeader !== false,
          tableCellSpans: block.tableCellSpans,
          docxCellTargets: block.docxCellTargets,
          sentences,
          skipTranslation: sentences.length === 0
        });
        continue;
      }

      const trimmed = String(block.text || '').replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      const isPlaceholder = Boolean(block.isScannedPlaceholder);
      const sentenceTexts = isPlaceholder
        ? []
        : block.kind === 'heading'
          ? [trimmed]
          : splitFn(trimmed);
      const sentences = sentenceTexts.map((sText, sIdx) => ({
        id: `${pId}-s${sIdx}`,
        paragraphId: pId,
        index: sIdx,
        text: sText
      }));
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: block.kind || 'paragraph',
        headingLevel: block.headingLevel,
        listMarker: block.listMarker,
        listDepth: block.listDepth,
        pageNumber: block.pageNumber,
        text: trimmed,
        sentences,
        docxTarget: block.docxTarget,
        pdfBoxes: block.pdfBoxes,
        ...(isPlaceholder ? { isScannedPlaceholder: true } : {})
      });
    }
    return paragraphs;
  }

  function decodeTextBuffer(buffer) {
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

  function buildMarkdownParagraphs(blocks) {
    const mdCore = global.LuminaCore?.markdown;
    const splitFn = mdCore?.splitMarkdownSentences || splitIntoSentences;
    const paragraphs = [];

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
          skipTranslation: true
        });
        continue;
      }

      if (block.kind === 'image') {
        const captionText = String(block.imageCaption || block.text || '').replace(/\s+/g, ' ').trim();
        const sentenceTexts = captionText ? splitFn(captionText) : [];
        const sentences = sentenceTexts.map((sText, sIdx) => ({
          id: `${pId}-s${sIdx}`,
          paragraphId: pId,
          index: sIdx,
          text: sText
        }));
        paragraphs.push({
          id: pId,
          index: pIdx,
          kind: 'image',
          text: captionText || String(block.imageAlt || ''),
          imageSrc: block.imageSrc,
          imageAlt: block.imageAlt,
          imageCaption: captionText || undefined,
          imageWidth: block.imageWidth,
          imageHeight: block.imageHeight,
          sentences,
          skipTranslation: sentences.length === 0
        });
        continue;
      }

      if (block.kind === 'math') {
        const labels = Array.isArray(block.mathLabels) ? block.mathLabels : [];
        const sentences = labels.map((label, sIdx) => ({
          id: `${pId}-s${sIdx}`,
          paragraphId: pId,
          index: sIdx,
          text: label,
          mathLabelIndex: sIdx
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
          skipTranslation: sentences.length === 0
        });
        continue;
      }

      if (block.kind === 'table' && Array.isArray(block.tableRows) && block.tableRows.length > 0) {
        const sentences = [];
        let sIdx = 0;
        block.tableRows.forEach((row, rIdx) => {
          row.forEach((cell, cIdx) => {
            const cleanCell = String(cell || '').trim();
            if (!cleanCell) return;
            sentences.push({
              id: `${pId}-s${sIdx}`,
              paragraphId: pId,
              index: sIdx,
              text: cleanCell,
              cellRow: rIdx,
              cellCol: cIdx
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
          skipTranslation: sentences.length === 0
        });
        continue;
      }

      const trimmed = String(block.text || '').replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      const sentenceTexts = block.kind === 'heading' ? [trimmed] : splitFn(trimmed);
      const sentences = sentenceTexts.map((sText, sIdx) => ({
        id: `${pId}-s${sIdx}`,
        paragraphId: pId,
        index: sIdx,
        text: sText
      }));
      paragraphs.push({
        id: pId,
        index: pIdx,
        kind: block.kind,
        headingLevel: block.headingLevel,
        listMarker: block.listMarker,
        listDepth: block.listDepth,
        text: trimmed,
        sentences
      });
    }

    return paragraphs;
  }

  function parseMarkdownText(text, fileName, fileSize) {
    const mdCore = global.LuminaCore?.markdown;
    if (!mdCore?.parseMarkdownBlocks) {
      return parsePlainText(text, fileName, fileSize, true);
    }
    const blocks = mdCore.parseMarkdownBlocks(text);
    const paragraphs = buildMarkdownParagraphs(blocks);
    const fullText = paragraphs.map((p) => p.text).join('\n');
    const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

    return {
      id: computeDocumentHash(fileName, fullText, fullText.length),
      fileName,
      format: 'md',
      fileSize: fileSize || fullText.length,
      pageCount: 1,
      charCount: fullText.length,
      sentenceCount,
      paragraphs,
      detectedLang: detectDocumentLanguage(fullText),
      richMarkdown: true
    };
  }

  function parsePlainText(text, fileName, fileSize, forcePlain) {
    const mdCore = global.LuminaCore?.markdown;
    if (!forcePlain && mdCore && (mdCore.isMarkdownFileName(fileName) || mdCore.looksLikeMarkdownOrMath(text))) {
      return parseMarkdownText(text, fileName, fileSize);
    }
    const normalized = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    const rawChunks = normalized.split(/\n{2,}/).map((c) => c.trim()).filter(Boolean);
    const blocks = [];

    for (const chunk of rawChunks) {
      const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === 1 && (/^#{1,6}\s+/.test(lines[0]) || (lines[0].length <= 72 && !/[。.!?]$/.test(lines[0]) && blocks.length === 0))) {
        blocks.push({ text: lines[0].replace(/^#{1,6}\s+/, ''), kind: 'heading' });
        continue;
      }
      let buffer = [];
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
      fileSize: fileSize || fullText.length,
      pageCount: 1,
      charCount: fullText.length,
      sentenceCount,
      paragraphs,
      detectedLang: detectDocumentLanguage(fullText)
    };
  }

  async function parseDocxBuffer(buffer, fileName) {
    if (typeof global.JSZip === 'undefined') {
      throw new Error('缺少本地 JSZip 模块，请重新下载完整版 Lumina 扩展包。');
    }
    const zip = await global.JSZip.loadAsync(buffer);
    let blocks;
    if (global.LuminaCore?.exporter?.extractDocxBlocksFromZip) {
      blocks = await global.LuminaCore.exporter.extractDocxBlocksFromZip(zip);
    } else {
      const docFile = zip.file('word/document.xml');
      if (!docFile) {
        throw new Error('无效的 Word (.docx) 文件：未找到 word/document.xml。');
      }
      const xmlText = await docFile.async('string');
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
      if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
        throw new Error('Word XML 解析失败，请确认文件未损坏。');
      }
      blocks = [];
      const pNodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'p'));
      for (const pNode of pNodes) {
        const parts = [];
        const walk = (node) => {
          for (let i = 0; i < node.childNodes.length; i++) {
            const child = node.childNodes[i];
            if (child.nodeType === 1) {
              const local = child.localName;
              if (local === 't') parts.push(child.textContent || '');
              else if (local === 'tab' || local === 'br' || local === 'cr') parts.push(' ');
              else if (local !== 'pPr' && local !== 'rPr' && local !== 'del' && local !== 'txbxContent' && local !== 'Fallback') walk(child);
            }
          }
        };
        walk(pNode);
        const text = parts.join('').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ text, kind: 'paragraph' });
      }
    }

    if (!blocks || blocks.length === 0) {
      throw new Error('未在 Word 文档中提取到可读文本或插图内容。');
    }

    const paragraphs = buildParagraphs(blocks);
    const fullText = paragraphs.map((p) => p.text).join('\n');
    const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);
    const docId = computeDocumentHash(fileName, fullText || `docx:${buffer.byteLength}`, fullText.length || buffer.byteLength);

    let imgSeq = 0;
    paragraphs.forEach((p) => {
      if (p.kind === 'image') {
        if (p.imageDataUrl) {
          p.imageAssetKey = `${docId}:img:${imgSeq++}`;
        }
        if (Array.isArray(p.galleryImages) && p.galleryImages.length > 0) {
          p.galleryImages = p.galleryImages.map((item) =>
            item.dataUrl ? { ...item, assetKey: `${docId}:img:${imgSeq++}` } : item
          );
        }
      }
    });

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
      sourceAssetKey: `${docId}:source:docx`
    };
  }

  let cachedPdfjs = null;
  async function loadPdfJs() {
    if (cachedPdfjs) return cachedPdfjs;
    if (global.__LUMINA_PDFJS_OVERRIDE__) {
      cachedPdfjs = global.__LUMINA_PDFJS_OVERRIDE__;
      return cachedPdfjs;
    }
    const modUrl = typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL('vendor/pdf.min.mjs')
      : './vendor/pdf.min.mjs';
    const workerUrl = typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL('vendor/pdf.worker.min.mjs')
      : './vendor/pdf.worker.min.mjs';
    const pdfjs = await import(modUrl);
    if (pdfjs?.GlobalWorkerOptions) {
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    }
    cachedPdfjs = pdfjs;
    return pdfjs;
  }

  function buildPdfDocumentOptions(pdfjs, buffer, extra) {
    const hasChromeRuntime = typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function';
    const opts = {
      // Always clone into an independent ArrayBuffer because PDF.js transfers `data.buffer`
      // to its Web Worker, detaching the passed buffer.
      data: new Uint8Array(buffer.slice(0)),
      useSystemFonts: true,
      disableFontFace: Boolean(extra && extra.disableFontFace),
      verbosity: pdfjs?.VerbosityLevel?.ERRORS ?? 0
    };
    if (hasChromeRuntime) {
      opts.cMapUrl = chrome.runtime.getURL('vendor/pdfjs/cmaps/');
      opts.cMapPacked = true;
      opts.standardFontDataUrl = chrome.runtime.getURL('vendor/pdfjs/standard_fonts/');
    }
    return opts;
  }

  function normalizePdfParseError(err) {
    const name = err && typeof err === 'object' ? String(err.name || '') : '';
    const msg = err && typeof err === 'object' && 'message' in err ? String(err.message || '') : String(err || '');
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

  async function parsePdfBuffer(buffer, fileName, onProgress) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
      throw new Error('PDF 文件内容为空或无法读取，请重新选择有效的 .pdf 文件。');
    }

    // Clone upfront BEFORE pdfjs transfers data to its Worker (which detaches the passed ArrayBuffer).
    const originalByteLength = buffer.byteLength;
    const sourceBufferCopy = buffer.slice(0);

    const pdfjs = await loadPdfJs();
    let loadingTask = null;
    try {
      loadingTask = pdfjs.getDocument(buildPdfDocumentOptions(pdfjs, sourceBufferCopy, { disableFontFace: true }));
      const pdf = await loadingTask.promise;
      const totalPages = pdf.numPages;

      const blocks = [];
      const allHeights = [];
      const pageLinesList = [];
      const layoutPages = [];
      const scannedPages = [];
      const hasCoreLayout = Boolean(global.LuminaCore?.pdfLayout?.layoutPdfPagesToBlocks);

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      if (typeof onProgress === 'function') onProgress(pageNum, totalPages);
      const page = await pdf.getPage(pageNum);
      const viewport = typeof page.getViewport === 'function' ? page.getViewport({ scale: 1 }) : { width: 612, height: 792 };
      const content = await page.getTextContent();

      const items = [];
      let pageCharCount = 0;
      const vpW = Number(viewport?.width) || 612;
      const vpH = Number(viewport?.height) || 792;
      const normalizeItem = global.LuminaCore?.pdfLayout?.normalizePdfTextItemToViewport;
      for (const raw of content.items) {
        if (!raw || typeof raw.str !== 'string' || !raw.str.trim()) continue;
        let item;
        if (typeof normalizeItem === 'function') {
          item = normalizeItem(raw, viewport?.transform, vpW, vpH);
        } else {
          const tr = raw.transform || [1, 0, 0, 1, 0, 0];
          const h = Math.max(Math.abs(tr[3]) || Math.abs(raw.height) || 11, 6);
          const w = Math.max(Number(raw.width) || raw.str.length * h * 0.5, 1);
          item = { str: raw.str, x: tr[4] || 0, y: tr[5] || 0, w, h };
        }
        items.push(item);
        pageCharCount += raw.str.replace(/\s+/g, '').length;
        allHeights.push(item.h);
      }

      if (items.length === 0 || pageCharCount < 20) {
        scannedPages.push(pageNum);
        continue;
      }

      if (hasCoreLayout) {
        layoutPages.push({
          pageNumber: pageNum,
          width: Number(viewport?.width) || 612,
          height: Number(viewport?.height) || 792,
          items
        });
        continue;
      }

      items.sort((a, b) => {
        if (Math.abs(b.y - a.y) > Math.min(a.h, b.h) * 0.45) return b.y - a.y;
        return a.x - b.x;
      });

      const lines = [];
      for (const item of items) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - item.y) <= Math.max(last.height, item.h) * 0.48) {
          const needsSpace =
            !/[\u4e00-\u9fff]$/.test(last.text) &&
            !/^[\u4e00-\u9fff.,;:!?)\]]/.test(item.str) &&
            !last.text.endsWith(' ') &&
            !item.str.startsWith(' ');
          last.text += (needsSpace ? ' ' : '') + item.str;
          last.height = Math.max(last.height, item.h);
        } else {
          lines.push({ y: item.y, x: item.x, height: item.h, text: item.str.trim() });
        }
      }
      pageLinesList.push({ pageNumber: pageNum, lines });
    }

    if (hasCoreLayout && layoutPages.length > 0) {
      const smartBlocks = global.LuminaCore.pdfLayout.layoutPdfPagesToBlocks(layoutPages);
      for (const blk of smartBlocks) {
        blocks.push(blk);
      }
    } else {
      allHeights.sort((a, b) => a - b);
      const medianH = allHeights.length > 0 ? allHeights[Math.floor(allHeights.length * 0.5)] : 11;

      for (const { pageNumber, lines } of pageLinesList) {
        let curText = '';
        let curIsHeading = false;
        let prevLine = null;

        const flush = () => {
          const cleaned = curText.replace(/\s+/g, ' ').trim();
          if (cleaned && !/^\d{1,4}$/.test(cleaned)) {
            blocks.push({
              text: cleaned,
              kind: curIsHeading && cleaned.length <= 140 ? 'heading' : 'paragraph',
              pageNumber
            });
          }
          curText = '';
          curIsHeading = false;
        };

        for (const line of lines) {
          const text = line.text.trim();
          if (!text) continue;
          const lineIsHeading = line.height >= medianH * 1.24 && text.length <= 120;

          if (!prevLine) {
            curText = text;
            curIsHeading = lineIsHeading;
            prevLine = line;
            continue;
          }

          const verticalGap = Math.abs(prevLine.y - line.y);
          const lineStep = Math.max(prevLine.height, line.height, medianH);
          const largeGap = verticalGap > lineStep * 1.55;
          const styleChanged = lineIsHeading !== curIsHeading;
          const startsList = /^([-*•▪◦]|\d+[.)、])\s+/.test(text);
          const prevEndedCleanly = /[.!?。！？:：]$/.test(prevLine.text.trim());
          const indentShift = line.x - prevLine.x > medianH * 1.6 && prevEndedCleanly;

          if (largeGap || styleChanged || startsList || indentShift) {
            flush();
            curText = text;
            curIsHeading = lineIsHeading;
          } else if (curText.endsWith('-') && /^[a-z]/.test(text)) {
            curText = curText.slice(0, -1) + text;
          } else if (/[\u4e00-\u9fff]$/.test(curText) && /^[\u4e00-\u9fff]/.test(text)) {
            curText += text;
          } else {
            curText += ` ${text}`;
          }
          prevLine = line;
        }
        flush();
      }
    }

    if (scannedPages.length > 0) {
      for (const sp of scannedPages) {
        blocks.push({
          text: `第 ${sp} 页为图片扫描页，点击即可使用本机渲染 + 视觉 AI OCR 识别原文并双语对照。`,
          kind: 'paragraph',
          pageNumber: sp,
          isScannedPlaceholder: true
        });
      }
      blocks.sort((a, b) => (a.pageNumber || 0) - (b.pageNumber || 0));
    }

    if (blocks.length === 0) {
      throw new Error('未在该 PDF 中检测到可提取文本或有效页面。');
    }

    const paragraphs = buildParagraphs(blocks);
    const fullText = paragraphs
      .filter((p) => !p.isScannedPlaceholder)
      .map((p) => p.text)
      .join('\n');
    const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);
    const hashSeed = fullText || `scanned-pdf:${fileName}:${totalPages}:${originalByteLength}`;

      const docId = computeDocumentHash(fileName, hashSeed, fullText.length || originalByteLength);
      return {
        id: docId,
        fileName,
        format: 'pdf',
        fileSize: originalByteLength,
        pageCount: totalPages,
        charCount: fullText.length,
        sentenceCount,
        paragraphs,
        detectedLang: fullText.length > 0 ? detectDocumentLanguage(fullText) : 'en-US',
        sourceBuffer: sourceBufferCopy,
        sourceAssetKey: `${docId}:source:pdf`,
        ...(scannedPages.length > 0 ? { scannedPages } : {})
      };
    } catch (err) {
      throw normalizePdfParseError(err);
    } finally {
      if (loadingTask && typeof loadingTask.destroy === 'function') {
        await loadingTask.destroy().catch(() => {});
      }
    }
  }

  async function renderPdfPageToJpegBase64(sourceBuffer, pageNumber, maxWidth = 1400) {
    if (!(sourceBuffer instanceof ArrayBuffer) || sourceBuffer.byteLength === 0) {
      throw new Error('当前文档缺少原始 PDF 二进制数据，请重新拖入该 PDF 后再执行 OCR。');
    }
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument(
      buildPdfDocumentOptions(pdfjs, sourceBuffer.slice(0), { disableFontFace: false })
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
      if (!ctx) throw new Error('画布初始化失败，无法渲染扫描页。');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
      const base64 = dataUrl.split(',')[1] || '';
      canvas.width = 0;
      canvas.height = 0;
      if (!base64) throw new Error('扫描页图像编码为空。');
      return {
        imageBase64: base64,
        mimeType: 'image/jpeg',
        pageWidth: Number(baseViewport?.width) || 612,
        pageHeight: Number(baseViewport?.height) || 792
      };
    } finally {
      await loadingTask.destroy().catch(() => {});
    }
  }

  function mergeOcrBlocksIntoDocument(doc, pageNumber, ocrBlocks, pageSize) {
    const newParagraphs = [];
    const addedSentenceIds = [];
    const removedSentenceIds = [];
    let inserted = false;
    const pageW = Number(pageSize?.width) || 612;
    const pageH = Number(pageSize?.height) || 792;
    const mapOcrBbox = global.LuminaCore?.pdfLayout?.ocrBboxToPdfColumnBox;
    const normalizeBlock = global.LuminaCore?.readerEnhancements?.normalizeOcrRichBlock;
    const splitMd = global.LuminaCore?.markdown?.splitMarkdownSentences || splitIntoSentences;

    const makeOcrParagraphs = () => {
      const out = [];
      for (const rawBlk of Array.isArray(ocrBlocks) ? ocrBlocks : []) {
        const norm = typeof normalizeBlock === 'function'
          ? normalizeBlock(rawBlk)
          : {
              kind: rawBlk?.kind === 'heading' ? 'heading' : 'paragraph',
              text: String(rawBlk?.text || '').replace(/\s+/g, ' ').trim(),
              bbox: Array.isArray(rawBlk?.bbox) && rawBlk.bbox.length === 4 ? rawBlk.bbox : undefined
            };
        if (!norm || !norm.text) continue;
        const idx = out.length;
        const pId = `ocr-p${pageNumber}-${idx}`;
        const box = norm.bbox && typeof mapOcrBbox === 'function'
          ? mapOcrBbox(norm.bbox, pageW, pageH, norm.text.length)
          : null;
        const sentences = [];

        if (norm.kind === 'math') {
          if (Array.isArray(norm.mathLabels) && norm.mathLabels.length > 0) {
            norm.mathLabels.forEach((label, mIdx) => {
              const sId = `${pId}-m${mIdx}`;
              addedSentenceIds.push(sId);
              sentences.push({ id: sId, paragraphId: pId, index: mIdx, text: label, mathLabelIndex: mIdx });
            });
          }
        } else if (norm.kind === 'table' && Array.isArray(norm.tableRows) && norm.tableRows.length > 0) {
          let sIdx = 0;
          for (let r = 0; r < norm.tableRows.length; r++) {
            for (let c = 0; c < norm.tableRows[r].length; c++) {
              const cellText = String(norm.tableRows[r][c] || '').trim();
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
                tableRow: r,
                tableCol: c
              });
            }
          }
        } else if (norm.kind === 'code' || norm.skipTranslation) {
          // Keep code verbatim
        } else {
          const sentenceTexts = norm.kind === 'heading' ? [norm.text] : splitMd(norm.text);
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
          ...(box ? { pdfBoxes: [box] } : {})
        });
      }
      return out;
    };

    const replacementParagraphs = makeOcrParagraphs();
    for (const para of doc.paragraphs || []) {
      if (para.pageNumber === pageNumber) {
        for (const s of para.sentences || []) {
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
      (p) => p.kind === 'math' || p.kind === 'table' || p.kind === 'code' || p.isMarkdown
    );

    return {
      updatedDoc: {
        ...doc,
        paragraphs: reindexed,
        charCount: fullText.length,
        sentenceCount,
        detectedLang: fullText.length > 0 ? detectDocumentLanguage(fullText) : doc.detectedLang,
        richMarkdown: Boolean(doc.richMarkdown || hasRichBlock),
        scannedPages: remainingScanned.length > 0 ? remainingScanned : undefined,
        ocrAppliedPages: applied
      },
      addedSentenceIds,
      removedSentenceIds
    };
  }

  function buildParsedDocumentFromArticle(article) {
    const sourceBlocks = Array.isArray(article?.blocks) ? article.blocks : [];
    const paragraphs = buildParagraphs(sourceBlocks);
    if (paragraphs.length === 0) {
      throw new Error('未能从该网页提取到有效正文段落。');
    }
    const fullText = paragraphs.map((p) => p.text).join('\n');
    const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);
    const sourceUrl = article?.sourceUrl || article?.url || '';
    const fileName = `${(article?.title || article?.siteName || '网页文章').slice(0, 60)}.web`;
    const docId = computeDocumentHash(sourceUrl || fileName, fullText, fullText.length);
    for (const p of paragraphs) {
      if (p.kind !== 'image') continue;
      if (p.imageDataUrl && !p.imageAssetKey) {
        p.imageAssetKey = `${docId}:img:${p.id}`;
      }
      if (Array.isArray(p.galleryImages)) {
        p.galleryImages.forEach((g, idx) => {
          if (g && g.dataUrl && !g.assetKey) {
            g.assetKey = `${docId}:img:${p.id}:g${idx}`;
          }
        });
      }
    }
    return {
      id: docId,
      fileName,
      format: 'web',
      fileSize: fullText.length * 2,
      pageCount: 1,
      charCount: fullText.length,
      sentenceCount,
      paragraphs,
      detectedLang: detectDocumentLanguage(fullText),
      richMarkdown: true,
      sourceUrl
    };
  }

  function dataUrlToBytes(dataUrl) {
    const m = /^data:([^;,]+);base64,(.+)$/i.exec(String(dataUrl || ''));
    if (!m) return null;
    try {
      const bin = atob(m[2]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { mimeType: m[1], bytes };
    } catch {
      return null;
    }
  }

  function bytesToDataUrl(bytes, mimeType) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${mimeType};base64,${btoa(bin)}`;
  }

  async function persistDocumentAssets(doc) {
    const putAsset = global.LuminaCore?.db?.putDocAsset;
    if (!putAsset || !doc?.id) return;
    if (doc.sourceBuffer instanceof ArrayBuffer && doc.sourceAssetKey) {
      const mimeType =
        doc.format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      await putAsset({
        assetKey: doc.sourceAssetKey,
        docId: doc.id,
        kind: doc.format === 'pdf' ? 'source-pdf' : 'source-docx',
        mimeType,
        data: doc.sourceBuffer.slice(0)
      }).catch(() => {});
    }
    for (const p of doc.paragraphs || []) {
      if (p.kind === 'image') {
        if (p.imageDataUrl && p.imageAssetKey) {
          const decoded = dataUrlToBytes(p.imageDataUrl);
          if (decoded) {
            await putAsset({
              assetKey: p.imageAssetKey,
              docId: doc.id,
              kind: 'image',
              mimeType: decoded.mimeType,
              data: decoded.bytes.buffer.slice(decoded.bytes.byteOffset, decoded.bytes.byteOffset + decoded.bytes.byteLength)
            }).catch(() => {});
          }
        }
        if (Array.isArray(p.galleryImages) && p.galleryImages.length > 0) {
          for (const item of p.galleryImages) {
            if (item.dataUrl && item.assetKey) {
              const decoded = dataUrlToBytes(item.dataUrl);
              if (decoded) {
                await putAsset({
                  assetKey: item.assetKey,
                  docId: doc.id,
                  kind: 'image',
                  mimeType: decoded.mimeType,
                  data: decoded.bytes.buffer.slice(decoded.bytes.byteOffset, decoded.bytes.byteOffset + decoded.bytes.byteLength)
                }).catch(() => {});
              }
            }
          }
        }
      }
    }
  }

  async function hydrateDocumentAssets(doc) {
    const getAsset = global.LuminaCore?.db?.getDocAsset;
    if (!getAsset || !doc) return doc;
    let sourceBuffer = doc.sourceBuffer;
    if (!sourceBuffer && doc.sourceAssetKey) {
      const asset = await getAsset(doc.sourceAssetKey).catch(() => null);
      const rawBuf = asset?.data || asset?.bytes;
      if (rawBuf instanceof ArrayBuffer && rawBuf.byteLength > 0) {
        sourceBuffer = rawBuf.slice(0);
      } else if (rawBuf instanceof Uint8Array && rawBuf.byteLength > 0) {
        sourceBuffer = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);
      }
    }
    let changed = sourceBuffer !== doc.sourceBuffer;
    const paragraphs = await Promise.all(
      (doc.paragraphs || []).map(async (p) => {
        if (p.kind !== 'image') return p;
        let nextP = p;
        if (!nextP.imageDataUrl && nextP.imageAssetKey) {
          const asset = await getAsset(nextP.imageAssetKey).catch(() => null);
          const rawBuf = asset?.data || asset?.bytes;
          if (rawBuf && asset?.mimeType) {
            const u8 = rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
            if (u8.byteLength > 0) {
              changed = true;
              nextP = { ...nextP, imageDataUrl: bytesToDataUrl(u8, asset.mimeType) };
            }
          }
        }
        if (Array.isArray(nextP.galleryImages) && nextP.galleryImages.length > 0) {
          let galleryChanged = false;
          const nextGallery = await Promise.all(
            nextP.galleryImages.map(async (item) => {
              if (item.dataUrl || !item.assetKey) return item;
              const asset = await getAsset(item.assetKey).catch(() => null);
              const rawBuf = asset?.data || asset?.bytes;
              if (rawBuf && asset?.mimeType) {
                const u8 = rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
                if (u8.byteLength > 0) {
                  galleryChanged = true;
                  changed = true;
                  return { ...item, dataUrl: bytesToDataUrl(u8, asset.mimeType) };
                }
              }
              return item;
            })
          );
          if (galleryChanged) {
            nextP = { ...nextP, galleryImages: nextGallery };
          }
        }
        return nextP;
      })
    );
    return changed ? { ...doc, sourceBuffer, paragraphs } : doc;
  }

  async function parseBuffer(buffer, fileName, mimeType, onProgress) {
    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.doc')) {
      throw new Error('暂不支持旧版二进制 .doc 格式，请在 Word/WPS 中另存为 .docx 后拖入。');
    }
    if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
      return parsePdfBuffer(buffer, fileName, onProgress);
    }
    if (
      lower.endsWith('.docx') ||
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      return parseDocxBuffer(buffer, fileName);
    }
    if (
      lower.endsWith('.txt') ||
      lower.endsWith('.md') ||
      lower.endsWith('.markdown') ||
      lower.endsWith('.mdx') ||
      String(mimeType || '').startsWith('text/')
    ) {
      const decoded = decodeTextBuffer(buffer);
      const mdCore = global.LuminaCore?.markdown;
      if (mdCore && (mdCore.isMarkdownFileName(fileName) || mdCore.looksLikeMarkdownOrMath(decoded))) {
        return parseMarkdownText(decoded, fileName, buffer.byteLength);
      }
      return parsePlainText(decoded, fileName, buffer.byteLength);
    }
    throw new Error('目前支持拖拽 PDF (.pdf)、Word (.docx)、Markdown (.md) 与纯文本 (.txt) 文件。');
  }

  // IndexedDB helpers for both translation cache & Popup -> Reader file handoff
  const IDB_NAME = 'lumina_ext_reader_v1';
  const STORE_TRANSLATIONS = 'doc_translations';
  const STORE_PENDING = 'pending_files';

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_TRANSLATIONS)) {
          db.createObjectStore(STORE_TRANSLATIONS);
        }
        if (!db.objectStoreNames.contains(STORE_PENDING)) {
          db.createObjectStore(STORE_PENDING);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePendingFile(file) {
    const buffer = await file.arrayBuffer();
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PENDING, 'readwrite');
      tx.objectStore(STORE_PENDING).put(
        { name: file.name, type: file.type, size: file.size, buffer, savedAt: Date.now() },
        'latest'
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function takePendingFile() {
    const db = await openDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PENDING, 'readwrite');
      const store = tx.objectStore(STORE_PENDING);
      const req = store.get('latest');
      req.onsuccess = () => {
        const val = req.result || null;
        if (val) store.delete('latest');
        resolve(val);
      };
      req.onerror = () => resolve(null);
    });
  }

  async function loadCachedDocTranslations(cacheKey) {
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_TRANSLATIONS, 'readonly');
        const req = tx.objectStore(STORE_TRANSLATIONS).get(cacheKey);
        req.onsuccess = () => resolve(req.result || {});
        req.onerror = () => resolve({});
      });
    } catch {
      return {};
    }
  }

  async function saveCachedDocTranslations(cacheKey, map) {
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_TRANSLATIONS, 'readwrite');
        tx.objectStore(STORE_TRANSLATIONS).put(map, cacheKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore quota error
    }
  }

  async function loadCachedPdfOcrPage(docId, pageNumber) {
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_TRANSLATIONS, 'readonly');
        const req = tx.objectStore(STORE_TRANSLATIONS).get(`ocr:${docId}:p${pageNumber}`);
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async function saveCachedPdfOcrPage(docId, pageNumber, blocks) {
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_TRANSLATIONS, 'readwrite');
        tx.objectStore(STORE_TRANSLATIONS).put(blocks, `ocr:${docId}:p${pageNumber}`);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore quota error
    }
  }

  global.LuminaDocParser = {
    parseBuffer,
    parseMarkdownText,
    parsePlainText,
    parseDocxBuffer,
    buildParsedDocumentFromArticle,
    parsePdfBuffer,
    persistDocumentAssets,
    hydrateDocumentAssets,
    renderPdfPageToJpegBase64,
    mergeOcrBlocksIntoDocument,
    loadPdfJs,
    buildPdfDocumentOptions,
    splitIntoSentences,
    detectDocumentLanguage,
    computeDocumentHash,
    savePendingFile,
    takePendingFile,
    loadCachedDocTranslations,
    saveCachedDocTranslations,
    loadCachedPdfOcrPage,
    saveCachedPdfOcrPage
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
