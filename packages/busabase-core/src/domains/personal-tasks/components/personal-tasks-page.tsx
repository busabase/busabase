"use client";

import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  PersonalTaskVO,
  UpdatePersonalTaskInput,
} from "busabase-contract/domains/personal-tasks/types";
import { MAX_TASK_TITLE_CHARS } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { DialogTitle } from "kui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { Input } from "kui/input";
import { AlarmClock, Bot, MoreHorizontal } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { newCommentIdempotencyKey } from "../../../logic/comment-mentions";
import { useAgentIntegrationTarget } from "../../dashboard/agent-integration-context";
import { DayTimePicker } from "../../dashboard/components/day-time-picker";
import { PaginationNav } from "../../dashboard/components/pagination-nav";
import { ConfirmActionDialog, EmptyState } from "../../dashboard/components/primitives";
import { RichText } from "../../dashboard/components/rich-text";
import { DaysPicker, useAddFirstDay } from "../../tasks/components/days-picker";
import { NewTaskDialog } from "../../tasks/components/new-task-dialog";
import type { TaskContent } from "../../tasks/components/person-picker";
import type { CalendarEntry } from "../../tasks/components/task-calendar";
import { TaskCalendarPage } from "../../tasks/components/task-calendar-page";
import { DialogFrame } from "../../tasks/components/task-dialog";
import {
  Folded,
  Frame,
  LayoutSwitch,
  LoadingRows,
  LoadProblem,
  Section,
  TaskTabs,
  useStayOnPage,
} from "../../tasks/components/task-page-parts";
import { TaskProblem } from "../../tasks/components/task-parts";
import { useKept } from "../../tasks/hooks/use-kept";
import type { Opened } from "../../tasks/hooks/use-opened-task";
import { localTimeZone, useRefreshTasks } from "../../tasks/hooks/use-task-actions";
import { useTaskCopy } from "../../tasks/hooks/use-task-copy";
import { useTaskLayout } from "../../tasks/hooks/use-task-layout";
import { daysChange } from "../../tasks/utils/task-days";
import { describeDay, fill, localDay } from "../../tasks/utils/task-view";
import { describePersonalLink, willRemind } from "../utils/personal-view";

/** One person rarely writes down more; the oldest days are on top anyway. */
const MOST = 100;
const PAGE_SIZE = 20;

interface PageProps {
  orpc: BusabaseQueryUtils;
}

interface RowProps extends PageProps {
  task: PersonalTaskVO;
}

type Change = Omit<UpdatePersonalTaskInput, "personalTaskId">;

/** One person's own server: no accounts, no mail, and nobody to hand anything to. */
const useIsAlone = (): boolean => useAgentIntegrationTarget()?.edition === "desktop";

/** `/tasks/personal`: what the reader wrote down for themselves. Nobody else sees any of it. */
export function PersonalTasksPage({ orpc }: PageProps) {
  const { copy } = useTaskCopy();
  const isAlone = useIsAlone();
  const isCalendar = useTaskLayout() === "calendar";
  const open = useQuery(orpc.personalTasks.list.queryOptions({ input: { pageSize: MOST } }));
  // Only how many there are: the rows are read when somebody opens the section.
  const done = useQuery(
    orpc.personalTasks.list.queryOptions({ input: { status: "done", pageSize: 1 } }),
  );
  const tasks = open.data?.items ?? [];
  const sections = [
    { name: "soon", title: copy.personalSoon, tasks: tasks.filter(willRemind) },
    {
      name: "later",
      title: copy.personalLater,
      tasks: tasks.filter((task) => !willRemind(task)),
    },
  ].filter((section) => section.tasks.length > 0);

  return (
    <Frame wide={isCalendar}>
      <h1 className="sr-only">{copy.tabPersonal}</h1>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <TaskTabs active="personal" orpc={orpc} />
        {tasks.length > 0 ? <LayoutSwitch path="/tasks/personal" /> : null}
        <p className="w-full text-muted-foreground text-sm">
          {isAlone ? copy.personalIntroAlone : copy.personalIntro}
        </p>
      </header>
      {open.isPending ? (
        <LoadingRows />
      ) : open.isError ? (
        <LoadProblem error={open.error} onRetry={() => void open.refetch()} />
      ) : (
        <>
          <QuickAdd orpc={orpc} />
          {isCalendar && tasks.length > 0 ? (
            <PersonalTaskCalendar orpc={orpc} />
          ) : (
            sections.map((section) => (
              <Section
                count={section.tasks.length}
                key={section.name}
                name={section.name}
                title={section.title}
              >
                <ul className="grid gap-2">
                  {section.tasks.map((task) => (
                    <PersonalTaskRow key={task.id} orpc={orpc} task={task} />
                  ))}
                </ul>
              </Section>
            ))
          )}
          {sections.length === 0 ? (
            <EmptyState
              body={isAlone ? copy.personalEmptyAlone : copy.personalEmptyBody}
              icon={AlarmClock}
              title={copy.personalEmpty}
            />
          ) : null}
          {done.data?.total ? (
            <Folded count={done.data.total} name="closed" title={copy.finished}>
              <FinishedRows orpc={orpc} />
            </Folded>
          ) : null}
        </>
      )}
    </Frame>
  );
}

