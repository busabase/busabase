import { describe, expect, it } from "vitest";
import { dayIn, hourIn, isDue, isOverdue } from "./due";

const at = new Date("2026-12-29T23:30:00Z");

describe("due days", () => {
  it("reads the day and the hour where the due day is meant", () => {
    expect([dayIn("Asia/Shanghai", at), hourIn("Asia/Shanghai", at)]).toEqual(["2026-12-30", 7]);
    expect([dayIn("America/New_York", at), hourIn("America/New_York", at)]).toEqual([
      "2026-12-29",
      18,
    ]);
    expect([dayIn(null, at), hourIn(null, at)]).toEqual(["2026-12-29", 23]);
    expect(hourIn("UTC", new Date("2026-12-30T00:05:00Z"))).toBe(0);
  });

  it("calls a task due on its day and late from the next one", () => {
    expect(isDue("2026-12-30", "Asia/Shanghai", at)).toBe(true);
    expect(isOverdue("2026-12-30", "Asia/Shanghai", at)).toBe(false);
    expect(isOverdue("2026-12-29", "Asia/Shanghai", at)).toBe(true);
    expect(isOverdue("2026-12-29", "America/New_York", at)).toBe(false);
    expect(isDue(null, null, at) || isOverdue(null, null, at)).toBe(false);
  });
});
