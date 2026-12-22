import React from 'react';
import { ScanText, Loader2, Square, ExternalLink } from 'lucide-react';

interface DocumentAssistBarsProps {
  sourceUrl?: string;
  scannedPages?: number[];
  ocrAppliedPages?: number[];
  ocrRunning: boolean;
  ocrProgressText: string;
  ocrError: string | null;
  onRunOcrPages: (pages: number[]) => void;
  onCancelOcr: () => void;
}

export const DocumentAssistBars: React.FC<DocumentAssistBarsProps> = ({
  sourceUrl,
  scannedPages,
  ocrAppliedPages,
  ocrRunning,
  ocrProgressText,
  ocrError,
  onRunOcrPages,
  onCancelOcr,
}) => {
  const hasScanned = Boolean(scannedPages && scannedPages.length > 0);
  const hasOcrApplied = Boolean(ocrAppliedPages && ocrAppliedPages.length > 0);

  if (!hasScanned && !hasOcrApplied && !sourceUrl && !ocrError) {
    return null;
  }

  return (
    <div className="shrink-0 divide-y divide-slate-900/[0.06] dark:divide-white/[0.08] border-b border-slate-900/[0.06] dark:border-white/[0.08] bg-white/35 dark:bg-white/[0.02]">
      {sourceUrl && (
        <div className="px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
          <span className="truncate max-w-2xl font-mono">来源：{sourceUrl}</span>
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[#0071e3] dark:text-[#60aeff] hover:underline shrink-0"
          >
            <span>访问原网页</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}

      {(hasScanned || ocrRunning || ocrError || hasOcrApplied) && (
        <div className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs bg-amber-500/[0.05] dark:bg-amber-400/[0.06]">
          <div className="flex items-center gap-2 min-w-0">
            {ocrRunning ? (
              <Loader2 className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#60aeff] animate-spin shrink-0" />
            ) : (
              <ScanText className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <span className="text-slate-700 dark:text-slate-200">
              {ocrRunning ? (
                <span className="tabular-nums">{ocrProgressText || '正在调用多模态 AI 识别扫描页…'}</span>
              ) : ocrError ? (
                <span className="text-rose-600 dark:text-rose-300">{ocrError}</span>
              ) : hasScanned ? (
                <span>
                  检测到 <strong className="font-semibold tabular-nums">{scannedPages!.length}</strong> 页扫描/图片页（第{' '}
                  <span className="font-mono tabular-nums">
                    {scannedPages!.slice(0, 6).join(', ')}
                    {scannedPages!.length > 6 ? '…' : ''}
                  </span>{' '}
                  页），可按需触发多模态 AI 识别并本地缓存。
                </span>
              ) : (
                <span className="text-emerald-700 dark:text-emerald-400">
                  已完成 <strong className="font-semibold tabular-nums">{ocrAppliedPages!.length}</strong> 页扫描件 AI 识别并写入本地缓存。
                </span>
              )}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {ocrRunning ? (
              <button
                type="button"
                onClick={onCancelOcr}
                className="liquid-btn-glass px-3 py-1 rounded-lg text-[11.5px] font-medium text-rose-600 dark:text-rose-300 inline-flex items-center gap-1 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止识别</span>
              </button>
            ) : (
              hasScanned && (
                <>
                  <button
                    type="button"
                    onClick={() => onRunOcrPages([scannedPages![0]])}
                    className="liquid-btn-glass px-3 py-1 rounded-lg text-[11.5px] font-medium text-slate-800 dark:text-slate-100 hover:text-[#0071e3] dark:hover:text-[#60aeff] whitespace-nowrap cursor-pointer"
                  >
                    仅识别第 {scannedPages![0]} 页
                  </button>
                  {scannedPages!.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onRunOcrPages(scannedPages!)}
                      className="liquid-btn-primary px-3 py-1 rounded-lg text-[11.5px] font-medium whitespace-nowrap cursor-pointer"
                    >
                      批量识别全部 {scannedPages!.length} 页
                    </button>
                  )}
                </>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
};
