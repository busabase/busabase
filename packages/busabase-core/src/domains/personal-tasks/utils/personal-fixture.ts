import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";

/** Something with a day that somebody wrote down for themselves. For tests. */
export const personalTaskFixture = (over: Partial<PersonalTaskVO> = {}): PersonalTaskVO => ({
  id: "ptk_1",
  title: "Send the contract",
  note: null,
  dueDate: "2026-12-28",
  startDate: null,
  overdue: false,
  due: true,
  link: null,
  via: null,
  doneAt: null,
  createdAt: "2026-12-27T08:00:00.000Z",
  updatedAt: "2026-12-27T08:00:00.000Z",
  ...over,
});
