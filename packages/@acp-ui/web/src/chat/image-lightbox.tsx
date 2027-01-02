"use client";

/**
 * A controlled, zoomable/pannable full-screen preview for a single chat image:
 * wheel or buttons zoom in fixed steps, dragging pans once zoomed in.
 */

import { Dialog, DialogClose, DialogContent, DialogTitle } from "kui/dialog";
import { cn } from "kui/utils";
import { Minus, Plus, RotateCcw, X } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useChatUi } from "./labels";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(value.toFixed(2))));
}

export interface ChatImageLightboxProps {
  src: string;
  alt?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChatImageLightbox({ src, alt, open, onOpenChange }: ChatImageLightboxProps) {
  const { labels } = useChatUi();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const zoomPercent = Math.round(zoom * 100);

  // Reset zoom/pan every time the lightbox opens.
  useEffect(() => {
    if (open) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }, [open]);

  const updateZoom = (delta: number) => {
    setZoom((current) => {
      const next = clampZoom(current + delta);
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoom <= 1) return;
    dragStateRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    setIsDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState) return;
    setPan({
      x: dragState.originX + (event.clientX - dragState.startX),
      y: dragState.originY + (event.clientY - dragState.startY),
    });
  };

  const stopDragging = () => {
    dragStateRef.current = null;
    setIsDragging(false);
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    updateZoom(event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-6xl flex-col gap-0 overflow-hidden rounded-xl border-0 bg-background/95 p-0 sm:h-[90vh]"
      >
        <DialogTitle className="sr-only">{alt || labels.imagePreview}</DialogTitle>

        {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-driven pan/zoom surface, not a discrete interactive control */}
        <div
          className={cn(
            "relative flex flex-1 select-none items-center justify-center overflow-hidden bg-black/5 dark:bg-black/40",
            zoom > 1 && (isDragging ? "cursor-grabbing" : "cursor-grab"),
          )}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={stopDragging}
          onPointerLeave={stopDragging}
          onPointerCancel={stopDragging}
          onWheel={handleWheel}
          onDoubleClick={() => (zoom > 1 ? resetZoom() : updateZoom(ZOOM_STEP))}
        >
          <img
            src={src}
            alt={alt || ""}
            draggable={false}
            className={cn(
              "max-h-full max-w-full object-contain",
              !isDragging && "transition-transform duration-100 ease-out",
            )}
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
          />
        </div>

        <div className="absolute right-4 top-4 z-10 flex items-center overflow-hidden rounded-lg border border-border bg-background shadow-lg">
          <button
            type="button"
            aria-label={labels.zoomOut}
            title={labels.zoomOut}
            onClick={() => updateZoom(-ZOOM_STEP)}
            disabled={zoom <= MIN_ZOOM}
            className="flex h-9 w-9 items-center justify-center text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:text-muted-foreground"
          >
            <Minus size={15} />
          </button>
          <div className="min-w-14 border-x border-border px-2 text-center font-mono text-xs text-muted-foreground">
            {zoomPercent}%
          </div>
          <button
            type="button"
            aria-label={labels.zoomIn}
            title={labels.zoomIn}
            onClick={() => updateZoom(ZOOM_STEP)}
            disabled={zoom >= MAX_ZOOM}
            className="flex h-9 w-9 items-center justify-center text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:text-muted-foreground"
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            aria-label={labels.resetZoom}
            title={labels.resetZoom}
            onClick={resetZoom}
            className="flex h-9 w-9 items-center justify-center border-l border-border text-foreground transition-colors hover:bg-muted"
          >
            <RotateCcw size={14} />
          </button>
        </div>

        <DialogClose asChild>
          <button
            type="button"
            aria-label={labels.close}
            title={labels.close}
            className="absolute left-4 top-4 z-10 flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-background text-foreground shadow-lg transition-colors hover:bg-muted"
          >
            <X size={16} />
          </button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
