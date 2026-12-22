import React, { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SpotlightOverlay } from './GlassMotionPrimitives';

export interface FolderTabItem<T extends string = string> {
  id: T;
  label: string;
  meta?: React.ReactNode;
  indicator?: React.ReactNode;
  title?: string;
}

interface FolderTabCardProps<T extends string = string> {
  tabs: ReadonlyArray<FolderTabItem<T>>;
  activeId: T;
  onSelect: (id: T) => void;
  ariaLabel: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
  bodyClassName?: string;
  deckClassName?: string;
  cardRef?: React.Ref<HTMLDivElement>;
  onPointerMove?: React.PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>;
  spotlight?: boolean;
  overflowHidden?: boolean;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Pure GPU transform positioning an element (whose layout box is `[restX, restX + restW]`
 * with `transform-origin: 50% 100%`) to cover `[left, right]` with vertical tension `scaleY`.
 */
function spanToTransform(left: number, right: number, restX: number, restW: number, scaleY: number): string {
  const width = Math.max(12, right - left);
  const cx = left + width / 2;
  const restCx = restX + restW / 2;
  const dx = cx - restCx;
  const sx = width / restW;
  return `translate3d(${dx.toFixed(1)}px, 0, 0) scaleX(${sx.toFixed(4)}) scaleY(${scaleY.toFixed(3)})`;
}

const ConcaveScoop: React.FC<{ side: 'left' | 'right' }> = React.memo(({ side }) => (
  <svg
    aria-hidden="true"
    width="16"
    height="17"
    viewBox="0 0 16 17"
    fill="none"
    className={`folder-tab-scoop folder-tab-scoop--${side}`}
  >
    <path
      d="M 0 0 L 0.5 0 A 15.5 15.5 0 0 0 16 15.5 L 16 17 L 0 17 Z"
      fill="var(--folder-surface)"
    />
    <path
      d="M 0.5 0 A 15.5 15.5 0 0 0 16 15.5"
      stroke="var(--folder-border)"
      strokeWidth="1"
      fill="none"
    />
  </svg>
));

export function FolderTabCard<T extends string = string>({
  tabs,
  activeId,
  onSelect,
  ariaLabel,
  headerRight,
  children,
  bodyClassName = '',
  deckClassName = '',
  cardRef,
  onPointerMove,
  onPointerLeave,
  spotlight = true,
  overflowHidden = false,
}: FolderTabCardProps<T>) {
  // Optimistic visual state ensures 0ms perceived latency even if parent renders heavy tab content
  const [visualActiveId, setVisualActiveId] = useState<T>(activeId);
  const visualActiveIdRef = useRef<T>(activeId);
  const pendingSelectionRef = useRef<{ id: T; ts: number } | null>(null);
  const tablistRef = useRef<HTMLDivElement | null>(null);
  const dropletRef = useRef<HTMLDivElement | null>(null);
  const bridgeRef = useRef<HTMLDivElement | null>(null);
  const wakeRef = useRef<HTMLDivElement | null>(null);
  const sheenRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastGeomRef = useRef<{ x: number; w: number } | null>(null);
  const lastTargetIdxRef = useRef<number | null>(null);
  const activeIndexRef = useRef<number>(0);
  const dropletAnimRef = useRef<Animation | null>(null);
  const bridgeAnimRef = useRef<Animation | null>(null);
  const wakeAnimRef = useRef<Animation | null>(null);
  const sheenAnimRef = useRef<Animation | null>(null);

  // Sync on genuine external activeId changes while guarding against stale startTransition bounce-backs
  useEffect(() => {
    const pending = pendingSelectionRef.current;
    if (pending) {
      if (activeId === pending.id) {
        pendingSelectionRef.current = null;
        return;
      }
      if (performance.now() - pending.ts < 650) {
        return;
      }
      pendingSelectionRef.current = null;
    }
    if (activeId !== visualActiveIdRef.current) {
      visualActiveIdRef.current = activeId;
      setVisualActiveId(activeId);
    }
  }, [activeId]);

  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === visualActiveId));
  activeIndexRef.current = activeIndex;
  const isFirstActive = activeIndex === 0;

  const glideDropletToIndex = useCallback((targetIdx: number, animate: boolean) => {
    const container = tablistRef.current;
    const droplet = dropletRef.current;
    const targetBtn = tabRefs.current[targetIdx];
    if (!container || !droplet || !targetBtn) return;

    const nextX = targetBtn.offsetLeft;
    const nextW = targetBtn.offsetWidth;
    if (nextW <= 0) return;

    // Never cancel an active animation on spurious resize/re-measure when target geometry didn't change
    if (
      !animate &&
      lastGeomRef.current &&
      lastTargetIdxRef.current === targetIdx &&
      lastGeomRef.current.x === nextX &&
      lastGeomRef.current.w === nextW
    ) {
      return;
    }

    droplet.classList.toggle('is-at-start', targetIdx === 0);

    // Keep the active tab cleanly inside narrow horizontal scrollports without moving the outer page
    if (container.scrollWidth > container.clientWidth + 2) {
      const targetLeft = nextX - 16;
      const targetRight = nextX + nextW + 24;
      if (targetLeft < container.scrollLeft) {
        container.scrollTo({ left: Math.max(0, targetLeft), behavior: animate ? 'smooth' : 'auto' });
      } else if (targetRight > container.scrollLeft + container.clientWidth) {
        container.scrollTo({
          left: Math.max(0, targetRight - container.clientWidth),
          behavior: animate ? 'smooth' : 'auto',
        });
      }
    }

    // Capture exact live mid-flight position for seamless rapid-click interruption
    let prevX = lastGeomRef.current?.x ?? nextX;
    let prevW = lastGeomRef.current?.w ?? nextW;
    if (animate && dropletAnimRef.current && dropletAnimRef.current.playState === 'running') {
      const containerRect = container.getBoundingClientRect();
      const liveRect = droplet.getBoundingClientRect();
      if (liveRect.width > 0) {
        prevX = liveRect.left - containerRect.left + container.scrollLeft;
        prevW = liveRect.width;
      }
    }

    dropletAnimRef.current?.cancel();
    dropletAnimRef.current = null;
    bridgeAnimRef.current?.cancel();
    bridgeAnimRef.current = null;
    wakeAnimRef.current?.cancel();
    wakeAnimRef.current = null;
    sheenAnimRef.current?.cancel();
    sheenAnimRef.current = null;

    // Single layout write to rest geometry; entire liquid glide runs 100% on GPU transform
    droplet.style.left = `${nextX}px`;
    droplet.style.width = `${nextW}px`;
    droplet.style.opacity = '1';
    droplet.style.transform = 'translate3d(0, 0, 0) scaleX(1) scaleY(1)';

    const hadPrev = lastGeomRef.current !== null;
    lastGeomRef.current = { x: nextX, w: nextW };
    lastTargetIdxRef.current = targetIdx;

    const dist = Math.abs(nextX - prevX);
    if (!animate || !hadPrev || dist < 1 || prefersReducedMotion() || typeof droplet.animate !== 'function') {
      return;
    }

    const prevLeft = prevX;
    const prevRight = prevX + prevW;
    const nextLeft = nextX;
    const nextRight = nextX + nextW;
    const movingRight = nextLeft + nextW / 2 >= prevLeft + prevW / 2;
    const dir = movingRight ? 1 : -1;
    const duration = Math.min(440, Math.max(340, 320 + dist * 0.22));

    // Layer 1 (Crisp Droplet Carrier): glides cleanly with subtle elastic stretch (<= 1.12x)
    // so 1px side borders and 16px SVG concave scoops NEVER warp into thick bars or stretched wedges!
    const midX = prevX + (nextX - prevX) * 0.56;
    const midW = Math.min(nextW * 1.1, Math.max(prevW, nextW) * 1.07);
    const midLeft = movingRight ? midX - (midW - nextW) * 0.35 : midX - (midW - nextW) * 0.65;
    const midRight = midLeft + midW;

    dropletAnimRef.current = droplet.animate(
      [
        {
          offset: 0,
          transform: spanToTransform(prevLeft, prevRight, nextX, nextW, 1),
          easing: 'cubic-bezier(0.24, 0.86, 0.32, 1)',
        },
        {
          offset: 0.34,
          transform: spanToTransform(midLeft, midRight, nextX, nextW, 0.88),
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
        {
          offset: 0.72,
          transform: spanToTransform(
            nextLeft + (movingRight ? 2 : -1),
            nextRight + (movingRight ? 1 : -2),
            nextX,
            nextW,
            1.045,
          ),
          easing: 'cubic-bezier(0.32, 0.9, 0.38, 1)',
        },
        {
          offset: 0.88,
          transform: spanToTransform(nextLeft - 1, nextRight + 1, nextX, nextW, 0.99),
          easing: 'ease-out',
        },
        {
          offset: 1,
          transform: spanToTransform(nextLeft, nextRight, nextX, nextW, 1),
        },
      ],
      {
        duration,
        fill: 'none',
      },
    );

    // Layer 2 (Dedicated Seamless Viscous Liquid Bridge — borderless sides & no scoops):
    // Physically spans from departing origin to arriving destination as a cohesive flowing meniscus!
    const bridge = bridgeRef.current;
    if (bridge && typeof bridge.animate === 'function') {
      const spanLeft = Math.min(prevLeft, nextLeft);
      const spanRight = Math.max(prevRight, nextRight);
      const spanW = Math.max(24, spanRight - spanLeft);
      bridge.style.left = `${spanLeft}px`;
      bridge.style.width = `${spanW}px`;

      let b1Left: number;
      let b1Right: number;
      let b2Left: number;
      let b2Right: number;
      if (movingRight) {
        b1Left = prevLeft + (nextLeft - prevLeft) * 0.05;
        b1Right = prevRight + (nextRight - prevRight) * 0.88;
        b2Left = prevLeft + (nextLeft - prevLeft) * 0.56;
        b2Right = nextRight;
      } else {
        b1Left = prevLeft + (nextLeft - prevLeft) * 0.88;
        b1Right = prevRight + (nextRight - prevRight) * 0.05;
        b2Left = nextLeft;
        b2Right = prevRight + (nextRight - prevRight) * 0.56;
      }

      bridgeAnimRef.current = bridge.animate(
        [
          {
            offset: 0,
            opacity: 0.96,
            transform: spanToTransform(prevLeft + 2, prevRight - 2, spanLeft, spanW, 0.92),
            easing: 'cubic-bezier(0.22, 0.88, 0.34, 1)',
          },
          {
            offset: 0.28,
            opacity: 0.98,
            transform: spanToTransform(b1Left, b1Right, spanLeft, spanW, 0.62),
            easing: 'cubic-bezier(0.28, 0.04, 0.28, 1)',
          },
          {
            offset: 0.56,
            opacity: 0.86,
            transform: spanToTransform(b2Left, b2Right, spanLeft, spanW, 0.5),
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
          {
            offset: 0.82,
            opacity: 0.34,
            transform: spanToTransform(nextLeft + 3, nextRight - 3, spanLeft, spanW, 0.24),
            easing: 'ease-out',
          },
          {
            offset: 1,
            opacity: 0,
            transform: spanToTransform(nextLeft + 4, nextRight - 4, spanLeft, spanW, 0.06),
          },
        ],
        {
          duration: Math.round(duration * 0.88),
          fill: 'none',
        },
      );
    }

    // Layer 3 (Departing Meniscus Wake): softens detachment from origin into the card shoulder
    const wake = wakeRef.current;
    if (wake && typeof wake.animate === 'function') {
      wake.style.left = `${prevX}px`;
      wake.style.width = `${prevW}px`;
      wakeAnimRef.current = wake.animate(
        [
          {
            offset: 0,
            opacity: 0.84,
            transform: 'translate3d(0, 0, 0) scaleX(0.98) scaleY(0.88)',
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
          {
            offset: 0.48,
            opacity: 0.44,
            transform: `translate3d(${(dir * Math.min(20, dist * 0.14)).toFixed(1)}px, 0, 0) scaleX(0.76) scaleY(0.36)`,
            easing: 'ease-in',
          },
          {
            offset: 1,
            opacity: 0,
            transform: `translate3d(${(dir * Math.min(30, dist * 0.22)).toFixed(1)}px, 0, 0) scaleX(0.5) scaleY(0.08)`,
          },
        ],
        {
          duration: Math.round(duration * 0.52),
          fill: 'none',
        },
      );
    }

    // Luminous water highlight sweeping across the flowing droplet crest
    const sheen = sheenRef.current;
    if (sheen && typeof sheen.animate === 'function') {
      sheenAnimRef.current = sheen.animate(
        [
          { opacity: 0, transform: `translate3d(${(-dir * 45).toFixed(0)}%, 0, 0) scaleX(0.8)` },
          { offset: 0.35, opacity: 1, transform: 'translate3d(0%, 0, 0) scaleX(1.25)' },
          { opacity: 0, transform: `translate3d(${(dir * 45).toFixed(0)}%, 0, 0) scaleX(0.85)` },
        ],
        {
          duration: Math.round(duration * 0.86),
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none',
        },
      );
    }
  }, []);

  // Sync on initial mount or programmatic activeId changes (skip if triggerSelect already launched)
  useLayoutEffect(() => {
    if (lastTargetIdxRef.current === activeIndex && lastGeomRef.current !== null) return;
    glideDropletToIndex(activeIndex, lastGeomRef.current !== null);
  }, [activeIndex, glideDropletToIndex, tabs.length]);

  // Mount ResizeObserver ONCE (never recreate on activeIndex change so it NEVER cancels mid-flight animations!)
  useEffect(() => {
    const container = tablistRef.current;
    if (!container) return;
    let cancelled = false;
    let lastContainerWidth = container.offsetWidth;

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (cancelled) return;
            const cw = container.offsetWidth;
            if (cw === lastContainerWidth && lastGeomRef.current !== null) return;
            lastContainerWidth = cw;
            glideDropletToIndex(activeIndexRef.current, false);
          })
        : null;
    if (ro) {
      ro.observe(container);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) glideDropletToIndex(activeIndexRef.current, false);
      });
    }

    return () => {
      cancelled = true;
      ro?.disconnect();
    };
  }, [glideDropletToIndex]);

  useEffect(() => {
    return () => {
      dropletAnimRef.current?.cancel();
      bridgeAnimRef.current?.cancel();
      wakeAnimRef.current?.cancel();
      sheenAnimRef.current?.cancel();
    };
  }, []);

  const triggerSelect = useCallback(
    (nextId: T, nextIdx: number) => {
      if (nextId === visualActiveIdRef.current) return;
      visualActiveIdRef.current = nextId;
      pendingSelectionRef.current = { id: nextId, ts: performance.now() };
      // Frame 0: launch distortion-free viscous liquid-bridge glide immediately before React commits heavy tab content
      glideDropletToIndex(nextIdx, true);
      setVisualActiveId(nextId);
      startTransition(() => {
        onSelect(nextId);
      });
    },
    [glideDropletToIndex, onSelect],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') {
        return;
      }
      e.preventDefault();
      const last = tabs.length - 1;
      const nextIdx =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? last
            : e.key === 'ArrowRight'
              ? (idx + 1) % tabs.length
              : (idx - 1 + tabs.length) % tabs.length;
      const nextTab = tabs[nextIdx];
      if (nextTab) {
        triggerSelect(nextTab.id, nextIdx);
        tabRefs.current[nextIdx]?.focus();
      }
    },
    [tabs, triggerSelect],
  );

  return (
    <div className={`folder-deck ${deckClassName}`.trim()}>
      <div className="folder-header-row">
        <div ref={tablistRef} className="folder-tablist" role="tablist" aria-label={ariaLabel}>
          {/* Departing meniscus wake */}
          <div ref={wakeRef} aria-hidden="true" className="folder-liquid-wake" />

          {/* Dedicated seamless viscous liquid bridge connecting origin & destination without border/scoop warp */}
          <div ref={bridgeRef} aria-hidden="true" className="folder-liquid-bridge" />

          {/* Crisp GPU-composited Liquid Droplet Carrier with fixed-proportion concave scoops */}
          <div
            ref={dropletRef}
            aria-hidden="true"
            className={`folder-liquid-droplet ${isFirstActive ? 'is-at-start' : ''}`}
          >
            <ConcaveScoop side="left" />
            <div className="folder-liquid-body">
              <div ref={sheenRef} className="folder-liquid-sheen" />
            </div>
            <ConcaveScoop side="right" />
          </div>

          {tabs.map((tab, idx) => {
            const isActive = tab.id === visualActiveId;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                title={tab.title}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse' && e.button === 0) {
                    triggerSelect(tab.id, idx);
                  }
                }}
                onClick={() => triggerSelect(tab.id, idx)}
                onKeyDown={(e) => handleKeyDown(e, idx)}
                className="folder-tab"
              >
                <span aria-hidden="true" className="folder-tab-bg" />
                <span className="folder-tab-inner">
                  <span className="folder-tab-label" data-text={tab.label}>
                    {tab.label}
                  </span>
                  {tab.meta}
                  {tab.indicator}
                </span>
              </button>
            );
          })}
        </div>
        {headerRight ? <div className="folder-header-right">{headerRight}</div> : null}
      </div>

      <div
        ref={cardRef}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        className={`folder-card-shell ${isFirstActive ? 'is-first-tab-active' : ''}`}
      >
        <div
          aria-hidden="true"
          className={`folder-corner-cap ${isFirstActive ? 'is-visible' : ''}`}
        />
        <div
          className={`folder-card-content ${
            overflowHidden ? 'overflow-hidden' : ''
          } ${bodyClassName}`.trim()}
        >
          {spotlight && <SpotlightOverlay />}
          {children}
        </div>
      </div>
    </div>
  );
}
