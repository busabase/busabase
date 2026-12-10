"use client";

import { registerPopstateInterceptor } from "openlib/ui/dashboard";
import { useEffect, useRef } from "react";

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
      if (!historyGuard.trackingLegacyHistory) return;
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
      historyGuard.protect?.(event);
      if (historyGuard.restoringPosition !== null) return;
      // The dashboard loads this module before SPA navigation. An untagged
      // same-document entry therefore predates its initial tagged entry.
      historyGuard.position = destinationPosition ?? (historyGuard.position ?? 0) - 1;
      stampPosition();
    };
    stampPosition();
  }
}

export function useRichNodeNavigationGuard({
  dirty,
  saving,
  fullscreen,
  message,
  requestConfirmation,
}: {
  dirty: boolean;
  saving: boolean;
  fullscreen: boolean;
  message: string;
  requestConfirmation?: (proceed: () => void) => void;
}) {
  const requestRef = useRef(requestConfirmation);
  requestRef.current = requestConfirmation;
  const allowed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Fullscreen rewrites the URL, so refresh the protected history entry too.
  useEffect(() => {
    if (!dirty && !saving) {
      allowed.current = false;
      return;
    }
    const currentHref = window.location.href;
    const currentHistoryPosition = historyGuard.position ?? 0;
    const navigation =
      typeof window.navigation?.addEventListener === "function" &&
      typeof window.navigation.removeEventListener === "function"
        ? window.navigation
        : null;
    const mayLeave = () =>
      allowed.current || (!saving && !requestRef.current && window.confirm(message));
    const mayTraverse = () => allowed.current || (!saving && window.confirm(message));
    const requestLeave = (proceed: () => void) => {
      if (saving || !requestRef.current) return;
      requestRef.current(() => {
        proceed();
      });
    };
    const warn = (event: BeforeUnloadEvent) => {
      if (allowed.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const confirmNavigation = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (
        !(anchor instanceof HTMLAnchorElement) ||
        anchor.download ||
        (anchor.target && anchor.target !== "_self")
      )
        return;
      // Workflow prompts only for workspace tree nodes, not unrelated links.
      // Node detail routes have both a type and a slug under the workspace.
      if (
        requestRef.current &&
        (!anchor.closest("[data-busabase-sidebar-nav] [data-nav-url]") ||
          !/^\/dashboard\/[^/]+\/[^/]+\/[^/]+\/?$/.test(new URL(anchor.href).pathname))
      )
        return;
      const target = new URL(anchor.href, window.location.href);
      if (
        target.protocol === "javascript:" ||
        (target.origin === window.location.origin &&
          target.pathname === window.location.pathname &&
          target.search === window.location.search)
      )
        return;
      if (!mayLeave()) {
        event.preventDefault();
        event.stopPropagation();
        requestLeave(() => {
          allowed.current = true;
          anchor.click();
          allowed.current = false;
        });
      }
    };
    const confirmTraversal = (event: NavigateEvent) => {
      if (
        !nativeHistoryNavigation() ||
        event.navigationType !== "traverse" ||
        !event.destination.sameDocument ||
        !event.cancelable ||
        new URL(event.destination.url).pathname === new URL(currentHref).pathname
      )
        return;
      // Intercept before the URL changes or a router can discard the draft.
      if (!mayTraverse()) event.preventDefault();
    };
    const confirmHistoryNavigation = (event: PopStateEvent) => {
      if (new URL(window.location.href).pathname === new URL(currentHref).pathname) return;
      if (!mayTraverse()) {
        event.stopImmediatePropagation();
        const destinationPosition = readHistoryPosition(event.state) ?? currentHistoryPosition - 1;
        historyGuard.restoringPosition = currentHistoryPosition;
        // Traverse back to the protected entry, in either direction. Appending
        // an entry here would truncate Forward and change the meaning of Back.
        window.history.go(currentHistoryPosition - destinationPosition);
      }
    };
    window.addEventListener("beforeunload", warn);
    // Keep both entry points ready: a later History API write can reveal a
    // partial Navigation API without causing another React render.
    navigation?.addEventListener("navigate", confirmTraversal);
    historyGuard.protect = confirmHistoryNavigation;
    document.addEventListener("click", confirmNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      navigation?.removeEventListener("navigate", confirmTraversal);
      if (historyGuard.protect === confirmHistoryNavigation) historyGuard.protect = undefined;
      document.removeEventListener("click", confirmNavigation, true);
    };
  }, [dirty, fullscreen, message, saving]);
}
