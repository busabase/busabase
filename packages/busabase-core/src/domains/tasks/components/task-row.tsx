"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { SPALink as Link } from "openlib/ui/dashboard";
import { UserAvatar } from "../../dashboard/components/identity";
import { useTakenNotice } from "../hooks/use-taken-notice";
import { useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import {
  describeDue,
  draftsToDecide,
  isAlreadyTaken,
  isTaskClosed,
  mainTaskAction,
  otherPerson,
} from "../utils/task-view";
import { useCompleteTask } from "./task-card";
import { TaskLink, TaskLock, TaskMeta, TaskProblem, TaskStateChip } from "./task-parts";

interface Props {
  orpc: BusabaseQueryUtils;
  task: TaskVO;
  /** What the section it stands in is called. */
  heading?: string;
  /** On the page of what was asked for in one go. */
  hideGroup?: boolean;
  /** Opens it over the page that the row is on, instead of on its own. */
  onOpen?: () => void;
  /** For a list that it leaves by being taken. */
  onTaken?: () => void;
}

/** One line of the task page, with the same main button as the card. */
export function TaskRow({ heading, hideGroup, onOpen, onTaken, orpc, task }: Props) {
  const { copy, locale, whyFailed } = useTaskCopy();
  const { sayMissed } = useTakenNotice();
  const actions = useTaskActions(orpc, task.id, {
    onChanged: (change) => {
      if (change.take) onTaken?.();
    },
    onFailed: (error) => sayMissed(error, task.title),
  });
  const { complete, dialog } = useCompleteTask(task, actions);
  const person = otherPerson(task);
  const main = mainTaskAction(task);
  const [draft] = draftsToDecide(task);
  const due = isTaskClosed(task) ? null : describeDue(task, copy, locale, new Date());

  return (
    <li
      className="grid gap-2 rounded-lg border border-border/70 bg-card px-4 py-3"
      data-task-row={task.id}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <UserAvatar className="size-8" fallbackId={person.id} user={person} />
        <div className="min-w-48 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <TaskLink
              className="min-w-0 truncate font-medium text-sm leading-6 hover:underline"
              href={task.href}
              onOpen={onOpen}
            >
              {task.title}
            </TaskLink>
            {task.visibility === "involved" ? <TaskLock /> : null}
          </div>
          <TaskMeta hideGroup={hideGroup} task={task} />
        </div>
        {/* On a phone this is the second line, under the words and not the picture. */}
        <div className="flex min-w-0 items-center gap-3 max-sm:w-full max-sm:pl-11">
          <TaskStateChip heading={heading} task={task} />
          {due ? (
            <span
              className={`text-xs ${task.overdue ? "text-rejected-strong dark:text-rejected-soft" : "text-muted-foreground"}`}
            >
              {due}
            </span>
          ) : null}
          {main === "look" && draft?.href ? (
            <Button asChild className="max-sm:ml-auto" size="sm">
              <Link href={draft.href}>{copy.look}</Link>
            </Button>
          ) : null}
          {main === "complete" ? (
            <Button
              className="max-sm:ml-auto"
              disabled={actions.isPending}
              onClick={complete}
              size="sm"
              type="button"
              variant="outline"
            >
              {copy.complete}
            </Button>
          ) : null}
          {main === "take" ? (
            <Button
              className="max-sm:ml-auto"
              disabled={actions.isPending}
              onClick={() => actions.change({ take: true })}
              size="sm"
              type="button"
              variant="outline"
            >
              {copy.take}
            </Button>
          ) : null}
          {main === "reply" ? (
            <Button asChild className="max-sm:ml-auto" size="sm">
              <TaskLink href={task.href} onOpen={onOpen}>
                {copy.reply}
              </TaskLink>
            </Button>
          ) : null}
        </div>
      </div>
      {actions.error && !isAlreadyTaken(actions.error) ? (
        <TaskProblem>{whyFailed(actions.error)}</TaskProblem>
      ) : null}
      {dialog}
    </li>
  );
}
