import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ExplainCardState } from '../components/reader/ReaderExplainCard';

interface UseReaderWindowGeometryParams {
  readerPanelRef: React.RefObject<HTMLDivElement | null>;
  readerBodyWrapRef: React.RefObject<HTMLDivElement | null>;
  readerHudRef: React.RefObject<HTMLDivElement | null>;
  deckRef: React.RefObject<HTMLDivElement | null>;
  explainCardRef: React.RefObject<HTMLDivElement | null>;
  explainCardX: number;
  setExplainCard: React.Dispatch<React.SetStateAction<ExplainCardState>>;
}

export function useReaderWindowGeometry({
  readerPanelRef,
  readerBodyWrapRef,
  readerHudRef,
  deckRef,
  explainCardRef,
  explainCardX,
  setExplainCard,
}: UseReaderWindowGeometryParams) {
  const [floatingMode, setFloatingMode] = useState(false);
  const [floatRect, setFloatRect] = useState<{ x: number; y: number; width: number; height: number }>(() => {
    try {
      const raw = window.localStorage.getItem('lumina_reader_float_v1');
      if (raw) {
        const p = JSON.parse(raw) as { x?: number; y?: number; width?: number; height?: number };
        if (p.width && p.height) {
          return {
            x: Math.max(12, Math.min(window.innerWidth - 360, Number(p.x) || 48)),
            y: Math.max(12, Math.min(window.innerHeight - 240, Number(p.y) || 72)),
            width: Math.max(540, Math.min(window.innerWidth - 24, Number(p.width))),
            height: Math.max(360, Math.min(window.innerHeight - 24, Number(p.height))),
          };
        }
      }
    } catch {
      // ignore
    }
    const w = Math.min(1080, Math.max(640, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 96));
    const h = Math.min(720, Math.max(460, (typeof window !== 'undefined' ? window.innerHeight : 820) - 120));
    return {
      x: Math.max(20, Math.round(((typeof window !== 'undefined' ? window.innerWidth : 1200) - w) / 2)),
      y: 74,
      width: w,
      height: h,
    };
  });

  const [embedHeight, setEmbedHeight] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('lumina_reader_height_v1'));
      if (Number.isFinite(n) && n >= 360 && n <= 980) return Math.round(n);
    } catch {
      // ignore
    }
    return 680;
  });

  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('lumina_reader_split_v1'));
      if (Number.isFinite(n) && n >= 25 && n <= 75) return n;
    } catch {
      // ignore
    }
    return 50;
  });

  const [explainSize, setExplainSize] = useState<{ width: number; height: number | null }>(() => {
    try {
      const raw = window.localStorage.getItem('lumina_explain_size_v1');
      if (raw) {
        const p = JSON.parse(raw) as { width?: number; height?: number | null };
        return {
          width:
            typeof p.width === 'number' && Number.isFinite(p.width)
              ? Math.max(300, Math.min(720, Math.round(p.width)))
              : 376,
          height:
            typeof p.height === 'number' && Number.isFinite(p.height)
              ? Math.max(200, Math.min(720, Math.round(p.height)))
              : null,
        };
      }
    } catch {
      // ignore
    }
    return { width: 376, height: null };
  });

  const dragStateRef = useRef<{ startX: number; startY: number; dx: number; dy: number } | null>(null);
  const activePointerCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
    };
  }, []);

  // Zero-re-render, rAF-coalesced GPU translate3d drag for the Deep Explain floating card
  const handleExplainHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button, a, select, option, input, textarea')) return;
      const card = explainCardRef.current;
      if (!card) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const cardW = card.offsetWidth || explainSize.width;
      dragStateRef.current = { startX, startY, dx: 0, dy: 0 };
      card.style.willChange = 'transform';
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        const state = dragStateRef.current;
        if (!state) return;
        card.style.transform = `translate3d(${state.dx}px, ${state.dy}px, 0)`;
      };

      const onMove = (ev: PointerEvent) => {
        const state = dragStateRef.current;
        if (!state) return;
        state.dx = ev.clientX - state.startX;
        state.dy = ev.clientY - state.startY;
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        window.removeEventListener('blur', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        const state = dragStateRef.current;
        dragStateRef.current = null;
        card.style.transform = '';
        card.style.willChange = '';
        if (state && (state.dx !== 0 || state.dy !== 0)) {
          setExplainCard((prev) => ({
            ...prev,
            x: Math.max(12, Math.min(window.innerWidth - Math.min(cardW, window.innerWidth - 24) - 12, prev.x + state.dx)),
            y: Math.max(68, Math.min(window.innerHeight - 120, prev.y + state.dy)),
          }));
        }
      };
      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
      window.addEventListener('blur', onUp, { passive: true });
    },
    [explainCardRef, explainSize.width, setExplainCard],
  );

  // Zero-re-render edge & corner resize for Deep Explain floating card
  const handleExplainResizeStart = useCallback(
    (dir: 'e' | 'w' | 's' | 'se' | 'sw') => (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const card = explainCardRef.current;
      if (!card) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();

      const startX = e.clientX;
      const startY = e.clientY;
      const startW = card.offsetWidth || explainSize.width;
      const startH = card.offsetHeight || explainSize.height || 300;
      const origLeft = explainCardX;
      const maxW = Math.min(720, window.innerWidth - 24);
      const maxH = Math.min(720, window.innerHeight - 24);

      let nextW = startW;
      let nextH: number | null = dir.includes('s') ? startH : explainSize.height;
      let nextLeft = origLeft;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        card.style.width = `${nextW}px`;
        if (nextH !== null) card.style.height = `${nextH}px`;
        if (dir.includes('w')) card.style.left = `${nextLeft}px`;
      };

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dir.includes('e')) {
          const rightSpaceMax = Math.max(300, window.innerWidth - origLeft - 12);
          nextW = Math.max(300, Math.min(maxW, rightSpaceMax, Math.round(startW + dx)));
        }
        if (dir.includes('w')) {
          const leftSpaceMax = Math.max(300, startW + (origLeft - 12));
          const clampedW = Math.max(300, Math.min(maxW, leftSpaceMax, Math.round(startW - dx)));
          nextLeft = origLeft + (startW - clampedW);
          nextW = clampedW;
        }
        if (dir.includes('s')) {
          nextH = Math.max(200, Math.min(maxH, Math.round(startH + dy)));
        }
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        const finalSize = { width: nextW, height: nextH };
        setExplainSize(finalSize);
        if (dir.includes('w')) {
          setExplainCard((prev) => ({ ...prev, x: nextLeft }));
        }
        try {
          window.localStorage.setItem('lumina_explain_size_v1', JSON.stringify(finalSize));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [explainCardRef, explainCardX, explainSize.height, explainSize.width, setExplainCard],
  );

  // Zero-re-render center column split resize (updates CSS variable --doc-split-left + live HUD)
  const handleSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const wrap = readerBodyWrapRef.current;
      if (!wrap) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      const rect = wrap.getBoundingClientRect();
      let latestPct = splitPct;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        wrap.style.setProperty('--doc-split-left', `${latestPct.toFixed(2)}%`);
        if (readerHudRef.current) {
          const leftInt = Math.round(latestPct);
          readerHudRef.current.textContent = `${leftInt}% / ${100 - leftInt}%`;
          readerHudRef.current.style.opacity = '1';
        }
      };

      const onMove = (ev: PointerEvent) => {
        const raw = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100;
        latestPct = Math.max(25, Math.min(75, raw));
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        if (readerHudRef.current) readerHudRef.current.style.opacity = '0';
        const rounded = Math.round(latestPct * 10) / 10;
        setSplitPct(rounded);
        try {
          window.localStorage.setItem('lumina_reader_split_v1', String(rounded));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [readerBodyWrapRef, readerHudRef, splitPct],
  );

  // Embedded mode bottom height resize handle
  const handleEmbedHeightResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const deckEl = deckRef.current;
      if (!deckEl) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      const startY = e.clientY;
      const startH = deckEl.offsetHeight || embedHeight;
      let nextH = startH;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        deckEl.style.maxHeight = `${nextH}px`;
        deckEl.style.height = `${nextH}px`;
        if (readerHudRef.current) {
          readerHudRef.current.textContent = `高度 ${nextH}px`;
          readerHudRef.current.style.opacity = '1';
        }
      };

      const onMove = (ev: PointerEvent) => {
        nextH = Math.max(360, Math.min(980, Math.round(startH + (ev.clientY - startY))));
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        if (readerHudRef.current) readerHudRef.current.style.opacity = '0';
        setEmbedHeight(nextH);
        try {
          window.localStorage.setItem('lumina_reader_height_v1', String(nextH));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [deckRef, embedHeight, readerHudRef],
  );

  // Floating bilingual window drag (header)
  const handleFloatDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!floatingMode) return;
      if ((e.target as HTMLElement).closest('button, a, select, input')) return;
      const panel = readerPanelRef.current;
      if (!panel) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      e.preventDefault();

      const startX = e.clientX;
      const startY = e.clientY;
      const origX = floatRect.x;
      const origY = floatRect.y;
      let nextX = origX;
      let nextY = origY;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        panel.style.left = `${nextX}px`;
        panel.style.top = `${nextY}px`;
      };

      const onMove = (ev: PointerEvent) => {
        const w = panel.offsetWidth || floatRect.width;
        const h = panel.offsetHeight || floatRect.height;
        nextX = Math.max(8, Math.min(window.innerWidth - Math.min(w, window.innerWidth - 16) - 8, origX + (ev.clientX - startX)));
        nextY = Math.max(8, Math.min(window.innerHeight - Math.min(h, window.innerHeight - 16) - 8, origY + (ev.clientY - startY)));
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        const updated = { ...floatRect, x: nextX, y: nextY };
        setFloatRect(updated);
        try {
          window.localStorage.setItem('lumina_reader_float_v1', JSON.stringify(updated));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [floatRect, floatingMode, readerPanelRef],
  );

  // Floating bilingual window edge & corner resize
  const handleFloatResizeStart = useCallback(
    (dir: 'e' | 'w' | 's' | 'se' | 'sw') => (e: React.PointerEvent<HTMLDivElement>) => {
      if (!floatingMode) return;
      e.preventDefault();
      e.stopPropagation();
      const panel = readerPanelRef.current;
      if (!panel) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();

      const startX = e.clientX;
      const startY = e.clientY;
      const orig = { ...floatRect };
      const maxW = window.innerWidth - 20;
      const maxH = window.innerHeight - 20;

      let next = { ...orig };
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        panel.style.left = `${next.x}px`;
        panel.style.width = `${next.width}px`;
        panel.style.height = `${next.height}px`;
        if (readerHudRef.current) {
          readerHudRef.current.textContent = `${next.width} × ${next.height}`;
          readerHudRef.current.style.opacity = '1';
        }
      };

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dir.includes('e')) {
          next.width = Math.max(540, Math.min(maxW - orig.x, Math.round(orig.width + dx)));
        }
        if (dir.includes('w')) {
          const leftSpaceMax = Math.max(540, orig.x + orig.width - 10);
          const clampedW = Math.max(540, Math.min(leftSpaceMax, Math.round(orig.width - dx)));
          next.x = orig.x + (orig.width - clampedW);
          next.width = clampedW;
        }
        if (dir.includes('s')) {
          next.height = Math.max(360, Math.min(maxH - orig.y, Math.round(orig.height + dy)));
        }
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        if (readerHudRef.current) readerHudRef.current.style.opacity = '0';
        setFloatRect(next);
        try {
          window.localStorage.setItem('lumina_reader_float_v1', JSON.stringify(next));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [floatRect, floatingMode, readerHudRef, readerPanelRef],
  );

  const resetExplainSize = useCallback(() => {
    const reset = { width: 376, height: null };
    setExplainSize(reset);
    try {
      window.localStorage.setItem('lumina_explain_size_v1', JSON.stringify(reset));
    } catch {
      // ignore
    }
  }, []);

  return {
    floatingMode,
    setFloatingMode,
    floatRect,
    setFloatRect,
    embedHeight,
    setEmbedHeight,
    splitPct,
    setSplitPct,
    explainSize,
    setExplainSize,
    resetExplainSize,
    handleExplainHeaderPointerDown,
    handleExplainResizeStart,
    handleSplitPointerDown,
    handleEmbedHeightResize,
    handleFloatDragStart,
    handleFloatResizeStart,
  };
}