export const toPersonalEntry = ({
  dueDate,
  id,
  overdue,
  startDate,
  title,
}: PersonalTaskVO): CalendarEntry => ({
  id,
  title,
  startDate,
  dueDate,
  overdue,
  canMove: true,
  tone: "yours",
});

function PersonalTaskCalendar({ orpc }: PageProps) {
  const refresh = useRefreshTasks(orpc);
  return (
    <TaskCalendarPage
      onMove={async ({ id: personalTaskId }, change) => {
        try {
          await orpc.personalTasks.update.call({ personalTaskId, ...change });
        } finally {
          await refresh();
        }
      }}
      queryKey={orpc.personalTasks.key()}
      read={(input) => orpc.personalTasks.list.call(input)}
      renderOpened={(opened) => <PersonalTaskDialog {...opened} orpc={orpc} />}
      renderRow={(task) => <PersonalTaskRow key={task.id} orpc={orpc} task={task} />}
      toEntry={toPersonalEntry}
    />
  );
}

/** It has no page of its own: its row says everything, and changes it. */
export function PersonalTaskDialog({
  id,
  isGone,
  isOpen,
  onClose,
  orpc,
  task,
}: Opened<PersonalTaskVO> & PageProps) {
  const { copy } = useTaskCopy();
  // On a day that the page does not show, it is still there and says so.
  const all = useQuery({
    ...orpc.personalTasks.list.queryOptions({ input: { pageSize: MOST } }),
    enabled: isOpen,
  });
  const found = isOpen ? (task ?? all.data?.items.find((one) => one.id === id)) : null;
  // Once it is done there is nothing left to show.
  const isOver = isGone && !found && !all.isFetching;
  useEffect(() => {
    if (isOver) onClose();
  }, [isOver, onClose]);
  const kept = useKept(found);
  if (kept?.id !== id) return null;
  return (
    <DialogFrame
      className="max-w-2xl"
      id={id}
      isOpen={isOpen}
      kind={copy.calendarPersonal}
      onClose={onClose}
    >
      <DialogTitle className="sr-only">{kept.title}</DialogTitle>
      <ul className="grid">
        <PersonalTaskRow isAlone orpc={orpc} task={kept} />
      </ul>
    </DialogFrame>
  );
}

