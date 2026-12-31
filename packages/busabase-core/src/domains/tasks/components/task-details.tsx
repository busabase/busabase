"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskDetailVO, TaskVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { DialogTitle } from "kui/dialog";
import { Lock } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useRef, useState } from "react";
import { UserAvatar } from "../../dashboard/components/identity";
import { useMarkTaskSeen, useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { canFinishInMenu, doersOf, explainTaskState, fill, isTaskClosed } from "../utils/task-view";
import { useAddFirstDay } from "./days-picker";
import { TaskBrief, TaskDrafts } from "./task-brief";
import { TaskButtons, taskButtonsOf } from "./task-buttons";
import { useCompleteTask } from "./task-card";
import { TaskComposer, TaskReopenForm } from "./task-composer";
import { TaskDue } from "./task-due";
import { HandOverDialog, TaskMenu } from "./task-menu";
import { TaskStateChip } from "./task-parts";
import { TaskTimeline } from "./task-timeline";

function Fact({
  action,
  children,
  label,
}: {
  /** What changes it. It goes below where both do not fit in one line. */
  action?: ReactNode;
  children?: ReactNode;
  label: string;
}) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2">
      <dt className="break-words text-muted-foreground text-xs leading-6">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-start gap-x-2 text-sm leading-6">
        {children ? <div className="grid min-w-0 gap-1">{children}</div> : null}
        {action}
      </dd>
    </div>
  );
}

/** Changes the fact it stands beside, so nobody has to look for that in a menu. */
function FactButton({
  children,
  onClick,
  title,
}: {
  children: string;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      className="-mx-1.5 min-h-6 rounded-md px-1.5 text-left text-muted-foreground text-xs underline decoration-border underline-offset-4 transition-colors hover:bg-muted/60 hover:text-foreground"
      onClick={onClick}
      title={title}
      type="button"
    >
      {children}
    </button>
  );
}

function Person({ hasTurn = false, user }: { hasTurn?: boolean; user: UserRefVO }) {
  const { copy, nameOf } = useTaskCopy();
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <UserAvatar className="size-5" fallbackId={user.id} user={user} />
      <span className="min-w-0 truncate">{nameOf(user)}</span>
      {hasTurn ? (
        <span
          className="shrink-0 rounded-full bg-muted px-1.5 font-medium text-xs leading-5"
          data-task-turn={user.id}
        >
          {copy.hasTurn}
        </span>
      ) : null}
    </span>
  );
}

/** Who, when and what it is about, each said once. */
function Facts({
  due,
  onAddFirstDay,
  onHandOver,
  task,
}: {
  due: ReactNode;
  onAddFirstDay?: () => void;
  onHandOver?: () => void;
  task: TaskVO;
}) {
  const { copy } = useTaskCopy();
  const { assignee, group, place, requester, team, turn } = task;
  const doers = doersOf(task);
  // Below several names, "change" alone would seem to be about the last one.
  const isAboutOne = assignee !== null && doers.length === 1;
  const handOver = onHandOver ? (
    <FactButton onClick={onHandOver} title={isAboutOne ? copy.handOver : undefined}>
      {isAboutOne ? copy.changeDoer : assignee ? copy.handOver : copy.assign}
    </FactButton>
  ) : null;
  return (
    <dl className="grid gap-2">
      {doers.length > 0 ? (
        <Fact action={handOver} label={copy.doneBy}>
          {doers.map((user) => (
            // With one person the short state above has named them already.
            <Person hasTurn={doers.length > 1 && user.id === turn?.id} key={user.id} user={user} />
          ))}
        </Fact>
      ) : team || handOver ? (
        <Fact action={handOver} label={copy.doneBy}>
          {team ? (team.name ?? copy.deletedGroup) : null}
        </Fact>
      ) : null}
      <Fact label={copy.askedBy}>
        <Person user={requester} />
      </Fact>
      {task.dueDate || task.permissions.edit ? (
        <Fact
          action={
            onAddFirstDay ? (
              <FactButton onClick={onAddFirstDay}>{copy.addFirstDay}</FactButton>
            ) : null
          }
          label={copy.day}
        >
          {due}
        </Fact>
      ) : null}
      {place?.name ? (
        <Fact label={copy.about}>
          {place.href ? (
            <Link className="min-w-0 break-words hover:underline" href={place.href}>
              {place.name}
            </Link>
          ) : (
            <span className="min-w-0 break-words">{place.name}</span>
          )}
        </Fact>
      ) : null}
      {group && group.total > 1 ? (
        <Fact label={copy.sameRequest}>
          <Link className="min-w-0 break-words hover:underline" href={`/tasks/${group.id}`}>
            {fill(copy.groupProgress, { done: group.done, total: group.total })}
          </Link>
        </Fact>
      ) : null}
    </dl>
  );
}

