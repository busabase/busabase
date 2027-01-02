"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { type ComponentProps, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { listFilterMessages } from "../../../i18n/list-filters";
import { PaginationNav } from "../../dashboard/components/pagination-nav";
import { formatUserRefLabel } from "../../dashboard/helpers/format";
import { PeopleInText } from "../../people/components/person-name";
import { markPeople } from "../../people/utils/people-in-text";
import { useTaskCopy } from "../hooks/use-task-copy";
import type { TaskStatusFilter } from "../hooks/use-task-filters";
import { fill } from "../utils/task-view";
import { Folded, LoadingRows, LoadProblem, Section, useStayOnPage } from "./task-page-parts";
import { TaskRow } from "./task-row";

export const PAGE_SIZE = 20;

interface PageProps {
  orpc: BusabaseQueryUtils;
}

export function Rows({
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
export function PagedRows({
  empty,
  filter,
  heading,
  orpc,
}: PageProps & {
  /** Said when there are none, where "no match" would be the wrong words. */
  empty?: string;
  filter: ListTasksInput;
  heading?: string;
}) {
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
  if (total === 0) return <p className="text-muted-foreground text-sm">{empty ?? copy.noMatch}</p>;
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

/** What one person has to do, and below it whatever else they have a part in. */
export function PersonTasks({
  orpc,
  personId,
  status,
}: PageProps & { personId: string; status: TaskStatusFilter | null }) {
  const messages = useCoreI18n();
  const { copy, locale } = useTaskCopy();
  const words = listFilterMessages[locale];
  const { data: people } = useQuery(orpc.spaces.members.queryOptions());
  const person = people?.find(({ id }) => id === personId) ?? null;
  const said = markPeople((user) => formatUserRefLabel(user, personId, messages));
  const theirTurn = said.split(fill(words.theirTurn, { name: said.nameOf(person) }));
  const name = formatUserRefLabel(person, personId, messages);
  const filters = {
    turn: { person: personId, view: "assigned" },
    part: { person: personId },
    closed: { person: personId, status: "closed" },
  } as const satisfies Record<string, ListTasksInput>;
  const useTotal = (filter: ListTasksInput) =>
    useQuery(orpc.tasks.list.queryOptions({ input: { ...filter, pageSize: 1 } })).data?.total ?? 0;
  const turn = useTotal(filters.turn);
  const part = useTotal(filters.part);
  const closed = useTotal(filters.closed);

  if (status === "closed") return <PagedRows filter={filters.closed} orpc={orpc} />;
  return (
    <>
      <Section count={turn} name="person" title={<PeopleInText parts={theirTurn} />}>
        <PagedRows filter={filters.turn} orpc={orpc} />
      </Section>
      {part > turn ? (
        <Folded count={part} name="person-part" title={fill(words.theirPart, { name })}>
          <PagedRows filter={filters.part} orpc={orpc} />
        </Folded>
      ) : null}
      {closed > 0 && status === null ? (
        <Folded count={closed} name="closed" title={copy.finished}>
          <PagedRows filter={filters.closed} orpc={orpc} />
        </Folded>
      ) : null}
    </>
  );
}
