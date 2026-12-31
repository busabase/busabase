import { describe, expect, it } from "vitest";
import { readChangeList, readChangeQueue, readPile } from "./change-request-lists";
import { movedTo } from "./moved-pages";

describe("movedTo", () => {
  it("takes the old tabs of the Inbox to the page they became", () => {
    for (const view of ["review", "changes", "created", "approved", "merged", "rejected"]) {
      const [path, query = ""] = (movedTo(`/inbox?view=${view}`) ?? "").split("?");
      expect(path).toBe("/change-requests");
      expect(readChangeList(query)).toBe(view);
    }
    expect(movedTo("/inbox?view=mentions&inboxPage=1")).toBe(
      "/comments?inboxPage=1&commentList=mentions",
    );
  });

  it("keeps the pile, the page, the space and the place on the page", () => {
    const moved = movedTo(
      "/inbox?space=tnl_1&view=review&inboxPage=2&pile=agent%3Au1%3ACodex#review-nod_1",
    );
    const url = new URL(moved ?? "", "http://x");
    expect(readPile(url.search)).toBe("agent:u1:Codex");
    expect(url.searchParams.get("inboxPage")).toBe("2");
    expect(url.searchParams.get("space")).toBe("tnl_1");
    expect(url.searchParams.has("view")).toBe(false);
    expect(url.hash).toBe("#review-nod_1");
  });

  it("lets somebody go on with the queue that an old link was opened from", () => {
    const moved = movedTo("/inbox/crq_1?view=review&inboxPage=2&inboxPageSize=25&inboxItem=crq_1");
    const [path, query = ""] = (moved ?? "").split("?");
    expect(path).toBe("/inbox/crq_1");
    expect(readChangeQueue(query)).toEqual({ list: "review", page: 2, pageSize: 25 });
    expect(movedTo(moved ?? "")).toBeNull();
  });

  it("leaves the Inbox and every single change request where they are", () => {
    for (const href of [
      "/inbox",
      "/inbox?view=waiting",
      "/inbox?view=nonsense",
      "/inbox/crq_1",
      "/inbox/crq_1/opr_2?changeList=review&inboxPage=1",
      "/base/orders?view=review",
      "/change-requests",
      "/comments?commentList=open",
    ]) {
      expect(movedTo(href), href).toBeNull();
    }
  });

  it("finds a change request under the name of its list, too", () => {
    expect(movedTo("/change-requests/crq_1/opr_2?space=a")).toBe("/inbox/crq_1/opr_2?space=a");
  });
});
