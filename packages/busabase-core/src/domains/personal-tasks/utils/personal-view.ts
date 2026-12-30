import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";
import type { TaskMessages } from "../../../i18n/tasks";
import { fill } from "../../tasks/utils/task-view";

/** It says something on its day, or when the task it is about ends. The rest wait for nothing. */
export const willRemind = ({ due, dueDate, link }: PersonalTaskVO): boolean =>
  due || dueDate !== null || (link?.type === "task" && !link.closed);

/** What it is about, in words. */
export const describePersonalLink = (
  { due, dueDate, link }: PersonalTaskVO,
  copy: TaskMessages,
): string | null => {
  if (!link) return null;
  if (link.type !== "task" || dueDate) return fill(copy.on, { place: link.name });
  return fill(link.closed || due ? copy.personalFollowed : copy.personalFollows, {
    task: link.name,
  });
};