interface Props {
  /** Then what it says on top is the name of the dialog. */
  isInDialog?: boolean;
  orpc: BusabaseQueryUtils;
  task: TaskDetailVO;
}

/**
 * One task, as a page or over the calendar. What it says and what was said about
 * it run down one column; how it stands, what to press and who is in it are
 * beside that, or right under the title where there is no room. What changes a
 * fact stands beside that fact; the menu has only what is rare or cannot be undone.
 */
export function TaskDetails({ isInDialog = false, orpc, task }: Props) {
  const { copy } = useTaskCopy();
  const actions = useTaskActions(orpc, task.id);
  const { complete, dialog } = useCompleteTask(task, actions);
  const [reopening, setReopening] = useState(false);
  const [asking, setAsking] = useState<"next" | "instead" | null>(null);
  const firstDay = useAddFirstDay(task);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useMarkTaskSeen(orpc, task, true);

  const { finishesToo, passesOn } = taskButtonsOf(task, true);
  const explanation = explainTaskState(task, copy);
  const isReopening = reopening && isTaskClosed(task);
  const Title = isInDialog ? DialogTitle : "h1";

  return (
    <article className="@container/task" data-task-card={task.id}>
      <div className="grid gap-x-10 gap-y-5 @3xl/task:grid-cols-[minmax(0,1fr)_17rem] @3xl/task:grid-rows-[auto_1fr]">
        <Title className="min-w-0 break-words font-semibold text-xl leading-8">{task.title}</Title>

        <aside className="grid min-w-0 content-start gap-4 rounded-lg border border-border/70 bg-card p-4 @3xl/task:sticky @3xl/task:top-5 @3xl/task:col-start-2 @3xl/task:row-span-2 @3xl/task:row-start-1 @3xl/task:self-start">
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <TaskStateChip task={task} />
              <TaskMenu
                actions={actions}
                hidesHandOver
                onComplete={!finishesToo && canFinishInMenu(task) ? complete : undefined}
                orpc={orpc}
                task={task}
              />
            </div>
            {explanation ? (
              <p className="whitespace-pre-wrap break-words text-muted-foreground text-sm leading-6">
                {explanation}
              </p>
            ) : null}
          </div>
          <TaskButtons
            actions={actions}
            className="flex flex-wrap gap-2 *:flex-1 @lg/task:*:flex-none @3xl/task:*:flex-1"
            complete={complete}
            isOpen
            isReopening={isReopening}
            onPassOn={() => setAsking("next")}
            onReopen={() => setReopening(true)}
            task={task}
          />
          <Facts
            due={<TaskDue actions={actions} adding={firstDay.adding} isLabelled task={task} />}
            onAddFirstDay={
              task.permissions.edit && firstDay.canAdd && !firstDay.adding
                ? firstDay.add
                : undefined
            }
            onHandOver={
              task.permissions.reassign && !passesOn ? () => setAsking("instead") : undefined
            }
            task={task}
          />
          {task.visibility === "involved" ? (
            <p className="flex gap-1.5 text-muted-foreground text-xs leading-5">
              <Lock aria-hidden className="mt-1 shrink-0" size={12} />
              {copy.locked}
            </p>
          ) : null}
        </aside>

        <div className="grid min-w-0 content-start gap-6">
          {task.drafts.length > 0 ? (
            <div className="grid gap-3">
              <TaskDrafts task={task} />
            </div>
          ) : null}
          <TaskBrief brief={task.brief} className="gap-5" />
          <section className="border-border/60 border-t pt-5">
            <h2 className="mb-2 font-semibold text-sm">{copy.history}</h2>
            <TaskTimeline orpc={orpc} task={task} />
            {isReopening ? (
              <div className="mt-3">
                <TaskReopenForm actions={actions} onDone={() => setReopening(false)} />
              </div>
            ) : task.permissions.comment ? (
              <TaskComposer inputRef={inputRef} isPage orpc={orpc} task={task} />
            ) : null}
          </section>
        </div>
      </div>
      {asking ? (
        <HandOverDialog
          actions={actions}
          isNext={asking === "next"}
          onClose={() => setAsking(null)}
          orpc={orpc}
          task={task}
        />
      ) : null}
      {dialog}
    </article>
  );
}
