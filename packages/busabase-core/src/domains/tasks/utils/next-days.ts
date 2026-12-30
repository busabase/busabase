/** The next seven days as Home asks for them. Pure: the web, the phone and the server use the same. */

import type { PersonalTaskPageVO } from "busabase-contract/domains/personal-tasks/types";
import type { TaskPageVO } from "busabase-contract/domains/tasks/types";
import { isOn, rangeOf } from "./calendar-layout";
import { addDays, type TaskDays } from "./task-days";

const DAYS = 7;

interface Span {
  from: string;
  to: string;
}

const asked = ({ from, to }: Span) => ({ from, to, pageSize: 50 });

export const nextDays = (today: string): string[] =>
  Array.from({ length: DAYS }, (_, offset) => addDays(today, offset));

export const nextDaysInput = (today: string) =>
  asked({ from: today, to: addDays(today, DAYS - 1) });

/** Where the reader's date is not known. It is at most one day off, either way. */
export const nextDaysAnywhereInput = (now: Date) => {
  const day = now.toISOString().slice(0, 10);
  return asked({ from: addDays(day, -1), to: addDays(day, DAYS) });
};

/** Those days, read before the reader's date was known. */
export interface NextDaysStart extends Span {
  space: TaskPageVO;
  personal: PersonalTaskPageVO;
}

interface Page<T> {
  items: T[];
  total: number;
}

const cut = <T extends TaskDays, P extends Page<T>>(page: P, days: readonly string[]): P => {
  const items = page.items.filter((task) => {
    const range = rangeOf(task);
    return range !== null && days.some((day) => isOn(day, range));
  });
  return { ...page, items, total: items.length };
};

/** The answers for the seven days from `today`; null when this may not be all of them. */
export const nextDaysFrom = (start: NextDaysStart, today: string) => {
  const { from, to } = nextDaysInput(today);
  const isAll =
    start.from <= from &&
    to <= start.to &&
    [start.space, start.personal].every(({ items, total }) => items.length >= total);
  if (!isAll) return null;
  const days = nextDays(today);
  return { space: cut(start.space, days), personal: cut(start.personal, days) };
};
