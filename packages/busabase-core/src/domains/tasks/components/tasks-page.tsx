"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { Skeleton } from "kui/skeleton";
import { ChevronRight, ListTodo, Plus } from "lucide-react";
import { type ComponentProps, type ReactNode, useDeferredValue, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { PaginationNav } from "../../dashboard/components/pagination-nav";
import { BackLink, EmptyState } from "../../dashboard/components/primitives";
import { useTaskCopy } from "../hooks/use-task-copy";
import { fill, isTaskGroupId, sortIntoSections } from "../utils/task-view";
import { NewTaskDialog } from "./new-task-dialog";
import { TaskCard } from "./task-card";
import { TaskProblem } from "./task-parts";
import { TaskRow } from "./task-row";

/** One person rarely has more open; whoever does finds the rest by searching. */
const MY_TASKS = 100;
const PAGE_SIZE = 20;

interface PageProps {
  orpc: BusabaseQueryUtils;
}

/** `/tasks`, `/tasks/<task>` and `/tasks/<everything asked for in one go>`. */
export function TasksView({ id, orpc }: PageProps & { id: string | null }) {
  if (!id) return <TasksPage orpc={orpc} />;
  return isTaskGroupId(id) ? (
    <TaskGroupPage groupId={id} orpc={orpc} />
  ) : (
    <TaskPage key={id} orpc={orpc} taskId={id} />
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <section className="h-full min-h-0 overflow-y-auto" data-dashboard-scroll="tasks">
      <div className="mx-auto grid w-full max-w-4xl gap-5 px-4 py-5 md:px-6">{children}</div>
    </section>
  );
}

function LoadingRows() {
  const messages = useCoreI18n();
  return (
    <div aria-busy aria-label={messages.common.loadingPlain} className="grid gap-2" role="status">
      {["a", "b", "c"].map((key) => (
        <Skeleton className="h-16 w-full rounded-lg" key={key} />
      ))}
    </div>
  );
}

function LoadProblem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const messages = useCoreI18n();
  const { copy, whyFailed } = useTaskCopy();
  return (
    <TaskProblem>
      {whyFailed(error, copy.loadFailed)}{" "}
      <button className="underline underline-offset-2" onClick={onRetry} type="button">
        {messages.common.retry}
      </button>
    </TaskProblem>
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

function Section({
  children,
  count,
  name,
  title,
}: {
  children: ReactNode;
  count: number;
  name: string;
  title: string;
}) {
  return (
    <section className="grid gap-2" data-task-section={name}>
      <h2 className="flex items-baseline gap-2 font-semibold text-sm">
        {title}
        <span className="font-normal text-muted-foreground text-xs tabular-nums">{count}</span>
      </h2>
      {children}
    </section>
  );
}

/** Rows a page at a time. */
function PagedRows({ filter, orpc }: PageProps & { filter: ListTasksInput }) {
  const { copy } = useTaskCopy();
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...orpc.tasks.list.queryOptions({ input: { ...filter, page, pageSize: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });
  if (query.isPending) return <LoadingRows />;
  if (query.isError) {
    return <LoadProblem error={query.error} onRetry={() => void query.refetch()} />;
  }
  const { items, total } = query.data;
  if (total === 0) return <p className="text-muted-foreground text-sm">{copy.noMatch}</p>;
  const totalPages = Math.ceil(total / PAGE_SIZE);
  return (
    <div className="grid gap-3">
      <Rows orpc={orpc} tasks={items} />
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

/** Not the viewer's to do, so it is only a line until they want to look. */
function FoldedSection({
  count,
  filter,
  name,
  orpc,
  title,
}: PageProps & { count?: number; filter: ListTasksInput; name: string; title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="grid gap-2" data-task-section={name}>
      <h2>
        <button
          aria-expanded={open}
          className="flex w-full items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-4 py-2.5 text-left font-semibold text-sm transition-colors hover:bg-muted/50"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {title}
          {count === undefined ? null : (
            <span className="font-normal text-muted-foreground text-xs tabular-nums">{count}</span>
          )}
          <ChevronRight
            aria-hidden
            className={`ml-auto text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
            size={15}
          />
        </button>
      </h2>
      {open ? <PagedRows filter={filter} orpc={orpc} /> : null}
    </section>
  );
}

function TasksPage({ orpc }: PageProps) {
  const { copy } = useTaskCopy();
  const [isAsking, setIsAsking] = useState(false);
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const mine = useQuery(
    orpc.tasks.list.queryOptions({ input: { person: "me", pageSize: MY_TASKS } }),
  );
  // Only how many there are: the rows are read when somebody opens the section.
  const others = useQuery(orpc.tasks.list.queryOptions({ input: { view: "others", pageSize: 1 } }));
  const closed = useQuery(
    orpc.tasks.list.queryOptions({ input: { status: "closed", pageSize: 1 } }),
  );
  const { needed, waiting, working } = sortIntoSections(mine.data?.items ?? []);
  const isEmpty = mine.data?.total === 0 && others.data?.total === 0 && closed.data?.total === 0;
  const askButton = (
    <Button data-ask-somebody="" onClick={() => setIsAsking(true)} size="sm" type="button">
      <Plus className="size-3.5" />
      {copy.newTask}
    </Button>
  );

  return (
    <Frame>
      {/* The top bar shows the same word already. */}
      <h1 className="sr-only">{copy.title}</h1>
      <header className="flex flex-wrap items-center gap-3">
        <p className="min-w-64 flex-1 text-muted-foreground text-sm">{copy.intro}</p>
        {isEmpty ? null : (
          <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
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
      </header>

      {query ? (
        <PagedRows filter={{ query, status: "all" }} key={query} orpc={orpc} />
      ) : mine.isPending ? (
        <LoadingRows />
      ) : mine.isError ? (
        <LoadProblem error={mine.error} onRetry={() => void mine.refetch()} />
      ) : isEmpty ? (
        <EmptyState
          action={askButton}
          body={copy.emptyBody}
          icon={ListTodo}
          title={copy.emptyTitle}
        />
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
          {others.data?.total ? (
            <FoldedSection
              count={others.data.total}
              filter={{ view: "others" }}
              name="others"
              orpc={orpc}
              title={copy.others}
            />
          ) : null}
          {closed.data?.total ? (
            <FoldedSection
              count={closed.data.total}
              filter={{ status: "closed" }}
              name="closed"
              orpc={orpc}
              title={copy.finished}
            />
          ) : null}
        </>
      )}
      {isAsking ? <NewTaskDialog onClose={() => setIsAsking(false)} orpc={orpc} /> : null}
    </Frame>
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
  const query = useQuery({
    ...orpc.tasks.get.queryOptions({ input: { taskId } }),
    retry: false,
  });
  return (
    <Frame>
      <BackLink href="/tasks" label={copy.allTasks} />
      {query.data ? (
        <TaskCard asPage expanded orpc={orpc} task={query.data} />
      ) : query.isPending ? (
        <LoadingRows />
      ) : (query.error as { code?: string } | null)?.code === "NOT_FOUND" ? (
        <EmptyState body={copy.notFoundBody} icon={ListTodo} title={copy.notFound} />
      ) : (
        <LoadProblem error={query.error} onRetry={() => void query.refetch()} />
      )}
    </Frame>
  );
}
