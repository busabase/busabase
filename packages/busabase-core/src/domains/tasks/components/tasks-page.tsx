"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";
import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { ListTodo, Plus } from "lucide-react";
import { type ComponentProps, useDeferredValue, useState } from "react";
import { PaginationNav } from "../../dashboard/components/pagination-nav";
import { BackLink, EmptyState } from "../../dashboard/components/primitives";
import {
  PersonalTaskDialog,
  PersonalTaskRow,
  PersonalTasksPage,
  toPersonalEntry,
} from "../../personal-tasks/components/personal-tasks-page";
import { useRefreshTasks } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskLayout } from "../hooks/use-task-layout";
import { fill, isTaskGroupId, sortIntoSections } from "../utils/task-view";
import { NewTaskDialog } from "./new-task-dialog";
import { TaskById } from "./task-by-id";
import { TaskCalendarPage } from "./task-calendar-page";
import { TaskDialog } from "./task-dialog";
import {
  Folded,
  Frame,
  LayoutSwitch,
  LoadingRows,
  LoadProblem,
  Section,
  TaskTabs,
  useStayOnPage,
} from "./task-page-parts";
import { TaskRow } from "./task-row";

/** One person rarely has more open; whoever does finds the rest by searching. */
const MY_TASKS = 100;
const PAGE_SIZE = 20;

interface PageProps {
  orpc: BusabaseQueryUtils;
}

/** `/tasks`, `/tasks/personal`, `/tasks/<task>` and `/tasks/<everything asked for in one go>`. */
export function TasksView({ id, orpc }: PageProps & { id: string | null }) {
  if (!id) return <TasksPage orpc={orpc} />;
  if (id === "personal") return <PersonalTasksPage orpc={orpc} />;
  return isTaskGroupId(id) ? (
    <TaskGroupPage groupId={id} orpc={orpc} />
  ) : (
    <TaskPage key={id} orpc={orpc} taskId={id} />
  );
}

function Rows({
  tasks,
  ...row
}: Omit<ComponentProps<typeof TaskRow>, "task"> & { tasks: readonly TaskVO[] }) {
  return (
    <ul className="grid gap-2">
      {tasks.map((task) => (
        <TaskRow key={task.id} task={task} {...row} />
      ))}
    </ul>
  );
}

