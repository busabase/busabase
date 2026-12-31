"use client";

import { useEffect, useRef } from "react";
import {
  historyGuard,
  nativeHistoryNavigation,
  readHistoryPosition,
} from "../../dashboard/helpers/navigation-history";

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
