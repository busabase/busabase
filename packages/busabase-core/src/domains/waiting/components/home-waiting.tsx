"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { CalendarDays, Check, Inbox, ListTodo } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import type { ReactNode } from "react";
import { useCoreI18n } from "../../../i18n";
import { HomeSection, HomeSectionLink } from "../../dashboard/components/home-section";
import { LoadProblem } from "../../tasks/components/task-page-parts";
import { TaskRow } from "../../tasks/components/task-row";
import { useTakenNotice } from "../../tasks/hooks/use-taken-notice";
import { openCalendarHref, taskLayoutHref } from "../../tasks/hooks/use-task-layout";
import { fill } from "../../tasks/utils/task-view";
import { useWaiting } from "../hooks/use-waiting";
import { unassignedInput } from "../utils/waiting-view";
import { AnswerRow, NeedRow, OpenReviews, Partly, useWaitingCopy } from "./waiting-row";

/** Home is where somebody starts; the Inbox and the task page have the rest. */
const SHOWN = 5;

const More = ({ children }: { children: ReactNode }) => (
  <p className="px-1 pt-1.5 text-muted-foreground text-xs">{children}</p>
);

/** Nothing waits: one quiet line that still says where things are. */
function AllClear() {
  const { copy } = useWaitingCopy();
  const nav = useCoreI18n().nav;
  const places = [
    { href: "/inbox", icon: Inbox, label: nav.inbox },
    { href: taskLayoutHref("/tasks", "list"), icon: ListTodo, label: nav.tasks },
    { href: openCalendarHref, icon: CalendarDays, label: nav.calendar },
  ];
  return (
    <p
      className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-muted-foreground text-xs"
      data-home-section="all-clear"
    >
      <span className="mr-auto inline-flex items-center gap-1.5">
        <Check aria-hidden size={13} />
        {copy.allClear}
      </span>
      {places.map(({ href, icon: Icon, label }) => (
        <Link
          className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
          href={href}
          key={href}
        >
          <Icon aria-hidden size={13} />
          {label}
        </Link>
      ))}
    </p>
  );
}

interface Props {
  orpc: BusabaseQueryUtils;
  /** What Home shows on a server that is older than these lists. */
  otherwise: ReactNode;
  /** The days above. One line says for all of it that something could not be read. */
  days?: { isPartly: boolean; retry: () => void };
}

/**
 * What stops without the reader, what they wait for, and what nobody has yet.
 * An empty one is not there: "nothing" is not worth a place on Home.
 */
export function HomeWaiting({ days, orpc, otherwise }: Props) {
  const { copy, taskCopy } = useWaitingCopy();
  const waiting = useWaiting(orpc);
  const { sayTaken } = useTakenNotice();
  const open = useQuery({
    ...orpc.tasks.list.queryOptions({ input: unassignedInput() }),
    retry: false,
  });
  if (waiting.data === null) return otherwise;
  if (!waiting.data) {
    return waiting.isError ? (
      <LoadProblem
        error={waiting.error}
        onRetry={() => void waiting.refetch()}
        otherwise={copy.loadFailed}
      />
    ) : null;
  }

  const { answered, incomplete, needsYou, openReviews, youWaitFor } = waiting.data;
  const answers = [
    ...answered.items.map((item) => ({ hasAnswer: true, item })),
    ...youWaitFor.items.map((item) => ({ hasAnswer: false, item })),
  ].slice(0, SHOWN);
  const answersLeft = answered.count + youWaitFor.count - answers.length;
  const above = new Set(needsYou.items.map(({ id }) => id));
  // Their own stand in "you are waiting for".
  const nobody = (open.data?.items ?? []).filter(
    (task) => !task.you.requester && !above.has(task.id),
  );
  const isPartly = incomplete || (open.isError && !open.data) || Boolean(days?.isPartly);
  return (
    <>
      {needsYou.count > 0 ? (
        <HomeSection
          action={<HomeSectionLink href="/inbox?view=waiting" label={copy.toInbox} />}
          count={String(needsYou.count)}
          name="needs-you"
          title={copy.title}
        >
          <ul className="grid gap-2">
            {needsYou.items.slice(0, SHOWN).map((item) => (
              <NeedRow item={item} key={`${item.kind}:${item.id}`} orpc={orpc} />
            ))}
          </ul>
          {needsYou.count > SHOWN ? (
            <More>{fill(copy.more, { count: needsYou.count - SHOWN })}</More>
          ) : null}
        </HomeSection>
      ) : isPartly ? null : (
        <AllClear />
      )}
      <OpenReviews count={openReviews?.count} />
      {answers.length > 0 ? (
        <HomeSection
          action={<HomeSectionLink href={taskLayoutHref("/tasks", "list")} label={copy.toTasks} />}
          count={String(answered.count + youWaitFor.count)}
          name="you-wait"
          title={copy.youWait}
        >
          <ul className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-card">
            {answers.map(({ hasAnswer, item }) => (
              <AnswerRow hasAnswer={hasAnswer} item={item} key={`${item.kind}:${item.id}`} />
            ))}
          </ul>
          {answersLeft > 0 ? <More>{fill(copy.more, { count: answersLeft })}</More> : null}
        </HomeSection>
      ) : null}
      {nobody.length > 0 ? (
        <HomeSection
          action={<HomeSectionLink href={taskLayoutHref("/tasks", "list")} label={copy.toTasks} />}
          name="nobody"
          title={copy.nobody}
        >
          <ul className="grid gap-2">
            {nobody.slice(0, SHOWN).map((task) => (
              <TaskRow
                heading={taskCopy.unassigned}
                key={task.id}
                onTaken={() => sayTaken(task)}
                orpc={orpc}
                task={task}
              />
            ))}
          </ul>
        </HomeSection>
      ) : null}
      {isPartly ? (
        <Partly
          onRetry={() => {
            days?.retry();
            void Promise.all([waiting.refetch(), open.refetch()]);
          }}
        />
      ) : null}
    </>
  );
}
