import { describe, expect, it } from "vitest";
import { toTaskWords } from "./task-words";

describe("a comment as a task", () => {
  it("is called by its first line, without the name it was addressed to", () => {
    expect(toTaskWords("@Mia put 39 on the poster", [{ start: 0, end: 4 }])).toEqual({
      title: "put 39 on the poster",
      why: null,
    });
  });

  it("is not called by the marks of its formatting, and keeps them in the reason", () => {
    const body = "**Order from B** today\n\n| Supplier | Price |\n| --- | ---: |\n| B | 39 |";
    expect(toTaskWords(body, [])).toEqual({ title: "Order from B today", why: body });
  });

  it("says nothing when there are only names", () => {
    expect(toTaskWords("@Mia", [{ start: 0, end: 4 }])).toBeNull();
  });
});
