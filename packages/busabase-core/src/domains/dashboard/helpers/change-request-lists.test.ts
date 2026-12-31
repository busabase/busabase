import { mergeSearchIntoHref } from "openlib/ui/dashboard";
import { describe, expect, it } from "vitest";
import {
  CHANGE_LISTS,
  changeListHref,
  changeQueueFilter,
  inboxNeighborPage,
  readChangeList,
  readChangeQueue,
  readPile,
  writeChangeQueue,
} from "./change-request-lists";

const queryOf = (href: string) => href.split("?")[1] ?? "";

describe("the list in the address", () => {
  it("is the one it names, and none for anything else", () => {
    for (const key of CHANGE_LISTS) expect(readChangeList(`?changeList=${key}`)).toBe(key);
    for (const search of ["", "?changeList=nonsense", "?panel=open", "?view=merged"]) {
      expect(readChangeList(search)).toBeNull();
    }
  });

  it("changes with a click, back on page 1 and without the pile", () => {
    for (const from of CHANGE_LISTS) {
      for (const to of CHANGE_LISTS) {
        const now = `?changeList=${from}&inboxPage=4&pile=unassigned&demo=1`;
        const search = queryOf(mergeSearchIntoHref(changeListHref(to), now, "/change-requests"));
        expect(readChangeList(search), `${from} -> ${to}`).toBe(to);
        expect(readPile(search)).toBeUndefined();
        expect(new URLSearchParams(search).get("inboxPage")).toBe("1");
        expect(new URLSearchParams(search).get("demo")).toBe("1");
      }
    }
  });

  it("goes to one change request and no further", () => {
    const now = "?changeList=merged&inboxPage=4";
    expect(queryOf(mergeSearchIntoHref("/inbox/crq_1", now))).toContain("changeList=merged");
    for (const href of ["/home", "/inbox", "/comments", "/base/orders"]) {
      expect(queryOf(mergeSearchIntoHref(href, now))).not.toContain("changeList");
    }
  });
});

describe("the queue somebody reviews", () => {
  it("round-trips the selected list and page without dropping unrelated search state", () => {
    const search = writeChangeQueue("space=remote&lang=zh-CN", {
      list: "review",
      page: 3,
      pageSize: 25,
    });
    expect(readChangeQueue(search)).toEqual({ list: "review", page: 3, pageSize: 25 });
    expect(new URLSearchParams(search).get("space")).toBe("remote");
    expect(new URLSearchParams(search).get("lang")).toBe("zh-CN");
  });

  it("keeps to the pile it was opened from, and forgets it on another list", () => {
    const search = writeChangeQueue("changeList=review", {
      list: "review",
      page: 1,
      pageSize: 50,
      pile: "agent:u1:Codex",
    });
    const context = readChangeQueue(search);
    expect(context?.pile).toBe("agent:u1:Codex");
    expect(changeQueueFilter(context ?? { list: "review" })).toEqual({
      status: ["in_review", "approved"],
      waitingId: "agent:u1:Codex",
    });
    expect(readPile(search.replace("changeList=review", "changeList=merged"))).toBeUndefined();
    expect(readPile("changeList=review&pile=")).toBeUndefined();
  });

  it("does not treat a direct link or malformed paging data as a queue", () => {
    expect(readChangeQueue("changeList=review")).toBeNull();
    expect(readChangeQueue("changeList=review&inboxPage=0&inboxPageSize=50")).toBeNull();
    expect(readChangeQueue("changeList=review&inboxPage=1&inboxPageSize=500")).toBeNull();
    expect(readChangeQueue("changeList=unknown&inboxPage=1&inboxPageSize=50")).toBeNull();
  });
});

describe("its neighbors", () => {
  it("uses the displayed order within a page", () => {
    expect(inboxNeighborPage(["new", "middle", "old"], "middle", "previous", 2, 4)).toEqual({
      id: "new",
      page: 2,
    });
    expect(inboxNeighborPage(["new", "middle", "old"], "middle", "next", 2, 4)).toEqual({
      id: "old",
      page: 2,
    });
  });

  it("points to an adjacent page only at a page boundary", () => {
    expect(inboxNeighborPage(["first", "last"], "last", "next", 2, 4)).toEqual({ page: 3 });
    expect(inboxNeighborPage(["first", "last"], "first", "previous", 2, 4)).toEqual({
      page: 1,
    });
    expect(inboxNeighborPage(["first", "last"], "last", "next", 4, 4)).toBeNull();
    expect(inboxNeighborPage(["first", "last"], "missing", "next", 2, 4)).toBeNull();
  });
});
