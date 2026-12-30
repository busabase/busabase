import { describe, expect, it } from "vitest";
import {
  agendaOf,
  dragRange,
  dropRange,
  layOutWeek,
  rangeOf,
  toTaskDays,
  weekOf,
  weeksFrom,
} from "./calendar-layout";

const entry = (id: string, first: string, last = first) => ({ id, range: { first, last } });
/** January 2027 starts on a Friday. */
const WEEK = weekOf("2027-01-01");

describe("some weeks of tasks", () => {
  it("begins with the week of the day, however late in the month that is", () => {
    const weeks = weeksFrom("2026-12-31");
    expect(weeks).toHaveLength(5);
    expect([weeks[0]?.[0], weeks[4]?.[6]]).toEqual(["2026-12-27", "2027-01-30"]);
    // Sunday opens a week, Saturday still belongs to the one before.
    expect(weeksFrom("2027-01-03")[0]?.[0]).toBe("2027-01-03");
    expect(weeksFrom("2027-01-02")[0]?.[0]).toBe("2026-12-27");
    // Nothing missing or twice where the clocks change.
    const spring = weeksFrom("2027-03-10").flat();
    expect([new Set(spring).size, spring.at(-1)]).toEqual([35, "2027-04-10"]);
  });

  it("draws one line for several days, cut where the week ends", () => {
    const window = entry("window", "2027-01-01", "2027-01-04");
    const [first] = layOutWeek(WEEK, [window]);
    expect(first).toMatchObject({ column: 5, span: 2, startsHere: true, endsHere: false });
    const next = weekOf("2027-01-03");
    expect(layOutWeek(next, [window])).toMatchObject([
      { column: 0, span: 2, startsHere: false, endsHere: true },
    ]);
    expect(layOutWeek(next, [entry("menu", "2027-01-01")])).toEqual([]);
  });

  it("puts what shares a day on different lines, and fills a line again", () => {
    const bars = layOutWeek(WEEK, [
      entry("menu", "2027-01-01"),
      entry("poster", "2026-12-28"),
      entry("fair", "2026-12-20", "2026-12-29"),
      entry("window", "2026-12-28", "2026-12-31"),
    ]);
    expect(bars.map(({ entry, lane }) => [entry.id, lane])).toEqual([
      ["fair", 0],
      ["window", 1],
      ["poster", 2],
      ["menu", 0],
    ]);
  });

  it("lists a task once, on the first of its days that is shown", () => {
    const days = ["2027-01-01", "2027-01-02", "2027-01-03"];
    const agenda = agendaOf(days, [
      entry("window", "2026-12-30", "2027-01-02"),
      entry("menus", "2027-01-02", "2027-01-05"),
      entry("poster", "2027-01-02"),
      entry("over", "2026-12-30", "2026-12-31"),
      entry("later", "2027-01-04"),
    ]);
    // The third day has nothing of its own, so it is not there.
    expect(agenda.map(({ day, here }) => [day, here.map(({ id }) => id)])).toEqual([
      ["2027-01-01", ["window"]],
      ["2027-01-02", ["menus", "poster"]],
    ]);
  });

  it("moves all of it, or one end as far as the other", () => {
    const days = { first: "2026-12-30", last: "2027-01-01" };
    // Taken hold of on its second day: it moves by as much as the hand does.
    expect(dragRange(days, "all", "2026-12-31", "2027-01-02")).toEqual({
      first: "2027-01-01",
      last: "2027-01-03",
    });
    expect(dragRange(days, "first", "2026-12-30", "2026-12-28").first).toBe("2026-12-28");
    expect(dragRange(days, "first", "2026-12-30", "2027-01-05").first).toBe("2027-01-01");
    expect(dragRange(days, "last", "2027-01-01", "2027-01-05").last).toBe("2027-01-05");
    expect(dragRange(days, "last", "2027-01-01", "2026-12-01").last).toBe("2026-12-30");
  });

  it("writes one day as the last one alone", () => {
    const day = rangeOf({ startDate: null, dueDate: "2027-01-01" });
    expect(day).toEqual({ first: "2027-01-01", last: "2027-01-01" });
    expect(day && toTaskDays(day)).toEqual({ startDate: null, dueDate: "2027-01-01" });
    expect(rangeOf({ startDate: null, dueDate: null })).toBeNull();
    expect(toTaskDays({ first: "2027-01-01", last: "2027-01-03" })).toEqual({
      startDate: "2027-01-01",
      dueDate: "2027-01-03",
    });
  });

  it("has the same seven days for every day of a week", () => {
    expect(weekOf("2026-12-28")).toEqual(WEEK);
    expect(weekOf("2027-01-02")).toEqual(WEEK);
    expect(weekOf("2027-01-03")[0]).toBe("2027-01-03");
  });

  it("lets nothing go on a day that is over, but keeps a first day that is", () => {
    const today = "2027-01-02";
    const range = { first: "2027-01-01", last: "2027-01-03" };
    const held = { range, from: "2027-01-02" };
    expect(dropRange({ ...held, part: "all" }, "2026-12-30", today)).toBeNull();
    // It began before today, and still goes on.
    expect(dropRange({ ...held, part: "all" }, "2027-01-01", today)).toEqual({
      first: "2026-12-31",
      last: "2027-01-02",
    });
    expect(dropRange({ ...held, part: "first" }, "2026-12-30", today)).toEqual({
      first: "2026-12-30",
      last: "2027-01-03",
    });
    const undated = { range: null, part: "all", from: today } as const;
    expect(dropRange(undated, "2027-01-01", today)).toBeNull();
    expect(dropRange(undated, today, today)).toEqual({ first: today, last: today });
  });
});
