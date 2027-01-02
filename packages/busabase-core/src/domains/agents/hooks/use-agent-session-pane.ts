"use client";

import { type RefCallback, useCallback, useRef, useState, useSyncExternalStore } from "react";

/** Whether the session list stays open beside the chat, and how wide it is. */
export interface AgentSessionPane {
  pinned: boolean;
  width: number;
}

export const SESSION_PANE_MIN_WIDTH = 200;
export const SESSION_PANE_MAX_WIDTH = 420;
export const SESSION_PANE_DEFAULT_WIDTH = 256;

/** The page has to fit the list and still leave a comfortable chat beside it. */
const ROOM_FOR_PANE = 768;

const STORAGE_KEY = "busabase.agents.sessionPane.v1";
const DEFAULT_PANE: AgentSessionPane = { pinned: false, width: SESSION_PANE_DEFAULT_WIDTH };

export const clampSessionPaneWidth = (width: number): number =>
  Math.round(Math.min(SESSION_PANE_MAX_WIDTH, Math.max(SESSION_PANE_MIN_WIDTH, width)));

export function parseSessionPane(stored: string | null): AgentSessionPane {
  if (!stored) return DEFAULT_PANE;
  try {
    const value = JSON.parse(stored) as Partial<AgentSessionPane> | null;
    return {
      pinned: value?.pinned === true,
      width:
        typeof value?.width === "number" && Number.isFinite(value.width)
          ? clampSessionPaneWidth(value.width)
          : SESSION_PANE_DEFAULT_WIDTH,
    };
  } catch {
    return DEFAULT_PANE;
  }
}

// The choice still holds until reload when storage is blocked (private windows).
let current: AgentSessionPane | null = null;
const listeners = new Set<() => void>();

const read = (): AgentSessionPane => {
  if (current) return current;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Blocked storage reads as "never chosen".
  }
  current = parseSessionPane(stored);
  return current;
};

const notify = () => {
  for (const listener of listeners) listener();
};

const onStorage = (event: StorageEvent) => {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  current = null;
  notify();
};

const subscribe = (listener: () => void) => {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
};

export const setAgentSessionPane = (change: Partial<AgentSessionPane>): void => {
  const next = { ...read(), ...change };
  current = { ...next, width: clampSessionPaneWidth(next.width) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Kept in memory above.
  }
  notify();
};

/** Remembered per browser, like the side panel's width: it is about this screen, not the space. */
export function useAgentSessionPane(): AgentSessionPane {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_PANE);
}

/**
 * Whether the element is wide enough for the list beside the chat.
 *
 * Measured rather than a container query, because the "keep it on the left"
 * choice is offered inside a popover, which renders outside the container.
 */
export function useSessionPaneRoom(): [RefCallback<HTMLElement>, boolean] {
  const [room, setRoom] = useState(true);
  const observer = useRef<ResizeObserver | null>(null);
  const measure = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    // Zero is an element that is not laid out yet, not a narrow one.
    const update = () => {
      if (element.clientWidth > 0) setRoom(element.clientWidth >= ROOM_FOR_PANE);
    };
    update();
    observer.current = new ResizeObserver(update);
    observer.current.observe(element);
  }, []);
  return [measure, room];
}
