"use client";

import { useLocation, useSearch } from "wouter";
import { localDay } from "../utils/task-view";

export type TaskLayout = "list" | "calendar";

/** Not `layout`: that one names how a record opens. */
const PARAM = "taskLayout";

/**
 * The list says what to do now, the calendar which days are full. It stands in the
 * address, which the links between task pages carry on (`mergeSearchIntoHref`):
 * whoever opens a task from the calendar comes back to it.
 */
export const useTaskLayout = (): TaskLayout =>
  new URLSearchParams(useSearch()).get(PARAM) === "calendar" ? "calendar" : "list";

/** Names the list as well, or the calendar in the address would stay. */
export const taskLayoutHref = (path: string, layout: TaskLayout): string =>
  `${path}?${PARAM}=${layout}`;

const WEEK_PARAM = "taskWeek";
const THIS_WEEK = "now";

/** Opens it on this week, also for somebody who had turned to another one before. */
export const openCalendarHref = `${taskLayoutHref("/tasks", "calendar")}&${WEEK_PARAM}=${THIS_WEEK}`;

/** The day whose week the calendar begins with: today's, until somebody turns the page. */
export function useCalendarStart() {
  const search = useSearch();
  const [location, navigate] = useLocation();
  const asked = new URLSearchParams(search).get(WEEK_PARAM) ?? "";
  return {
    start: /^2\d{3}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(asked)
      ? asked
      : localDay(new Date()),
    /** Null for this week. */
    setStart: (day: string | null) => {
      const params = new URLSearchParams(search);
      params.set(WEEK_PARAM, day ?? THIS_WEEK);
      navigate(`${location}?${params}`, { replace: true });
    },
  };
}
