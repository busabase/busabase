"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { AlarmClock } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { HomeSection, HomeSectionLink } from "../../dashboard/components/home-section";
import { useTaskCopy } from "../hooks/use-task-copy";
import { openCalendarHref, taskLayoutHref } from "../hooks/use-task-layout";
import { agendaOf, type DayRange, isOn, layOutWeek, rangeOf } from "../utils/calendar-layout";
import { nextDays, nextDaysInput } from "../utils/next-days";
import type { TaskDays } from "../utils/task-days";
import { describeDays, localDay } from "../utils/task-view";

const MOST_LANES = 3;
/** The server may have read them a moment ago, along with the page. */
const ONCE = { retry: false, staleTime: 2000 };

interface NextTask extends TaskDays {
  id: string;
  title: string;
  href: string;
  range: DayRange;
  tone: string;
  isPersonal: boolean;
}

/** What the reader has to do with in the next seven days, also what is only theirs. */
export function useNextDays(orpc: BusabaseQueryUtils) {
  const input = nextDaysInput(localDay(new Date()));
  const space = useQuery({
    ...orpc.tasks.list.queryOptions({ input: { person: "me", ...input } }),
    ...ONCE,
  });
  const personal = useQuery({
    ...orpc.personalTasks.list.queryOptions({ input }),
    ...ONCE,
  });
  const tasks = [
    ...(space.data?.items ?? []).map((task) => ({
      task,
      href: task.href,
      isPersonal: false,
      tone: task.you.assignee
        ? "bg-primary/15"
        : task.assignee
          ? "bg-muted"
          : "border border-border border-dashed bg-card",
    })),
    ...(personal.data?.items ?? []).map((task) => ({
      task,
      // It has no page of its own.
      href: taskLayoutHref("/tasks/personal", "list"),
      isPersonal: true,
      tone: "bg-primary/15",
    })),
  ];
  return {
    isReading: space.isLoading || personal.isLoading,
    isPartly: [space, personal].some(({ data, isError }) => isError && !data),
    retry: () => {
      for (const list of [space, personal]) if (list.isError) void list.refetch();
    },
    tasks: tasks.flatMap(({ task, ...rest }): NextTask[] => {
      const range = rangeOf(task);
      const { dueDate, id, startDate, title } = task;
      return range ? [{ dueDate, id, range, startDate, title, ...rest }] : [];
    }),
  };
}

/** The next seven days, today first. Not there while none of them has anything. */
export function HomeWeek({ tasks }: { tasks: readonly NextTask[] }) {
  const { copy, locale } = useTaskCopy();
  const week = nextDays(localDay(new Date()));
  if (tasks.length === 0) return null;
  const bars = layOutWeek(week, tasks);
  const lanes = Math.min(MOST_LANES, Math.max(...bars.map(({ lane }) => lane + 1)));
  const name = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
      new Date(`${day}T00:00:00Z`),
    );
  const describe = (task: NextTask) =>
    [
      task.title,
      describeDays(task, locale, new Date()),
      ...(task.isPersonal ? [copy.calendarPersonal] : []),
    ].join(", ");

  return (
    <HomeSection
      action={<HomeSectionLink href={openCalendarHref} label={copy.openCalendar} />}
      name="week"
      title={copy.nextDays}
    >
      <div
        className="relative grid grid-cols-7 overflow-hidden rounded-lg border border-border/60 bg-card max-sm:hidden"
        style={{ minHeight: `calc(2.75rem + ${lanes} * 1.625rem + 0.25rem)` }}
      >
        {week.map((day, index) => {
          const hidden = bars.filter(
            ({ entry, lane }) => lane >= MOST_LANES && isOn(day, entry.range),
          ).length;
          return (
            <div
              className={`relative min-w-0 px-2 py-1.5 text-xs ${index ? "border-border/50 border-l" : ""}`}
              key={day}
            >
              <span className={index ? "text-muted-foreground" : "font-semibold"}>
                {name(day, { weekday: "short" })}{" "}
                <span className="tabular-nums">{Number(day.slice(8))}</span>
              </span>
              {hidden ? (
                <Link
                  aria-label={`${copy.openCalendar}, +${hidden}`}
                  className="absolute top-1 right-1 rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  href={openCalendarHref}
                >
                  +{hidden}
                </Link>
              ) : null}
            </div>
          );
        })}
        <ul className="absolute inset-x-0 top-9 grid auto-rows-[1.625rem] grid-cols-7">
          {bars
            .filter(({ lane }) => lane < MOST_LANES)
            .map(({ column, endsHere, entry, lane, span, startsHere }) => (
              <li
                className="min-w-0 px-0.5 pb-0.5"
                key={entry.id}
                style={{ gridColumn: `${column + 1} / span ${span}`, gridRow: lane + 1 }}
              >
                <Link
                  aria-label={describe(entry)}
                  className={`flex h-full items-center gap-1 px-1.5 text-xs hover:brightness-95 ${entry.tone} ${startsHere ? "rounded-l" : ""} ${endsHere ? "rounded-r" : ""}`}
                  href={entry.href}
                  title={describe(entry)}
                >
                  {entry.isPersonal ? (
                    <AlarmClock aria-hidden className="shrink-0" size={12} />
                  ) : null}
                  <span className="truncate">{entry.title}</span>
                </Link>
              </li>
            ))}
        </ul>
      </div>
      <ul className="grid divide-y divide-border/50 rounded-lg border border-border/60 bg-card sm:hidden">
        {agendaOf(week, tasks).map(({ day, here }) => (
          <li className="flex gap-3 px-3 py-2.5 text-sm" key={day}>
            <span
              className={`w-14 shrink-0 text-xs leading-5 ${day === week[0] ? "font-semibold" : "text-muted-foreground"}`}
            >
              {name(day, { weekday: "short" })} {Number(day.slice(8))}
            </span>
            <span className="grid min-w-0 gap-1">
              {here.map((task) => (
                <Link
                  aria-label={describe(task)}
                  className="flex min-w-0 items-center gap-1.5"
                  href={task.href}
                  key={task.id}
                >
                  {task.isPersonal ? (
                    <AlarmClock aria-hidden className="shrink-0 text-muted-foreground" size={13} />
                  ) : null}
                  <span className="truncate">{task.title}</span>
                </Link>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </HomeSection>
  );
}
