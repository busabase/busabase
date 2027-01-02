"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Button } from "kui/button";
import { UserRoundX } from "lucide-react";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { ActivityRow } from "../../dashboard/components/activity";
import { UserAvatar } from "../../dashboard/components/identity";
import { EmptyState } from "../../dashboard/components/primitives";
import { buildActivityEventFromItem } from "../../dashboard/helpers/activity-events";
import { formatUserRefLabel } from "../../dashboard/helpers/format";
import { PagedRows } from "../../tasks/components/task-lists";
import { Frame, LoadingRows, LoadProblem, Section } from "../../tasks/components/task-page-parts";
import { useOpenTaskCount, usePeopleCopy, usePerson } from "../hooks/use-person";
import { describePlace, openTasksOf } from "../utils/describe-person";
import { AskButton } from "./person-card";

interface Props {
  id: string;
  orpc: BusabaseQueryUtils;
}

/** `/members/<id>`: who somebody is, what they have to do and what they changed last. */
export function PersonPage({ id, orpc }: Props) {
  const messages = useCoreI18n();
  const copy = usePeopleCopy();
  const { data: person, error, isPending, refetch } = usePerson(orpc, id);
  const openTasks = useOpenTaskCount(orpc, id);
  if (isPending) {
    return (
      <Frame>
        <LoadingRows />
      </Frame>
    );
  }
  if (!person) {
    const isNobody = (error as { code?: unknown } | null)?.code === "NOT_FOUND";
    return (
      <Frame>
        {isNobody ? (
          <EmptyState body={copy.notFoundBody} icon={UserRoundX} title={copy.notFound} />
        ) : (
          <LoadProblem error={error} onRetry={() => void refetch()} otherwise={copy.loadFailed} />
        )}
      </Frame>
    );
  }
  const place = describePlace(person, copy);
  return (
    <Frame>
      <header className="flex flex-wrap items-center gap-4">
        <UserAvatar className="size-14 text-xl!" fallbackId={id} user={person} />
        <div className="min-w-48 flex-1 text-muted-foreground text-sm">
          <h1 className="break-words font-semibold text-foreground text-xl leading-8">
            {formatUserRefLabel(person, id, messages)}
          </h1>
          {place ? <p className="break-words">{place}</p> : null}
          {person.email && person.email !== person.name ? (
            <a
              className="break-all underline-offset-2 hover:underline"
              href={`mailto:${person.email}`}
            >
              {person.email}
            </a>
          ) : null}
        </div>
        <AskButton person={person} />
      </header>
      <Section count={openTasks ?? 0} name="person-tasks" title={copy.tasksTitle}>
        <PagedRows empty={copy.noTasks} filter={openTasksOf(id)} orpc={orpc} />
      </Section>
      <LatestChanges id={id} orpc={orpc} />
      <p className="text-muted-foreground text-xs">{copy.onlyYours}</p>
    </Frame>
  );
}

const CHANGES_AT_ONCE = 10;
const MOST_CHANGES = 100;

function LatestChanges({ id, orpc }: Props) {
  const messages = useCoreI18n();
  const copy = usePeopleCopy();
  const [limit, setLimit] = useState(CHANGES_AT_ONCE);
  const query = useQuery({
    ...orpc.changeRequests.list.queryOptions({ input: { limit, submittedBy: id } }),
    placeholderData: keepPreviousData,
  });
  const events = (query.data?.changeRequests ?? []).flatMap(
    (changeRequest) =>
      buildActivityEventFromItem(
        { kind: "change_request", changeRequest, timestamp: changeRequest.updatedAt },
        messages,
      ) ?? [],
  );
  return (
    <section className="grid gap-2" data-person-changes="">
      <h2 className="font-semibold text-sm">{copy.changesTitle}</h2>
      {query.isPending ? (
        <LoadingRows />
      ) : query.isError ? (
        <LoadProblem error={query.error} onRetry={() => void query.refetch()} />
      ) : events.length === 0 ? (
        <p className="text-muted-foreground text-sm">{copy.noChanges}</p>
      ) : (
        <div>
          {events.map((event) => (
            <ActivityRow event={event} key={event.id} />
          ))}
        </div>
      )}
      {query.data?.nextCursor && limit < MOST_CHANGES ? (
        <Button
          className="justify-self-center"
          disabled={query.isFetching}
          onClick={() => setLimit(Math.min(limit + CHANGES_AT_ONCE * 2, MOST_CHANGES))}
          size="sm"
          type="button"
          variant="ghost"
        >
          {messages.search.loadMore}
        </Button>
      ) : null}
    </section>
  );
}