/** What and which day, in one line. Today unless they say otherwise. */
function QuickAdd({ orpc }: PageProps) {
  const { copy, locale, whyFailed } = useTaskCopy();
  const refresh = useRefreshTasks(orpc);
  const fieldId = useId();
  const today = localDay(new Date());
  const [title, setTitle] = useState("");
  // Undefined is "not chosen", so that a page left open overnight still means today.
  const [chosen, setChosen] = useState<string | null | undefined>();
  const day = chosen === undefined ? today : chosen;
  // The same line sent again must not be written down twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);
  const create = useMutation({
    mutationFn: async () => {
      const task = { title: title.trim(), dueDate: day };
      const content = JSON.stringify(task);
      if (attempt.current?.content !== content) {
        attempt.current = { content, key: newCommentIdempotencyKey() };
      }
      return orpc.personalTasks.create.call({
        ...task,
        timeZone: localTimeZone(),
        idempotencyKey: attempt.current.key,
      });
    },
    onSuccess: async () => {
      attempt.current = null;
      setTitle("");
      setChosen(undefined);
      await refresh();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() && !create.isPending) create.mutate();
  };
  return (
    <div className="grid gap-2">
      <form className="flex flex-wrap items-center gap-2" data-personal-add="" onSubmit={submit}>
        <Input
          aria-label={copy.personalWhat}
          autoComplete="off"
          className="h-9 min-w-56 flex-1"
          maxLength={MAX_TASK_TITLE_CHARS}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={copy.personalWhat}
          value={title}
        />
        <DayTimePicker
          ariaLabel={copy.personalDay}
          className="h-9 w-36 rounded-md border border-border/70 px-3 text-sm"
          day={day ?? ""}
          id={`${fieldId}-day`}
          includeTime={false}
          minDay={today}
          onClear={() => setChosen(null)}
          onPick={setChosen}
          text={day ? describeDay(day, locale, new Date()) : null}
          time=""
        />
        <Button disabled={!title.trim() || create.isPending} size="sm" type="submit">
          {day ? copy.personalAdd : copy.personalKeep}
        </Button>
      </form>
      {create.error ? <TaskProblem>{whyFailed(create.error)}</TaskProblem> : null}
    </div>
  );
}

function usePersonalTask(orpc: BusabaseQueryUtils, personalTaskId: string) {
  const onSettled = useRefreshTasks(orpc);
  const change = useMutation({
    mutationFn: (wanted: Change) => orpc.personalTasks.update.call({ personalTaskId, ...wanted }),
    onSettled,
  });
  const remove = useMutation({
    mutationFn: () => orpc.personalTasks.remove.call({ personalTaskId }),
    onSettled,
  });
  return {
    change,
    remove,
    error: change.error ?? remove.error,
    isPending: change.isPending || remove.isPending,
  };
}

export function PersonalTaskRow({
  isAlone = false,
  isAmongOthers = false,
  orpc,
  task,
}: RowProps & {
  /** Nothing else is around it, so it needs no frame. */
  isAlone?: boolean;
  /** Beside tasks that others see as well: then it says that this one is not. */
  isAmongOthers?: boolean;
}) {
  const { copy, whyFailed } = useTaskCopy();
  const firstDay = useAddFirstDay(task);
  const hasNobodyElse = useIsAlone();
  const fieldId = useId();
  const { change, error, isPending, remove } = usePersonalTask(orpc, task.id);
  const [doing, setDoing] = useState<"rewording" | "handing-over" | "deleting" | null>(null);
  const stop = () => setDoing(null);
  const words = useRef<HTMLInputElement>(null);
  const Icon = task.via ? Bot : AlarmClock;

  return (
    <li
      className={`grid gap-2 ${isAlone ? "" : "rounded-lg border border-border/70 bg-card px-4 py-3"}`}
      data-personal-task={task.id}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
        >
          <Icon size={16} />
        </span>
        <div className="min-w-48 flex-1">
          {doing === "rewording" ? (
            <RewordForm
              field={words}
              onCancel={stop}
              onSave={(title) => {
                if (title !== task.title) change.mutate({ title });
                stop();
              }}
              title={task.title}
            />
          ) : (
            <p className="break-words font-medium text-sm leading-6">{task.title}</p>
          )}
          <PersonalMeta isAmongOthers={isAmongOthers} task={task} />
          {task.note ? (
            <RichText className="text-muted-foreground text-xs leading-5">{task.note}</RichText>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-2 max-sm:w-full max-sm:pl-11">
          <DaysPicker
            adding={firstDay.adding}
            className={`h-8 rounded-md px-2 text-xs hover:bg-muted/60 ${
              task.overdue ? "text-rejected-strong dark:text-rejected-soft" : ""
            }`}
            days={task}
            disabled={isPending}
            id={`${fieldId}-day`}
            label={copy.changeDay}
            onChange={(days) => change.mutate(daysChange(task, days, localTimeZone()))}
          />
          <Button
            className="max-sm:ml-auto"
            disabled={isPending}
            onClick={() => change.mutate({ done: true })}
            size="sm"
            type="button"
            variant="outline"
          >
            {copy.complete}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={copy.more}
                className="shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                type="button"
              >
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                firstDay.menu.onCloseAutoFocus(event);
                // A closing menu takes the cursor back, and leaving the box closes the box.
                if (!words.current) return;
                event.preventDefault();
                words.current.focus();
              }}
            >
              {hasNobodyElse ? null : (
                <DropdownMenuItem onSelect={() => setDoing("handing-over")}>
                  {copy.personalHandOver}
                </DropdownMenuItem>
              )}
              {firstDay.canAdd ? (
                <DropdownMenuItem onSelect={firstDay.menu.onSelect}>
                  {copy.addFirstDay}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={() => setDoing("rewording")}>
                {copy.personalChange}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDoing("deleting")} variant="destructive">
                {copy.personalDelete}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {error ? <TaskProblem>{whyFailed(error)}</TaskProblem> : null}
      <ConfirmActionDialog
        body={copy.personalDeleteBody}
        confirmLabel={copy.personalDelete}
        onCancel={stop}
        onConfirm={() => remove.mutate(undefined, { onSettled: stop })}
        open={doing === "deleting"}
        pending={isPending}
        title={`${copy.personalDelete}: ${task.title}`}
      />
      {doing === "handing-over" ? <HandToSomebody onClose={stop} orpc={orpc} task={task} /> : null}
    </li>
  );
}

/** It becomes a task of the open space, and then others can read it. The dialog says so. */
function HandToSomebody({
  onClose,
  orpc,
  task: { dueDate, id, link, note, startDate, title },
}: RowProps & { onClose: () => void }) {
  const { copy } = useTaskCopy();
  const space = useAgentIntegrationTarget()?.targetSpaceName;
  const isHere = link?.href?.startsWith("/") ?? false;
  const content: TaskContent | null =
    link && isHere && link.type !== "task"
      ? {
          name: link.name,
          ...(link.type === "record" ? { recordId: link.id } : { nodeId: link.id, recordId: null }),
        }
      : null;
  return (
    <NewTaskDialog
      content={content}
      hint={space ? fill(copy.personalSpace, { space }) : undefined}
      initial={{
        title,
        materials: note ?? "",
        ...(dueDate && dueDate >= localDay(new Date())
          ? { dueDate, startDate }
          : { dueDate: null, startDate: null }),
      }}
      onClose={onClose}
      orpc={orpc}
      personalTaskId={id}
    />
  );
}

function RewordForm({
  field,
  onCancel,
  onSave,
  title,
}: {
  field: RefObject<HTMLInputElement | null>;
  onCancel: () => void;
  onSave: (title: string) => void;
  title: string;
}) {
  const { copy } = useTaskCopy();
  const [words, setWords] = useState(title);
  // Leaving the box saves, and the box is also left when Enter or Escape closes it.
  const isDecided = useRef(false);
  const decide = (save: boolean) => {
    if (isDecided.current) return;
    isDecided.current = true;
    if (save && words.trim()) onSave(words.trim());
    else onCancel();
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        decide(true);
      }}
    >
      <Input
        aria-label={copy.personalChange}
        className="h-8"
        data-field-escape=""
        maxLength={MAX_TASK_TITLE_CHARS}
        onBlur={() => decide(true)}
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") decide(false);
        }}
        ref={field}
        value={words}
      />
    </form>
  );
}

