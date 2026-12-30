import { describe, expect, it } from "vitest";
import { addDays, changeDays, daysBetween, daysChange, whyNotDays } from "./task-days";

const threeDays = { startDate: "2027-01-01", dueDate: "2027-01-03" };

describe("the days of a task", () => {
  it("counts over the end of a month and a year", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
  });

  it("needs a last day for a first one, in that order", () => {
    expect(whyNotDays({ startDate: null, dueDate: null })).toBeNull();
    expect(whyNotDays(threeDays)).toBeNull();
    expect(whyNotDays({ startDate: "2027-01-01", dueDate: null })).toContain("needs a last one");
    expect(whyNotDays({ startDate: "2027-01-04", dueDate: "2027-01-03" })).toContain("is after");
  });

  it("keeps the first day when the last one moves within reach", () => {
    expect(changeDays(threeDays, { dueDate: "2027-01-05" })).toEqual({
      startDate: "2027-01-01",
      dueDate: "2027-01-05",
    });
  });

  it("takes the first day along when the last one moves before it", () => {
    expect(changeDays(threeDays, { dueDate: "2026-12-30" })).toEqual({
      startDate: "2026-12-28",
      dueDate: "2026-12-30",
    });
  });

  it("drops the first day with the last one, and when both are the same", () => {
    expect(changeDays(threeDays, { dueDate: null })).toEqual({ startDate: null, dueDate: null });
    expect(changeDays(threeDays, { dueDate: "2027-01-01" })).toEqual({
      startDate: null,
      dueDate: "2027-01-01",
    });
    expect(changeDays(threeDays, { startDate: "2027-01-03" })).toEqual({
      startDate: null,
      dueDate: "2027-01-03",
    });
  });

  it("takes both as given", () => {
    expect(changeDays(threeDays, { startDate: "2027-02-01", dueDate: "2027-02-02" })).toEqual({
      startDate: "2027-02-01",
      dueDate: "2027-02-02",
    });
    expect(changeDays(threeDays, { startDate: null })).toEqual({
      startDate: null,
      dueDate: "2027-01-03",
    });
  });
});

describe("what is sent for a change of days", () => {
  const send = (after: Partial<typeof threeDays> | { startDate: null }, before = threeDays) =>
    daysChange(before, { ...before, ...after }, "Asia/Shanghai");

  it("is one end alone, so that the other one keeps what somebody else made of it", () => {
    const longer = send({ dueDate: "2027-01-05" });
    expect(longer).toEqual({ dueDate: "2027-01-05", timeZone: "Asia/Shanghai" });
    const later = send({ startDate: "2027-01-02" });
    expect(later).toEqual({ startDate: "2027-01-02" });
    // Both at the same moment, in either order.
    const both = { startDate: "2027-01-02", dueDate: "2027-01-05" };
    expect(changeDays(changeDays(threeDays, longer), later)).toEqual(both);
    expect(changeDays(changeDays(threeDays, later), longer)).toEqual(both);
  });

  it("leaves the zone alone unless the last day changes", () => {
    expect(send({ startDate: null })).toEqual({ startDate: null });
    expect(send({ startDate: "2027-01-02" })).not.toHaveProperty("timeZone");
  });

  it("is both when the server could not tell the first day from the last", () => {
    expect(send({ startDate: "2027-01-02", dueDate: "2027-01-04" })).toMatchObject({
      startDate: "2027-01-02",
      dueDate: "2027-01-04",
    });
    const oneDay = { startDate: null as string | null, dueDate: "2027-01-03" };
    expect(
      daysChange(oneDay, { startDate: "2027-01-03", dueDate: "2027-01-05" }, "Asia/Shanghai"),
    ).toMatchObject({ startDate: "2027-01-03", dueDate: "2027-01-05" });
  });

  it("makes the server arrive at the days they chose", () => {
    const some = [null, "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"];
    const pairs = some.flatMap((dueDate) =>
      some.flatMap((startDate) =>
        startDate === null || (dueDate && startDate < dueDate) ? [{ startDate, dueDate }] : [],
      ),
    );
    for (const before of pairs) {
      for (const after of pairs) {
        expect(changeDays(before, daysChange(before, after, "UTC"))).toEqual(after);
      }
    }
  });
});
