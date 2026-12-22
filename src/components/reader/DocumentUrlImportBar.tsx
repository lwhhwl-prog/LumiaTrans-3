import React, { useState } from 'react';
import { Globe, Loader2, ArrowRight } from 'lucide-react';
import type { ExtractedWebArticle } from '../../lib/docParser';

interface DocumentUrlImportBarProps {
  onLoadedArticle: (article: ExtractedWebArticle) => void;
  disabled?: boolean;
}

export const DocumentUrlImportBar: React.FC<DocumentUrlImportBarProps> = ({
  onLoadedArticle,
  disabled = false,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFetch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setError('请粘贴以 http:// 或 https:// 开头的网页文章链接。');
      return;
    }
    setFetching(true);
    setError(null);
    try {
      const res = await fetch('/api/doc/fetch-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await res.json()) as Partial<ExtractedWebArticle> & {
        article?: ExtractedWebArticle;
        error?: string;
      };
      const resolvedArticle =
        data.article || (Array.isArray(data.blocks) ? (data as ExtractedWebArticle) : null);
      if (!res.ok || !resolvedArticle) {
        setError(data.error || `抓取失败（HTTP ${res.status}）`);
        return;
      }
      onLoadedArticle(resolvedArticle);
      setUrlInput('');
    } catch {
      setError('网络请求异常，请确认链接可公开访问后重试。');
    } finally {
      setFetching(false);
    }
  };

  return (
    <div className="mb-4 space-y-1.5">
      <form
        onSubmit={(e) => void handleFetch(e)}
        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
      >
        <div className="relative flex-1 flex items-center">
          <Globe className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute left-3" aria-hidden="true" />
          <input
            type="url"
            value={urlInput}
            disabled={disabled || fetching}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (error) setError(null);
            }}
            placeholder="粘贴外文或中文网页文章链接（https://...），一键抓取正文进入双栏对照精读"
            aria-label="粘贴网页链接导入双语精读"
            className="liquid-input w-full pl-8 pr-3 py-2 rounded-xl text-xs text-slate-900 dark:text-white"
          />
        </div>
        <button
          type="submit"
          disabled={disabled || fetching || !urlInput.trim()}
          className="liquid-btn-glass px-3.5 py-2 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 hover:text-[#0071e3] dark:hover:text-[#60aeff] inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
        >
          {fetching ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>抓取正文中…</span>
            </>
          ) : (
            <>
              <span>抓取网页精读</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      </form>
      {error && (
        <p className="text-xs text-rose-600 dark:text-rose-400 pl-1" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
