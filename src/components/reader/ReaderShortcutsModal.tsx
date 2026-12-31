import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

export interface ReaderShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_ITEMS: Array<{ keys: string[]; desc: string }> = [
  { keys: ['F'], desc: '开启 / 退出沉浸精读全屏模式' },
  { keys: ['['], desc: '展开 / 收起文档目录抽屉' },
  { keys: ['/'], desc: '快速聚焦文档全文检索' },
  { keys: ['J', 'K'], desc: '下一句 / 上一句逐句推进并居中' },
  { keys: ['Space'], desc: '语音朗读当前聚焦句' },
  { keys: ['E'], desc: '手动微调当前聚焦句译文' },
  { keys: ['S'], desc: '释义卡打开时收藏当前词到单词本' },
  { keys: ['Alt', '←'], desc: '词根同源释义链返回上一条' },
  { keys: ['?'], desc: '打开 / 关闭快捷键速览面板' },
  { keys: ['Esc'], desc: '关闭当前弹窗、目录或退出沉浸模式' },
];

export const ReaderShortcutsModal: React.FC<ReaderShortcutsModalProps> = ({ open, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="阅读器快捷键速览"
      data-lumina-modal="1"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[420px] crystal-popover rounded-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-900/[0.08] dark:border-white/[0.1] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Keyboard className="w-4 h-4 text-[#0071e3] dark:text-[#60aeff]" />
            <span>阅读器快捷键</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快捷键面板"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 divide-y divide-slate-900/[0.05] dark:divide-white/[0.06]">
          {SHORTCUT_ITEMS.map((item) => (
            <div key={item.desc} className="py-2 flex items-center justify-between gap-4 text-xs">
              <span className="text-slate-700 dark:text-slate-200">{item.desc}</span>
              <span className="inline-flex items-center gap-1 shrink-0">
                {item.keys.map((k) => (
                  <kbd
                    key={k}
                    className="px-1.5 py-0.5 rounded-md border border-slate-900/[0.12] dark:border-white/[0.16] bg-white/80 dark:bg-white/[0.07] font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100 min-w-[22px] text-center"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
