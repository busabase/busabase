"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { PersonalTaskDialog } from "../../personal-tasks/components/personal-tasks-page";
import type { Opened } from "../hooks/use-opened-task";
import { TaskDialog } from "./task-dialog";

export type AnyTask = TaskVO | PersonalTaskVO;
export const isPersonal = (task: AnyTask): task is PersonalTaskVO => !("you" in task);

/** All there is to go by when only the address names it. */
const PERSONAL_TASK_ID = /^ptk/;

/** One of the space's tasks, or of what the reader wrote down for themselves. */
export function OpenedTaskDialog({
  task,
  ...opened
}: Opened<AnyTask> & { orpc: BusabaseQueryUtils }) {
  if (task ? isPersonal(task) : PERSONAL_TASK_ID.test(opened.id)) {
    return <PersonalTaskDialog {...opened} task={task && isPersonal(task) ? task : null} />;
  }
  return <TaskDialog {...opened} title={task?.title} />;
}
