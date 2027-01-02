// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { ListWaitingInput, WaitingVO } from "busabase-contract/domains/waiting/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { waitingFixture, waitingListFixture } from "../../waiting/utils/waiting-fixture";
import { ChangeRequestsView } from "./change-requests-page";
import { InboxView } from "./inbox";

const NO_COUNTS = { approved: 0, changes: 0, created: 0, merged: 0, rejected: 0, review: 0 };

const open = (waiting: WaitingVO | Error, search = "") => {
  window.history.replaceState(null, "", `/inbox${search}`);
  const server = {
    spaces: { members: vi.fn(async () => []) },
    waiting: {
      list: vi.fn(async (_input?: ListWaitingInput): Promise<WaitingVO> => {
        if (waiting instanceof Error) throw waiting;
        return waiting;
      }),
    },
    comments: {
      listMentions: vi.fn(async () => ({ items: [], total: 0, unreadCount: 0 })),
      markMentionsRead: vi.fn(async () => ({})),
    },
    changeRequests: {
      counts: vi.fn(async () => NO_COUNTS),
      reviewCount: vi.fn(async () => ({ review: 0 })),
      inboxSnapshot: vi.fn(async () => ({
        changeRequests: [],
        counts: NO_COUNTS,
        page: 1,
        total: 0,
        totalPages: 1,
      })),
    },
  };
  const orpc = createTanstackQueryUtils(server as unknown as BusabaseORPCClient);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <InboxView
          orpc={orpc}
          otherwise={
            <ChangeRequestsView isBatchPending={false} onBatchReview={() => {}} orpc={orpc} />
          }
        />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return server;
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

afterEach(cleanup);

describe("the Inbox", () => {
  it("stays put when the server fails, and tries again when asked to", async () => {
    const server = open(
      Object.assign(new Error("Internal server error"), { code: "INTERNAL_SERVER_ERROR" }),
    );
    const again = await screen.findByRole("button", { name: "Retry" }, { timeout: 4000 });
    expect(screen.queryByText("Internal server error"), "in words for the reader").toBeNull();
    const tab = screen.getByTestId("list-tabs").querySelector("a");
    expect(tab?.textContent, "a 0 would say that nothing waits").toBe("All");
    const asked = server.waiting.list.mock.calls.length;
    await settled();
    // It used to change to the review list and back, reading both each time.
    expect(server.waiting.list).toHaveBeenCalledTimes(asked);
    expect(server.changeRequests.inboxSnapshot).not.toHaveBeenCalled();
    server.waiting.list.mockResolvedValue(
      waitingListFixture({ needsYou: [waitingFixture({ text: "New prices" })] }),
    );
    fireEvent.click(again);
    expect(await screen.findByText("New prices")).toBeTruthy();
    expect(tab?.textContent).toBe("All1");
  });

  it("shows what is in review on a server without the list, and asks it once", async () => {
    const server = open(Object.assign(new Error("Not Found"), { code: "NOT_FOUND" }));
    await waitFor(() => expect(server.changeRequests.inboxSnapshot).toHaveBeenCalled());
    await settled();
    expect(server.waiting.list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  const mixed = [
    waitingFixture({ kind: "task", id: "tsk_1", text: "Hang the lights" }),
    waitingFixture({ kind: "personal_task", id: "ptk_1", text: "Buy cups" }),
    waitingFixture({ kind: "comment", id: "com_1", text: "Which price?" }),
    waitingFixture({ kind: "agent_changes", id: "agent:u1:Codex", text: null, amount: 5 }),
  ];
  const tabs = () =>
    [...screen.getByTestId("list-tabs").querySelectorAll("a")].map((tab) => tab.textContent);
  const rows = () =>
    [...document.querySelectorAll("[data-waiting]")].map((row) => row.getAttribute("data-waiting"));

  it("has every kind of thing, says which one each is, and counts them", async () => {
    open(waitingListFixture({ needsYou: mixed }));
    await screen.findByText("Hang the lights");
    expect(rows()).toEqual(["task", "personal_task", "comment", "agent_changes"]);
    expect(tabs()).toEqual(["All4", "Tasks2", "Change requests1", "Comments1"]);
    expect([...document.querySelectorAll("[data-area]")].map((tag) => tag.textContent)).toEqual([
      "Tasks",
      "Tasks",
      "Comments",
      "Change requests",
    ]);
  });

  it("can be narrowed to one of them", async () => {
    open(waitingListFixture({ needsYou: mixed }), "?inboxKind=tasks");
    await screen.findByText("Hang the lights");
    expect(rows()).toEqual(["task", "personal_task"]);
    // It says so above already.
    expect(document.querySelector("[data-area]")).toBeNull();
  });

  it("leads from one kind to all there is of it, not to the same rows again", async () => {
    // Somebody who comes from a calendar turned to March still gets the task list.
    const was = "&taskLayout=calendar&taskWeek=2027-03-07&changeList=waiting&commentList=waiting";
    for (const [kind, name, path, says] of [
      ["tasks", "All tasks", "/tasks", { taskLayout: "list" }],
      ["changes", "All change requests", "/change-requests", { changeList: "review" }],
      ["comments", "All comments", "/comments", { commentList: "open" }],
    ] as const) {
      // Also when nothing of it waits.
      open(waitingListFixture(), `?inboxKind=${kind}${was}`);
      const link = await screen.findByRole<HTMLAnchorElement>("link", { name });
      const { pathname, searchParams } = new URL(link.href, "http://x");
      expect(pathname).toBe(path);
      expect(Object.fromEntries(searchParams)).toMatchObject(says);
      expect(searchParams.has("inboxKind")).toBe(false);
      cleanup();
    }
    for (const search of ["", "?inboxKind=other"]) {
      open(waitingListFixture({ needsYou: mixed }), search);
      await waitFor(() => expect(tabs()[0]).toBe("All4"));
      const names = screen.getAllByRole("link").map((link) => link.textContent);
      expect(names.filter((name) => name?.startsWith("All "))).toEqual([]);
      cleanup();
    }
  });

  it("has what belongs to no page, too, and a way to it only then", async () => {
    const broken = waitingFixture({ kind: "broken_connection", id: "con_1", text: "Gmail" });
    // From a server that is newer than this page.
    const unknown = waitingFixture({ kind: "brand_new", id: "new_1", what: "Something new" });
    open(waitingListFixture({ needsYou: [...mixed, broken, unknown] }), "?inboxKind=other");
    await screen.findByText("Gmail");
    expect(rows()).toEqual(["broken_connection", "brand_new"]);
    expect(tabs().at(-1)).toBe("Other2");
  });

  it("asks for the first ones of a kind when they stand behind more than it was given", async () => {
    const all = waitingListFixture({ needsYou: mixed.slice(0, 1) });
    all.needsYou = { ...all.needsYou, count: 61, byKind: { task: 58, comment: 3 } };
    const server = open(all, "?inboxKind=comments");
    const own = waitingListFixture({ needsYou: [mixed[2] as (typeof mixed)[number]] });
    server.waiting.list.mockImplementation(async (input) => (input?.kinds ? own : all));
    expect(await screen.findByText("Which price?")).toBeTruthy();
    expect(server.waiting.list.mock.calls.at(-1)?.[0]).toEqual({
      scope: "space",
      limit: 50,
      kinds: ["comment"],
    });
    expect(tabs()).toEqual(["All61", "Tasks58", "Change requests0", "Comments3"]);
    expect(screen.getByText("2 more")).toBeTruthy();
  });

  it("does not say that nothing waits when it could read only a part", async () => {
    open({ ...waitingListFixture(), incomplete: true });
    expect(await screen.findByText(/there may be more/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
