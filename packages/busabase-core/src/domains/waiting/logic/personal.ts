import "server-only";

/** What the caller wrote down for themselves, on its day. It belongs to no space. */

import { loadDuePersonalTasks, toPersonalTaskVOs } from "../../personal-tasks/logic/personal-tasks";
import { type Db, MAX_PER_KIND, type WaitingEntry, type WaitingText } from "./types";

export const loadOwnTasks = async (db: Db): Promise<WaitingEntry[]> => {
  const tasks = await loadDuePersonalTasks(db, MAX_PER_KIND);
  const describe: WaitingEntry["describe"] = async (database, ids) => {
    const shown = new Set(ids);
    const views = await toPersonalTaskVOs(
      database,
      tasks.filter((task) => shown.has(task.id)),
    );
    return new Map(
      views.map((task): [string, WaitingText] => [
        task.id,
        {
          what: task.link?.closed
            ? "They wanted to be reminded once this task had ended, and it has."
            : "They wanted to be reminded of this today.",
          from: null,
          via: task.via,
          text: task.note ? `${task.title}\n\n${task.note}` : task.title,
          place: task.link?.name ?? null,
          dueAt: task.dueDate,
          href: PERSONAL_TASKS_PATH,
          agentMay:
            "Remind them, and prepare what it needs. Mark it done yourself when you did it for them.",
          askFirst: "Mark it done, or move its day (personalTasks.update).",
          comment: null,
          task: null,
        },
      ]),
    );
  };
  return tasks.map((task) => ({
    kind: "personal_task",
    id: task.id,
    personId: null,
    since: task.dueDate ? new Date(`${task.dueDate}T00:00:00Z`) : task.updatedAt,
    urgent: true,
    describe,
  }));
};

/** The page they are on, in whichever space is open. */
const PERSONAL_TASKS_PATH = "/tasks/personal";
