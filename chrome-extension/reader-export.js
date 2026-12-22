// Lumina Translate — Extension Reader Offline Save-As Export Controller
// Supports lossless in-place DOCX (preserving OMML & merged cells), fresh DOCX, layout-preserved PDF,
// selectable print PDF, Markdown, standalone offline HTML (with embedded gallery images), and TXT.

(() => {
  function createExportController(deps) {
    const {
      elements,
      getCurrentDoc,
      getTranslations,
      countTranslated,
      sendRuntimeMessage,
      updatePrivacyModeUI
    } = deps;

    const {
      exportMdBtn,
      exportModalOverlay,
      exportModalSub,
      exportCloseBtn,
      exportCancelBtn,
      exportRunBtn,
      exportNoBufferWarn,
      exportOrigFmtDesc,
      exportDocxFmtDesc,
      exportPdfFmtDesc,
      exportStatusBox
    } = elements;

    let selectedExportFormat = 'original';
    let selectedExportMode = 'translated';
    let exportRunning = false;

    function setExportStatus(msg, isError) {
      if (!exportStatusBox) return;
      if (!msg) {
        exportStatusBox.className = 'export-status';
        exportStatusBox.textContent = '';
        return;
      }
      exportStatusBox.textContent = msg;
      exportStatusBox.className = isError ? 'export-status visible is-error' : 'export-status visible';
    }

    function refreshExportFormatDescriptions() {
      const currentDoc = getCurrentDoc();
      if (!currentDoc) return;
      const hasBuf = Boolean(currentDoc.sourceBuffer);
      const hasDocxTargets = currentDoc.paragraphs.some(
        (p) => Boolean(p.docxTarget || (Array.isArray(p.docxCellTargets) && p.docxCellTargets.length > 0))
      );
      const hasPdfBoxes = currentDoc.paragraphs.some((p) => Boolean(p.pdfBoxes?.length));
      const isDocxSideFallback =
        currentDoc.format === 'docx' && hasBuf && hasDocxTargets && selectedExportMode === 'bilingual-side';

      if (exportOrigFmtDesc) {
        if (currentDoc.format === 'docx') {
          if (hasBuf && hasDocxTargets) {
            exportOrigFmtDesc.textContent = isDocxSideFallback
              ? 'Word (.docx · 左右双栏表格重建；保留原图/页眉页脚请选“纯译文”或“上下双语”)'
              : 'Word (.docx · 原地无损保留原公式、合并表格、多图与页眉页脚)';
          } else {
            exportOrigFmtDesc.textContent = 'Word (.docx · 结构化重建)';
          }
        } else if (currentDoc.format === 'pdf') {
          exportOrigFmtDesc.textContent =
            hasBuf && hasPdfBoxes
              ? 'PDF (.pdf · 保留每页插图与双栏绝对坐标版面)'
              : 'PDF (本地打印排版引擎)';
        } else if (currentDoc.format === 'md') {
          exportOrigFmtDesc.textContent = 'Markdown (.md · 完整保留公式、表格与代码块排版)';
        } else if (currentDoc.format === 'web') {
          exportOrigFmtDesc.textContent = '离线单文件网页 (.html · 内嵌原图与双语对照)';
        } else {
          exportOrigFmtDesc.textContent = '纯文本 (.txt)';
        }
      }
      if (exportDocxFmtDesc) {
        exportDocxFmtDesc.textContent =
          currentDoc.format === 'docx' && hasBuf && hasDocxTargets
            ? isDocxSideFallback
              ? '左右双栏对照将按双栏表格重建（不含原文档插图、页眉页脚与原生公式）'
              : '原地无损回写原 DOCX（保留原数学公式、合并表格、多图与脚注）'
            : '离线生成标准排版 Word（含标题、表格、列表与代码块）';
      }
      if (exportPdfFmtDesc) {
        exportPdfFmtDesc.textContent =
          currentDoc.format === 'pdf' && hasBuf
            ? '一键下载 .pdf：保留每页原插图与双栏绝对坐标版面'
            : '通过本地排版打印引擎另存高清 PDF（支持公式与表格）';
      }
    }

    function openModal() {
      const currentDoc = getCurrentDoc();
      if (!currentDoc || !exportModalOverlay) return;
      const { done, total } = countTranslated();
      if (exportModalSub) {
        exportModalSub.textContent = `${currentDoc.fileName} · 已译 ${done} / ${total} 句`;
      }
      const hasBuf = Boolean(currentDoc.sourceBuffer);

      if (exportNoBufferWarn) {
        exportNoBufferWarn.classList.toggle(
          'visible',
          (currentDoc.format === 'docx' || currentDoc.format === 'pdf') && !hasBuf
        );
      }
      refreshExportFormatDescriptions();
      setExportStatus('', false);
      updatePrivacyModeUI();
      exportModalOverlay.classList.add('visible');
    }

    function closeModal() {
      if (exportRunning || !exportModalOverlay) return;
      exportModalOverlay.classList.remove('visible');
    }

    async function runOfflineExport() {
      const currentDoc = getCurrentDoc();
      const translations = getTranslations();
      if (!currentDoc || exportRunning) return;
      const exp = globalThis.LuminaCore?.exporter;
      if (!exp) {
        setExportStatus('缺少离线导出核心模块，请重新加载扩展。', true);
        return;
      }

      exportRunning = true;
      if (exportRunBtn) {
        exportRunBtn.disabled = true;
        exportRunBtn.textContent = '正在本地生成…';
      }
      setExportStatus('正在纯本地离线组装文件…', false);

      const resolveImages = () =>
        globalThis.LuminaReaderRichRender.resolveDocumentImagesForOfflineExport(currentDoc, sendRuntimeMessage);

      try {
        const rawFmt = selectedExportFormat === 'original' ? currentDoc.format : selectedExportFormat;
        const targetFmt = rawFmt === 'web' ? 'html' : rawFmt;
        const fileName = exp.buildExportFileName(
          currentDoc.fileName,
          selectedExportFormat,
          selectedExportMode,
          currentDoc.format
        );
        const hasDocxTargets = currentDoc.paragraphs.some(
          (p) => Boolean(p.docxTarget || (Array.isArray(p.docxCellTargets) && p.docxCellTargets.length > 0))
        );
        const hasPdfBoxes = currentDoc.paragraphs.some((p) => Boolean(p.pdfBoxes?.length));

        if (targetFmt === 'md') {
          const md = exp.exportMarkdownText({
            doc: currentDoc,
            translations,
            mode: selectedExportMode,
            appVersion: globalThis.LuminaCore?.version || '3.1.4'
          });
          exp.triggerBlobDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), fileName);
          setExportStatus(`已离线保存 ${fileName}`, false);
        } else if (targetFmt === 'txt') {
          const txt = exp.exportPlainText({ doc: currentDoc, translations, mode: selectedExportMode });
          exp.triggerBlobDownload(new Blob([txt], { type: 'text/plain;charset=utf-8' }), fileName);
          setExportStatus(`已离线保存 ${fileName}`, false);
        } else if (targetFmt === 'html') {
          setExportStatus('正在离线内嵌文档插图与排版样式…', false);
          const resolvedImageDataUrls = await resolveImages();
          const html = exp.exportStandaloneHtml({
            doc: currentDoc,
            translations,
            mode: selectedExportMode,
            katex: globalThis.katex,
            katexCssText: exp.collectLoadedKatexCss(),
            resolvedImageDataUrls,
            autoPrintToolbar: false
          });
          exp.triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), fileName);
          setExportStatus(`已离线保存单文件网页 ${fileName}`, false);
        } else if (targetFmt === 'docx') {
          if (typeof globalThis.JSZip === 'undefined') {
            throw new Error('缺少本地 JSZip 模块，请重新加载扩展包。');
          }
          let bytes;
          if (
            currentDoc.format === 'docx' &&
            currentDoc.sourceBuffer &&
            hasDocxTargets &&
            selectedExportMode !== 'bilingual-side'
          ) {
            setExportStatus('正在原地回写 OOXML（保留原公式、合并表格、多图与页眉页脚）…', false);
            bytes = await exp.exportDocxInPlace({
              JSZip: globalThis.JSZip,
              sourceBuffer: currentDoc.sourceBuffer,
              doc: currentDoc,
              translations,
              mode: selectedExportMode
            });
          } else {
            setExportStatus('正在离线构建结构化 Word (.docx)…', false);
            bytes = await exp.exportFreshDocx({
              JSZip: globalThis.JSZip,
              doc: currentDoc,
              translations,
              mode: selectedExportMode
            });
          }
          exp.triggerBlobDownload(
            new Blob([bytes], {
              type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            }),
            fileName
          );
          setExportStatus(`已离线保存 ${fileName}`, false);
        } else if (targetFmt === 'pdf') {
          if (currentDoc.format === 'pdf' && currentDoc.sourceBuffer && hasPdfBoxes) {
            const pdfjs = await globalThis.LuminaDocParser.loadPdfJs();
            const loadingTask = pdfjs.getDocument(
              globalThis.LuminaDocParser.buildPdfDocumentOptions(pdfjs, currentDoc.sourceBuffer)
            );
            try {
              const pdfDoc = await loadingTask.promise;
              const overlayParagraphs = currentDoc.paragraphs.map((p) => ({
                id: p.id,
                kind: p.kind,
                pageNumber: p.pageNumber,
                text: p.text,
                translatedText: exp.getParagraphTranslatedText(p, translations, false),
                pdfBoxes: p.pdfBoxes
              }));
              const pdfBytes = await exp.renderLayoutPreservedPdfBinary({
                pdfDoc,
                paragraphs: overlayParagraphs,
                mode: selectedExportMode,
                scale: 2.0,
                onProgress: (pg, total) => setExportStatus(`正在本地合成原版面 PDF（第 ${pg} / ${total} 页）…`, false)
              });
              exp.triggerBlobDownload(new Blob([pdfBytes], { type: 'application/pdf' }), fileName);
              setExportStatus(`已离线保存原版面 PDF：${fileName}`, false);
            } finally {
              if (loadingTask && typeof loadingTask.destroy === 'function') {
                await loadingTask.destroy().catch(() => {});
              }
            }
          } else {
            setExportStatus('正在离线内嵌文档插图与排版样式…', false);
            const resolvedImageDataUrls = await resolveImages();
            const html = exp.exportStandaloneHtml({
              doc: currentDoc,
              translations,
              mode: selectedExportMode,
              katex: globalThis.katex,
              katexCssText: exp.collectLoadedKatexCss(),
              resolvedImageDataUrls,
              autoPrintToolbar: false
            });
            setExportStatus('正在呼出本地打印窗口…', false);
            await exp.printHtmlViaHiddenIframe(html, false);
            setExportStatus('已呼出本地打印窗口，请选择“另存为 PDF”。', false);
          }
        } else if (targetFmt === 'pdf-print') {
          if (currentDoc.format === 'pdf' && currentDoc.sourceBuffer && hasPdfBoxes) {
            const pdfjs = await globalThis.LuminaDocParser.loadPdfJs();
            const loadingTask = pdfjs.getDocument(
              globalThis.LuminaDocParser.buildPdfDocumentOptions(pdfjs, currentDoc.sourceBuffer)
            );
            try {
              const pdfDoc = await loadingTask.promise;
              const overlayParagraphs = currentDoc.paragraphs.map((p) => ({
                id: p.id,
                kind: p.kind,
                pageNumber: p.pageNumber,
                text: p.text,
                translatedText: exp.getParagraphTranslatedText(p, translations, false),
                pdfBoxes: p.pdfBoxes
              }));
              const overlayHtml = await exp.renderSelectablePdfOverlayPrintHtml({
                pdfDoc,
                paragraphs: overlayParagraphs,
                fileName: currentDoc.fileName,
                mode: selectedExportMode,
                scale: 1.8,
                onProgress: (pg, total) => setExportStatus(`正在生成可复制文字版面（第 ${pg} / ${total} 页）…`, false)
              });
              setExportStatus('正在呼出本地打印窗口（文字可搜索/复制）…', false);
              await exp.printHtmlViaHiddenIframe(overlayHtml, true);
              setExportStatus('已呼出本地打印窗口，请选择“另存为 PDF”。', false);
            } finally {
              if (loadingTask && typeof loadingTask.destroy === 'function') {
                await loadingTask.destroy().catch(() => {});
              }
            }
          } else {
            setExportStatus('正在离线内嵌文档插图与排版样式…', false);
            const resolvedImageDataUrls = await resolveImages();
            const html = exp.exportStandaloneHtml({
              doc: currentDoc,
              translations,
              mode: selectedExportMode,
              katex: globalThis.katex,
              katexCssText: exp.collectLoadedKatexCss(),
              resolvedImageDataUrls,
              autoPrintToolbar: false
            });
            setExportStatus('正在呼出本地打印窗口…', false);
            await exp.printHtmlViaHiddenIframe(html, false);
            setExportStatus('已呼出本地打印窗口，请选择“另存为 PDF”。', false);
          }
        }
      } catch (err) {
        setExportStatus(err?.message || '离线导出失败，请重试。', true);
      } finally {
        exportRunning = false;
        if (exportRunBtn) {
          exportRunBtn.disabled = false;
          exportRunBtn.textContent = '立即离线保存';
        }
      }
    }

    document.querySelectorAll('[data-export-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (exportRunning) return;
        selectedExportMode = btn.getAttribute('data-export-mode') || 'translated';
        document.querySelectorAll('[data-export-mode]').forEach((el) => {
          el.classList.toggle('active', el === btn);
        });
        refreshExportFormatDescriptions();
      });
    });

    document.querySelectorAll('[data-export-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (exportRunning) return;
        selectedExportFormat = btn.getAttribute('data-export-fmt') || 'original';
        document.querySelectorAll('[data-export-fmt]').forEach((el) => {
          el.classList.toggle('active', el === btn);
        });
      });
    });

    exportCloseBtn?.addEventListener('click', closeModal);
    exportCancelBtn?.addEventListener('click', closeModal);
    exportModalOverlay?.addEventListener('click', (e) => {
      if (e.target === exportModalOverlay) closeModal();
    });
    exportRunBtn?.addEventListener('click', () => void runOfflineExport());
    exportMdBtn?.addEventListener('click', openModal);

    return {
      openModal,
      closeModal
    };
  }

  globalThis.LuminaReaderExport = {
    createExportController
  };
})();
