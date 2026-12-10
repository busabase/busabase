import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useCoreLocale } from "../../../i18n";
import { gridGroupSummaryMessages } from "../../../i18n/grid-group-summary";

const MAX_THUMB_WIDTH = 160;

/** A visible, bottom-docked control for the table's horizontal scroll position. */
export function GridHorizontalScrollbar({
  sourceRef,
  sourceId,
  layoutKey,
}: {
  sourceRef: RefObject<HTMLElement | null>;
  sourceId: string;
  layoutKey: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragOffset = useRef<number | null>(null);
  const [metrics, setMetrics] = useState({ viewport: 0, content: 0, left: 0 });
  const label = gridGroupSummaryMessages[useCoreLocale()].horizontalScroll;
  // biome-ignore lint/correctness/useExhaustiveDependencies: remeasure when the column layout changes.
  useLayoutEffect(() => {
    const source = sourceRef.current;
    if (!source) return;
    const measure = () =>
      setMetrics({
        viewport: source.clientWidth,
        content: source.scrollWidth,
        left: source.scrollLeft,
      });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(source);
    const grid = source.querySelector('[data-testid="base-records-grid"]');
    if (grid) observer?.observe(grid);
    window.addEventListener("resize", measure);
    source.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      source.removeEventListener("scroll", measure);
    };
  }, [sourceRef, layoutKey]);
  const max = Math.max(0, metrics.content - metrics.viewport);
  const trackWidth = metrics.viewport;
  const thumbWidth = Math.min(
    trackWidth,
    MAX_THUMB_WIDTH,
    Math.max(24, (trackWidth * metrics.viewport) / Math.max(metrics.content, 1)),
  );
  const travel = Math.max(0, trackWidth - thumbWidth);
  const thumbLeft = max ? Math.min(travel, Math.max(0, (metrics.left / max) * travel)) : 0;
  const moveTo = (left: number) => {
    const source = sourceRef.current;
    if (!source) return;
    source.scrollLeft = Math.min(max, Math.max(0, left));
    setMetrics((previous) => ({ ...previous, left: source.scrollLeft }));
  };
  return (
    <div
      aria-controls={sourceId}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemax={Math.round(max)}
      aria-valuemin={0}
      aria-valuenow={Math.round(Math.min(max, metrics.left))}
      className={
        max > 1
          ? "group/scrollbar relative h-3 w-full [@media(pointer:coarse)]:h-11 touch-none cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          : "hidden"
      }
      data-testid="grid-horizontal-scrollbar"
      ref={trackRef}
      role="scrollbar"
      tabIndex={max > 1 ? 0 : -1}
      onKeyDown={(event) => {
        const amount =
          event.key === "ArrowRight"
            ? 40
            : event.key === "ArrowLeft"
              ? -40
              : event.key === "PageDown"
                ? metrics.viewport
                : event.key === "PageUp"
                  ? -metrics.viewport
                  : null;
        if (event.key === "Home") moveTo(0);
        else if (event.key === "End") moveTo(max);
        else if (amount !== null) moveTo(metrics.left + amount);
        else return;
        event.preventDefault();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - rect.left;
        dragOffset.current =
          x >= thumbLeft && x <= thumbLeft + thumbWidth ? x - thumbLeft : thumbWidth / 2;
        event.currentTarget.setPointerCapture(event.pointerId);
        if (travel) moveTo(((x - dragOffset.current) / travel) * max);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        if (dragOffset.current === null || !travel) return;
        const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
        moveTo(((x - dragOffset.current) / travel) * max);
      }}
      onPointerUp={() => {
        dragOffset.current = null;
      }}
      onLostPointerCapture={() => {
        dragOffset.current = null;
      }}
      onPointerCancel={() => {
        dragOffset.current = null;
      }}
    >
      <div
        aria-hidden="true"
        // The track is the hit area (12px, 44px on touch); the thumb is drawn as a
        // thin centered bar so a touch-sized track never renders as a grey pill.
        className="pointer-events-none absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-muted-foreground/50 transition-colors group-hover/scrollbar:bg-muted-foreground/80"
        data-testid="grid-horizontal-scrollbar-thumb"
        style={{ left: thumbLeft, width: thumbWidth }}
      />
    </div>
  );
}
