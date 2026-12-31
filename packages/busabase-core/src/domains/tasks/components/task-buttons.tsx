"use client";

import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { SPALink as Link } from "openlib/ui/dashboard";
import type { useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { canFinishToo, canPassOn, draftsToDecide, mainTaskAction } from "../utils/task-view";
import { TaskProblem } from "./task-parts";

/** Which buttons a task has for the reader. In a list only the one main button counts. */
export const taskButtonsOf = (task: TaskVO, isOpen: boolean) => {
  const main = mainTaskAction(task);
  return {
    main,
    // In a list there is one button. For somebody who was asked, it opens the words they were sent.
    finishesToo: isOpen && canFinishToo(task),
    passesOn: canPassOn(task) && (isOpen || main === "complete"),
    joins: isOpen && task.permissions.join,
  };
};

interface Props {
  actions: ReturnType<typeof useTaskActions>;
  className: string;
  complete: () => void;
  /** The box to write in is there already, so nothing has to open it. */
  isOpen: boolean;
  isReopening: boolean;
  onPassOn: () => void;
  onReopen: () => void;
  onReply?: () => void;
  task: TaskVO;
}

export function TaskButtons({
  actions,
  className,
  complete,
  isOpen,
  isReopening,
  onPassOn,
  onReopen,
  onReply,
  task,
}: Props) {
  const { copy, whyFailed } = useTaskCopy();
  const { finishesToo, joins, main, passesOn } = taskButtonsOf(task, isOpen);
  const [draft] = draftsToDecide(task);
  const reopens = task.permissions.reopen && !isReopening;
  const hasMain = main !== null && !(main === "reply" && isOpen);
  const button = { disabled: actions.isPending, size: "sm", type: "button" } as const;
  return (
    <>
      {actions.error ? <TaskProblem>{whyFailed(actions.error)}</TaskProblem> : null}
      {hasMain || finishesToo || passesOn || joins || reopens ? (
        <div className={className}>
          {main === "look" && draft?.href ? (
            <Button asChild size="sm">
              <Link href={draft.href}>{copy.look}</Link>
            </Button>
          ) : null}
          {main === "visit" && task.place?.href ? (
            <Button asChild size="sm" variant="outline">
              <Link href={task.place.href}>{copy.look}</Link>
            </Button>
          ) : null}
          {main === "take" ? (
            <Button {...button} onClick={() => actions.change({ take: true })}>
              {copy.take}
            </Button>
          ) : null}
          {main === "complete" || finishesToo ? (
            <Button {...button} onClick={complete} variant={finishesToo ? "outline" : undefined}>
              {copy.complete}
            </Button>
          ) : null}
          {passesOn ? (
            <Button {...button} onClick={onPassOn} variant="outline">
              {copy.passOn}
            </Button>
          ) : null}
          {joins ? (
            <Button {...button} onClick={() => actions.change({ join: true })} variant="outline">
              {copy.join}
            </Button>
          ) : null}
          {main === "reply" && !isOpen ? (
            <Button onClick={onReply} size="sm" type="button">
              {copy.reply}
            </Button>
          ) : null}
          {reopens ? (
            <Button
              {...button}
              onClick={() =>
                task.status === "done" ? onReopen() : actions.change({ status: "open" })
              }
              variant="outline"
            >
              {task.status === "done" ? copy.notDone : copy.stillNeeded}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
