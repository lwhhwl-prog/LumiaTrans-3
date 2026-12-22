/**
 * Lumina Translate — Shared Browser Export DOM Helpers
 * Single source of truth used by Web Studio (OfflineExportModal, EarTrainingStage)
 * and Chrome Extension (reader-export.js via LuminaCore.exporter).
 */

import { autoFitSelectableOverlayDoc } from './pdfWriter';

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 15_000);
}

export function collectLoadedKatexCss(): string {
  try {
    const parts: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        const rules = sheet.cssRules;
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          if (rule.cssText.includes('.katex')) {
            parts.push(rule.cssText);
          }
        }
      } catch {
        // cross-origin stylesheet ignored
      }
    }
    return parts.join('\n');
  } catch {
    return '';
  }
}

export function printHtmlViaHiddenIframe(html: string, runAutoFit: boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.style.border = '0';

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      setTimeout(() => iframe.remove(), 1200);
    };

    iframe.onload = () => {
      try {
        const win = iframe.contentWindow;
        const iDoc = iframe.contentDocument;
        if (!win || !iDoc) {
          cleanup();
          reject(new Error('无法初始化本地打印预览容器。'));
          return;
        }
        if (runAutoFit) {
          autoFitSelectableOverlayDoc(iDoc);
        }
        win.onafterprint = () => cleanup();
        // Let images and fonts settle cleanly before invoking OS Save-as-PDF print dialog
        setTimeout(() => {
          try {
            win.focus();
            win.print();
            resolve();
            setTimeout(cleanup, 60_000);
          } catch (err) {
            cleanup();
            reject(err);
          }
        }, 260);
      } catch (err) {
        cleanup();
        reject(err);
      }
    };

    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });
}
