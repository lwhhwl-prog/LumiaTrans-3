import React, { useEffect, useRef, useState } from 'react';
import { Check, Pencil, RotateCcw, X } from 'lucide-react';
import { MarkdownInline } from '../MarkdownRichText';
import { renderHighlightedText } from './ReaderParagraphRow';

export interface InlineTranslationSentenceProps {
  sentenceId: string;
  translated: string;
  originalAiText?: string;
  isActive: boolean;
  spotlightPhrase?: string;
  richMarkdown?: boolean;
  allowDoubleClickEdit?: boolean;
  externalEditToken?: number;
  onSentenceClick: (sid: string, side: 'source' | 'target') => void;
  onEditTranslation?: (sid: string, nextText: string) => void;
  onRestoreTranslation?: (sid: string) => void;
  compact?: boolean;
}

export const InlineTranslationSentence: React.FC<InlineTranslationSentenceProps> = ({
  sentenceId,
  translated,
  originalAiText,
  isActive,
  spotlightPhrase = '',
  richMarkdown = false,
  allowDoubleClickEdit = false,
  externalEditToken = 0,
  onSentenceClick,
  onEditTranslation,
  onRestoreTranslation,
  compact = false,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(translated);
  const [emptyWarn, setEmptyWarn] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastExternalTokenRef = useRef<number>(externalEditToken);
  const isEdited = Boolean(originalAiText && originalAiText !== translated);

  useEffect(() => {
    if (externalEditToken > 0 && externalEditToken !== lastExternalTokenRef.current && onEditTranslation) {
      lastExternalTokenRef.current = externalEditToken;
      setDraft(translated);
      setEmptyWarn(false);
      setEditing(true);
    }
  }, [externalEditToken, onEditTranslation, translated]);

  useEffect(() => {
    if (!editing) {
      setDraft(translated);
      setEmptyWarn(false);
    }
  }, [editing, translated]);

  useEffect(() => {
    if (editing && textareaRef.current) {
      const el = textareaRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.style.height = 'auto';
      el.style.height = `${Math.max(compact ? 30 : 38, el.scrollHeight)}px`;
    }
  }, [compact, editing]);

  const startEditing = (e: React.MouseEvent) => {
    if (!onEditTranslation) return;
    e.stopPropagation();
    setDraft(translated);
    setEmptyWarn(false);
    setEditing(true);
  };

  const commitSave = (e?: React.MouseEvent | React.KeyboardEvent) => {
    e?.stopPropagation();
    const cleaned = draft.trim();
    if (!cleaned) {
      setEmptyWarn(true);
      textareaRef.current?.focus();
      return;
    }
    if (cleaned !== translated) {
      onEditTranslation?.(sentenceId, cleaned);
    }
    setEditing(false);
  };

  const cancelEdit = (e?: React.MouseEvent | React.KeyboardEvent) => {
    e?.stopPropagation();
    setDraft(translated);
    setEmptyWarn(false);
    setEditing(false);
  };

  const handleRestore = (e: React.MouseEvent) => {
    e.stopPropagation();
    onRestoreTranslation?.(sentenceId);
    setEditing(false);
  };

  if (editing) {
    return (
      <span
        data-sid={sentenceId}
        data-side="target"
        onClick={(e) => e.stopPropagation()}
        onMouseUp={(e) => e.stopPropagation()}
        className="block my-1.5 rounded-xl border border-[#0071e3]/55 dark:border-[#60aeff]/55 bg-white dark:bg-slate-900/95 p-2 shadow-sm"
      >
        <textarea
          ref={textareaRef}
          value={draft}
          rows={1}
          aria-label="编辑该句译文"
          onChange={(e) => {
            setDraft(e.target.value);
            if (emptyWarn && e.target.value.trim()) setEmptyWarn(false);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.max(compact ? 30 : 38, e.target.scrollHeight)}px`;
          }}
          onKeyDown={(e) => {
            const isComposing =
              e.nativeEvent.isComposing || (e as unknown as { keyCode?: number }).keyCode === 229;
            if (isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              cancelEdit(e);
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              commitSave(e);
            }
          }}
          className="w-full resize-none bg-transparent text-[14px] leading-[1.7] text-slate-900 dark:text-slate-100 focus:outline-none"
        />
        <div className="mt-1.5 pt-1.5 border-t border-slate-900/[0.06] dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className={emptyWarn ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400 dark:text-slate-500'}>
            {emptyWarn ? '译文不能为空' : 'Enter 保存 · Shift+Enter 换行 · Esc 取消'}
          </span>
          <span className="inline-flex items-center gap-1.5">
            {isEdited && onRestoreTranslation && (
              <button
                type="button"
                onClick={handleRestore}
                className="px-2 py-0.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>恢复原译</span>
              </button>
            )}
            <button
              type="button"
              onClick={cancelEdit}
              className="px-2 py-0.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              <span>取消</span>
            </button>
            <button
              type="button"
              onClick={commitSave}
              className="px-2.5 py-0.5 rounded-md bg-[#0071e3] text-white font-medium hover:bg-[#0062c4] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Check className="w-3 h-3" />
              <span>保存</span>
            </button>
          </span>
        </div>
      </span>
    );
  }

  return (
    <span
      data-sid={sentenceId}
      data-side="target"
      onClick={(e) => {
        e.stopPropagation();
        onSentenceClick(sentenceId, 'target');
      }}
      onDoubleClick={allowDoubleClickEdit ? startEditing : undefined}
      title={
        onEditTranslation
          ? allowDoubleClickEdit
            ? '双击或点击编辑图标微调译文'
            : '点击句尾编辑图标或按 E 键微调译文（双击保留给选词查词）'
          : undefined
      }
      className={`group/sent inline rounded-[6px] px-0.5 py-0.5 transition-colors duration-150 cursor-text ${
        isActive
          ? 'bg-sky-500/20 dark:bg-sky-400/24 ring-1 ring-sky-500/40 dark:ring-sky-400/45 text-slate-950 dark:text-white'
          : ''
      }`}
    >
      {richMarkdown ? (
        <MarkdownInline text={translated} spotlightPhrase={spotlightPhrase} enabled />
      ) : (
        renderHighlightedText(translated, spotlightPhrase)
      )}
      {isEdited && (
        <span
          className="ml-1 text-[10px] font-medium text-[#0071e3]/80 dark:text-[#60aeff]/85 select-none"
          title={`已人工校对（原 AI 译文：${originalAiText}）`}
        >
          ·已校
        </span>
      )}
      {onEditTranslation && (
        <button
          type="button"
          onClick={startEditing}
          aria-label="微调该句译文"
          title="手动微调该句译文（快捷键 E）"
          className="inline-flex items-center justify-center align-baseline ml-0.5 p-0.5 rounded text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] opacity-0 group-hover/sent:opacity-100 focus:opacity-100 transition-opacity duration-150 cursor-pointer select-none"
        >
          <Pencil className="w-3 h-3" />
        </button>
      )}{' '}
    </span>
  );
};
