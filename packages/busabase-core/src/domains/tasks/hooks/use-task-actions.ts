"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskVO, UpdateTaskInput } from "busabase-contract/domains/tasks/types";
import { useEffect, useRef } from "react";

type Change = Omit<UpdateTaskInput, "taskId">;

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Every screen that shows tasks, or what waits for somebody, reads them again after a change. */
export function useRefreshTasks(orpc: BusabaseQueryUtils) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.tasks.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.personalTasks.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.waiting.key() }),
    ]);
}

export function useTaskActions(
  orpc: BusabaseQueryUtils,
  taskId: string,
  /** Also when the row is gone by then: a change can take it off the list it stands in. */
  {
    onChanged,
    onFailed,
  }: {
    onChanged?: (change: Change) => void;
    onFailed?: (error: unknown) => void;
  } = {},
) {
  const refresh = useRefreshTasks(orpc);
  const mutation = useMutation({
    mutationFn: (change: Change) => orpc.tasks.update.call({ taskId, ...change }),
    onSuccess: (_, change) => onChanged?.(change),
    onError: (error) => onFailed?.(error),
    onSettled: refresh,
  });
  return {
    error: mutation.error,
    isPending: mutation.isPending,
    change: mutation.mutate,
    changeAsync: mutation.mutateAsync,
  };
}

/**
 * Tell the server that its person has the task in front of them, so nobody
 * tells them again. Not from a tab in the background: they have not seen that.
 */
export function useMarkTaskSeen(orpc: BusabaseQueryUtils, task: TaskVO, shown: boolean) {
  const refresh = useRefreshTasks(orpc);
  const { mutate } = useMutation({
    mutationFn: () => orpc.tasks.update.call({ taskId: task.id, seen: true }),
    onSuccess: refresh,
  });
  // Once per turn: a failed attempt is not worth a loop.
  const marked = useRef<string | null>(null);
  const turn = `${task.id}:${task.turnSince}`;
  const unseen = shown && task.seen === false;
  useEffect(() => {
    if (!unseen) return;
    const mark = () => {
      if (document.visibilityState !== "visible" || marked.current === turn) return;
      marked.current = turn;
      mutate();
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [mutate, turn, unseen]);
}
