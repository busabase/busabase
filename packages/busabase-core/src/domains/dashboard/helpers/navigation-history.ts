"use client";

import { registerPopstateInterceptor } from "openlib/ui/dashboard";

const historyPositionKey = "__busabaseHtmlHistoryPosition";
const readHistoryPosition = (state: unknown = window.history.state) => {
  const position =
    state && typeof state === "object" && historyPositionKey in state
      ? state[historyPositionKey]
      : null;
  return typeof position === "number" && Number.isSafeInteger(position) ? position : null;
};
let historyGuard: {
  current: ((event: PopStateEvent) => void) | null;
  protect?: (event: PopStateEvent) => void;
  protectTraversal?: (event: PopStateEvent) => void;
  requestExit?: (navigate: () => void) => void;
  position?: number;
  restoringPosition?: number | null;
  trackingLegacyHistory?: boolean;
} = { current: null };
const nativeHistoryNavigation = () => {
  const navigation = window.navigation;
  return !historyGuard.trackingLegacyHistory &&
    readHistoryPosition() === null &&
    typeof navigation?.addEventListener === "function" &&
    typeof navigation.removeEventListener === "function" &&
    navigation.currentEntry?.url === window.location.href
    ? navigation
    : null;
};
if (typeof window !== "undefined") {
  // Keep the forwarding cell through development hot reloads. The shared
  // browser-location module installs the listener before router subscriptions.
  const key = Symbol.for("busabase.html-history-guard");
  const registry = window as unknown as Record<symbol, typeof historyGuard | undefined>;
  const existing = registry[key];
  if (existing) {
    historyGuard = existing;
  } else {
    registry[key] = historyGuard;
  }
  registerPopstateInterceptor((event) => historyGuard.current?.(event));
  if (historyGuard.position === undefined) {
    const storedPosition = readHistoryPosition();
    historyGuard.position = storedPosition ?? window.navigation?.currentEntry?.index ?? 0;
    historyGuard.trackingLegacyHistory = nativeHistoryNavigation() === null;
    historyGuard.restoringPosition = null;
    let writingPosition = false;
    const stampPosition = () => {
      if (
        !historyGuard.trackingLegacyHistory ||
        writingPosition ||
        readHistoryPosition() === historyGuard.position
      )
        return;
      const state: unknown = window.history.state;
      if (state !== null && typeof state !== "object") return;
      writingPosition = true;
      try {
        // Preserve Next.js and other callers' state; wouter already emits these
        // events, so no second History API patch is needed.
        window.history.replaceState({ ...state, [historyPositionKey]: historyGuard.position }, "");
      } finally {
        writingPosition = false;
      }
    };
    window.addEventListener("pushState", () => {
      if (writingPosition) return;
      historyGuard.position = (historyGuard.position ?? 0) + 1;
      // A partially implemented Navigation API can leave currentEntry at the
      // previous URL. Use the fallback before trusting its cancellation.
      if (!nativeHistoryNavigation()) historyGuard.trackingLegacyHistory = true;
      stampPosition();
    });
    window.addEventListener("replaceState", () => {
      if (writingPosition) return;
      if (!nativeHistoryNavigation()) historyGuard.trackingLegacyHistory = true;
      stampPosition();
    });
    historyGuard.current = (event) => {
      if (!historyGuard.trackingLegacyHistory && !historyGuard.protectTraversal) return;
      const destinationPosition = readHistoryPosition(event.state);
      if (historyGuard.restoringPosition !== null) {
        // The router never saw the rejected destination. Keep the restoration
        // traversal private too, and never ask the same question a second time.
        event.stopImmediatePropagation();
        historyGuard.position = destinationPosition ?? historyGuard.restoringPosition;
        historyGuard.restoringPosition = null;
        stampPosition();
        return;
      }
      if (historyGuard.protectTraversal) historyGuard.protectTraversal(event);
      else historyGuard.protect?.(event);
      if (historyGuard.restoringPosition !== null) return;
      if (!historyGuard.trackingLegacyHistory) return;
      // The dashboard loads this module before SPA navigation. An untagged
      // same-document entry therefore predates its initial tagged entry.
      historyGuard.position = destinationPosition ?? (historyGuard.position ?? 0) - 1;
      stampPosition();
    };
    stampPosition();
  }
}

/** Commands like quick search bypass both anchor clicks and history traversal. */
export function requestDashboardNavigation(navigate: () => void) {
  if (historyGuard.requestExit) historyGuard.requestExit(navigate);
  else navigate();
}

export { historyGuard, nativeHistoryNavigation, readHistoryPosition };
