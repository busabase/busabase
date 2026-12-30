import { afterEach, describe, expect, it, vi } from "vitest";
import { canHaveFirstDay, dayChoices, firstDayChoices, NO_DAY } from "./day-choices";

const now = new Date(2026, 11, 30, 22, 15);

describe("dayChoices", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts with no day, then today, and crosses the year", () => {
    const choices = dayChoices(now, "zh-CN", "不定日期", null, 4);
    expect(choices.map(({ id }) => id)).toEqual([
      NO_DAY,
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
    expect(choices[1]?.name).toBe("今天 · 12月30日");
    expect(choices[3]?.name).toBe("星期五 · 1月1日");
  });

  it("keeps the day a task already has, in its place", () => {
    const ids = dayChoices(now, "en", "No day", "2026-12-20", 2).map(({ id }) => id);
    expect(ids).toEqual([NO_DAY, "2026-12-20", "2026-12-30", "2026-12-31"]);
  });

  it("says a day of another year once", () => {
    const names = dayChoices(now, "zh-CN", "不定日期", null, 12).map(({ name }) => name);
    expect(names).toContain("2027年1月8日");
    expect(dayChoices(now, "en", "No day", null, 12).map(({ name }) => name)).toContain(
      "Jan 8, 2027",
    );
  });

  it("says today on an engine without relative times, as on a phone", () => {
    vi.stubGlobal("Intl", { DateTimeFormat: Intl.DateTimeFormat });
    expect(dayChoices(now, "zh-CN", "不定日期", null, 2).map(({ name }) => name)).toEqual([
      "不定日期",
      "今天 · 12月30日",
      "明天 · 12月31日",
    ]);
  });
});

describe("the first day of several", () => {
  const ids = (days: { dueDate: string | null; startDate: string | null }) =>
    firstDayChoices(now, "en", "One day", days).map(({ id }) => id);

  it("is never after the last one", () => {
    expect(ids({ dueDate: "2027-01-01", startDate: null })).toEqual([
      NO_DAY,
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
    ]);
  });

  it("keeps the one it has, also when that is over", () => {
    expect(ids({ dueDate: "2026-12-31", startDate: "2026-12-28" })).toEqual([
      NO_DAY,
      "2026-12-28",
      "2026-12-30",
      "2026-12-31",
    ]);
  });

  it("offers the weeks before a last day that is far away", () => {
    const far = ids({ dueDate: "2027-03-10", startDate: null });
    expect(far.slice(-3)).toEqual(["2027-03-08", "2027-03-09", "2027-03-10"]);
    expect(far[1]).toBe("2027-02-08");
    expect(far).toHaveLength(32);
  });

  it("is not offered by a server that would forget it", () => {
    expect(canHaveFirstDay({ dueDate: "2027-01-10" }, now)).toBe(false);
  });

  it("is offered only where there is a day before the last one", () => {
    expect(canHaveFirstDay({ dueDate: null, startDate: null }, now)).toBe(false);
    expect(canHaveFirstDay({ dueDate: "2026-12-30", startDate: null }, now)).toBe(false);
    expect(canHaveFirstDay({ dueDate: "2026-12-31", startDate: null }, now)).toBe(true);
    expect(canHaveFirstDay({ dueDate: "2026-12-20", startDate: "2026-12-18" }, now)).toBe(true);
  });
});
