/** Relative and calendar times for chats. Pure; every function takes `now` for tests. */

const toDate = (value: Date | string) => (typeof value === "string" ? new Date(value) : value);

const STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 86_400],
  ["month", 30 * 86_400],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/** Midnights between two moments. "Yesterday" ends at midnight, not 48 hours later. */
function calendarDays(from: number, to: number): number {
  const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  // Rounded, because a day around a clock change is 23 or 25 hours long.
  return Math.round((midnight(to) - midnight(from)) / 86_400_000);
}

/** "now", "5 min. ago", "3 hr. ago", "yesterday" — or "" for an unreadable date. */
export function formatChatTime(value: Date | string, locale?: string, now = Date.now()): string {
  const time = toDate(value).getTime();
  if (Number.isNaN(time)) return "";
  // A clock slightly ahead of the server must not say "in 4 seconds".
  const seconds = Math.max(0, (now - time) / 1_000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  for (const [unit, size] of STEPS)
    if (seconds >= size)
      return format.format(
        -(unit === "day" ? calendarDays(time, now) : Math.floor(seconds / size)),
        unit,
      );
  return format.format(0, "second");
}

/** The full local date and time, for a tooltip. */
export function formatChatDateTime(value: Date | string, locale?: string): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export type ChatDateGroup = "today" | "yesterday" | "earlier";

/** Calendar-day bucket in the viewer's own time zone. */
export function chatDateGroup(value: Date | string, now = new Date()): ChatDateGroup {
  const date = toDate(value);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // Built from calendar fields, not by subtracting 24h: days around a clock change differ.
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const time = date.getTime();
  if (time >= midnight) return "today";
  return time >= yesterday ? "yesterday" : "earlier";
}
