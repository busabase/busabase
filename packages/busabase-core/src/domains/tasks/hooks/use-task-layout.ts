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

export const OPEN_TASK_PARAM = "openTask";

/**
 * What is open over the calendar. The address names it, as it does an open
 * record: it can be sent to somebody, and is there again after a reload. No link
 * carries it to another page (`PAGE_LOCAL_SEARCH_PARAMS`).
 */
export function useOpenTask() {
  const search = useSearch();
  const [location, navigate] = useLocation();
  return {
    openId: new URLSearchParams(search).get(OPEN_TASK_PARAM) || null,
    /** Null for none. */
    setOpenId: (id: string | null) => {
      const params = new URLSearchParams(search);
      if (id) params.set(OPEN_TASK_PARAM, id);
      else params.delete(OPEN_TASK_PARAM);
      navigate(`${location}${params.size > 0 ? `?${params}` : ""}`, { replace: true });
    },
  };
}
