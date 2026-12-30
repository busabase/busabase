/**
 * The days of a task on a server that knows only the day it is due. The CLI and
 * the server ship separately, and such a server drops `startDate` and the
 * questions about days without a word. Its tasks have no `startDate` at all,
 * where a server that knows it says null.
 */
import { CliOutcomeError } from "./errors.js";

const knowsNoDays = (tasks: unknown): boolean =>
  Array.isArray(tasks) &&
  tasks.some((task) => typeof task === "object" && task !== null && !("startDate" in task));

/** Every open task, given as the answer for one week, would be believed. */
export const assertFoundByDay = <T extends object>(input: object, page: T): T => {
  const asked = "from" in input || "to" in input || "undated" in input;
  if (asked && "items" in page && knowsNoDays(page.items)) {
    throw new CliOutcomeError(
      "ERROR",
      "This server cannot look up tasks by day yet: it ignores --from, --to and --undated. Run `tasks list` without them and read `dueDate`, or upgrade the Busabase server.",
    );
  }
  return page;
};

/** What to say after a task was written without the first day that was asked for. */
export const lostFirstDay = (startDate: unknown, tasks: unknown): string | null =>
  startDate && knowsNoDays(tasks)
    ? "[busabase-cli] Saved, but WITHOUT the first day: this server keeps only the day it is due. Tell your user. It takes an upgrade of the Busabase server."
    : null;
