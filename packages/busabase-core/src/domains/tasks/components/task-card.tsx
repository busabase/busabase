"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskDetailVO, TaskVO } from "busabase-contract/domains/tasks/types";
import { useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { ConfirmActionDialog } from "../../dashboard/components/primitives";
import { PeopleInText, PersonFace } from "../../people/components/person-name";
import { markPeople } from "../../people/utils/people-in-text";
import { useMarkTaskSeen, useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import {
  canFinishInMenu,
  describeTogether,
  explainTaskState,
  fill,
  isTaskClosed,
  otherPerson,
} from "../utils/task-view";
import { useAddFirstDay } from "./days-picker";
import { TaskBrief, TaskDrafts, TaskQuote } from "./task-brief";
import { TaskButtons, taskButtonsOf } from "./task-buttons";
import { TaskComposer, TaskReopenForm } from "./task-composer";
import { TaskDue } from "./task-due";
import { HandOverDialog, TaskMenu } from "./task-menu";
import { TaskLock, TaskMeta, TaskProblem, TaskStateChip } from "./task-parts";
import { TaskTimeline } from "./task-timeline";

type Actions = ReturnType<typeof useTaskActions>;

/**
 * "Done", from wherever it is pressed. A prepared change that nobody said OK to
 * would be thrown away by it, so that is asked first.
 */
export function useCompleteTask(task: TaskVO, actions: Actions) {
  const { copy } = useTaskCopy();
  const [asking, setAsking] = useState(false);
  const hasDrafts = task.drafts.some(({ state }) => state === "needs_yes" || state === "redoing");
  return {
    complete: () => (hasDrafts ? setAsking(true) : actions.change({ status: "done" })),
    dialog: (
      <ConfirmActionDialog
        body={copy.dropBody}
        confirmLabel={copy.dropConfirm}
        onCancel={() => setAsking(false)}
        onConfirm={() =>
          actions.change(
            { status: "done", discardDrafts: true },
            { onSettled: () => setAsking(false) },
          )
        }
        open={asking}
        pending={actions.isPending}
        title={copy.dropTitle}
      />
    ),
  };
}

interface Props {
  orpc: BusabaseQueryUtils;
  task: TaskVO;
  /** Everything said and done, and the box to write in. */
  expanded: boolean;
  /** Without it the card stays as it is. */
  onToggle?: () => void;
  /** The content is right beside it already. */
  hidePlace?: boolean;
}

/**
 * One task beside the content it is about: what it is, how it stands, the one
 * thing to press and one box to write in. `TaskDetails` is the same as a page.
 */
export function TaskCard({ expanded, hidePlace, onToggle, orpc, task: listed }: Props) {
  const messages = useCoreI18n();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const detailQuery = useQuery({
    ...orpc.tasks.get.queryOptions({ input: { taskId: listed.id } }),
    enabled: expanded,
  });
  const detail: TaskDetailVO | undefined = expanded ? detailQuery.data : undefined;
  const task: TaskVO = detail ?? listed;
  const actions = useTaskActions(orpc, task.id);
  const { complete, dialog } = useCompleteTask(task, actions);
  const [reopening, setReopening] = useState(false);
  const [isPassingOn, setIsPassingOn] = useState(false);
  const firstDay = useAddFirstDay(task);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useMarkTaskSeen(orpc, task, expanded);

  const { finishesToo, main, passesOn } = taskButtonsOf(task, expanded);
  const people = markPeople(nameOf);
  const together = describeTogether(task, copy, people.nameOf, locale);
  const explanation = explainTaskState(task, copy);
  // An open card ends with the question and the box to answer it in.
  const asked =
    !expanded && task.status === "waiting" && task.you.turn ? (task.lastWords ?? null) : null;
  const person = otherPerson(task);
  const isDoing = main === "complete" || (finishesToo && main !== "take");
  const buttons = (
    <TaskButtons
      actions={actions}
      className="flex flex-wrap items-center gap-2"
      complete={complete}
      isOpen={expanded}
      isReopening={reopening}
      onPassOn={() => setIsPassingOn(true)}
      onReopen={() => setReopening(true)}
      onReply={() => {
        onToggle?.();
        // The box is there only once the card is open.
        requestAnimationFrame(() => inputRef.current?.focus());
      }}
      task={task}
    />
  );

  return (
    <article
      className="grid gap-3 rounded-lg border border-border/70 bg-card p-4"
      data-task-card={task.id}
    >
      <header className="flex items-start gap-3">
        <PersonFace className="size-7" user={person} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1 break-words font-medium text-sm leading-6">
              {onToggle ? (
                <button
                  aria-expanded={expanded}
                  className="text-left hover:underline"
                  onClick={onToggle}
                  type="button"
                >
                  {task.title}
                </button>
              ) : (
                task.title
              )}
            </h3>
            {task.visibility === "involved" ? (
              <span className="pt-1">
                <TaskLock />
              </span>
            ) : null}
            <TaskMenu
              actions={actions}
              firstDay={task.permissions.edit && firstDay.canAdd ? firstDay.menu : undefined}
              hidesHandOver={passesOn}
              onComplete={!finishesToo && canFinishInMenu(task) ? complete : undefined}
              orpc={orpc}
              task={task}
            />
          </div>
          <TaskMeta hidePlace={hidePlace} task={task} />
          {together ? (
            <p
              className="break-words text-muted-foreground text-xs leading-5"
              data-task-together=""
            >
              <PeopleInText parts={people.split(together)} />
            </p>
          ) : null}
          <div className="mt-1.5 -ml-0.5 flex flex-wrap items-center gap-1.5">
            <TaskStateChip task={task} />
            <TaskDue actions={actions} adding={firstDay.adding} task={task} />
          </div>
        </div>
      </header>

      {explanation ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-6">{explanation}</p>
      ) : null}
      <TaskDrafts task={task} />
      {asked ? (
        <TaskQuote intro={fill(copy.asks, { name: nameOf(asked.author) })} text={asked.text} />
      ) : null}
      {/* Deciding about something comes before the background, doing it comes after. */}
      {isDoing ? null : buttons}
      {expanded ? <TaskBrief brief={task.brief} /> : null}
      {isDoing ? buttons : null}

      {reopening && isTaskClosed(task) ? (
        <TaskReopenForm actions={actions} onDone={() => setReopening(false)} />
      ) : null}

      {expanded ? (
        detail ? (
          <TaskTimeline orpc={orpc} task={detail} />
        ) : detailQuery.isError ? (
          <TaskProblem>{whyFailed(detailQuery.error, copy.loadFailed)}</TaskProblem>
        ) : (
          <p className="text-muted-foreground text-sm">{messages.common.loading}</p>
        )
      ) : null}
      {expanded && task.permissions.comment && !(reopening && isTaskClosed(task)) ? (
        <TaskComposer inputRef={inputRef} orpc={orpc} task={task} />
      ) : null}
      {isPassingOn ? (
        <HandOverDialog
          actions={actions}
          isNext
          onClose={() => setIsPassingOn(false)}
          orpc={orpc}
          task={task}
        />
      ) : null}
      {dialog}
    </article>
  );
}
