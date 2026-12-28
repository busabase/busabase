import { describeDay, localDay } from "busabase-core/domains/tasks/utils/task-view";

export const NO_DAY = "none";

interface DayChoice {
  id: string;
  name: string;
}

/** The next weeks as a list to tap: a phone needs no calendar for "by Friday". */
export const dayChoices = (
  now: Date,
  locale: string,
  noDay: string,
  /** The day it has now, when that is further away or already over. */
  current: string | null = null,
  length = 31,
): DayChoice[] => {
  const days = Array.from({ length }, (_, offset) =>
    localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)),
  );
  if (current && !days.includes(current)) days.push(current);
  days.sort();
  const date = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return [
    { id: NO_DAY, name: noDay },
    ...days.map((day) => {
      const near = describeDay(day, locale, now);
      const exact = date.format(new Date(`${day}T00:00:00Z`));
      return { id: day, name: near === exact ? exact : `${near} · ${exact}` };
    }),
  ];
};
