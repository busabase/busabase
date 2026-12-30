import type { TaskVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";

/** Tasks for tests: Lin asked Zhe, and it is Zhe's turn. */

export const person = (id: string, name: string): UserRefVO => ({
  id,
  name,
  email: `${id}@example.com`,
  image: null,
});

export const LIN = person("lin", "Lin");
export const ZHE = person("zhe", "Zhe");

export const taskFixture = (over: Partial<TaskVO> = {}): TaskVO => ({
  id: "tsk_1",
  title: "Put the new price on the poster",
  brief: { why: null, materials: null, doneWhen: null },
  requester: LIN,
  assignee: ZHE,
  team: null,
  participants: [],
  visibility: "public",
  status: "open",
  turn: ZHE,
  turnSince: "2026-12-27T08:00:00.000Z",
  you: { assignee: true, requester: false, joined: false, turn: true, needed: true },
  seen: true,
  dueDate: null,
  startDate: null,
  overdue: false,
  place: null,
  group: null,
  drafts: [],
  draftsVersion: null,
  newWords: null,
  lastWords: null,
  messageCount: 0,
  claim: null,
  via: null,
  href: "/tasks/tsk_1",
  permissions: {
    comment: true,
    complete: true,
    reopen: false,
    cancel: false,
    edit: true,
    reassign: true,
    take: false,
    join: false,
    leave: false,
    approve: true,
  },
  createdAt: "2026-12-27T08:00:00.000Z",
  updatedAt: "2026-12-27T08:00:00.000Z",
  closedAt: null,
  closedBy: null,
  ...over,
});

export const draftFixture = (
  over: Partial<TaskVO["drafts"][number]> = {},
): TaskVO["drafts"][number] => ({
  changeRequestId: "crq_1",
  href: "/inbox/crq_1",
  message: "98 is 108 now",
  place: "Poster",
  via: "Codex",
  state: "needs_yes",
  feedback: null,
  createdAt: "2026-12-27T08:10:00.000Z",
  ...over,
});

/** For a stand-in client: a page about some content, with no tasks on it. */
export const noTasksClient = {
  list: {
    queryOptions: () => ({
      queryKey: ["tasks", "list"],
      queryFn: async () => ({ items: [], total: 0 }),
    }),
  },
};
