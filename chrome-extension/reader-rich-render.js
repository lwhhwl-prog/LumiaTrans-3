// Lumina Translate — Extension Reader Rich-Media & Block Renderer Module
// Handles KaTeX math, Markdown inline tokens, merged-cell tables, single & multi-image galleries, and Lightbox.

(() => {
  const remoteImageDataUrlCache = new Map();

  function isSafeHttpUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const u = new URL(raw);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function fetchRemoteImageDataUrl(url, referer, sendRuntimeMessage) {
    if (!isSafeHttpUrl(url)) return Promise.resolve(null);
    const cacheKey = `${url}|${referer || ''}`;
    if (remoteImageDataUrlCache.has(cacheKey)) {
      return remoteImageDataUrlCache.get(cacheKey);
    }
    const p = sendRuntimeMessage({
      type: 'LUMINA_FETCH_DOC_IMAGE',
      payload: { url, referer: isSafeHttpUrl(referer) ? referer : '' }
    })
      .then((res) => {
        if (res?.ok && typeof res.data?.dataUrl === 'string' && res.data.dataUrl.startsWith('data:image/')) {
          return res.data.dataUrl;
        }
        remoteImageDataUrlCache.delete(cacheKey);
        return null;
      })
      .catch(() => {
        remoteImageDataUrlCache.delete(cacheKey);
        return null;
      });
    remoteImageDataUrlCache.set(cacheKey, p);
    return p;
  }

  async function resolveDocumentImagesForOfflineExport(doc, sendRuntimeMessage) {
    const out = {};
    if (!doc || !Array.isArray(doc.paragraphs)) return out;
    const remoteQueue = [];
    for (const para of doc.paragraphs) {
      if (para.kind !== 'image') continue;
      if (typeof para.imageDataUrl === 'string' && para.imageDataUrl.startsWith('data:image/')) {
        out[para.id] = para.imageDataUrl;
      } else if (isSafeHttpUrl(para.imageSrc) && remoteQueue.length < 80) {
        remoteQueue.push({ key: para.id, url: para.imageSrc });
      }
      if (Array.isArray(para.galleryImages) && para.galleryImages.length > 0) {
        para.galleryImages.forEach((item, idx) => {
          const gKey = `${para.id}:g${idx}`;
          if (typeof item?.dataUrl === 'string' && item.dataUrl.startsWith('data:image/')) {
            out[gKey] = item.dataUrl;
          } else if (isSafeHttpUrl(item?.src) && remoteQueue.length < 80) {
            remoteQueue.push({ key: gKey, url: item.src });
          }
        });
      }
    }
    if (remoteQueue.length === 0) return out;
    const concurrency = 6;
    let cursor = 0;
    const referer = doc.sourceUrl || '';
    const workers = Array.from({ length: Math.min(concurrency, remoteQueue.length) }, async () => {
      while (cursor < remoteQueue.length) {
        const idx = cursor++;
        const item = remoteQueue[idx];
        if (!item) break;
        const dataUrl = await fetchRemoteImageDataUrl(item.url, referer, sendRuntimeMessage);
        if (dataUrl) out[item.key] = dataUrl;
      }
    });
    await Promise.all(workers);
    return out;
  }

  function createLightboxController(els) {
    const { overlay, title, caption: captionEl, openOrig, closeBtn, img } = els;

    function open({ src, alt, caption, originalUrl }) {
      if (!overlay || !img || !src) return;
      img.src = src;
      img.alt = alt || caption || '文档插图';
      if (title) {
        title.textContent = '原图预览';
      }
      if (captionEl) {
        const text = String(caption || alt || '').trim();
        const show = Boolean(text && text !== '文档插图' && text !== '原图预览');
        captionEl.textContent = show ? text : '';
        captionEl.classList.toggle('visible', show);
      }
      if (openOrig) {
        if (isSafeHttpUrl(originalUrl)) {
          openOrig.href = originalUrl;
          openOrig.style.display = 'inline-flex';
        } else {
          openOrig.href = '#';
          openOrig.style.display = 'none';
        }
      }
      overlay.classList.add('visible');
    }

    function close() {
      if (!overlay) return;
      overlay.classList.remove('visible');
      if (img) img.removeAttribute('src');
      if (captionEl) {
        captionEl.textContent = '';
        captionEl.classList.remove('visible');
      }
    }

    function isOpen() {
      return Boolean(overlay?.classList.contains('visible'));
    }

    closeBtn?.addEventListener('click', close);
    overlay?.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    return { open, close, isOpen };
  }

  function renderKatexInto(containerEl, latex, displayMode) {
    const mdCore = globalThis.LuminaCore?.markdown;
    const normalized = mdCore?.normalizeLatexForKatex ? mdCore.normalizeLatexForKatex(latex) : String(latex || '');
    containerEl.textContent = '';
    if (globalThis.katex && typeof globalThis.katex.render === 'function') {
      try {
        globalThis.katex.render(normalized, containerEl, {
          displayMode: Boolean(displayMode),
          throwOnError: false,
          strict: 'ignore',
          trust: false,
          output: 'htmlAndMathml'
        });
        return;
      } catch {
        // fall back to raw latex text
      }
    }
    containerEl.textContent = String(latex || '');
  }

  function isHighlightablePhrase(phrase) {
    const t = String(phrase || '').trim();
    if (!t) return false;
    return t.length >= 2 || /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t);
  }

  function appendPlainWithSpotlight(parentEl, text, phrase) {
    const trimmed = String(phrase || '').trim();
    if (!isHighlightablePhrase(trimmed)) {
      parentEl.appendChild(document.createTextNode(text));
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerPhrase = trimmed.toLowerCase();
    let startIdx = 0;
    let foundIdx = lowerText.indexOf(lowerPhrase, startIdx);
    if (foundIdx === -1) {
      parentEl.appendChild(document.createTextNode(text));
      return;
    }
    while (foundIdx !== -1) {
      if (foundIdx > startIdx) {
        parentEl.appendChild(document.createTextNode(text.slice(startIdx, foundIdx)));
      }
      const mark = document.createElement('mark');
      mark.className = 'lumina-spot';
      mark.textContent = text.slice(foundIdx, foundIdx + trimmed.length);
      parentEl.appendChild(mark);
      startIdx = foundIdx + trimmed.length;
      foundIdx = lowerText.indexOf(lowerPhrase, startIdx);
    }
    if (startIdx < text.length) {
      parentEl.appendChild(document.createTextNode(text.slice(startIdx)));
    }
  }

  function appendInlineTokens(parentEl, tokens, phrase) {
    for (const tok of tokens) {
      if (tok.type === 'text') {
        appendPlainWithSpotlight(parentEl, tok.text, phrase);
      } else if (tok.type === 'math') {
        const mSpan = document.createElement('span');
        mSpan.className = tok.display ? 'md-katex-display' : 'md-katex-inline';
        renderKatexInto(mSpan, tok.latex, tok.display);
        parentEl.appendChild(mSpan);
      } else if (tok.type === 'code') {
        const code = document.createElement('code');
        code.className = 'md-inline-code';
        code.textContent = tok.text;
        parentEl.appendChild(code);
      } else if (tok.type === 'strong') {
        const strong = document.createElement('strong');
        appendInlineTokens(strong, tok.children || [], phrase);
        parentEl.appendChild(strong);
      } else if (tok.type === 'em') {
        const em = document.createElement('em');
        appendInlineTokens(em, tok.children || [], phrase);
        parentEl.appendChild(em);
      } else if (tok.type === 'del') {
        const del = document.createElement('del');
        appendInlineTokens(del, tok.children || [], phrase);
        parentEl.appendChild(del);
      } else if (tok.type === 'link') {
        const a = document.createElement('a');
        a.className = 'md-link';
        a.href = tok.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.addEventListener('click', (e) => e.stopPropagation());
        appendInlineTokens(a, tok.children || [], phrase);
        parentEl.appendChild(a);
      }
    }
  }

  function appendTargetEditAffordance(spanEl, sid, isEdited) {
    if (!spanEl || !sid) return;
    if (isEdited) {
      const tag = document.createElement('span');
      tag.className = 'sent-edited-tag';
      tag.textContent = '·已校';
      tag.title = '已手动微调译文（点右侧按钮或按 E 重新编辑/恢复原译）';
      spanEl.appendChild(tag);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sent-edit-btn';
    btn.dataset.editSid = sid;
    btn.title = '微调此句译文（快捷键 E）';
    btn.setAttribute('aria-label', '微调此句译文');
    btn.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>';
    spanEl.appendChild(btn);
  }

  function buildParagraphActionBar(para) {
    const bar = document.createElement('div');
    bar.className = 'para-actions';
    bar.dataset.pid = para.id;

    const actions = [
      {
        action: 'speak',
        title: '朗读本段',
        svg: '<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>'
      },
      {
        action: 'retranslate',
        title: 'AI 重新翻译本段',
        svg: '<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>'
      },
      {
        action: 'edit',
        title: '微调首句译文 (E)',
        svg: '<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>'
      },
      {
        action: 'copy',
        title: '复制本段译文',
        svg: '<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>'
      }
    ];

    for (const item of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'para-act-btn';
      btn.dataset.paraAction = item.action;
      btn.dataset.pid = para.id;
      btn.title = item.title;
      btn.setAttribute('aria-label', item.title);
      btn.innerHTML = item.svg;
      bar.appendChild(btn);
    }
    return bar;
  }

  function fillSpanWithSpotlight(spanEl, text, phrase, richMarkdown, editMeta) {
    spanEl.textContent = '';
    const mdCore = globalThis.LuminaCore?.markdown;
    const raw = String(text || '');
    const hasInlineMath = /\$[^$\n]+\$/.test(raw);
    if ((richMarkdown || hasInlineMath) && mdCore?.tokenizeInlineMarkdown) {
      const tokens = mdCore.tokenizeInlineMarkdown(raw);
      appendInlineTokens(spanEl, tokens, phrase);
    } else {
      appendPlainWithSpotlight(spanEl, raw, phrase);
    }
    if (editMeta && editMeta.editable && editMeta.sid) {
      appendTargetEditAffordance(spanEl, editMeta.sid, Boolean(editMeta.isEdited));
    }
    spanEl.appendChild(document.createTextNode(' '));
  }

  function openInlineSentenceEditor(targetSpan, sid, opts) {
    if (!targetSpan || !sid || targetSpan.dataset.editing === '1') return;
    const {
      currentText,
      originalAiText,
      onSave,
      onRestore,
      onClose
    } = opts || {};

    targetSpan.dataset.editing = '1';
    const editor = document.createElement('span');
    editor.className = 'sent-inline-editor';
    editor.addEventListener('click', (e) => e.stopPropagation());
    editor.addEventListener('dblclick', (e) => e.stopPropagation());
    editor.addEventListener('mouseup', (e) => e.stopPropagation());

    const textarea = document.createElement('textarea');
    textarea.className = 'sent-inline-textarea';
    textarea.value = String(currentText || '');
    textarea.rows = Math.min(6, Math.max(2, Math.ceil((currentText || '').length / 36)));
    textarea.setAttribute('aria-label', '编辑此句译文');

    const actions = document.createElement('span');
    actions.className = 'sent-inline-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'sent-inline-btn is-primary';
    saveBtn.textContent = '保存';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'sent-inline-btn';
    cancelBtn.textContent = '取消';

    let closed = false;
    const closeEditor = (restoreDisplay) => {
      if (closed) return;
      closed = true;
      delete targetSpan.dataset.editing;
      if (restoreDisplay && typeof onClose === 'function') {
        onClose();
      }
    };

    const commitSave = () => {
      const next = textarea.value.trim();
      if (!next) {
        closeEditor(true);
        return;
      }
      closed = true;
      delete targetSpan.dataset.editing;
      if (typeof onSave === 'function') {
        onSave(sid, next);
      }
    };

    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      commitSave();
    });
    cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeEditor(true);
    });

    actions.append(saveBtn, cancelBtn);

    if (typeof originalAiText === 'string' && originalAiText.length > 0) {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'sent-inline-btn is-restore';
      restoreBtn.textContent = '恢复原译';
      restoreBtn.title = `恢复最初 AI 译文：${originalAiText.slice(0, 60)}`;
      restoreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closed = true;
        delete targetSpan.dataset.editing;
        if (typeof onRestore === 'function') {
          onRestore(sid);
        }
      });
      actions.appendChild(restoreBtn);
    }

    const hint = document.createElement('span');
    hint.className = 'sent-inline-hint';
    hint.textContent = 'Enter 保存 · Esc 取消';
    actions.appendChild(hint);

    textarea.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeEditor(true);
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        commitSave();
      }
    });

    editor.append(textarea, actions);
    targetSpan.textContent = '';
    targetSpan.appendChild(editor);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }

  function buildSingleImageSlot({ dataUrl, rawSrc, altText, captionText, sourceUrl, sendRuntimeMessage, lightbox, compact }) {
    const slot = document.createElement('div');
    if (compact) slot.className = 'doc-gallery-item';

    const renderFallback = () => {
      slot.textContent = '';
      const fb = document.createElement('div');
      fb.className = 'doc-figure-fallback';
      const info = document.createElement('span');
      info.textContent = `插图加载失败${altText ? `：${altText}` : ''}`;
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;align-items:center;gap:6px;';
      if (isSafeHttpUrl(rawSrc)) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'glass-btn';
        retryBtn.style.cssText = 'padding:3px 8px;font-size:11.5px;';
        retryBtn.textContent = '重试加载';
        retryBtn.addEventListener('click', () => {
          remoteImageDataUrlCache.delete(`${rawSrc}|${sourceUrl || ''}`);
          loadImg();
        });
        const origLink = document.createElement('a');
        origLink.className = 'md-link';
        origLink.href = rawSrc;
        origLink.target = '_blank';
        origLink.rel = 'noopener noreferrer';
        origLink.textContent = '查看原图';
        actions.append(retryBtn, origLink);
      }
      fb.append(info, actions);
      slot.appendChild(fb);
    };

    const mountImg = (displaySrc, allowDirectFallback) => {
      slot.textContent = '';
      const frame = document.createElement('div');
      frame.className = compact ? 'doc-figure-frame doc-gallery-frame' : 'doc-figure-frame';
      const img = document.createElement('img');
      img.className = compact ? 'doc-figure-img doc-gallery-img' : 'doc-figure-img';
      img.loading = 'lazy';
      img.alt = altText;
      img.referrerPolicy = 'no-referrer';
      img.src = displaySrc;
      img.addEventListener('click', () => {
        lightbox.open({
          src: img.currentSrc || displaySrc,
          alt: altText,
          caption: captionText,
          originalUrl: isSafeHttpUrl(rawSrc) ? rawSrc : ''
        });
      });
      img.addEventListener('error', () => {
        if (allowDirectFallback && isSafeHttpUrl(rawSrc) && displaySrc !== rawSrc) {
          mountImg(rawSrc, false);
        } else {
          renderFallback();
        }
      });
      const zoomBtn = document.createElement('button');
      zoomBtn.type = 'button';
      zoomBtn.className = 'doc-figure-zoom-btn';
      zoomBtn.textContent = '放大查看';
      zoomBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        lightbox.open({
          src: img.currentSrc || displaySrc,
          alt: altText,
          caption: captionText,
          originalUrl: isSafeHttpUrl(rawSrc) ? rawSrc : ''
        });
      });
      frame.append(img, zoomBtn);
      slot.appendChild(frame);
    };

    const loadImg = () => {
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        mountImg(dataUrl, false);
        return;
      }
      if (isSafeHttpUrl(rawSrc)) {
        slot.textContent = '';
        const loadingBox = document.createElement('div');
        loadingBox.className = 'doc-figure-fallback';
        loadingBox.textContent = '正在加载原图…';
        slot.appendChild(loadingBox);
        void fetchRemoteImageDataUrl(rawSrc, sourceUrl || '', sendRuntimeMessage).then((fetched) => {
          if (fetched) {
            mountImg(fetched, true);
          } else {
            mountImg(rawSrc, false);
          }
        });
        return;
      }
      renderFallback();
    };

    loadImg();
    return slot;
  }

  function makeTargetSpan(s, translations, editedOriginals, richMd, paraId) {
    const tSpan = document.createElement('span');
    tSpan.dataset.sid = s.id;
    tSpan.dataset.side = 'target';
    tSpan.dataset.spotApplied = '';
    if (translations[s.id]) {
      tSpan.className = 'sent';
      fillSpanWithSpotlight(tSpan, translations[s.id], '', richMd, {
        editable: true,
        sid: s.id,
        isEdited: Boolean(editedOriginals && editedOriginals[s.id])
      });
    } else {
      tSpan.className = 'sent-skeleton';
      if (paraId) tSpan.dataset.prioritizePid = paraId;
      tSpan.title = '点击立即优先翻译此段';
    }
    return tSpan;
  }

  function buildImageParagraphRow(row, para, ctx) {
    const { currentDoc, translations, editedOriginals, sentenceMap, spanIndex, sendRuntimeMessage, lightbox } = ctx;
    const richMd = Boolean(currentDoc?.richMarkdown);
    const leftPane = document.createElement('div');
    leftPane.className = 'pane-source';
    const figure = document.createElement('figure');
    figure.className = 'doc-figure';

    const captionText = para.imageCaption || '';
    const gallery = Array.isArray(para.galleryImages) && para.galleryImages.length > 1 ? para.galleryImages : null;

    if (gallery) {
      const grid = document.createElement('div');
      grid.className = gallery.length === 2 ? 'doc-gallery is-two' : 'doc-gallery is-multi';
      gallery.forEach((item, idx) => {
        const alt = item?.alt || para.imageAlt || `文档插图 ${idx + 1}`;
        const slot = buildSingleImageSlot({
          dataUrl: item?.dataUrl,
          rawSrc: item?.src || '',
          altText: alt,
          captionText: captionText || alt,
          sourceUrl: currentDoc?.sourceUrl || '',
          sendRuntimeMessage,
          lightbox,
          compact: true
        });
        grid.appendChild(slot);
      });
      figure.appendChild(grid);
    } else {
      const singleItem = Array.isArray(para.galleryImages) && para.galleryImages.length === 1 ? para.galleryImages[0] : null;
      const altText = para.imageAlt || singleItem?.alt || captionText || '文档插图';
      const slot = buildSingleImageSlot({
        dataUrl: para.imageDataUrl || singleItem?.dataUrl,
        rawSrc: para.imageSrc || singleItem?.src || '',
        altText,
        captionText,
        sourceUrl: currentDoc?.sourceUrl || '',
        sendRuntimeMessage,
        lightbox,
        compact: false
      });
      figure.appendChild(slot);
    }

    const rightPane = document.createElement('div');
    rightPane.className = 'pane-target';

    if (Array.isArray(para.sentences) && para.sentences.length > 0) {
      const figcaption = document.createElement('figcaption');
      figcaption.className = 'doc-figure-caption';

      const capLabel = document.createElement('div');
      capLabel.className = 'doc-caption-label';
      capLabel.textContent = gallery ? `多图图注译文（${gallery.length} 图）` : '图注译文';
      const capTargetP = document.createElement('p');
      capTargetP.className = 'para-text';

      for (const s of para.sentences) {
        sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
        const sSpan = document.createElement('span');
        sSpan.className = 'sent';
        sSpan.dataset.sid = s.id;
        sSpan.dataset.side = 'source';
        sSpan.dataset.spotApplied = '';
        fillSpanWithSpotlight(sSpan, s.text, '', richMd);
        figcaption.appendChild(sSpan);

        const tSpan = makeTargetSpan(s, translations, editedOriginals, richMd, para.id);
        capTargetP.appendChild(tSpan);
        spanIndex.set(s.id, { source: sSpan, target: tSpan });
      }

      figure.appendChild(figcaption);
      rightPane.append(capLabel, capTargetP);
    } else {
      const emptyCap = document.createElement('div');
      emptyCap.className = 'doc-caption-empty';
      emptyCap.textContent = gallery ? `并排图示（共 ${gallery.length} 张，无文字图注）` : '图示（无文字图注）';
      rightPane.appendChild(emptyCap);
    }

    leftPane.appendChild(figure);
    row.append(leftPane, rightPane);
    if (Array.isArray(para.sentences) && para.sentences.length > 0) {
      row.appendChild(buildParagraphActionBar(para));
    }
  }

  function buildTableElement(para, side, ctx, singlePaneMode) {
    const { currentDoc, translations, editedOriginals, sentenceMap, spanIndex } = ctx;
    const richMd = Boolean(currentDoc?.richMarkdown);
    const cellSentenceMap = new Map();
    for (const s of para.sentences || []) {
      sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
      if (typeof s.cellRow === 'number' && typeof s.cellCol === 'number') {
        cellSentenceMap.set(`${s.cellRow}:${s.cellCol}`, s);
      }
    }
    const aligns = para.tableAligns || [];
    const spansGrid = Array.isArray(para.tableCellSpans) ? para.tableCellSpans : null;
    const hasHeader = para.tableHasHeader !== false;

    const wrap = document.createElement('div');
    wrap.className = 'md-table-wrap';
    const table = document.createElement('table');
    table.className = 'md-table';
    const thead = hasHeader ? document.createElement('thead') : null;
    const tbody = document.createElement('tbody');

    para.tableRows.forEach((rCells, rIdx) => {
      const tr = document.createElement('tr');
      const rowSpans = spansGrid && Array.isArray(spansGrid[rIdx]) ? spansGrid[rIdx] : null;
      rCells.forEach((cellText, cIdx) => {
        const spanMeta = rowSpans ? rowSpans[cIdx] : null;
        if (spanMeta && spanMeta.merged) return;

        const isHeaderCell = hasHeader && rIdx === 0;
        const cell = document.createElement(isHeaderCell ? 'th' : 'td');
        if (aligns[cIdx]) cell.style.textAlign = aligns[cIdx];
        if (spanMeta && Number(spanMeta.colSpan) > 1) {
          cell.colSpan = Number(spanMeta.colSpan);
        }
        if (spanMeta && Number(spanMeta.rowSpan) > 1) {
          cell.rowSpan = Number(spanMeta.rowSpan);
        }

        const s = cellSentenceMap.get(`${rIdx}:${cIdx}`);
        if (s) {
          if (side === 'source') {
            const span = document.createElement('span');
            span.dataset.sid = s.id;
            span.dataset.side = 'source';
            span.dataset.spotApplied = '';
            span.className = 'sent';
            fillSpanWithSpotlight(span, s.text, '', richMd);
            const pair = spanIndex.get(s.id) || {};
            pair.source = span;
            spanIndex.set(s.id, pair);
            cell.appendChild(span);
          } else {
            const span = makeTargetSpan(s, translations, editedOriginals, richMd, para.id);
            if (!translations[s.id]) {
              span.style.width = '70%';
            }
            const pair = spanIndex.get(s.id) || (singlePaneMode ? { source: null } : {});
            pair.target = span;
            spanIndex.set(s.id, pair);
            cell.appendChild(span);
          }
        } else {
          fillSpanWithSpotlight(cell, cellText, '', richMd);
        }
        tr.appendChild(cell);
      });
      if (hasHeader && rIdx === 0 && thead) thead.appendChild(tr);
      else tbody.appendChild(tr);
    });

    if (thead) table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function buildTableParagraphRow(row, para, ctx) {
    const leftPane = document.createElement('div');
    leftPane.className = 'pane-source';
    leftPane.appendChild(buildTableElement(para, 'source', ctx, false));

    const rightPane = document.createElement('div');
    rightPane.className = 'pane-target';
    rightPane.appendChild(buildTableElement(para, 'target', ctx, false));

    row.append(leftPane, rightPane);
    if (Array.isArray(para.sentences) && para.sentences.length > 0) {
      row.appendChild(buildParagraphActionBar(para));
    }
  }

  function buildCodeCard(para) {
    const card = document.createElement('div');
    card.className = 'md-code-card';
    if (para.codeLang) {
      const head = document.createElement('div');
      head.className = 'md-code-head';
      const langSpan = document.createElement('span');
      langSpan.textContent = para.codeLang;
      const noteSpan = document.createElement('span');
      noteSpan.textContent = '代码块 · 保持原样';
      head.append(langSpan, noteSpan);
      card.appendChild(head);
    }
    const pre = document.createElement('pre');
    pre.className = 'md-code-pre';
    const codeEl = document.createElement('code');
    codeEl.textContent = para.text;
    pre.appendChild(codeEl);
    card.appendChild(pre);
    return card;
  }

  function buildCodeParagraphRow(row, para) {
    const full = document.createElement('div');
    full.className = 'md-full-row';
    full.appendChild(buildCodeCard(para));
    row.appendChild(full);
  }

  function buildMathParagraphRow(row, para, ctx) {
    const { sentenceMap, mathTargetIndex, refreshTranslatedMathBlock } = ctx;
    const rawLatex = para.mathLatex || para.text;
    for (const s of para.sentences || []) {
      sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
    }
    if (!para.mathTemplate || !para.sentences || para.sentences.length === 0) {
      const full = document.createElement('div');
      full.className = 'md-full-row';
      const mathBox = document.createElement('div');
      mathBox.className = 'md-math-box';
      renderKatexInto(mathBox, rawLatex, true);
      full.appendChild(mathBox);
      row.appendChild(full);
      return;
    }

    const leftPane = document.createElement('div');
    leftPane.className = 'pane-source';
    const leftBox = document.createElement('div');
    leftBox.className = 'md-math-box';
    renderKatexInto(leftBox, rawLatex, true);
    leftPane.appendChild(leftBox);

    const rightPane = document.createElement('div');
    rightPane.className = 'pane-target';
    const rightBox = document.createElement('div');
    rightBox.className = 'md-math-box';
    const skel = document.createElement('span');
    skel.className = 'sent-skeleton';
    skel.style.width = '68%';
    skel.title = '等待翻译公式标签…';
    rightBox.appendChild(skel);
    rightPane.appendChild(rightBox);

    mathTargetIndex.set(para.id, { para, targetBox: rightBox });
    refreshTranslatedMathBlock(para.id);

    row.append(leftPane, rightPane);
  }

  function buildTextContainerForPara(para) {
    if (para.kind === 'blockquote') {
      const bq = document.createElement('blockquote');
      bq.className = 'md-blockquote';
      return { outer: bq, inner: bq };
    }
    if (para.kind === 'list-item') {
      const wrap = document.createElement('div');
      wrap.className = 'md-list-wrap';
      if (para.listDepth > 0) wrap.style.paddingLeft = `${para.listDepth * 18}px`;
      const marker = document.createElement('span');
      marker.className = 'md-list-marker';
      marker.textContent = para.listMarker || '•';
      const p = document.createElement('p');
      p.className = 'md-list-content';
      wrap.append(marker, p);
      return { outer: wrap, inner: p };
    }
    const p = document.createElement('p');
    if (para.kind === 'heading') {
      const lvl = para.headingLevel || 2;
      p.className =
        lvl === 1 ? 'para-text is-h1' : lvl === 2 ? 'para-text is-h2' : lvl === 3 ? 'para-text is-h3' : 'para-text is-heading';
    } else {
      p.className = 'para-text';
    }
    return { outer: p, inner: p };
  }

  function buildTextParagraphRow(row, para, ctx) {
    const { currentDoc, translations, editedOriginals, sentenceMap, spanIndex } = ctx;
    const richMd = Boolean(currentDoc?.richMarkdown);
    if (para.kind === 'list-item') row.classList.add('is-list');
    if (para.kind === 'heading') row.classList.add('is-heading-row');

    const leftPane = document.createElement('div');
    leftPane.className = 'pane-source';
    const leftBlock = buildTextContainerForPara(para);

    const rightPane = document.createElement('div');
    rightPane.className = 'pane-target';
    const rightBlock = buildTextContainerForPara(para);

    for (const s of para.sentences || []) {
      sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });

      const sSpan = document.createElement('span');
      sSpan.className = 'sent';
      sSpan.dataset.sid = s.id;
      sSpan.dataset.side = 'source';
      sSpan.dataset.spotApplied = '';
      fillSpanWithSpotlight(sSpan, s.text, '', richMd);
      leftBlock.inner.appendChild(sSpan);

      const tSpan = makeTargetSpan(s, translations, editedOriginals, richMd, para.id);
      rightBlock.inner.appendChild(tSpan);
      spanIndex.set(s.id, { source: sSpan, target: tSpan });
    }

    leftPane.appendChild(leftBlock.outer);
    rightPane.appendChild(rightBlock.outer);
    row.append(leftPane, rightPane);
    if (Array.isArray(para.sentences) && para.sentences.length > 0) {
      row.appendChild(buildParagraphActionBar(para));
    }
  }

  // Single-column right-pane rich renderer for PDF Original Split View
  function renderRightSideRichBlock(container, para, ctx) {
    const { currentDoc, translations, editedOriginals, sentenceMap, spanIndex, mathTargetIndex, refreshTranslatedMathBlock } = ctx;
    const richMd = Boolean(currentDoc?.richMarkdown || para.isMarkdown);

    if (para.kind === 'hr') {
      const hr = document.createElement('hr');
      hr.className = 'md-hr';
      container.appendChild(hr);
      return;
    }

    if (para.kind === 'code') {
      container.appendChild(buildCodeCard(para));
      return;
    }

    if (para.kind === 'math') {
      const rawLatex = para.mathLatex || para.text;
      for (const s of para.sentences || []) {
        sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
      }
      const mathBox = document.createElement('div');
      mathBox.className = 'md-math-box';
      if (para.mathTemplate && Array.isArray(para.sentences) && para.sentences.length > 0 && mathTargetIndex && refreshTranslatedMathBlock) {
        const allReady = para.sentences.every((s) => Boolean(translations[s.id]));
        if (!allReady) {
          renderKatexInto(mathBox, rawLatex, true);
        }
        mathTargetIndex.set(para.id, { para, targetBox: mathBox });
        refreshTranslatedMathBlock(para.id);
      } else {
        renderKatexInto(mathBox, rawLatex, true);
      }
      container.appendChild(mathBox);
      return;
    }

    if (para.kind === 'table' && Array.isArray(para.tableRows) && para.tableRows.length > 0) {
      container.appendChild(buildTableElement(para, 'target', ctx, true));
      if (Array.isArray(para.sentences) && para.sentences.length > 0) {
        container.appendChild(buildParagraphActionBar(para));
      }
      return;
    }

    if (para.kind === 'image') {
      if (Array.isArray(para.sentences) && para.sentences.length > 0) {
        const capLabel = document.createElement('div');
        capLabel.className = 'doc-caption-label';
        capLabel.textContent = '图注译文';
        const capP = document.createElement('p');
        capP.className = 'para-text';
        for (const s of para.sentences) {
          sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
          const tSpan = makeTargetSpan(s, translations, editedOriginals, richMd, para.id);
          capP.appendChild(tSpan);
          spanIndex.set(s.id, { source: null, target: tSpan });
        }
        container.append(capLabel, capP, buildParagraphActionBar(para));
      } else {
        const emptyCap = document.createElement('div');
        emptyCap.className = 'doc-caption-empty';
        emptyCap.textContent = '图示（无文字图注）';
        container.appendChild(emptyCap);
      }
      return;
    }

    const block = buildTextContainerForPara(para);
    for (const s of para.sentences || []) {
      sentenceMap.set(s.id, { text: s.text, paragraphId: para.id });
      const tSpan = makeTargetSpan(s, translations, editedOriginals, richMd, para.id);
      block.inner.appendChild(tSpan);
      spanIndex.set(s.id, { source: null, target: tSpan });
    }
    container.appendChild(block.outer);
    if (Array.isArray(para.sentences) && para.sentences.length > 0) {
      container.appendChild(buildParagraphActionBar(para));
    }
  }

  globalThis.LuminaReaderRichRender = {
    isSafeHttpUrl,
    fetchRemoteImageDataUrl,
    resolveDocumentImagesForOfflineExport,
    createLightboxController,
    renderKatexInto,
    appendPlainWithSpotlight,
    appendInlineTokens,
    fillSpanWithSpotlight,
    openInlineSentenceEditor,
    buildImageParagraphRow,
    buildTableParagraphRow,
    buildCodeParagraphRow,
    buildMathParagraphRow,
    buildTextParagraphRow,
    renderRightSideRichBlock
  };
})();