/** Rows a page at a time. */
function PagedRows({
  filter,
  heading,
  orpc,
}: PageProps & { filter: ListTasksInput; heading?: string }) {
  const { copy } = useTaskCopy();
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...orpc.tasks.list.queryOptions({ input: { ...filter, page, pageSize: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });
  const totalPages = Math.ceil((query.data?.total ?? 0) / PAGE_SIZE);
  useStayOnPage(page, totalPages, setPage);
  if (query.isPending) return <LoadingRows />;
  if (query.isError) {
    return <LoadProblem error={query.error} onRetry={() => void query.refetch()} />;
  }
  const { items, total } = query.data;
  if (total === 0) return <p className="text-muted-foreground text-sm">{copy.noMatch}</p>;
  return (
    <div className="grid gap-3">
      <Rows heading={heading} orpc={orpc} tasks={items} />
      {totalPages > 1 ? (
        <PaginationNav
          ariaLabel={copy.title}
          disabled={query.isFetching}
          onPageChange={setPage}
          page={page}
          totalPages={totalPages}
        />
      ) : null}
    </div>
  );
}

function TasksPage({ orpc }: PageProps) {
  const { copy } = useTaskCopy();
  const isCalendar = useTaskLayout() === "calendar";
  const [isAsking, setIsAsking] = useState(false);
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const mine = useQuery(
    orpc.tasks.list.queryOptions({ input: { person: "me", pageSize: MY_TASKS } }),
  );
  const nobody = useQuery(
    orpc.tasks.list.queryOptions({ input: { view: "unassigned", pageSize: PAGE_SIZE } }),
  );
  // Only how many there are: the rows are read when somebody opens the section.
  const others = useQuery(orpc.tasks.list.queryOptions({ input: { view: "others", pageSize: 1 } }));
  const closed = useQuery(
    orpc.tasks.list.queryOptions({ input: { status: "closed", pageSize: 1 } }),
  );
  const { needed, waiting, working } = sortIntoSections(mine.data?.items ?? []);
  const isEmpty = [mine, nobody, others, closed].every(({ data }) => data?.total === 0);
  const askButton = (
    <Button data-ask-somebody="" onClick={() => setIsAsking(true)} size="sm" type="button">
      <Plus className="size-3.5" />
      {copy.newTask}
    </Button>
  );

  return (
    <Frame wide={isCalendar}>
      {/* The top bar shows the same word already. */}
      <h1 className="sr-only">{copy.title}</h1>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <TaskTabs active="space" orpc={orpc} />
        {isEmpty && !isCalendar ? null : (
          <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
            <LayoutSwitch path="/tasks" />
            <Input
              aria-label={copy.search}
              className="h-9 w-48 min-w-0 max-sm:flex-1"
              onChange={(event) => setSearch(event.target.value)}
              placeholder={copy.search}
              type="search"
              value={search}
            />
            {askButton}
          </div>
        )}
        <p className="w-full text-muted-foreground text-sm">
          {isCalendar ? copy.calendarIntro : copy.intro}
        </p>
      </header>

      {query ? (
        <PagedRows filter={{ query, status: "all" }} key={query} orpc={orpc} />
      ) : mine.isPending ? (
        <LoadingRows />
      ) : mine.isError ? (
        <LoadProblem error={mine.error} onRetry={() => void mine.refetch()} />
      ) : isEmpty && !isCalendar ? (
        <EmptyState
          action={askButton}
          body={copy.emptyBody}
          icon={ListTodo}
          title={copy.emptyTitle}
        />
      ) : isCalendar ? (
        <SpaceTaskCalendar orpc={orpc} />
      ) : (
        <>
          <Section count={needed.length} name="needed" title={copy.needsYou}>
            {needed.length > 0 ? (
              <Rows heading={copy.needsYou} orpc={orpc} tasks={needed} />
            ) : (
              <p className="text-muted-foreground text-sm">{copy.nothingWaiting}</p>
            )}
          </Section>
          {working.length > 0 ? (
            <Section count={working.length} name="working" title={copy.yours}>
              <Rows heading={copy.yours} orpc={orpc} tasks={working} />
            </Section>
          ) : null}
          {waiting.length > 0 ? (
            <Section count={waiting.length} name="waiting" title={copy.youWait}>
              <Rows orpc={orpc} tasks={waiting} />
            </Section>
          ) : null}
          {nobody.data?.total ? (
            <Section count={nobody.data.total} name="nobody" title={copy.nobody}>
              <PagedRows filter={{ view: "unassigned" }} heading={copy.unassigned} orpc={orpc} />
            </Section>
          ) : null}
          {others.data?.total ? (
            <Folded count={others.data.total} name="others" title={copy.others}>
              <PagedRows filter={{ view: "others" }} orpc={orpc} />
            </Folded>
          ) : null}
          {closed.data?.total ? (
            <Folded count={closed.data.total} name="closed" title={copy.finished}>
              <PagedRows filter={{ status: "closed" }} orpc={orpc} />
            </Folded>
          ) : null}
        </>
      )}
      {isAsking ? <NewTaskDialog onClose={() => setIsAsking(false)} orpc={orpc} /> : null}
    </Frame>
  );
}

type AnyTask = TaskVO | PersonalTaskVO;
const isPersonal = (task: AnyTask): task is PersonalTaskVO => !("you" in task);
const PERSONAL_TASK_ID = /^ptk/;

/**
 * Open tasks on their days: everything the reader has to do with, also what they
 * wrote down for themselves, or the tasks of everybody in the space.
 */
function SpaceTaskCalendar({ orpc }: PageProps) {
  const { copy } = useTaskCopy();
  const refresh = useRefreshTasks(orpc);
  const [isEverybody, setIsEverybody] = useState(false);
  const whose = isEverybody ? {} : { person: "me" };
  return (
    <TaskCalendarPage<AnyTask>
      onMove={async (task, change) => {
        try {
          await (isPersonal(task)
            ? orpc.personalTasks.update.call({ personalTaskId: task.id, ...change })
            : orpc.tasks.update.call({ taskId: task.id, ...change }));
        } finally {
          await refresh();
        }
      }}
      queryKey={[...orpc.tasks.key(), whose]}
      read={async (input) => {
        const [space, personal] = await Promise.all([
          orpc.tasks.list.call({ ...whose, ...input }),
          // Never among everybody's: nobody but the reader is to know that they are there.
          // Theirs is an addition: without it the rest is still there.
          isEverybody ? null : orpc.personalTasks.list.call(input).catch(() => "unread" as const),
        ]);
        if (personal === "unread") return { ...space, isPartly: true };
        return {
          ...space,
          items: [...space.items, ...(personal?.items ?? [])],
          total: space.total + (personal?.total ?? 0),
        };
      }}
      renderOpened={({ task, ...opened }) =>
        task ? (
          isPersonal(task) ? (
            <PersonalTaskDialog {...opened} orpc={orpc} task={task} />
          ) : (
            <TaskDialog {...opened} orpc={orpc} title={task.title} />
          )
        ) : PERSONAL_TASK_ID.test(opened.id) ? (
          <PersonalTaskDialog {...opened} orpc={orpc} task={null} />
        ) : (
          <TaskDialog {...opened} orpc={orpc} />
        )
      }
      renderRow={(task, onOpen) =>
        isPersonal(task) ? (
          <PersonalTaskRow isAmongOthers key={task.id} orpc={orpc} task={task} />
        ) : (
          <TaskRow key={task.id} onOpen={onOpen} orpc={orpc} task={task} />
        )
      }
      toEntry={(task) => {
        if (isPersonal(task)) return { ...toPersonalEntry(task), isPersonal: true };
        const { assignee, dueDate, href, id, overdue, permissions, startDate, title, you } = task;
        return {
          id,
          title,
          startDate,
          dueDate,
          overdue,
          href,
          canMove: permissions.edit,
          tone: you.assignee ? "yours" : assignee ? "others" : "nobody",
          // Their own are coloured already.
          person: isEverybody && !you.assignee ? assignee : null,
        };
      }}
    >
      <fieldset className="flex items-center gap-1">
        <legend className="sr-only">{copy.calendarWhose}</legend>
        {[false, true].map((everybody) => (
          <button
            aria-pressed={everybody === isEverybody}
            className={`h-8 rounded-md px-2.5 text-xs transition-colors ${
              everybody === isEverybody
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
            key={String(everybody)}
            onClick={() => setIsEverybody(everybody)}
            type="button"
          >
            {everybody ? copy.calendarEverybody : copy.calendarYours}
          </button>
        ))}
      </fieldset>
    </TaskCalendarPage>
  );
}

function TaskGroupPage({ groupId, orpc }: PageProps & { groupId: string }) {
  const { copy } = useTaskCopy();
  const query = useQuery(
    orpc.tasks.list.queryOptions({ input: { groupId, status: "all", pageSize: MY_TASKS } }),
  );
  const group = query.data?.items[0]?.group;
  return (
    <Frame>
      <BackLink href="/tasks" label={copy.allTasks} />
      {query.isPending ? (
        <LoadingRows />
      ) : query.isError ? (
        <LoadProblem error={query.error} onRetry={() => void query.refetch()} />
      ) : group ? (
        <>
          <header>
            <h1 className="font-semibold text-lg">{group.title ?? query.data.items[0]?.title}</h1>
            <p className="text-muted-foreground text-sm">
              {fill(copy.groupProgress, { done: group.done, total: group.total })}
            </p>
          </header>
          <Rows hideGroup orpc={orpc} tasks={query.data.items} />
        </>
      ) : (
        <EmptyState body={copy.notFoundBody} icon={ListTodo} title={copy.notFound} />
      )}
    </Frame>
  );
}

function TaskPage({ orpc, taskId }: PageProps & { taskId: string }) {
  const { copy } = useTaskCopy();
  return (
    <Frame wide>
      <BackLink href="/tasks" label={copy.allTasks} />
      <TaskById orpc={orpc} taskId={taskId} />
    </Frame>
  );
}
