"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskDetailVO, TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { SPALink as Link } from "openlib/ui/dashboard";
import { useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { DayTimePicker } from "../../dashboard/components/day-time-picker";
import { UserAvatar } from "../../dashboard/components/identity";
import { ConfirmActionDialog } from "../../dashboard/components/primitives";
import { localTimeZone, useMarkTaskSeen, useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import {
  describeDraft,
  describeDue,
  draftsToDecide,
  explainTaskState,
  fill,
  isTaskClosed,
  localDay,
  mainTaskAction,
  otherPerson,
} from "../utils/task-view";
import { TaskComposer, TaskReopenForm } from "./task-composer";
import { TaskMenu } from "./task-menu";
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

/** The day, which is also where it is changed. */
export function TaskDue({ actions, task }: { actions: Actions; task: TaskVO }) {
  const { copy, locale } = useTaskCopy();
  const text = describeDue(task, copy, locale, new Date());
  const tone = task.overdue
    ? "text-rejected-strong dark:text-rejected-soft"
    : "text-muted-foreground";
  if (!task.permissions.edit) {
    return text ? <span className={`text-xs ${tone}`}>{text}</span> : null;
  }
  return (
    <DayTimePicker
      ariaLabel={copy.changeDay}
      className={`h-6 gap-1 rounded-md px-1.5 text-xs transition-colors hover:bg-muted/60 ${tone}`}
      dataAttributes={{ "data-task-due": task.dueDate ?? "" }}
      day={task.dueDate ?? ""}
      disabled={actions.isPending}
      id={`task-due-${task.id}`}
      includeTime={false}
      minDay={localDay(new Date())}
      onClear={() => actions.change({ dueDate: null })}
      onPick={(dueDate) => actions.change({ dueDate, timeZone: localTimeZone() })}
      text={text}
      time=""
    />
  );
}

/** Words that somebody has to read before doing anything. */
function Quote({ intro, text }: { intro: string; text: string }) {
  return (
    <div className="rounded-md bg-muted/40 px-3 py-2 text-sm">
      <p className="text-muted-foreground text-xs">{intro}</p>
      <p className="mt-0.5 whitespace-pre-wrap break-words leading-6">{text}</p>
    </div>
  );
}

function Brief({ brief }: Pick<TaskVO, "brief">) {
  const { copy } = useTaskCopy();
  const parts = [
    [copy.why, brief.why],
    [copy.materials, brief.materials],
    [copy.doneWhen, brief.doneWhen],
  ].filter((part): part is [string, string] => Boolean(part[1]));
  if (parts.length === 0) return null;
  return (
    <dl className="grid gap-2 text-sm" data-task-brief="">
      {parts.map(([label, text]) => (
        <div key={label}>
          <dt className="text-muted-foreground text-xs">{label}</dt>
          <dd className="whitespace-pre-wrap break-words leading-6">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What was prepared, in the words of whoever prepared it. */
function Drafts({ task }: { task: TaskVO }) {
  const { copy } = useTaskCopy();
  const [only, ...more] = task.drafts;
  if (!only) return null;
  if (more.length === 0) {
    return only.message ? (
      <p
        className="whitespace-pre-wrap break-words rounded-md bg-muted/40 px-3 py-2 text-sm leading-6"
        data-task-draft=""
      >
        {only.message}
      </p>
    ) : null;
  }
  return (
    <ul
      className="grid gap-1 rounded-md bg-muted/40 px-3 py-2 text-sm leading-6"
      data-task-draft=""
    >
      {task.drafts.map((draft) => (
        <li className="min-w-0" key={draft.changeRequestId}>
          {draft.href ? (
            <Link className="break-words text-primary hover:underline" href={draft.href}>
              {describeDraft(draft) ?? copy.look}
            </Link>
          ) : (
            copy.draftHidden
          )}
        </li>
      ))}
    </ul>
  );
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
  /** The title is the heading of the page. */
  asPage?: boolean;
}

/**
 * One task, the same wherever it is shown: what it is, how it stands, the one
 * thing to press and one box to write in.
 */
export function TaskCard({
  asPage = false,
  expanded,
  hidePlace,
  onToggle,
  orpc,
  task: listed,
}: Props) {
  const messages = useCoreI18n();
  const { copy, nameOf, whyFailed } = useTaskCopy();
  const detailQuery = useQuery({
    ...orpc.tasks.get.queryOptions({ input: { taskId: listed.id } }),
    enabled: expanded,
  });
  const detail: TaskDetailVO | undefined = expanded ? detailQuery.data : undefined;
  const task: TaskVO = detail ?? listed;
  const actions = useTaskActions(orpc, task.id);
  const { complete, dialog } = useCompleteTask(task, actions);
  const [reopening, setReopening] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useMarkTaskSeen(orpc, task, expanded);

  const main = mainTaskAction(task);
  const explanation = explainTaskState(task, copy);
  // An open card ends with the question and the box to answer it in.
  const asked =
    !expanded && task.status === "waiting" && task.you.turn ? (task.lastWords ?? null) : null;
  const [draft] = draftsToDecide(task);
  const person = otherPerson(task);
  const title = asPage ? (
    <h1 className="min-w-0 flex-1 break-words font-semibold text-lg leading-7">{task.title}</h1>
  ) : (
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
  );

  const actionRow = (
    <>
      {actions.error ? <TaskProblem>{whyFailed(actions.error)}</TaskProblem> : null}
      {(main && !(main === "reply" && expanded)) || task.permissions.reopen ? (
        <div className="flex flex-wrap items-center gap-2">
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
          {main === "complete" ? (
            <Button disabled={actions.isPending} onClick={complete} size="sm" type="button">
              {copy.complete}
            </Button>
          ) : null}
          {main === "reply" && !expanded ? (
            <Button
              onClick={() => {
                onToggle?.();
                // The box is there only once the card is open.
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              size="sm"
              type="button"
            >
              {copy.reply}
            </Button>
          ) : null}
          {task.permissions.reopen && !reopening ? (
            <Button
              disabled={actions.isPending}
              onClick={() =>
                task.status === "done" ? setReopening(true) : actions.change({ status: "open" })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {task.status === "done" ? copy.notDone : copy.stillNeeded}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );

  return (
    <article
      className={
        asPage ? "grid gap-4" : "grid gap-3 rounded-lg border border-border/70 bg-card p-4"
      }
      data-task-card={task.id}
    >
      <header className="flex items-start gap-3">
        <UserAvatar className="size-7" fallbackId={person.id} user={person} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            {title}
            {task.visibility === "involved" ? (
              <span className="pt-1">
                <TaskLock />
              </span>
            ) : null}
            <TaskMenu
              actions={actions}
              onComplete={task.permissions.complete && main !== "complete" ? complete : undefined}
              orpc={orpc}
              task={task}
            />
          </div>
          <TaskMeta hidePlace={hidePlace} task={task} />
          <div className="mt-1.5 -ml-0.5 flex flex-wrap items-center gap-1.5">
            <TaskStateChip task={task} />
            <TaskDue actions={actions} task={task} />
          </div>
        </div>
      </header>

      {explanation ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-6">{explanation}</p>
      ) : null}
      <Drafts task={task} />
      {task.newWords && draft ? (
        <Quote
          intro={fill(copy.saidAfterDraft, { name: nameOf(task.newWords.author) })}
          text={task.newWords.text}
        />
      ) : null}
      {asked ? (
        <Quote intro={fill(copy.asks, { name: nameOf(asked.author) })} text={asked.text} />
      ) : null}
      {/* Deciding about something comes before the background, doing it comes after. */}
      {main === "complete" ? null : actionRow}
      {expanded ? <Brief brief={task.brief} /> : null}
      {main === "complete" ? actionRow : null}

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
        <TaskComposer inputRef={inputRef} isPage={asPage} orpc={orpc} task={task} />
      ) : null}
      {dialog}
    </article>
  );
}
