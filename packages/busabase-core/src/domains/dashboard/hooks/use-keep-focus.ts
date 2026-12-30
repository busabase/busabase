"use client";

import { type RefObject, useEffect, useRef } from "react";

const STOPS = "a[href], button:not([disabled])";

/**
 * A row goes away once it is dealt with, and the keyboard with it: the next Tab
 * would start at the top of the page. This puts it on the row that took its
 * place, else on the list itself, which therefore needs `tabIndex={-1}`.
 */
export function useKeepFocus<T extends HTMLElement>(): RefObject<T | null> {
  const list = useRef<T>(null);
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const rows = () => [...box.querySelectorAll("li")];
    let row: Element | null = null;
    let place = 0;
    const remember = ({ target }: FocusEvent) => {
      row = target instanceof Element ? target.closest("li") : null;
      place = row ? rows().indexOf(row as HTMLLIElement) : 0;
    };
    const observer = new MutationObserver(() => {
      if (!row || row.isConnected) return;
      row = null;
      // They have gone on somewhere else, or a dialog has it.
      if (document.activeElement && document.activeElement !== document.body) return;
      const left = rows();
      const next = left[Math.min(place, left.length - 1)];
      (next?.querySelector<HTMLElement>(STOPS) ?? box).focus({ preventScroll: true });
    });
    box.addEventListener("focusin", remember);
    observer.observe(box, { childList: true, subtree: true });
    return () => {
      box.removeEventListener("focusin", remember);
      observer.disconnect();
    };
  }, []);
  return list;
}
