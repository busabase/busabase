import type { WaitingVO } from "busabase-contract/domains/waiting/types";
import { describe, expect, it } from "vitest";
import { taskMessages } from "../../../i18n/tasks";
import { waitingMessages } from "../../../i18n/waiting";
import { waitingFixture, waitingListFixture } from "./waiting-fixture";
import { countKind, describeNeed, hasDiscussions, waitingOf } from "./waiting-view";

/** The first of `count` things, as a server sends them that counts by kind (or an older one). */
const waitingWith = (
  kinds: string[],
  { byKind, count = kinds.length }: { byKind?: Record<string, number>; count?: number } = {},
  incomplete?: boolean,
): WaitingVO => {
  const items = kinds.map((kind, index) => waitingFixture({ kind, id: `${kind}_${index}` }));
  const waiting = waitingListFixture({ needsYou: items });
  return {
    ...waiting,
    ...(incomplete ? { incomplete } : {}),
    needsYou: { ...waiting.needsYou, count, ...(byKind ? { byKind } : {}) },
  };
};

describe("what waits in one area", () => {
  it("is none only when the server knows there is none", () => {
    const byKind = { task: 2 };
    expect(waitingOf(waitingWith(["task", "task"], { byKind }), "comments")).toEqual({
      count: 0,
      isUnknown: false,
      items: [],
    });
    expect(waitingOf(waitingWith(["task", "task"], { byKind }, true), "comments").isUnknown).toBe(
      true,
    );
    // Everything there is was sent, so it is known without counts by kind too.
    expect(waitingOf(waitingWith(["task", "task"]), "comments").isUnknown).toBe(false);
  });

  it("may be missing from the first rows of an older server, and then nobody knows", () => {
    const cut = waitingWith(["task", "task"], { count: 60 });
    expect(waitingOf(cut, "comments")).toEqual({ count: 0, isUnknown: true, items: [] });
    expect(waitingOf(cut, "tasks")).toMatchObject({ count: 2, isUnknown: false });
    expect(waitingOf(cut, null)).toMatchObject({ count: 60, isUnknown: false });
  });

  it("is not a guess while it is being read, nor where there is no such list", () => {
    for (const waiting of [undefined, null]) {
      expect(waitingOf(waiting, "comments")).toEqual({ count: 0, isUnknown: false, items: [] });
    }
  });
});

describe("a server that does not count by kind", () => {
  it("is counted by the rows it sent", () => {
    const kinds = ["task", "personal_task", "personal_task"];
    expect(countKind(waitingWith(kinds).needsYou, "personal_task")).toBe(2);
    const counted = waitingWith(kinds, { byKind: { personal_task: 40, task: 1 }, count: 41 });
    expect(countKind(counted.needsYou, "personal_task")).toBe(40);
    expect(countKind(counted.needsYou, "comment")).toBe(0);
  });

  it("has no list of discussions either", () => {
    expect(hasDiscussions(waitingWith([], { byKind: {} }))).toBe(true);
    expect(hasDiscussions(waitingWith([]))).toBe(false);
    expect(hasDiscussions(null)).toBe(false);
    expect(hasDiscussions(undefined)).toBe(true);
  });
});

describe("words with formatting, in a list that has room for a line", () => {
  const saidIn = (kind: string, text: string) => {
    const { detail, headline } = describeNeed(
      waitingFixture({ kind, text }),
      waitingMessages.en,
      taskMessages.en,
    );
    return { detail, headline };
  };

  it("are the words alone", () => {
    expect(
      saidIn("comment", "@Zhe **B is best**, see [the list](/base/prices)\n\n- [ ] sign"),
    ).toEqual({
      headline: "@Zhe B is best, see the list ☐ sign",
      detail: null,
    });
  });

  it("leave out the table below the first line of a change", () => {
    const { detail, headline } = saidIn(
      "change_request",
      "New prices for 2027\n\nSupplier B is cheaper:\n\n| Pot | Old | New |\n| --- | ---: | ---: |\n| Big | 45 | 39 |\n\n- Small stays",
    );
    expect(headline).toBe("New prices for 2027");
    expect(detail).toBe("Supplier B is cheaper: Small stays");
  });
});
