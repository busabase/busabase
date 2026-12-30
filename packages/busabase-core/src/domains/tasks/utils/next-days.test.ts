import { describe, expect, it } from "vitest";
import { personalTaskFixture } from "../../personal-tasks/utils/personal-fixture";
import { nextDays, nextDaysAnywhereInput, nextDaysFrom, nextDaysInput } from "./next-days";
import { taskFixture } from "./task-fixture";

const page = <T>(items: T[], total = items.length) => ({ items, total, page: 1, pageSize: 50 });
const readAt = (at: string, over: object = {}) => ({
  ...nextDaysAnywhereInput(new Date(at)),
  space: page([taskFixture({ title: "Window", startDate: "2026-12-20", dueDate: "2027-01-01" })]),
  personal: page([personalTaskFixture({ title: "Passport", dueDate: "2027-01-08" })]),
  ...over,
});

describe("the next seven days, read before the reader's date is known", () => {
  it("covers the seven days of every reader's date", () => {
    const { from, to } = nextDaysAnywhereInput(new Date("2027-01-01T11:00:00Z"));
    // At eleven in London it is still December 31 in Pago Pago and already January 2 in Kiritimati.
    for (const today of ["2026-12-31", "2027-01-01", "2027-01-02"]) {
      const days = nextDays(today);
      expect(days).toHaveLength(7);
      expect(from <= (days[0] as string) && (days[6] as string) <= to).toBe(true);
      expect(nextDaysInput(today)).toMatchObject({ from: days[0], to: days[6] });
    }
  });

  it("keeps what is on those days, also what began before them", () => {
    const start = readAt("2027-01-01T11:00:00Z");
    const titles = (today: string) => {
      const days = nextDaysFrom(start, today);
      return [...(days?.space.items ?? []), ...(days?.personal.items ?? [])].map((t) => t.title);
    };
    expect(titles("2027-01-01")).toEqual(["Window"]);
    expect(titles("2027-01-02")).toEqual(["Passport"]);
    expect(nextDaysFrom(start, "2027-01-02")?.space).toMatchObject({ items: [], total: 0 });
  });

  it("says nothing when it may lack some: the page asks for itself", () => {
    // The reader's clock is a week ahead.
    expect(nextDaysFrom(readAt("2027-01-01T11:00:00Z"), "2027-01-08")).toBeNull();
    const more = readAt("2027-01-01T11:00:00Z", { personal: page([personalTaskFixture()], 51) });
    expect(nextDaysFrom(more, "2027-01-01")).toBeNull();
  });
});
