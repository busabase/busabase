import { ACTIVITY_TYPES, type ActivityType } from "busabase-contract/contract/activity-types";

export const ACTIVITY_PERIODS = ["today", "week", "month"] as const;
export type ActivityPeriod = (typeof ACTIVITY_PERIODS)[number];

export interface ActivityFilters {
  person: string | null;
  type: ActivityType | null;
  period: ActivityPeriod | null;
}

export const ACTIVITY_PARAMS = {
  person: "activityBy",
  type: "activityType",
  period: "activityTime",
} as const satisfies Record<keyof ActivityFilters, string>;

/** What the address asks for. Whatever it cannot mean counts as not asked. */
export const readActivityFilters = (params: URLSearchParams): ActivityFilters => ({
  person: params.get(ACTIVITY_PARAMS.person) || null,
  type: ACTIVITY_TYPES.find((type) => type === params.get(ACTIVITY_PARAMS.type)) ?? null,
  period: ACTIVITY_PERIODS.find((period) => period === params.get(ACTIVITY_PARAMS.period)) ?? null,
});

const DAYS: Record<ActivityPeriod, number> = { today: 1, week: 7, month: 30 };

/** Whole days of the reader, today included, so that it stays the same while they read. */
export const startOfPeriod = (period: ActivityPeriod, now: Date = new Date()): string =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - DAYS[period] + 1).toISOString();

const dayStart = (at: Date): number =>
  Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000;

/** "Today", "Yesterday", "Wednesday, December 30", and the year when it is another one. */
export const formatActivityDay = (
  value: string,
  locale: string,
  now: Date = new Date(),
): string => {
  const at = new Date(value);
  const ago = dayStart(now) - dayStart(at);
  if (ago === 0 || ago === 1) {
    const word = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-ago, "day");
    return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
  }
  return at.toLocaleDateString(locale, {
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    weekday: "long",
  });
};

/** One group for each day of a list that is newest first. */
export const groupByDay = <Item extends { timestamp: string }>(
  items: readonly Item[],
  locale: string,
  now: Date = new Date(),
): { day: string; items: Item[] }[] => {
  const groups: { day: string; items: Item[] }[] = [];
  for (const item of items) {
    const day = formatActivityDay(item.timestamp, locale, now);
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
};
