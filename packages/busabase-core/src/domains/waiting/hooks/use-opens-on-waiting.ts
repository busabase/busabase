"use client";

import type { WaitingVO } from "busabase-contract/domains/waiting/types";
import { useState } from "react";
import { type WaitingArea, waitingOf } from "../utils/waiting-view";

/**
 * Whether a page opens on what waits there: not when nothing does. Decided once,
 * so that dealing with the last one does not turn the page over.
 */
export const useOpensOnWaiting = (
  /** Null on a server that is older than the list. */
  waiting: WaitingVO | null | undefined,
  area: WaitingArea,
): boolean => {
  const [opens, setOpens] = useState<boolean | null>(null);
  if (opens === null && waiting !== undefined) {
    // Something may be there that could not be read: the page says so.
    setOpens(waiting?.incomplete === true || waitingOf(waiting, area).count > 0);
  }
  return opens ?? true;
};
