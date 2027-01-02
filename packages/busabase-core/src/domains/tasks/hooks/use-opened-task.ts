"use client";

import { useKept } from "./use-kept";
import { useOpenTask } from "./use-task-layout";

/** What stands over the page. It is still handed over while it closes. */
export interface Opened<T> {
  id: string;
  isOpen: boolean;
  /** Everything was read, and the page does not show it: finished, or on another day. */
  isGone: boolean;
  onClose: () => void;
  /** As the page shows it now. */
  task: T | null;
}

/** Opening one of these where the reader is. The address names which. */
export function useOpenedTask<T extends { id: string }>(
  shown: readonly T[],
  /** None of them is being read, also not again. */
  isSettled: boolean,
) {
  const { openId, setOpenId } = useOpenTask();
  const id = useKept(openId);
  const task = shown.find((one) => one.id === openId) ?? null;
  const opened: Opened<T> | null = id
    ? {
        id,
        isOpen: openId !== null,
        isGone: openId !== null && !task && isSettled,
        onClose: () => setOpenId(null),
        task,
      }
    : null;
  return { open: (id: string) => setOpenId(id), opened };
}
