import { describe, expect, it } from "vitest";
import { mergeSearchIntoHref } from "./SPALink";

describe("mergeSearchIntoHref", () => {
  it("carries the open page's query along, and the link's own wins", () => {
    expect(mergeSearchIntoHref("/tasks", "")).toBe("/tasks");
    expect(mergeSearchIntoHref("/tasks", "space=a&view=waiting")).toBe(
      "/tasks?space=a&view=waiting",
    );
    expect(mergeSearchIntoHref("/tasks?view=mine", "space=a&view=waiting")).toBe(
      "/tasks?space=a&view=mine",
    );
  });

  it("keeps the place on the page last, where a browser looks for it", () => {
    expect(mergeSearchIntoHref("/workflow/refunds#failed-run1", "view=waiting")).toBe(
      "/workflow/refunds?view=waiting#failed-run1",
    );
    expect(mergeSearchIntoHref("/doc/a?comment=c1#top", "view=waiting")).toBe(
      "/doc/a?view=waiting&comment=c1#top",
    );
    // Nothing of the query is left to carry.
    expect(mergeSearchIntoHref("/doc/a#top", "record=rec1")).toBe("/doc/a#top");
    expect(mergeSearchIntoHref("/doc/a#top", "")).toBe("/doc/a#top");
  });

  it("takes how the tasks are shown to other task pages only", () => {
    const calendar = "space=a&taskLayout=calendar&taskWeek=2027-01-10";
    expect(mergeSearchIntoHref("/tasks/tsk1", calendar)).toBe(`/tasks/tsk1?${calendar}`);
    expect(mergeSearchIntoHref("/tasks/personal", calendar)).toBe(`/tasks/personal?${calendar}`);
    for (const page of ["/home", "/doc/a", "/tasks-of-old"]) {
      expect(mergeSearchIntoHref(page, calendar)).toBe(`${page}?space=a`);
    }
  });
});