/** "Claude wrote it down for you · When “Website prices” is finished" */
function PersonalMeta({ isAmongOthers, task }: { isAmongOthers: boolean; task: PersonalTaskVO }) {
  const { copy } = useTaskCopy();
  const about = describePersonalLink(task, copy);
  const href = task.link?.href;
  if (!task.via && !about && !isAmongOthers) return null;
  const className = "min-w-0 truncate hover:text-foreground hover:underline";
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs leading-5">
      {isAmongOthers ? <span>{copy.calendarPersonal}</span> : null}
      {isAmongOthers && (task.via || about) ? <span aria-hidden>·</span> : null}
      {task.via ? <span>{fill(copy.personalVia, { agent: task.via })}</span> : null}
      {task.via && about ? <span aria-hidden>·</span> : null}
      {!about ? null : !href ? (
        <span className="min-w-0 truncate">{about}</span>
      ) : href.startsWith("/") ? (
        <Link className={className} href={href}>
          {about}
        </Link>
      ) : (
        <a className={className} href={href}>
          {about}
        </a>
      )}
    </p>
  );
}

function FinishedRows({ orpc }: PageProps) {
  const { copy } = useTaskCopy();
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...orpc.personalTasks.list.queryOptions({
      input: { status: "done", page, pageSize: PAGE_SIZE },
    }),
    placeholderData: keepPreviousData,
  });
  const totalPages = Math.ceil((query.data?.total ?? 0) / PAGE_SIZE);
  useStayOnPage(page, totalPages, setPage);
  if (query.isPending) return <LoadingRows />;
  if (query.isError) {
    return <LoadProblem error={query.error} onRetry={() => void query.refetch()} />;
  }
  return (
    <div className="grid gap-3">
      <ul className="grid gap-2">
        {query.data.items.map((task) => (
          <FinishedRow key={task.id} orpc={orpc} task={task} />
        ))}
      </ul>
      {totalPages > 1 ? (
        <PaginationNav
          ariaLabel={copy.finished}
          disabled={query.isFetching}
          onPageChange={setPage}
          page={page}
          totalPages={totalPages}
        />
      ) : null}
    </div>
  );
}

function FinishedRow({ orpc, task }: RowProps) {
  const { copy, locale, whyFailed } = useTaskCopy();
  const { change, error, isPending } = usePersonalTask(orpc, task.id);
  const day = task.doneAt && localDay(new Date(task.doneAt));
  return (
    <li
      className="grid gap-2 rounded-lg border border-border/70 bg-card px-4 py-2.5"
      data-personal-task={task.id}
    >
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-48 flex-1 break-words text-muted-foreground text-sm">{task.title}</p>
        {day ? (
          <span className="text-muted-foreground text-xs">
            {fill(copy.personalFinishedOn, { day: describeDay(day, locale, new Date()) })}
          </span>
        ) : null}
        <Button
          disabled={isPending}
          onClick={() => change.mutate({ done: false })}
          size="sm"
          type="button"
          variant="ghost"
        >
          {copy.personalNotDone}
        </Button>
      </div>
      {error ? <TaskProblem>{whyFailed(error)}</TaskProblem> : null}
    </li>
  );
}
