"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { recordEditMessages } from "../../../i18n/record-edit";
import { ConfirmActionDialog } from "../components/primitives";
import {
  historyGuard,
  nativeHistoryNavigation,
  readHistoryPosition,
} from "../helpers/navigation-history";

export interface RecordEditorState {
  dirty: boolean;
  saving: boolean;
  uploading: boolean;
}

const clean: RecordEditorState = { dirty: false, saving: false, uploading: false };

interface Options {
  active: boolean;
  onCancel: () => void;
}

type Exit = () => void;

// A record dialog can change identity on the same path via ?record=.
const leavesRecord = (current: URL, target: URL) =>
  current.origin !== target.origin ||
  current.pathname !== target.pathname ||
  current.search !== target.search;

function guardNavigation(requestExit: (action: Exit) => void) {
  const current = new URL(window.location.href);
  const native = nativeHistoryNavigation();
  const position = native?.currentEntry?.index ?? historyGuard.position ?? 0;
  const beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  const linkClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (
      !(link instanceof HTMLAnchorElement) ||
      link.hasAttribute("download") ||
      (link.target && link.target !== "_self") ||
      link.protocol === "javascript:" ||
      !leavesRecord(current, new URL(link.href))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    requestExit(() => link.click());
  };
  // Replaying the original distance preserves both Forward and Back entries.
  const requestTraversal = (delta: number) => requestExit(() => window.history.go(delta));
  const navigate = (event: NavigateEvent) => {
    if (
      event.navigationType !== "traverse" ||
      !event.destination.sameDocument ||
      !event.cancelable ||
      !leavesRecord(current, new URL(event.destination.url))
    )
      return;
    event.preventDefault();
    requestTraversal(event.destination.index - position);
  };
  // Some browsers can only report traversal after the URL has changed. Restore
  // the protected entry before the router can unmount the editor.
  const popstate = (event: PopStateEvent) => {
    const href = window.location.href;
    if (!leavesRecord(current, new URL(href))) return;
    const destination =
      readHistoryPosition(event.state) ?? native?.currentEntry?.index ?? position - 1;
    const delta = destination - position;
    if (!delta) return;
    event.stopImmediatePropagation();
    historyGuard.restoringPosition = position;
    window.history.go(-delta);
    requestTraversal(delta);
  };
  window.addEventListener("beforeunload", beforeUnload);
  document.addEventListener("click", linkClick, true);
  native?.addEventListener("navigate", navigate);
  historyGuard.protectTraversal = popstate;
  historyGuard.requestExit = requestExit;
  return () => {
    window.removeEventListener("beforeunload", beforeUnload);
    document.removeEventListener("click", linkClick, true);
    native?.removeEventListener("navigate", navigate);
    if (historyGuard.protectTraversal === popstate) historyGuard.protectTraversal = undefined;
    if (historyGuard.requestExit === requestExit) historyGuard.requestExit = undefined;
  };
}

export function useRecordEditGuard({ active, onCancel }: Options) {
  const messages = useCoreI18n();
  const copy = recordEditMessages[useCoreLocale()];
  const [state, onStateChange] = useState(clean);
  const [pending, setPending] = useState<Exit | null>(null);
  const previousInput = useRef<HTMLElement | null>(null);
  const detach = useRef<Exit | null>(null);
  // Saving or discarding may immediately traverse history. Release browser
  // listeners synchronously before the router schedules its next render.
  const release = useCallback(() => {
    detach.current?.();
    detach.current = null;
  }, []);
  const requestExit = useCallback(
    (action: Exit) => {
      if (state.saving || state.uploading) {
        toast.info(state.uploading ? copy.uploading : messages.recordView.saving);
      } else if (state.dirty) {
        setPending(() => action);
      } else {
        action();
      }
    },
    [state, copy, messages.recordView.saving],
  );

  useEffect(() => {
    if (!active) {
      onStateChange(clean);
      setPending(null);
      previousInput.current = null;
      return;
    }
    const trackInput = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("[data-record-editor-fields]")) {
        previousInput.current = target;
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      // Dialogs handle their own Escape at the topmost Radix layer.
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        pending ||
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="menu"][data-state="open"]',
        )
      )
        return;
      event.preventDefault();
      requestExit(onCancel);
    };
    document.addEventListener("focusin", trackInput);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("focusin", trackInput);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [active, pending, onCancel, requestExit]);

  useEffect(() => {
    if (active && (state.dirty || state.saving || state.uploading)) {
      detach.current = guardNavigation(requestExit);
      return release;
    }
  }, [active, release, requestExit, state]);

  return {
    onStateChange,
    release,
    requestExit,
    confirmation: active && (
      <ConfirmActionDialog
        title={copy.discardTitle}
        body={copy.discardBody}
        cancelLabel={copy.keep}
        confirmLabel={copy.discard}
        open={!!pending}
        onCancel={() => setPending(null)}
        returnFocusRef={previousInput}
        onConfirm={() => {
          setPending(null);
          release();
          pending?.();
        }}
      />
    ),
  };
}
