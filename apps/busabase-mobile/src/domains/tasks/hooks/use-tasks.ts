import {
  skipToken,
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  ApproveTaskInput,
  CreateTasksInput,
  ListTasksInput,
  TaskDetailVO,
  TaskPageVO,
  TeamChoiceVO,
  UpdateTaskInput,
} from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import type { trimmedSubmission } from "busabase-core/logic/comment-mentions";
import { useEffect, useRef } from "react";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";

const NOT_CONNECTED: { queryKey: readonly string[]; queryFn: typeof skipToken } = {
  queryKey: ["no-connection", "tasks"],
  queryFn: skipToken,
};

/** An older server answers "no such route" at once; asking again changes nothing. */
const retry = (count: number, error: unknown) => !isMissingRouteError(error) && count < 1;

export function useTaskPage(input: ListTasksInput, enabled = true): UseQueryResult<TaskPageVO> {
  const buda = useBusabaseOrpc();
  const options = buda?.orpc.tasks.list.queryOptions({ input });
  useMobileQueryRecovery(options && enabled ? [options.queryKey] : []);
  return useQuery<TaskPageVO>(options && enabled ? { ...options, retry } : NOT_CONNECTED);
}

export function useTask(taskId: string): UseQueryResult<TaskDetailVO> {
  const buda = useBusabaseOrpc();
  const options = buda?.orpc.tasks.get.queryOptions({ input: { taskId } });
  useMobileQueryRecovery(options && taskId ? [options.queryKey] : []);
  return useQuery<TaskDetailVO>(options && taskId ? { ...options, retry } : NOT_CONNECTED);
}

/** What a task is about, by the ids the server asks for. */
export interface TaskContent {
  nodeId?: string;
  recordId?: string | null;
}

/** Who can be asked: everybody who can open the content, or every member. */
export function useTaskPeople(
  { nodeId, recordId }: TaskContent,
  enabled = true,
): UseQueryResult<UserRefVO[]> {
  const buda = useBusabaseOrpc();
  const subjectId = recordId ?? nodeId;
  const active = buda && enabled ? buda.orpc : null;
  const everybody = useQuery<UserRefVO[]>(
    active && !subjectId ? { ...active.spaces.members.queryOptions(), retry } : NOT_CONNECTED,
  );
  const allowed = useQuery<UserRefVO[]>(
    active && subjectId
      ? {
          ...active.comments.mentionable.queryOptions({
            input: { subjectId, subjectType: recordId ? "record" : "node" },
          }),
          retry,
        }
      : NOT_CONNECTED,
  );
  return subjectId ? allowed : everybody;
}

/** Groups that can be asked. Most spaces have none, and people can be asked without them. */
export function useTaskTeams({ nodeId, recordId }: TaskContent, enabled = true): TeamChoiceVO[] {
  const buda = useBusabaseOrpc();
  const query = useQuery<TeamChoiceVO[]>(
    buda && enabled
      ? { ...buda.orpc.spaces.teams.queryOptions({ input: { nodeId, recordId } }), retry: false }
      : NOT_CONNECTED,
  );
  return query.data ?? [];
}

type TaskWords = ReturnType<typeof trimmedSubmission> & { idempotencyKey: string; taskId: string };

/** Whatever is done to a task, every list and the review screens may read differently. */
export function useTaskActions() {
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const connected = () => {
    if (!buda) throw new Error("Not connected");
    return buda.client;
  };
  const onSettled = async () => {
    if (!buda) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: buda.orpc.tasks.key() }),
      queryClient.invalidateQueries({ queryKey: buda.orpc.waiting.key() }),
      queryClient.invalidateQueries({ queryKey: buda.orpc.changeRequests.key() }),
      queryClient.invalidateQueries({ queryKey: [buda.scopeKey] }),
    ]);
  };
  return {
    approve: useMutation({
      /** `draftsVersion` is that of the changes on the screen. */
      mutationFn: (input: ApproveTaskInput) => connected().tasks.approve(input),
      onSettled,
    }),
    /** In one thread per task, sent again without being said twice. */
    say: useMutation({
      mutationFn: ({ taskId, ...words }: TaskWords) =>
        connected().comments.create({ ...words, subjectId: taskId, subjectType: "task" }),
      onSettled,
    }),
    sendBack: useMutation({
      mutationFn: (input: { changeRequestIds: string[]; reason: string }) =>
        connected().changeRequests.review({ ...input, verdict: "rejected" }),
      onSettled,
    }),
    change: useMutation({
      mutationFn: (input: UpdateTaskInput) => connected().tasks.update(input),
      onSettled,
    }),
    create: useMutation({
      mutationFn: (input: CreateTasksInput) => connected().tasks.create(input),
      onSettled,
    }),
  };
}

/** Once per turn: the person has it in front of them, so nobody tells them again. */
export function useMarkTaskSeen(task: TaskDetailVO | undefined): void {
  const { mutate } = useTaskActions().change;
  const marked = useRef<string | null>(null);
  const unseen = task?.seen === false ? `${task.id}:${task.turnSince}` : null;
  const taskId = task?.id;
  useEffect(() => {
    if (!unseen || !taskId || marked.current === unseen) return;
    marked.current = unseen;
    mutate({ taskId, seen: true });
  }, [mutate, taskId, unseen]);
}
