"use client";

import type { TaskVO } from "busabase-contract/domains/tasks/types";
import type { useTaskActions } from "../hooks/use-task-actions";
import { localTimeZone } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { daysChange } from "../utils/task-days";
import { describeDays, describeDue } from "../utils/task-view";
import { DaysPicker } from "./days-picker";

interface Props {
  actions: ReturnType<typeof useTaskActions>;
  adding?: { onDone: () => void };
  /** Its label is beside it, so the day alone says enough. */
  isLabelled?: boolean;
  task: TaskVO;
}

/** The day, which is also where it is changed. */
export function TaskDue({ actions, adding, isLabelled = false, task }: Props) {
  const { copy, locale } = useTaskCopy();
  const now = new Date();
  const text =
    isLabelled && !task.overdue
      ? describeDays(task, locale, now)
      : describeDue(task, copy, locale, now);
  const tone = task.overdue
    ? "text-rejected-strong dark:text-rejected-soft"
    : isLabelled
      ? "text-foreground"
      : "text-muted-foreground";
  const size = isLabelled ? "text-sm leading-6" : "text-xs";
  // Its words line up with the ones above and below, the room around them reaches out.
  const edge = isLabelled ? "-ml-1.5" : "";
  if (!task.permissions.edit) {
    return text ? <span className={`${size} ${tone}`}>{text}</span> : null;
  }
  return (
    <DaysPicker
      adding={adding}
      className={`h-6 gap-1 rounded-md px-1.5 transition-colors hover:bg-muted/60 ${size} ${tone} ${edge}`}
      days={task}
      disabled={actions.isPending}
      id={`task-due-${task.id}`}
      label={copy.changeDay}
      onChange={(days) => actions.change(daysChange(task, days, localTimeZone()))}
      text={text}
    />
  );
}
