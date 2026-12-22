import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookMarked, ListTree, Search, X } from 'lucide-react';
import type { DocTocItem } from '../../shared/doc/readerEnhancements';

export interface ReaderTocDrawerProps {
  open: boolean;
  onClose: () => void;
  items: DocTocItem[];
  translatedTitles?: Record<string, string>;
  activeItemId?: string | null;
  sectionProgress?: Record<string, number>;
  onSelectItem: (item: DocTocItem) => void;
  loading?: boolean;
  docTitle?: string;
}

export const ReaderTocDrawer: React.FC<ReaderTocDrawerProps> = ({
  open,
  onClose,
  items,
  translatedTitles,
  activeItemId,
  sectionProgress,
  onSelectItem,
  loading = false,
  docTitle,
}) => {
  const [filterText, setFilterText] = useState('');
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open && activeBtnRef.current) {
      activeBtnRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [open, activeItemId]);

  const filteredItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      if (item.title.toLowerCase().includes(q)) return true;
      const tr = translatedTitles?.[item.id];
      return Boolean(tr && tr.toLowerCase().includes(q));
    });
  }, [filterText, items, translatedTitles]);

  return (
    <>
      {/* Subtle backdrop scrim (click outside to dismiss) */}
      <div
        aria-hidden={!open}
        onClick={onClose}
        className={`absolute inset-0 z-30 bg-slate-950/15 dark:bg-black/35 transition-opacity duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
          open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Collapsible Left TOC Drawer (280px, single-elevation hairline border, compositor-only transform) */}
      <aside
        aria-label="文档目录大纲"
        aria-hidden={!open}
        className={`absolute top-0 bottom-0 left-0 z-40 w-[280px] max-w-[85vw] flex flex-col bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-r border-slate-900/[0.08] dark:border-white/[0.1] shadow-[8px_0_28px_-12px_rgba(15,23,42,0.22)] transition-transform duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
          open ? 'translate-x-0' : '-translate-x-full pointer-events-none'
        }`}
      >
        <div className="px-4 py-3 border-b border-slate-900/[0.07] dark:border-white/[0.09] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ListTree className="w-4 h-4 text-[#0071e3] dark:text-[#60aeff] shrink-0" />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                文档目录
              </div>
              {docTitle && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                  {items.length > 0 ? `${items.length} 项` : '大纲导航'}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭目录"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live TOC Filter Input */}
        {items.length > 5 && (
          <div className="px-3 py-2 border-b border-slate-900/[0.06] dark:border-white/[0.08] shrink-0">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="筛选章节标题…"
                aria-label="筛选目录章节"
                className="liquid-input w-full pl-7 pr-6 py-1 rounded-lg text-[11.5px] text-slate-800 dark:text-slate-100"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  aria-label="清除目录筛选"
                  className="absolute right-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}

        <nav className="crystal-scroll flex-1 overflow-y-auto px-2.5 py-2.5 space-y-0.5">
          {loading ? (
            <div className="px-3 py-8 text-center text-xs text-slate-400 dark:text-slate-500">
              正在解析文档目录…
            </div>
          ) : items.length === 0 ? (
            <div className="px-3 py-10 flex flex-col items-center gap-2 text-center text-xs text-slate-400 dark:text-slate-500">
              <BookMarked className="w-5 h-5 opacity-60" />
              <span>当前文档未检测到章节目录</span>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-slate-400 dark:text-slate-500">
              未找到匹配「{filterText}」的章节
            </div>
          ) : (
            filteredItems.map((item) => {
              const isActive = activeItemId === item.id;
              const indentPx = Math.max(0, Math.min(3, (item.level || 1) - 1)) * 12;
              const pct = sectionProgress?.[item.id];
              const trTitle = translatedTitles?.[item.id]?.trim();
              const showTranslatedSub =
                Boolean(trTitle) && trTitle!.toLowerCase() !== item.title.trim().toLowerCase();
              return (
                <button
                  key={item.id}
                  ref={isActive ? activeBtnRef : undefined}
                  type="button"
                  onClick={() => onSelectItem(item)}
                  style={indentPx > 0 ? { paddingLeft: `${10 + indentPx}px` } : undefined}
                  title={showTranslatedSub ? `${item.title}\n${trTitle}` : item.title}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg flex flex-col gap-1 transition-colors duration-150 cursor-pointer ${
                    isActive
                      ? 'bg-[#0071e3]/[0.1] dark:bg-[#60aeff]/[0.15] text-[#0071e3] dark:text-[#7ac0ff] font-medium'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-900/[0.045] dark:hover:bg-white/[0.06] hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  <div className="w-full flex items-baseline justify-between gap-2">
                    <span className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <span
                        className={`line-clamp-2 break-words leading-snug ${
                          item.level === 1
                            ? 'text-[12.5px] font-medium'
                            : item.level === 2
                              ? 'text-[12px]'
                              : 'text-[11.5px] opacity-90'
                        }`}
                      >
                        {item.title}
                      </span>
                      {showTranslatedSub && (
                        <span className="text-[11px] leading-snug text-slate-500 dark:text-slate-400 line-clamp-1 break-words font-normal">
                          {trTitle}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 inline-flex items-center gap-1.5 text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                      {typeof pct === 'number' && pct > 0 && (
                        <span className={pct >= 100 ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                          {pct}%
                        </span>
                      )}
                      {typeof item.pageNumber === 'number' && <span>P{item.pageNumber}</span>}
                    </span>
                  </div>
                  {typeof pct === 'number' && (
                    <span className="block w-full h-[2px] rounded-full bg-slate-900/[0.06] dark:bg-white/[0.08] overflow-hidden">
                      <span
                        className={`block h-full rounded-full transition-[width] duration-300 ${
                          pct >= 100 ? 'bg-emerald-500/80' : 'bg-[#0071e3]/75 dark:bg-[#60aeff]/75'
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                      />
                    </span>
                  )}
                </button>
              );
            })
          )}
        </nav>
      </aside>
    </>
  );
};
