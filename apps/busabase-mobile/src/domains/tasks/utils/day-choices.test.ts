import { afterEach, describe, expect, it, vi } from "vitest";
import { dayChoices, NO_DAY } from "./day-choices";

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

  it("says today on an engine without relative times, as on a phone", () => {
    vi.stubGlobal("Intl", { DateTimeFormat: Intl.DateTimeFormat });
    expect(dayChoices(now, "zh-CN", "不定日期", null, 2).map(({ name }) => name)).toEqual([
      "不定日期",
      "今天 · 12月30日",
      "明天 · 12月31日",
    ]);
  });
});
