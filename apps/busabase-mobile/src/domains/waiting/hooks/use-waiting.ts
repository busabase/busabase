import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";
import type { CommentSubjectType } from "busabase-contract/types";
import { isAlreadyTaken } from "busabase-core/domains/tasks/utils/task-view";
import {
  WAITING_ELSEWHERE_KEY,
  waitingHereInput,
} from "busabase-core/domains/waiting/utils/waiting-view";
import { type WaitingMessages, waitingMessages } from "busabase-core/i18n/waiting";
import { newCommentIdempotencyKey } from "busabase-core/logic/comment-mentions";
import { useState } from "react";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { usePendingChangeRequests } from "~/domains/review/hooks/use-pending-change-requests";
import { type TaskCopy, useTaskCopy } from "~/domains/tasks/hooks/use-task-copy";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { useAppIconNumber } from "~/notifications/notification-provider";

const FIVE_MINUTES = 5 * 60 * 1000;

const NOT_CONNECTED: { queryKey: readonly string[]; queryFn: typeof skipToken } = {
  queryKey: ["no-connection", "waiting"],
  queryFn: skipToken,
};

/** What waits in the open space, and what is the reader's alone. */
export function useWaiting(enabled = true) {
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const options = buda?.orpc.waiting.list.queryOptions({ input: waitingHereInput() });
  useMobileQueryRecovery(options && enabled ? [options.queryKey] : []);
  const query = useQuery<WaitingVO>(
    options && enabled
      ? {
          ...options,
          retry: (count: number, error: unknown) => !isMissingRouteError(error) && count < 1,
        }
      : NOT_CONNECTED,
  );
  useAppIconNumber(query.data?.needsYou.count);
  return {
    ...query,
    /** With the list of one area, which whoever has much waiting reads besides. */
    refresh: () => {
      if (buda) void queryClient.invalidateQueries({ queryKey: buda.orpc.waiting.key() });
    },
    /** The server is older than this list. */
    isUnavailable: query.isError && isMissingRouteError(query.error),
  };
}

/** The number beside the Inbox. An older server still counts what is in review. */
export function useWaitingCount(enabled = true): number | undefined {
  const waiting = useWaiting(enabled);
  const pending = usePendingChangeRequests({ enabled: enabled && waiting.isUnavailable });
  if (!waiting.isUnavailable) return waiting.data?.needsYou.count;
  // A badge is read as a total: none is better than one that stops at a page.
  return pending.capped ? undefined : pending.count;
}

/** How many things wait in the reader's other spaces, by space. */
export function useWaitingElsewhere(enabled: boolean): ReadonlyMap<string, number> {
  const buda = useBusabaseOrpc();
  const query = useQuery<WaitingVO>(
    buda && enabled
      ? {
          ...buda.orpc.waiting.list.queryOptions({ input: { scope: "everywhere", limit: 1 } }),
          // Outside `waiting.key()`, which every change refreshes (see busabase-core).
          queryKey: [WAITING_ELSEWHERE_KEY],
          retry: false,
          staleTime: FIVE_MINUTES,
        }
      : NOT_CONNECTED,
  );
  return new Map((query.data?.needsYou.inOtherSpaces ?? []).map(({ count, id }) => [id, count]));
}

export interface WaitingCopy extends Omit<TaskCopy, "copy"> {
  copy: WaitingMessages;
  taskCopy: TaskCopy["copy"];
}

export function useWaitingCopy(): WaitingCopy {
  const { copy: taskCopy, ...task } = useTaskCopy();
  return { ...task, copy: waitingMessages[task.locale], taskCopy };
}

/** What can be said or done without going there first. */
export function useWaitingAct(
  item: WaitingItemVO,
  /**
   * Taken is off this list, whoever took it: its page is where to go on, and
   * where to read that somebody else was faster.
   */
  onTaken: (byOther: boolean) => void,
) {
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const { copy } = useWaitingCopy();
  // Pressed again after a lost connection must not say it twice.
  const [idempotencyKey] = useState(newCommentIdempotencyKey);
  return useMutation({
    mutationFn: async (act: "got-it" | "take" | "finish") => {
      if (!buda) throw new Error("Not connected");
      const { client } = buda;
      if (act === "take") await client.tasks.update({ taskId: item.id, take: true });
      else if (act === "finish") {
        await client.personalTasks.update({ personalTaskId: item.id, done: true });
      } else if (item.comment) {
        const { discussionId, subjectId, subjectType } = item.comment;
        await client.comments.create({
          body: copy.gotIt,
          idempotencyKey,
          subjectId,
          subjectType: subjectType as CommentSubjectType,
          // A question in a task is answered in its one conversation.
          ...(subjectType === "task" ? {} : { replyToCommentId: discussionId }),
        });
      }
    },
    onSuccess: (_, act) => {
      if (act === "take") onTaken(false);
    },
    onError: (error) => {
      if (isAlreadyTaken(error)) onTaken(true);
    },
    onSettled: async () => {
      if (!buda) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: buda.orpc.waiting.key() }),
        queryClient.invalidateQueries({ queryKey: buda.orpc.tasks.key() }),
        queryClient.invalidateQueries({ queryKey: buda.orpc.personalTasks.key() }),
        queryClient.invalidateQueries({ queryKey: buda.orpc.comments.key() }),
      ]);
    },
  });
}
