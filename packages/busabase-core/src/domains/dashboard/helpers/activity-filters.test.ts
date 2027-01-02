import { ACTIVITY_TYPES, activityTypeOf } from "busabase-contract/contract/activity-types";
import { AUDIT_ACTIONS } from "busabase-contract/contract/audit-actions";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_PARAMS,
  groupByDay,
  readActivityFilters,
  startOfPeriod,
} from "./activity-filters";
import { mergeSearchIntoHref } from "./link-search";

const now = new Date(2027, 0, 1, 15, 30);
const at = (...day: [number, number, number, number]) => ({
  timestamp: new Date(...day).toISOString(),
});

describe("activity filters", () => {
  it("reads what the address asks for, and ignores what it cannot mean", () => {
    const read = (search: string) => readActivityFilters(new URLSearchParams(search));
    expect(read("activityBy=ben&activityType=tasks&activityTime=week")).toEqual({
      period: "week",
      person: "ben",
      type: "tasks",
    });
    expect(read("activityBy=&activityType=toString&activityTime=1")).toEqual({
      period: null,
      person: null,
      type: null,
    });
  });

  it("counts whole days of the reader, today included", () => {
    expect(startOfPeriod("today", now)).toBe(new Date(2027, 0, 1).toISOString());
    expect(startOfPeriod("week", now)).toBe(new Date(2026, 11, 26).toISOString());
    expect(startOfPeriod("month", now)).toBe(new Date(2026, 11, 3).toISOString());
  });

  it("makes one group a day, with the year only when it is another one", () => {
    const groups = groupByDay(
      [at(2027, 0, 1, 9), at(2027, 0, 1, 0), at(2026, 11, 31, 23), at(2026, 11, 30, 8)],
      "en",
      now,
    );
    expect(groups.map(({ day, items }) => [day, items.length])).toEqual([
      ["Today", 2],
      ["Yesterday", 1],
      ["Wednesday, December 30, 2026", 1],
    ]);
    expect(groupByDay([at(2026, 11, 31, 9)], "zh-CN", now)[0].day).toBe("昨天");
  });

  it("has a type for every action, and an action for every type", () => {
    const used = new Set(AUDIT_ACTIONS.map(activityTypeOf));
    expect([...used].sort()).toEqual([...ACTIVITY_TYPES].sort());
  });

  it("does not follow the reader to another page", () => {
    const search = `space=remote&${ACTIVITY_PARAMS.person}=ben&taskPerson=ben&changeBy=ben&commentBy=ben`;
    expect(mergeSearchIntoHref("/doc/menu", search)).toBe("/doc/menu?space=remote");
    expect(mergeSearchIntoHref("/activity", search)).toBe("/activity?space=remote&activityBy=ben");
  });
});
