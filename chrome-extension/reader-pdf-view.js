// Lumina Translate — Extension PDF Original-Page Split View Controller
// Features: High-DPI canvas rendering, native + OCR transparent selectable PDF TextLayer,
// left-PDF live search highlights + Prev/Next match nav, rich-media right translation pane,
// per-page AI Vision re-OCR, PDF built-in outline TOC extraction, and bidirectional click/scroll sync.

(() => {
  let measureCtx = null;

  function getTextMeasureCtx() {
    if (!measureCtx) {
      const c = document.createElement('canvas');
      measureCtx = c.getContext('2d');
    }
    return measureCtx;
  }

  function multiplyAffine2d(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];
  }

  function applySearchHighlightToTextLayer(textLayerEl, rawQuery, isActivePage) {
    if (!textLayerEl) return 0;
    const q = String(rawQuery || '').trim();
    const lowerQ = q.toLowerCase();
    const spans = textLayerEl.querySelectorAll('span[data-raw-text]');
    let hits = 0;

    for (const span of spans) {
      const rawText = span.dataset.rawText || '';
      if (!q) {
        if (span.dataset.hlApplied) {
          span.textContent = rawText;
          delete span.dataset.hlApplied;
        }
        continue;
      }
      const lowerText = rawText.toLowerCase();
      let idx = lowerText.indexOf(lowerQ);
      if (idx === -1) {
        if (span.dataset.hlApplied) {
          span.textContent = rawText;
          delete span.dataset.hlApplied;
        }
        continue;
      }
      const key = `${lowerQ}|${isActivePage ? '1' : '0'}`;
      if (span.dataset.hlApplied === key) {
        let pos = 0;
        while ((pos = lowerText.indexOf(lowerQ, pos)) !== -1) {
          hits++;
          pos += lowerQ.length;
        }
        continue;
      }
      span.textContent = '';
      let cursor = 0;
      while (idx !== -1) {
        if (idx > cursor) {
          span.appendChild(document.createTextNode(rawText.slice(cursor, idx)));
        }
        const mark = document.createElement('mark');
        mark.className = isActivePage ? 'pdf-search-hit is-active' : 'pdf-search-hit';
        mark.textContent = rawText.slice(idx, idx + q.length);
        span.appendChild(mark);
        hits++;
        cursor = idx + q.length;
        idx = lowerText.indexOf(lowerQ, cursor);
      }
      if (cursor < rawText.length) {
        span.appendChild(document.createTextNode(rawText.slice(cursor)));
      }
      span.dataset.hlApplied = key;
    }
    return hits;
  }

  function clearRightPaneSearchMarks(rootEl) {
    if (!rootEl) return;
    const marks = rootEl.querySelectorAll('mark.pdf-right-search-hit');
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      parent.normalize();
    }
  }

  function highlightMatchesInRightCard(cardEl, rawQuery) {
    if (!cardEl || !rawQuery) return;
    const lowerQ = rawQuery.toLowerCase();
    const walker = document.createTreeWalker(cardEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.sent-inline-editor, .katex, button, input, textarea, mark.pdf-right-search-hit')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const textNodes = [];
    let current;
    while ((current = walker.nextNode())) {
      if (current.nodeValue.toLowerCase().includes(lowerQ)) {
        textNodes.push(current);
      }
    }
    for (const textNode of textNodes) {
      const text = textNode.nodeValue || '';
      const lower = text.toLowerCase();
      let idx = lower.indexOf(lowerQ);
      if (idx === -1) continue;
      const frag = document.createDocumentFragment();
      let cursor = 0;
      while (idx !== -1) {
        if (idx > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, idx)));
        }
        const mark = document.createElement('mark');
        mark.className = 'pdf-right-search-hit';
        mark.style.cssText = 'background:rgba(250,204,21,0.42);color:inherit;border-radius:3px;padding:0 1px;';
        mark.textContent = text.slice(idx, idx + rawQuery.length);
        frag.appendChild(mark);
        cursor = idx + rawQuery.length;
        idx = lower.indexOf(lowerQ, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }
  }

  function populatePdfTextLayer(textLayerEl, textContent, cssViewport) {
    if (!textLayerEl) return 0;
    textLayerEl.textContent = '';
    const styles = textContent?.styles || {};
    const items = Array.isArray(textContent?.items) ? textContent.items : [];
    if (items.length === 0) return 0;

    const mCtx = getTextMeasureCtx();
    const frag = document.createDocumentFragment();
    const vpTransform = cssViewport.transform;
    const cssScale = cssViewport.scale || 1;
    let nonEmptyCount = 0;

    for (const raw of items) {
      const str = typeof raw?.str === 'string' ? raw.str : '';
      if (!str || !Array.isArray(raw.transform) || raw.transform.length < 6) continue;

      const tx = multiplyAffine2d(vpTransform, raw.transform);
      let angle = Math.atan2(tx[1], tx[0]);
      const styleObj = raw.fontName ? styles[raw.fontName] : null;
      const fontHeight = Math.hypot(tx[2], tx[3]);
      if (fontHeight < 1.5) continue;

      const isVertical = Boolean(styleObj?.vertical);
      if (isVertical) {
        angle += Math.PI / 2;
      }

      const fontAscent = styleObj?.ascent
        ? fontHeight * styleObj.ascent
        : styleObj?.descent
          ? fontHeight * (1 + styleObj.descent)
          : fontHeight * 0.85;

      let left;
      let top;
      if (Math.abs(angle) < 0.001) {
        left = tx[4];
        top = tx[5] - fontAscent;
      } else {
        left = tx[4] + fontAscent * Math.sin(angle);
        top = tx[5] - fontAscent * Math.cos(angle);
      }

      const span = document.createElement('span');
      span.textContent = str;
      span.dataset.rawText = str;
      const fontFamily = styleObj?.fontFamily || 'sans-serif';
      span.style.left = `${left.toFixed(2)}px`;
      span.style.top = `${top.toFixed(2)}px`;
      span.style.fontSize = `${fontHeight.toFixed(2)}px`;
      span.style.fontFamily = fontFamily;

      const targetWidth = isVertical
        ? Math.abs(Number(raw.height || 0)) * cssScale
        : Math.abs(Number(raw.width || 0)) * cssScale;

      let scaleX = 1;
      if (mCtx && targetWidth > 0.5 && str.trim().length > 0) {
        mCtx.font = `${fontHeight.toFixed(2)}px ${fontFamily}`;
        const measured = mCtx.measureText(str).width;
        if (measured > 0.5) {
          const ratio = targetWidth / measured;
          if (ratio > 0.35 && ratio < 2.8) {
            scaleX = ratio;
          }
        }
      }

      const transforms = [];
      if (Math.abs(angle) >= 0.001) {
        transforms.push(`rotate(${angle.toFixed(4)}rad)`);
      }
      if (Math.abs(scaleX - 1) > 0.015) {
        transforms.push(`scaleX(${scaleX.toFixed(4)})`);
      }
      if (transforms.length > 0) {
        span.style.transform = transforms.join(' ');
      }

      if (str.trim().length > 0) nonEmptyCount++;
      frag.appendChild(span);
    }

    textLayerEl.appendChild(frag);
    return nonEmptyCount;
  }

  function populateOcrFallbackTextLayer(textLayerEl, pageParas, cssW, cssH) {
    if (!textLayerEl) return 0;
    const builder = globalThis.LuminaCore?.readerEnhancements?.buildOcrTextLayerSpans;
    if (typeof builder !== 'function') return 0;
    const spans = builder(pageParas, cssW, cssH);
    if (!Array.isArray(spans) || spans.length === 0) return 0;

    textLayerEl.textContent = '';
    const mCtx = getTextMeasureCtx();
    const frag = document.createDocumentFragment();
    const fontFamily = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';

    for (const sp of spans) {
      const el = document.createElement('span');
      el.textContent = sp.text;
      el.dataset.rawText = sp.text;
      el.dataset.ocrSpan = '1';
      el.style.left = `${sp.leftPx.toFixed(2)}px`;
      el.style.top = `${sp.topPx.toFixed(2)}px`;
      el.style.fontSize = `${sp.fontSizePx.toFixed(2)}px`;
      el.style.fontFamily = fontFamily;
      if (mCtx && sp.widthPx > 4 && sp.text.trim().length > 0) {
        mCtx.font = `${sp.fontSizePx.toFixed(2)}px ${fontFamily}`;
        const measured = mCtx.measureText(sp.text).width;
        if (measured > 1) {
          const ratio = sp.widthPx / measured;
          if (ratio > 0.35 && ratio < 2.8 && Math.abs(ratio - 1) > 0.02) {
            el.style.transform = `scaleX(${ratio.toFixed(4)})`;
          }
        }
      }
      frag.appendChild(el);
    }
    textLayerEl.appendChild(frag);
    return spans.length;
  }

  function createPdfOriginalViewController(deps) {
    const {
      elements,
      getCurrentDoc,
      getTranslations,
      getEditedOriginals,
      getCurrentDocCacheKey,
      isOcrRunning,
      sentenceMap,
      spanIndex,
      mathTargetIndex,
      refreshTranslatedMathBlock,
      setupViewportObserver,
      translateParagraph,
      runOcrOnPages,
      onLeftPdfTextSelect,
      onPdfOutlineLoaded,
      onCurrentPageChange,
      onViewModeUpdated,
      onSelectBilingual,
      showBanner,
      onFallbackToBilingual
    } = deps;

    const {
      pdfViewSwitch,
      pdfViewOrigBtn,
      pdfViewBilingualBtn,
      pdfOriginalView,
      pdfPrevPageBtn,
      pdfPageInput,
      pdfPageTotalLabel,
      pdfNextPageBtn,
      pdfZoomOutBtn,
      pdfZoomLabel,
      pdfZoomInBtn,
      pdfZoomFitBtn,
      pdfSyncScrollBtn,
      pdfSearchNav,
      pdfSearchCount,
      pdfSearchPrevBtn,
      pdfSearchNextBtn,
      pdfOrigLeftPane,
      pdfOrigRightPane,
      deck,
      leftColHeaderLabel
    } = elements;

    let viewMode = 'original'; // 'original' | 'bilingual'
    let loadingTask = null;
    let pdfDoc = null;
    let zoom = 1.0;
    let currentPage = 1;
    let syncScroll = true;
    let pageObserver = null;
    let scrollLock = null;
    let scrollLockTimer = null;
    let hoveredPid = null;
    let activePid = null;
    let renderToken = 0;
    let suppressClickUntil = 0;
    let searchQuery = '';
    let searchMatchPages = [];
    let searchMatchCursor = 0;

    const pageMeta = new Map();
    const rightPageHeads = new Map();
    const paraCards = new Map();
    const boxHits = new Map();

    function isOriginalModeActive() {
      const doc = getCurrentDoc();
      return Boolean(doc && doc.format === 'pdf' && doc.sourceBuffer && viewMode === 'original');
    }

    function setViewMode(mode) {
      viewMode = mode === 'original' ? 'original' : 'bilingual';
    }

    function getViewMode() {
      return viewMode;
    }

    function resetForNewDoc(doc) {
      currentPage = 1;
      zoom = 1.0;
      searchMatchPages = [];
      searchMatchCursor = 0;
      viewMode = doc && doc.format === 'pdf' && doc.sourceBuffer ? 'original' : 'bilingual';
      updateSearchNavUI();
    }

    function updateViewModeUI() {
      const doc = getCurrentDoc();
      const isPdf = Boolean(doc && doc.format === 'pdf');
      const hasBuf = Boolean(doc?.sourceBuffer);
      if (pdfViewSwitch) {
        pdfViewSwitch.classList.toggle('visible', Boolean(doc));
      }
      const activeOrig = isOriginalModeActive();
      if (pdfViewOrigBtn) {
        pdfViewOrigBtn.style.display = isPdf ? '' : 'none';
        pdfViewOrigBtn.disabled = !hasBuf;
        pdfViewOrigBtn.classList.toggle('active', activeOrig);
        pdfViewOrigBtn.title = hasBuf
          ? '左侧原版 PDF 页面（可划词查词 + 单击定位右侧译文）'
          : '请重新导入原 PDF 文件以开启原版页视图';
      }
      if (pdfViewBilingualBtn) {
        pdfViewBilingualBtn.classList.toggle('active', !activeOrig);
      }
      if (pdfOriginalView) {
        pdfOriginalView.classList.toggle('visible', activeOrig);
      }
      if (deck) {
        deck.style.display = activeOrig ? 'none' : '';
      }
      if (leftColHeaderLabel) {
        leftColHeaderLabel.textContent = activeOrig ? 'PDF 原版页' : '原文';
      }
      if (typeof onViewModeUpdated === 'function') {
        onViewModeUpdated();
      }
    }

    function destroy() {
      renderToken += 1;
      if (pageObserver) {
        pageObserver.disconnect();
        pageObserver = null;
      }
      if (scrollLockTimer) {
        clearTimeout(scrollLockTimer);
        scrollLockTimer = null;
      }
      scrollLock = null;
      pageMeta.clear();
      rightPageHeads.clear();
      paraCards.clear();
      boxHits.clear();
      hoveredPid = null;
      activePid = null;
      if (pdfOrigLeftPane) pdfOrigLeftPane.textContent = '';
      if (pdfOrigRightPane) pdfOrigRightPane.textContent = '';
      const prevTask = loadingTask;
      loadingTask = null;
      pdfDoc = null;
      if (prevTask && typeof prevTask.destroy === 'function') {
        void prevTask.destroy().catch(() => {});
      }
    }

    function setHoverPid(pid) {
      if (hoveredPid === pid) return;
      if (hoveredPid) {
        paraCards.get(hoveredPid)?.classList.remove('is-hover');
        (boxHits.get(hoveredPid) || []).forEach((el) => el.classList.remove('is-hover'));
      }
      hoveredPid = pid || null;
      if (hoveredPid) {
        paraCards.get(hoveredPid)?.classList.add('is-hover');
        (boxHits.get(hoveredPid) || []).forEach((el) => el.classList.add('is-hover'));
      }
    }

    function setActivePid(pid) {
      if (activePid) {
        paraCards.get(activePid)?.classList.remove('is-active');
        (boxHits.get(activePid) || []).forEach((el) => el.classList.remove('is-active'));
      }
      activePid = pid || null;
      if (activePid) {
        paraCards.get(activePid)?.classList.add('is-active');
        (boxHits.get(activePid) || []).forEach((el) => el.classList.add('is-active'));
      }
    }

    function updateToolbarLabels() {
      const doc = getCurrentDoc();
      const total = pdfDoc?.numPages || doc?.pageCount || 1;
      if (pdfPageTotalLabel) pdfPageTotalLabel.textContent = `/ ${total}`;
      if (pdfPageInput && document.activeElement !== pdfPageInput) {
        pdfPageInput.value = String(currentPage);
      }
      if (pdfPrevPageBtn) pdfPrevPageBtn.disabled = currentPage <= 1;
      if (pdfNextPageBtn) pdfNextPageBtn.disabled = currentPage >= total;
      if (pdfZoomLabel) pdfZoomLabel.textContent = `${Math.round(zoom * 100)}%`;
      if (pdfSyncScrollBtn) {
        pdfSyncScrollBtn.classList.toggle('is-active', syncScroll);
        pdfSyncScrollBtn.textContent = syncScroll ? '同步' : '独立';
      }
    }

    function updateSearchNavUI() {
      if (!pdfSearchNav) return;
      const q = searchQuery.trim();
      if (!q) {
        pdfSearchNav.style.display = 'none';
        return;
      }
      pdfSearchNav.style.display = 'inline-flex';
      const total = searchMatchPages.length;
      if (pdfSearchCount) {
        pdfSearchCount.textContent = total > 0 ? `${searchMatchCursor + 1} / ${total} 页` : '0 处命中';
      }
      if (pdfSearchPrevBtn) pdfSearchPrevBtn.disabled = total <= 1;
      if (pdfSearchNextBtn) pdfSearchNextBtn.disabled = total <= 1;
    }

    function refreshAllTextLayerHighlights() {
      const activeMatchPage = searchMatchPages[searchMatchCursor] ?? -1;
      for (const [pg, meta] of pageMeta.entries()) {
        if (meta.textLayer) {
          applySearchHighlightToTextLayer(meta.textLayer, searchQuery, pg === activeMatchPage);
        }
      }
    }

    function computeSearchMatches(query) {
      const doc = getCurrentDoc();
      const q = String(query || '').trim().toLowerCase();
      if (!q || !doc) {
        searchMatchPages = [];
        searchMatchCursor = 0;
        return;
      }
      const trMap = getTranslations() || {};
      const matched = new Set();
      for (const p of doc.paragraphs || []) {
        const pg = p.pageNumber || 1;
        if ((p.text || '').toLowerCase().includes(q)) {
          matched.add(pg);
          continue;
        }
        for (const s of p.sentences || []) {
          if ((s.text || '').toLowerCase().includes(q) || (trMap[s.id] || '').toLowerCase().includes(q)) {
            matched.add(pg);
            break;
          }
        }
      }
      searchMatchPages = Array.from(matched).sort((a, b) => a - b);
      searchMatchCursor = 0;
    }

    function applyRightPaneSearchFilter() {
      if (!pdfOrigRightPane) return;
      clearRightPaneSearchMarks(pdfOrigRightPane);
      const qRaw = String(searchQuery || '').trim();
      const q = qRaw.toLowerCase();
      const doc = getCurrentDoc();
      const trMap = getTranslations() || {};

      if (!q || !doc) {
        for (const card of paraCards.values()) {
          card.style.display = '';
        }
        for (const head of rightPageHeads.values()) {
          head.style.display = '';
        }
        pdfOrigRightPane.querySelectorAll('.doc-caption-empty, .pdf-tr-para-card[data-scanned="1"]').forEach((el) => {
          el.style.display = '';
        });
        return;
      }

      const matchedPids = new Set();
      const matchedPages = new Set();
      for (const p of doc.paragraphs || []) {
        const pg = p.pageNumber || 1;
        let hit = (p.text || '').toLowerCase().includes(q);
        if (!hit) {
          for (const s of p.sentences || []) {
            if ((s.text || '').toLowerCase().includes(q) || (trMap[s.id] || '').toLowerCase().includes(q)) {
              hit = true;
              break;
            }
          }
        }
        if (hit) {
          matchedPids.add(p.id);
          matchedPages.add(pg);
        }
      }

      for (const [pid, card] of paraCards.entries()) {
        const matched = matchedPids.has(pid);
        card.style.display = matched ? '' : 'none';
        if (matched) {
          highlightMatchesInRightCard(card, qRaw);
        }
      }
      for (const [pg, head] of rightPageHeads.entries()) {
        head.style.display = matchedPages.has(pg) ? '' : 'none';
      }
      pdfOrigRightPane.querySelectorAll('.doc-caption-empty').forEach((el) => {
        el.style.display = 'none';
      });
      pdfOrigRightPane.querySelectorAll('.pdf-tr-para-card[data-scanned="1"]').forEach((el) => {
        const pid = el.dataset.pid || '';
        el.style.display = matchedPids.has(pid) ? '' : 'none';
      });
    }

    function setSearchQuery(nextQuery) {
      searchQuery = String(nextQuery || '');
      computeSearchMatches(searchQuery);
      updateSearchNavUI();
      refreshAllTextLayerHighlights();
      applyRightPaneSearchFilter();
      if (searchQuery.trim() && searchMatchPages.length > 0 && isOriginalModeActive()) {
        jumpToPage(searchMatchPages[0]);
      }
    }

    function jumpSearchMatch(delta) {
      if (searchMatchPages.length === 0) return;
      searchMatchCursor = (searchMatchCursor + delta + searchMatchPages.length) % searchMatchPages.length;
      updateSearchNavUI();
      refreshAllTextLayerHighlights();
      jumpToPage(searchMatchPages[searchMatchCursor]);
    }

    function computeBaseScale(pageWidthPt) {
      const paneW = pdfOrigLeftPane?.clientWidth || 600;
      const avail = Math.max(300, paneW - 44);
      return avail / Math.max(1, pageWidthPt);
    }

    function hitTestParagraphAtClientPoint(frameEl, pageParas, pageW, pageH, clientX, clientY) {
      const rect = frameEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const xPct = (clientX - rect.left) / rect.width;
      const yPct = (clientY - rect.top) / rect.height;
      if (xPct < 0 || xPct > 1 || yPct < 0 || yPct > 1) return null;

      // Pass 1: tight per-line rect hit-test
      for (const para of pageParas) {
        if (!Array.isArray(para.pdfBoxes)) continue;
        for (const box of para.pdfBoxes) {
          const pw = Math.max(1, box.pageWidth || pageW);
          const ph = Math.max(1, box.pageHeight || pageH);
          const rects = Array.isArray(box.lineRects) && box.lineRects.length > 0 ? box.lineRects : null;
          if (!rects) continue;
          for (const lr of rects) {
            const lx0 = lr.x / pw;
            const lx1 = (lr.x + lr.w) / pw;
            const ly0 = (ph - (lr.y + lr.h)) / ph;
            const ly1 = (ph - lr.y) / ph;
            if (xPct >= lx0 - 0.004 && xPct <= lx1 + 0.004 && yPct >= ly0 - 0.004 && yPct <= ly1 + 0.004) {
              return para;
            }
          }
        }
      }

      // Pass 2: outer paragraph bounding box fallback (handles OCR bbox or slight margins)
      for (const para of pageParas) {
        if (!Array.isArray(para.pdfBoxes)) continue;
        for (const box of para.pdfBoxes) {
          const pw = Math.max(1, box.pageWidth || pageW);
          const ph = Math.max(1, box.pageHeight || pageH);
          const bx0 = box.x / pw;
          const bx1 = (box.x + box.w) / pw;
          const by0 = (ph - (box.y + box.h)) / ph;
          const by1 = (ph - box.y) / ph;
          if (xPct >= bx0 && xPct <= bx1 && yPct >= by0 && yPct <= by1) {
            return para;
          }
        }
      }
      return null;
    }

    async function renderSinglePage(pageNum, token) {
      if (!pdfDoc || token !== renderToken) return;
      const meta = pageMeta.get(pageNum);
      if (!meta) return;
      if (meta.rendering) {
        meta.needsRerender = true;
        return;
      }
      if (meta.renderedZoom === zoom) return;
      const renderZoom = zoom;
      meta.rendering = true;
      meta.needsRerender = false;
      let completed = false;
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (token !== renderToken) return;
        const baseVp = page.getViewport({ scale: 1 });
        meta.pageWidthPt = baseVp.width;
        meta.pageHeightPt = baseVp.height;
        const cssScale = computeBaseScale(baseVp.width) * renderZoom;
        const cssW = Math.max(240, Math.round(baseVp.width * cssScale));
        const cssH = Math.max(240, Math.round(baseVp.height * cssScale));
        meta.frame.style.width = `${cssW}px`;
        meta.frame.style.height = `${cssH}px`;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssViewport = page.getViewport({ scale: cssScale });
        const renderVp = page.getViewport({ scale: cssScale * dpr });
        const canvas = meta.canvas;
        canvas.width = Math.max(1, Math.round(renderVp.width));
        canvas.height = Math.max(1, Math.round(renderVp.height));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
        }
        if (token !== renderToken) return;

        // Populate native PDF TextLayer; fall back to OCR bbox TextLayer on scanned pages
        let nativeCount = 0;
        try {
          const textContent = await page.getTextContent();
          if (token === renderToken && meta.textLayer) {
            nativeCount = populatePdfTextLayer(meta.textLayer, textContent, cssViewport);
          }
        } catch {
          nativeCount = 0;
        }
        if (token === renderToken && meta.textLayer && nativeCount < 2) {
          const doc = getCurrentDoc();
          const pageParas = (doc?.paragraphs || []).filter((p) => (p.pageNumber || 1) === pageNum);
          populateOcrFallbackTextLayer(meta.textLayer, pageParas, cssW, cssH);
        }
        if (token === renderToken && meta.textLayer && searchQuery.trim()) {
          const activeMatchPage = searchMatchPages[searchMatchCursor] ?? -1;
          applySearchHighlightToTextLayer(meta.textLayer, searchQuery, pageNum === activeMatchPage);
        }

        if (token === renderToken) {
          meta.renderedZoom = renderZoom;
          completed = true;
        }
      } catch {
        // ignore cancelled render
      } finally {
        meta.rendering = false;
        if (token === renderToken && (meta.needsRerender || (completed && meta.renderedZoom !== zoom))) {
          meta.needsRerender = false;
          void renderSinglePage(pageNum, token);
        }
      }
    }

    function releaseFarPages(centerPage) {
      for (const [pg, meta] of pageMeta.entries()) {
        if (Math.abs(pg - centerPage) > 4 && meta.renderedZoom > 0 && !meta.rendering) {
          meta.canvas.width = 1;
          meta.canvas.height = 1;
          if (meta.textLayer) meta.textLayer.textContent = '';
          meta.renderedZoom = 0;
        }
      }
    }

    function notifyPageChange(pg) {
      if (typeof onCurrentPageChange === 'function') {
        onCurrentPageChange(pg);
      }
    }

    function jumpToPage(pageNum) {
      const doc = getCurrentDoc();
      const total = pdfDoc?.numPages || doc?.pageCount || 1;
      const clamped = Math.max(1, Math.min(total, Math.round(pageNum || 1)));
      currentPage = clamped;
      updateToolbarLabels();
      notifyPageChange(clamped);
      const meta = pageMeta.get(clamped);
      if (meta?.card) {
        meta.card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const rightHead = rightPageHeads.get(clamped);
      if (rightHead) {
        rightHead.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const token = renderToken;
      for (let p = Math.max(1, clamped - 1); p <= Math.min(total, clamped + 2); p++) {
        void renderSinglePage(p, token);
      }
      releaseFarPages(clamped);
    }

    function jumpToTarget(target) {
      if (!target) return;
      if (target.pageNumber) {
        jumpToPage(target.pageNumber);
      }
      if (target.paragraphId) {
        setActivePid(target.paragraphId);
        const card = paraCards.get(target.paragraphId);
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const hits = boxHits.get(target.paragraphId);
        if (hits && hits.length > 0) {
          hits[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }

    function applyZoomChange(nextZoom) {
      const clamped = Math.max(0.6, Math.min(2.2, Math.round(nextZoom * 100) / 100));
      if (Math.abs(clamped - zoom) < 0.01) return;
      zoom = clamped;
      updateToolbarLabels();
      for (const meta of pageMeta.values()) {
        const cssScale = computeBaseScale(meta.pageWidthPt || 612) * zoom;
        meta.frame.style.width = `${Math.max(240, Math.round((meta.pageWidthPt || 612) * cssScale))}px`;
        meta.frame.style.height = `${Math.max(240, Math.round((meta.pageHeightPt || 792) * cssScale))}px`;
        meta.renderedZoom = 0;
        if (meta.rendering) {
          meta.needsRerender = true;
        }
      }
      const total = pdfDoc?.numPages || 1;
      const token = renderToken;
      for (let p = Math.max(1, currentPage - 1); p <= Math.min(total, currentPage + 2); p++) {
        void renderSinglePage(p, token);
      }
    }

    async function extractAndReportOutline(doc, token) {
      const flattenFn = globalThis.LuminaCore?.readerEnhancements?.flattenPdfOutlineToToc;
      if (typeof onPdfOutlineLoaded !== 'function' || typeof flattenFn !== 'function' || typeof doc.getOutline !== 'function') {
        return;
      }
      try {
        const rawOutline = await doc.getOutline();
        if (token !== renderToken) return;
        if (!Array.isArray(rawOutline) || rawOutline.length === 0) {
          onPdfOutlineLoaded([]);
          return;
        }
        const items = await flattenFn(rawOutline, async (dest) => {
          try {
            let explicitDest = dest;
            if (typeof dest === 'string') {
              explicitDest = await doc.getDestination(dest);
            }
            if (!Array.isArray(explicitDest) || !explicitDest[0]) return undefined;
            const ref = explicitDest[0];
            if (typeof ref === 'number') return ref + 1;
            const pageIdx = await doc.getPageIndex(ref);
            return typeof pageIdx === 'number' ? pageIdx + 1 : undefined;
          } catch {
            return undefined;
          }
        });
        if (token === renderToken) {
          onPdfOutlineLoaded(items);
        }
      } catch {
        if (token === renderToken) onPdfOutlineLoaded([]);
      }
    }

    async function render() {
      const prevPage = currentPage;
      destroy();
      currentPage = prevPage || 1;
      const currentDoc = getCurrentDoc();
      const translations = getTranslations();
      const editedOriginals = typeof getEditedOriginals === 'function' ? getEditedOriginals() : {};
      if (!currentDoc || !currentDoc.sourceBuffer || !pdfOrigLeftPane || !pdfOrigRightPane) return;
      const token = renderToken;

      const rich = globalThis.LuminaReaderRichRender;
      const richCtx = {
        currentDoc,
        translations,
        editedOriginals,
        sentenceMap,
        spanIndex,
        mathTargetIndex,
        refreshTranslatedMathBlock
      };

      // 1. Build right-side translation pane immediately with full rich-media parity
      const pagesMap = new Map();
      for (const para of currentDoc.paragraphs) {
        const pg = para.pageNumber || 1;
        if (!pagesMap.has(pg)) pagesMap.set(pg, []);
        pagesMap.get(pg).push(para);
      }
      const totalEstimated = Math.max(currentDoc.pageCount || 1, ...Array.from(pagesMap.keys(), (k) => k || 1));
      const ocrAppliedSet = new Set(currentDoc.ocrAppliedPages || []);
      const ocrBusy = typeof isOcrRunning === 'function' ? Boolean(isOcrRunning()) : false;
      const rightFrag = document.createDocumentFragment();

      for (let pg = 1; pg <= totalEstimated; pg++) {
        const pageParas = pagesMap.get(pg) || [];
        const head = document.createElement('div');
        head.className = 'pdf-tr-page-head';
        head.dataset.page = String(pg);

        const leftGroup = document.createElement('div');
        leftGroup.className = 'pdf-tr-head-left';
        const leftTitle = document.createElement('span');
        leftTitle.textContent = `第 ${pg} 页译文`;
        leftGroup.appendChild(leftTitle);
        if (ocrAppliedSet.has(pg)) {
          const ocrNote = document.createElement('span');
          ocrNote.className = 'pdf-tr-ocr-note';
          ocrNote.textContent = '· AI 视觉已识';
          leftGroup.appendChild(ocrNote);
        }

        const rightGroup = document.createElement('div');
        rightGroup.className = 'pdf-tr-head-actions';
        const countMeta = document.createElement('span');
        countMeta.className = 'pdf-tr-count';
        countMeta.textContent = `${pageParas.length} 段`;
        rightGroup.appendChild(countMeta);

        const reOcrBtn = document.createElement('button');
        reOcrBtn.type = 'button';
        reOcrBtn.className = 'pdf-head-action-btn';
        reOcrBtn.textContent = 'AI 视觉重识';
        reOcrBtn.title = `使用多模态视觉 AI 重新识别第 ${pg} 页（适合公式、复杂表格或乱码页）`;
        reOcrBtn.disabled = ocrBusy;
        reOcrBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void runOcrOnPages([pg], { forceRefresh: true });
        });
        rightGroup.appendChild(reOcrBtn);

        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'pdf-head-action-btn';
        locateBtn.textContent = '定位左页';
        locateBtn.title = `定位到左侧原版第 ${pg} 页`;
        locateBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          jumpToPage(pg);
        });
        rightGroup.appendChild(locateBtn);

        head.append(leftGroup, rightGroup);
        rightPageHeads.set(pg, head);
        rightFrag.appendChild(head);

        if (pageParas.length === 0) {
          const emptyNote = document.createElement('div');
          emptyNote.className = 'doc-caption-empty';
          emptyNote.style.padding = '4px 10px';
          emptyNote.textContent = '本页无可提取文本（纯插图或空白页，可点击右上角「AI 视觉重识」）';
          rightFrag.appendChild(emptyNote);
          continue;
        }

        for (const para of pageParas) {
          if (para.isScannedPlaceholder) {
            const card = document.createElement('div');
            card.className = 'pdf-tr-para-card';
            card.dataset.pid = para.id;
            card.dataset.scanned = '1';
            card.style.cssText = 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;border:1px dashed var(--border);background:rgba(0,113,227,0.05);font-size:12.5px;';
            const info = document.createElement('span');
            info.style.color = 'var(--muted)';
            info.textContent = para.text;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'primary-btn';
            btn.style.cssText = 'padding:5px 12px;font-size:12px;';
            btn.textContent = `AI OCR 识别第 ${pg} 页`;
            btn.disabled = ocrBusy;
            btn.addEventListener('click', () => {
              void runOcrOnPages([pg]);
            });
            card.append(info, btn);
            rightFrag.appendChild(card);
            continue;
          }

          const card = document.createElement('div');
          card.className = 'pdf-tr-para-card para-row';
          card.dataset.pid = para.id;
          card.dataset.page = String(pg);

          rich.renderRightSideRichBlock(card, para, richCtx);

          card.addEventListener('mouseenter', () => setHoverPid(para.id));
          card.addEventListener('mouseleave', () => {
            if (hoveredPid === para.id) setHoverPid(null);
          });
          card.addEventListener('click', (e) => {
            if (e.target.closest?.('.sent-inline-editor, .sent-edit-btn, .para-actions, .sent-skeleton[data-prioritize-pid], a, button')) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) return;
            setActivePid(para.id);
            const hits = boxHits.get(para.id);
            if (hits && hits.length > 0) {
              hits[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
              const meta = pageMeta.get(pg);
              meta?.card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          });

          paraCards.set(para.id, card);
          rightFrag.appendChild(card);
        }
      }
      pdfOrigRightPane.appendChild(rightFrag);
      if (searchQuery.trim()) {
        applyRightPaneSearchFilter();
      }
      setupViewportObserver();

      // 2. Load PDF.js document and mount page canvases + non-blocking lineRects highlight layer + selectable TextLayer
      try {
        const pdfjs = await globalThis.LuminaDocParser.loadPdfJs();
        if (token !== renderToken) return;
        const task = pdfjs.getDocument(
          globalThis.LuminaDocParser.buildPdfDocumentOptions(pdfjs, currentDoc.sourceBuffer)
        );
        loadingTask = task;
        const doc = await task.promise;
        if (token !== renderToken) {
          await task.destroy().catch(() => {});
          return;
        }
        pdfDoc = doc;
        currentPage = Math.min(currentPage, doc.numPages) || 1;
        updateToolbarLabels();
        void extractAndReportOutline(doc, token);

        let defaultW = 612;
        let defaultH = 792;
        try {
          const p1 = await doc.getPage(1);
          const vp1 = p1.getViewport({ scale: 1 });
          defaultW = vp1.width || 612;
          defaultH = vp1.height || 792;
        } catch {
          // keep default
        }
        if (token !== renderToken) return;

        const leftFrag = document.createDocumentFragment();
        for (let pg = 1; pg <= doc.numPages; pg++) {
          const pageParas = pagesMap.get(pg) || [];
          const firstBox = pageParas.find((p) => p.pdfBoxes?.length)?.pdfBoxes?.[0];
          const pageW = firstBox?.pageWidth || defaultW;
          const pageH = firstBox?.pageHeight || defaultH;
          const cssScale = computeBaseScale(pageW) * zoom;
          const cssW = Math.max(240, Math.round(pageW * cssScale));
          const cssH = Math.max(240, Math.round(pageH * cssScale));

          const card = document.createElement('div');
          card.className = 'pdf-page-card';
          card.dataset.page = String(pg);

          const frame = document.createElement('div');
          frame.className = 'pdf-page-frame';
          frame.style.width = `${cssW}px`;
          frame.style.height = `${cssH}px`;

          const canvas = document.createElement('canvas');
          canvas.className = 'pdf-page-canvas';

          const boxLayer = document.createElement('div');
          boxLayer.className = 'pdf-box-layer';

          const textLayer = document.createElement('div');
          textLayer.className = 'pdf-text-layer';

          for (const para of pageParas) {
            if (!Array.isArray(para.pdfBoxes) || para.pdfBoxes.length === 0) continue;
            const hitList = boxHits.get(para.id) || [];
            for (const box of para.pdfBoxes) {
              const pw = Math.max(1, box.pageWidth || pageW);
              const ph = Math.max(1, box.pageHeight || pageH);
              const rects = Array.isArray(box.lineRects) && box.lineRects.length > 0
                ? box.lineRects
                : [{ x: box.x, y: box.y, w: box.w, h: box.h }];
              for (const r of rects) {
                const hl = document.createElement('div');
                hl.className = 'pdf-box-hit';
                hl.dataset.pid = para.id;
                hl.style.left = `${(r.x / pw) * 100}%`;
                hl.style.top = `${((ph - (r.y + r.h)) / ph) * 100}%`;
                hl.style.width = `${(r.w / pw) * 100}%`;
                hl.style.height = `${(r.h / ph) * 100}%`;
                boxLayer.appendChild(hl);
                hitList.push(hl);
              }
            }
            boxHits.set(para.id, hitList);
          }

          frame.addEventListener('mousemove', (e) => {
            const meta = pageMeta.get(pg);
            const hit = hitTestParagraphAtClientPoint(
              frame,
              pageParas,
              meta?.pageWidthPt || pageW,
              meta?.pageHeightPt || pageH,
              e.clientX,
              e.clientY
            );
            setHoverPid(hit ? hit.id : null);
          });

          frame.addEventListener('mouseleave', () => {
            setHoverPid(null);
          });

          frame.addEventListener('mouseup', (e) => {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
            const selectedText = sel.toString().trim();
            if (!selectedText || selectedText.length > 360) return;
            const range = sel.getRangeAt(0);
            if (!textLayer.contains(range.commonAncestorContainer)) return;

            suppressClickUntil = Date.now() + 260;
            const rect = range.getBoundingClientRect();
            const centerX = rect.width > 0 ? rect.left + rect.width / 2 : e.clientX;
            const centerY = rect.height > 0 ? rect.top + rect.height / 2 : e.clientY;
            const meta = pageMeta.get(pg);
            const hitPara =
              hitTestParagraphAtClientPoint(
                frame,
                pageParas,
                meta?.pageWidthPt || pageW,
                meta?.pageHeightPt || pageH,
                centerX,
                centerY
              ) ||
              pageParas.find((p) => (p.text || '').toLowerCase().includes(selectedText.slice(0, 24).toLowerCase())) ||
              pageParas[0] ||
              null;

            if (hitPara) {
              setActivePid(hitPara.id);
              paraCards.get(hitPara.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              const trMap = getTranslations();
              if (hitPara.sentences?.some((s) => !trMap[s.id])) {
                void translateParagraph(hitPara, getCurrentDocCacheKey());
              }
            }

            if (typeof onLeftPdfTextSelect === 'function') {
              onLeftPdfTextSelect({
                selectedText,
                paragraph: hitPara,
                x: rect.width > 0 ? rect.left + rect.width / 2 : e.clientX,
                y: rect.height > 0 ? rect.bottom : e.clientY
              });
            }
          });

          frame.addEventListener('click', (e) => {
            if (Date.now() < suppressClickUntil) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

            const meta = pageMeta.get(pg);
            const hitPara = hitTestParagraphAtClientPoint(
              frame,
              pageParas,
              meta?.pageWidthPt || pageW,
              meta?.pageHeightPt || pageH,
              e.clientX,
              e.clientY
            );
            if (!hitPara) return;

            setActivePid(hitPara.id);
            paraCards.get(hitPara.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            const trMap = getTranslations();
            if (hitPara.sentences?.some((s) => !trMap[s.id])) {
              void translateParagraph(hitPara, getCurrentDocCacheKey());
            }
          });

          frame.append(canvas, boxLayer, textLayer);
          const label = document.createElement('div');
          label.className = 'pdf-page-label';
          label.textContent = `第 ${pg} 页 / ${doc.numPages}`;
          card.append(frame, label);
          leftFrag.appendChild(card);

          pageMeta.set(pg, {
            card,
            frame,
            canvas,
            textLayer,
            pageWidthPt: pageW,
            pageHeightPt: pageH,
            renderedZoom: 0,
            rendering: false,
            needsRerender: false
          });
        }
        pdfOrigLeftPane.appendChild(leftFrag);

        pageObserver = new IntersectionObserver(
          (entries) => {
            if (token !== renderToken) return;
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const pg = Number(entry.target.dataset.page || '1');
              for (let p = Math.max(1, pg - 1); p <= Math.min(doc.numPages, pg + 2); p++) {
                void renderSinglePage(p, token);
              }
            }
          },
          { root: pdfOrigLeftPane, rootMargin: '500px 0px' }
        );
        for (const meta of pageMeta.values()) {
          pageObserver.observe(meta.card);
        }

        if (searchQuery.trim()) {
          computeSearchMatches(searchQuery);
          updateSearchNavUI();
        }
        const startPage = Math.max(1, Math.min(doc.numPages, currentPage));
        for (let p = Math.max(1, startPage - 1); p <= Math.min(doc.numPages, startPage + 2); p++) {
          void renderSinglePage(p, token);
        }
        if (startPage > 1) {
          pageMeta.get(startPage)?.card?.scrollIntoView({ behavior: 'instant', block: 'start' });
          rightPageHeads.get(startPage)?.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
      } catch (err) {
        showBanner(`原版 PDF 页面渲染失败，已自动切换至双栏文本视图：${err?.message || ''}`);
        viewMode = 'bilingual';
        onFallbackToBilingual();
      }
    }

    function detectTopVisiblePageInPane(paneEl, selector) {
      if (!paneEl) return 1;
      const paneRect = paneEl.getBoundingClientRect();
      const anchorY = paneRect.top + 80;
      let bestPage = currentPage;
      let bestDist = Infinity;
      const nodes = paneEl.querySelectorAll(selector);
      for (const node of nodes) {
        const r = node.getBoundingClientRect();
        const dist = Math.abs(r.top - anchorY);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = Number(node.dataset.page || '1') || 1;
        }
      }
      return bestPage;
    }

    // Bind toolbar controls & scroll synchronization once
    pdfViewOrigBtn?.addEventListener('click', () => {
      const doc = getCurrentDoc();
      if (!doc || doc.format !== 'pdf' || !doc.sourceBuffer) return;
      if (viewMode === 'original') return;
      viewMode = 'original';
      onFallbackToBilingual();
    });
    pdfViewBilingualBtn?.addEventListener('click', () => {
      const doc = getCurrentDoc();
      if (!doc) return;
      if (typeof onSelectBilingual === 'function') {
        onSelectBilingual();
        return;
      }
      if (viewMode === 'bilingual') return;
      viewMode = 'bilingual';
      onFallbackToBilingual();
    });
    pdfPrevPageBtn?.addEventListener('click', () => jumpToPage(currentPage - 1));
    pdfNextPageBtn?.addEventListener('click', () => jumpToPage(currentPage + 1));
    pdfSearchPrevBtn?.addEventListener('click', () => jumpSearchMatch(-1));
    pdfSearchNextBtn?.addEventListener('click', () => jumpSearchMatch(1));
    pdfPageInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const v = Number(pdfPageInput.value);
        if (Number.isFinite(v) && v >= 1) jumpToPage(v);
        pdfPageInput.blur();
      }
    });
    pdfPageInput?.addEventListener('blur', () => {
      const v = Number(pdfPageInput.value);
      if (Number.isFinite(v) && v >= 1 && v !== currentPage) {
        jumpToPage(v);
      } else {
        updateToolbarLabels();
      }
    });
    pdfZoomOutBtn?.addEventListener('click', () => applyZoomChange(zoom - 0.15));
    pdfZoomInBtn?.addEventListener('click', () => applyZoomChange(zoom + 0.15));
    pdfZoomFitBtn?.addEventListener('click', () => applyZoomChange(1.0));
    pdfSyncScrollBtn?.addEventListener('click', () => {
      syncScroll = !syncScroll;
      updateToolbarLabels();
    });

    let leftScrollRaf = null;
    pdfOrigLeftPane?.addEventListener(
      'scroll',
      () => {
        if (!isOriginalModeActive() || scrollLock === 'right') return;
        if (leftScrollRaf !== null) return;
        leftScrollRaf = requestAnimationFrame(() => {
          leftScrollRaf = null;
          const pg = detectTopVisiblePageInPane(pdfOrigLeftPane, '.pdf-page-card[data-page]');
          if (pg !== currentPage) {
            currentPage = pg;
            updateToolbarLabels();
            notifyPageChange(pg);
            releaseFarPages(pg);
            if (syncScroll) {
              const rightHead = rightPageHeads.get(pg);
              if (rightHead) {
                scrollLock = 'left';
                if (scrollLockTimer) clearTimeout(scrollLockTimer);
                pdfOrigRightPane.scrollTo({
                  top: Math.max(0, rightHead.offsetTop - 10),
                  behavior: 'smooth'
                });
                scrollLockTimer = setTimeout(() => {
                  scrollLock = null;
                }, 380);
              }
            }
          }
        });
      },
      { passive: true }
    );

    let rightScrollRaf = null;
    pdfOrigRightPane?.addEventListener(
      'scroll',
      () => {
        if (!isOriginalModeActive() || scrollLock === 'left') return;
        if (rightScrollRaf !== null) return;
        rightScrollRaf = requestAnimationFrame(() => {
          rightScrollRaf = null;
          const pg = detectTopVisiblePageInPane(pdfOrigRightPane, '.pdf-tr-page-head[data-page]');
          if (pg !== currentPage) {
            currentPage = pg;
            updateToolbarLabels();
            notifyPageChange(pg);
            if (syncScroll) {
              const meta = pageMeta.get(pg);
              if (meta?.card) {
                scrollLock = 'right';
                if (scrollLockTimer) clearTimeout(scrollLockTimer);
                pdfOrigLeftPane.scrollTo({
                  top: Math.max(0, meta.card.offsetTop - 16),
                  behavior: 'smooth'
                });
                scrollLockTimer = setTimeout(() => {
                  scrollLock = null;
                }, 380);
              }
            }
          }
        });
      },
      { passive: true }
    );

    return {
      isOriginalModeActive,
      setViewMode,
      getViewMode,
      resetForNewDoc,
      updateViewModeUI,
      render,
      destroy,
      jumpToPage,
      jumpToTarget,
      applyZoomChange,
      setSearchQuery,
      jumpSearchMatch
    };
  }

  globalThis.LuminaReaderPdfView = {
    createPdfOriginalViewController
  };
})();
