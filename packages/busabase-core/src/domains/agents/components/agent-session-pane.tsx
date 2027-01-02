"use client";

import { ChatSessionList, type ChatSessionListProps } from "@acp-ui/web/chat";
import { Button } from "kui/button";
import { cn } from "kui/utils";
import { PanelLeftClose } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type AgentSessionPane as AgentSessionPaneState,
  clampSessionPaneWidth,
  SESSION_PANE_DEFAULT_WIDTH,
  SESSION_PANE_MAX_WIDTH,
  SESSION_PANE_MIN_WIDTH,
} from "../hooks/use-agent-session-pane";

const WIDTH = "--agent-session-pane-width";
const KEYBOARD_STEP = 16;
/** Released narrower than this, the drag meant "put it away". */
const HIDE_BELOW = SESSION_PANE_MIN_WIDTH * 0.6;
const TRANSITION_MS = 200;

interface AgentSessionPaneProps {
  pane: AgentSessionPaneState;
  onPaneChange: (change: Partial<AgentSessionPaneState>) => void;
  title: string;
  hideLabel: string;
  resizeLabel: string;
  list: ChatSessionListProps;
}

/**
 * The session list kept open beside the chat, for people who switch often.
 *
 * The page mounts it only while it is wide enough (`useSessionPaneRoom`); below
 * that the header's switcher takes over, and the choice waits for more room.
 */
export function AgentSessionPane({
  pane,
  onPaneChange,
  title,
  hideLabel,
  resizeLabel,
  list,
}: AgentSessionPaneProps) {
  const root = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; width: number; next: number; frame: number | null } | null>(
    null,
  );
  const [resizing, setResizing] = useState(false);
  // Stays mounted while it slides shut.
  const [mounted, setMounted] = useState(pane.pinned);
  useEffect(() => {
    if (pane.pinned) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [pane.pinned]);
  useEffect(
    () => () => {
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
    },
    [],
  );
  if (!pane.pinned && !mounted) return null;

  // Every pointer move goes straight to the CSS variable; React hears about the
  // width once, on release. The list never re-renders mid-drag.
  const paint = () => {
    if (!drag.current) return;
    drag.current.frame = null;
    root.current?.style.setProperty(WIDTH, `${clampSessionPaneWidth(drag.current.next)}px`);
  };
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width: pane.width, next: pane.width, frame: null };
    setResizing(true);
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current.next = drag.current.width + event.clientX - drag.current.x;
    drag.current.frame ??= requestAnimationFrame(paint);
  };
  const endDrag = (commit: boolean) => {
    const state = drag.current;
    if (!state) return;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    drag.current = null;
    setResizing(false);
    const hide = commit && state.next < HIDE_BELOW;
    const width = commit && !hide ? clampSessionPaneWidth(state.next) : pane.width;
    root.current?.style.setProperty(WIDTH, `${width}px`);
    if (hide) onPaneChange({ pinned: false });
    else if (width !== pane.width) onPaneChange({ width });
  };
  const resizeByKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const width = {
      ArrowLeft: pane.width - KEYBOARD_STEP,
      ArrowRight: pane.width + KEYBOARD_STEP,
      Home: SESSION_PANE_MIN_WIDTH,
      End: SESSION_PANE_MAX_WIDTH,
    }[event.key];
    if (width === undefined) return;
    event.preventDefault();
    onPaneChange({ width });
  };

  return (
    <nav
      ref={root}
      aria-label={title}
      inert={!pane.pinned}
      data-testid="agent-session-pane"
      style={{ [WIDTH]: `${pane.width}px` } as CSSProperties}
      className={cn(
        "relative shrink-0",
        pane.pinned ? "w-(--agent-session-pane-width) starting:w-0" : "w-0",
        !resizing && "transition-[width] duration-200 ease-out motion-reduce:transition-none",
      )}
    >
      {/* Fixed to the full width, so the text is uncovered rather than reflowed. */}
      <div className="h-full overflow-hidden border-r">
        <div className="flex h-full w-(--agent-session-pane-width) flex-col">
          <div className="flex h-14 shrink-0 items-center gap-2 pr-2 pl-4">
            <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{title}</h2>
            <Button
              aria-label={hideLabel}
              className="size-9 shrink-0 text-muted-foreground"
              onClick={() => onPaneChange({ pinned: false })}
              size="icon-sm"
              title={hideLabel}
              type="button"
              variant="ghost"
            >
              <PanelLeftClose className="size-4" />
            </Button>
          </div>
          <ChatSessionList {...list} className="flex-1" />
        </div>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable, draggable separator is the ARIA window-splitter pattern; an <hr> cannot be one */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={resizeLabel}
        aria-valuemin={SESSION_PANE_MIN_WIDTH}
        aria-valuemax={SESSION_PANE_MAX_WIDTH}
        aria-valuenow={pane.width}
        tabIndex={0}
        title={resizeLabel}
        data-resizing={resizing || undefined}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={() => endDrag(true)}
        onPointerCancel={() => endDrag(false)}
        onDoubleClick={() => onPaneChange({ width: SESSION_PANE_DEFAULT_WIDTH })}
        onKeyDown={resizeByKey}
        className="-right-1.5 after:-translate-x-1/2 absolute inset-y-0 z-10 w-3 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-primary/40 focus-visible:after:bg-ring data-resizing:after:bg-primary/60"
      />
    </nav>
  );
}
