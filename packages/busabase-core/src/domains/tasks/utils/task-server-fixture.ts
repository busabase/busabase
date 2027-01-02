import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type {
  ListPersonalTasksInput,
  PersonalTaskVO,
} from "busabase-contract/domains/personal-tasks/types";
import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { vi } from "vitest";
import { ZHE } from "./task-fixture";

interface Days {
  startDate: string | null;
  dueDate: string | null;
}
const isAskedFor = (
  { dueDate, startDate }: Days,
  { from, to, undated }: Pick<ListTasksInput, "from" | "to" | "undated">,
) => {
  if (undated !== undefined) return undated === (dueDate === null);
  if (!from && !to) return true;
  const first = startDate ?? dueDate;
  return Boolean(dueDate && first && (!from || dueDate >= from) && (!to || first <= to));
};

/** Answers by day as the server does; everything else is the same list. */
export const serveTasks = (tasks: TaskVO[], personal: PersonalTaskVO[] = []) => {
  const server = {
    tasks: {
      list: vi.fn(async (input: ListTasksInput) => {
        const items = tasks.filter(
          (task) =>
            (input.person !== "me" || task.you.assignee || task.you.requester) &&
            isAskedFor(task, input),
        );
        return { items, total: items.length, page: 1, pageSize: 100 };
      }),
      get: vi.fn(async ({ taskId }: { taskId: string }) => {
        const task = tasks.find(({ id }) => id === taskId);
        if (!task) throw Object.assign(new Error("no"), { code: "NOT_FOUND" });
        return { ...task, messages: [], history: [] };
      }),
      create: vi.fn(async () => ({ groupId: null, tasks })),
      update: vi.fn(async () => tasks[0]),
    },
    personalTasks: {
      list: vi.fn(async (input: ListPersonalTasksInput) => {
        const items = personal.filter((task) => isAskedFor(task, input));
        return { items, total: items.length, page: 1, pageSize: 100 };
      }),
      update: vi.fn(async () => personal[0]),
    },
    spaces: { members: vi.fn(async () => [ZHE]), teams: vi.fn(async () => []) },
    comments: { mentionable: vi.fn(async () => [ZHE]) },
    waiting: {
      list: vi.fn(async () => ({
        needsYou: { byKind: { task: 2, personal_task: 1 }, count: 3, inOtherSpaces: [], items: [] },
      })),
    },
    changeRequests: { review: vi.fn(async () => ({ results: [] })) },
  };
  return {
    orpc: createTanstackQueryUtils(server as unknown as BusabaseORPCClient),
    server,
  };
};
