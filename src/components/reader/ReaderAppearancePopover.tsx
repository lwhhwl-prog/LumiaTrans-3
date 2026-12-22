import React, { useEffect, useRef } from 'react';
import { Columns2, Eye, FileText, AlignJustify, Rows3, Sparkles } from 'lucide-react';
import type {
  PdfEyeFilter,
  ReaderAppearancePrefs,
  ReaderFontSize,
  ReaderLayout,
  ReaderLineHeight,
  ReaderTheme,
} from '../../lib/readerPrefs';

export interface ReaderAppearancePopoverProps {
  open: boolean;
  onClose: () => void;
  prefs: ReaderAppearancePrefs;
  onChange: (patch: Partial<ReaderAppearancePrefs>) => void;
  showPdfFilter?: boolean;
}

const THEME_OPTIONS: Array<{ id: ReaderTheme; label: string; swatch: string; ring: string }> = [
  { id: 'auto', label: '跟随系统', swatch: 'bg-gradient-to-br from-slate-100 to-slate-800', ring: 'border-slate-400/50' },
  { id: 'paper', label: '纯白纸张', swatch: 'bg-white', ring: 'border-slate-300' },
  { id: 'sepia', label: '暖纸护眼', swatch: 'bg-[#f5ecd9]', ring: 'border-[#cbb894]' },
  { id: 'dark', label: '深邃夜读', swatch: 'bg-[#121826]', ring: 'border-slate-600' },
];

const LAYOUT_OPTIONS: Array<{ id: ReaderLayout; label: string; icon: React.ReactNode }> = [
  { id: 'split', label: '左右双栏', icon: <Columns2 className="w-3.5 h-3.5" /> },
  { id: 'interleaved', label: '上下交错', icon: <Rows3 className="w-3.5 h-3.5" /> },
  { id: 'target-only', label: '仅看译文', icon: <AlignJustify className="w-3.5 h-3.5" /> },
  { id: 'source-only', label: '仅看原文', icon: <FileText className="w-3.5 h-3.5" /> },
];

const SIZE_OPTIONS: Array<{ id: ReaderFontSize; label: string }> = [
  { id: 'sm', label: '小' },
  { id: 'md', label: '标准' },
  { id: 'lg', label: '大' },
];

const LINE_OPTIONS: Array<{ id: ReaderLineHeight; label: string }> = [
  { id: 'compact', label: '紧凑' },
  { id: 'comfortable', label: '舒展' },
  { id: 'relaxed', label: '宽松' },
];

const PDF_FILTER_OPTIONS: Array<{ id: PdfEyeFilter; label: string }> = [
  { id: 'none', label: '原色' },
  { id: 'warm', label: '暖纸柔光' },
  { id: 'dark', label: '夜间反色' },
];

export const ReaderAppearancePopover: React.FC<ReaderAppearancePopoverProps> = ({
  open,
  onClose,
  prefs,
  onChange,
  showPdfFilter = false,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        const trigger = (e.target as HTMLElement | null)?.closest('[data-appearance-trigger="true"]');
        if (!trigger) onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="阅读外观与排印设置"
      className="absolute right-0 top-full mt-2 w-[312px] crystal-popover rounded-2xl p-4 z-50 space-y-3.5 text-xs text-slate-800 dark:text-slate-100"
    >
      {/* Theme Swatches */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">纸张主题</div>
        <div className="grid grid-cols-4 gap-1.5">
          {THEME_OPTIONS.map((t) => {
            const active = prefs.theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onChange({ theme: t.id })}
                className={`flex flex-col items-center gap-1.5 py-2 px-1 rounded-xl border transition-colors cursor-pointer ${
                  active
                    ? 'border-[#0071e3] dark:border-[#60aeff] bg-[#0071e3]/[0.08] dark:bg-[#60aeff]/[0.14]'
                    : 'border-slate-900/[0.08] dark:border-white/[0.1] hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.06]'
                }`}
              >
                <span className={`w-5 h-5 rounded-full border ${t.swatch} ${t.ring}`} />
                <span className="text-[11px] font-medium whitespace-nowrap">{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Reading Layout Mode */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">阅读布局（半屏推荐上下交错）</div>
        <div className="grid grid-cols-2 gap-1.5">
          {LAYOUT_OPTIONS.map((item) => {
            const active = prefs.layout === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChange({ layout: item.id })}
                className={`px-2.5 py-1.5 rounded-xl border inline-flex items-center justify-center gap-1.5 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'border-[#0071e3] dark:border-[#60aeff] bg-[#0071e3]/[0.1] dark:bg-[#60aeff]/[0.16] text-[#0071e3] dark:text-[#7ac0ff]'
                    : 'border-slate-900/[0.08] dark:border-white/[0.1] text-slate-700 dark:text-slate-300 hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.06]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Font Size & Line Height */}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">正文字号</div>
          <div className="liquid-segment p-0.5 rounded-xl grid grid-cols-3 gap-0.5">
            {SIZE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ fontSize: opt.id })}
                className={`py-1 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer ${
                  prefs.fontSize === opt.id
                    ? 'liquid-segment-active'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">行距松紧</div>
          <div className="liquid-segment p-0.5 rounded-xl grid grid-cols-3 gap-0.5">
            {LINE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ lineHeight: opt.id })}
                className={`py-1 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer ${
                  prefs.lineHeight === opt.id
                    ? 'liquid-segment-active'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* PDF Eye-Care Filter (shown when reading PDF original pages) */}
      {showPdfFilter && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <Eye className="w-3 h-3" />
            <span>原版 PDF 页面护眼滤镜</span>
          </div>
          <div className="liquid-segment p-0.5 rounded-xl grid grid-cols-3 gap-0.5">
            {PDF_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ pdfEyeFilter: opt.id })}
                className={`py-1 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  prefs.pdfEyeFilter === opt.id
                    ? 'liquid-segment-active'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Typography & Interaction Switches */}
      <div className="pt-2 border-t border-slate-900/[0.07] dark:border-white/[0.09] space-y-2">
        <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
          <span className="flex items-center gap-1.5 text-[12px] text-slate-700 dark:text-slate-200">
            <Sparkles className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#60aeff]" />
            <span>原文使用衬线体（论文精读）</span>
          </span>
          <input
            type="checkbox"
            checked={prefs.serifSource}
            onChange={(e) => onChange({ serifSource: e.target.checked })}
            className="accent-[#0071e3] w-3.5 h-3.5 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
          <span className="text-[12px] text-slate-700 dark:text-slate-200">
            允许双击译文直接编辑
            <span className="block text-[10.5px] text-slate-400 dark:text-slate-500">
              关闭时双击完整留给选词查词
            </span>
          </span>
          <input
            type="checkbox"
            checked={prefs.dblClickEdit}
            onChange={(e) => onChange({ dblClickEdit: e.target.checked })}
            className="accent-[#0071e3] w-3.5 h-3.5 cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
};
