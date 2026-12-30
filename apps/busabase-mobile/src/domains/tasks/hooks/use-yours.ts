import type { UseQueryResult } from "@tanstack/react-query";
import type {
  ListPersonalTasksInput,
  PersonalTaskVO,
} from "busabase-contract/domains/personal-tasks/types";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { usePersonalTaskPage } from "~/domains/personal-tasks/hooks/use-personal-tasks";
import { useTaskPage } from "./use-tasks";

export type AnyTask = TaskVO | PersonalTaskVO;

export const isPersonalTask = (task: AnyTask): task is PersonalTaskVO => !("you" in task);

type Page<T> = Pick<
  UseQueryResult<{ items: T[]; total: number }>,
  "data" | "error" | "isPending" | "refetch"
>;

/**
 * What the reader has to do with in this space, and what is only theirs, as one
 * answer. Theirs is an addition: without it the rest is still there.
 */
export function useYours(
  filter: Omit<ListPersonalTasksInput, "status">,
  enabled = true,
): Page<AnyTask> & { isPartly: boolean } {
  const space = useTaskPage({ ...filter, person: "me" }, enabled);
  const personal = usePersonalTaskPage(filter, enabled);
  return {
    data: space.data && {
      items: [...space.data.items, ...(personal.data?.items ?? [])],
      total: space.data.total + (personal.data?.total ?? 0),
    },
    error: space.error,
    /** Theirs could not be read. A server that is older than these has none. */
    isPartly: personal.isError && !personal.data && !isMissingRouteError(personal.error),
    isPending: space.isPending || (personal.isPending && !personal.isError),
    refetch: (async (options) => {
      const [answer] = await Promise.all([space.refetch(options), personal.refetch(options)]);
      return answer;
    }) as Page<AnyTask>["refetch"],
  };
}
