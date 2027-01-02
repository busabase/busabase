// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { waitingFixture, waitingListFixture } from "../../waiting/utils/waiting-fixture";
import { ChangeRequestsView } from "./change-requests-page";

const COUNTS = { approved: 9, changes: 0, created: 0, merged: 0, rejected: 0, review: 1000 };

const MEMBERS = ["Ben", "Mei"].map((name) => ({ id: name, name, email: null, image: null }));

const change = (id: string, status: string) => ({
  id,
  status,
  operations: [] as unknown[],
  reviews: [],
  operationCount: 0,
  submittedBy: "u1",
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
});

/** The same new record, sent in once more under each id. */
const newRecord = (id: string, status: string, name: string) => {
  const operation = {
    operation: "record_create",
    baseFields: null,
    headCommit: { message: "Add a lead", payload: { name } },
  };
  return {
    ...change(id, status),
    base: { id: "bse_1", name: "Leads", fields: [{ slug: "name", type: "text", position: 0 }] },
    operations: [operation],
    primaryOperation: operation,
    operationCount: 1,
  };
};

const open = (
  search: string,
  needsYou: ReturnType<typeof waitingFixture>[] = [],
  changeRequests: ReturnType<typeof change>[] = [
    change("crq_1", "in_review"),
    change("crq_2", "approved"),
  ],
) => {
  const inboxSnapshot = vi.fn(async (_input: unknown) => ({
    changeRequests,
    counts: COUNTS,
    page: 1,
    pageSize: 50,
    total: changeRequests.length,
    totalPages: 1,
  }));
  const server = {
    spaces: { members: vi.fn(async () => MEMBERS) },
    waiting: { list: vi.fn(async () => waitingListFixture({ needsYou })) },
    comments: {
      listMentions: vi.fn(async () => ({ items: [], total: 0, unreadCount: 0 })),
      markMentionsRead: vi.fn(async () => ({})),
    },
    changeRequests: {
      counts: vi.fn(async () => COUNTS),
      reviewCount: vi.fn(async () => ({ review: 1000 })),
      inboxSnapshot,
    },
  };
  const onBatchReview = vi.fn();
  const { hook, searchHook } = memoryLocation({ path: `/change-requests?${search}` });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <Router hook={hook} searchHook={searchHook}>
          <ChangeRequestsView
            isBatchPending={false}
            onBatchReview={onBatchReview}
            orpc={createTanstackQueryUtils(server as unknown as BusabaseORPCClient)}
          />
        </Router>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return { inboxSnapshot, onBatchReview };
};

afterEach(cleanup);

const listOpen = () => document.querySelector("[data-list][aria-current=page]")?.textContent;

describe("the list it opens on", () => {
  const mine = waitingFixture({ kind: "change_request", id: "crq_9", text: "New prices" });

  it("is the reader's part, with the same rows as in the Inbox and none of the others", async () => {
    open("", [mine, waitingFixture({ kind: "comment", id: "com_1", text: "And the tea?" })]);
    expect(await screen.findByText("New prices")).toBeTruthy();
    expect(screen.queryByText("And the tea?")).toBeNull();
    expect(listOpen()).toBe("Your turn1");
  });

  it("is what is in review when nothing there waits for them", async () => {
    const { inboxSnapshot } = open("", [waitingFixture({ kind: "comment", text: "And the tea?" })]);
    await screen.findByLabelText("Select all");
    expect(listOpen()).toBe("For review1000");
    expect(inboxSnapshot).toHaveBeenCalledTimes(1);
  });

  it("is the one the address names, also when that one is empty", async () => {
    open("changeList=waiting");
    expect(await screen.findByText("Nothing here is waiting for you")).toBeTruthy();
  });
});

describe("the changes of one person", () => {
  it("are what a link names, with their own numbers, and can be taken off again", async () => {
    const { inboxSnapshot } = open("changeList=review&inboxPage=3&inboxPageSize=50&changeBy=Ben");
    fireEvent.click(await screen.findByRole("button", { name: /Ben/ }));
    expect(inboxSnapshot).toHaveBeenLastCalledWith(
      { status: ["in_review"], submittedBy: "Ben", page: 3, pageSize: 50 },
      expect.anything(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
    await vi.waitFor(() =>
      // From the first page: theirs was another list.
      expect(inboxSnapshot).toHaveBeenLastCalledWith(
        { status: ["in_review"], page: 1, pageSize: 50 },
        expect.anything(),
      ),
    );
  });

  it("are not to choose among what the reader sent", async () => {
    const { inboxSnapshot } = open("changeList=created&changeBy=Ben");
    await vi.waitFor(() => expect(listOpen()).toMatch(/^Created/));
    expect(screen.queryByRole("button", { name: /Person|Ben/ })).toBeNull();
    expect(inboxSnapshot).toHaveBeenCalledWith(
      { mine: true, page: 1, pageSize: 50 },
      expect.anything(),
    );
  });
});

describe("the changes behind one line", () => {
  it("lists those only, says how many, and leads to all of them", async () => {
    const { inboxSnapshot } = open("changeList=review&inboxPage=1&pile=agent%3Au1%3ACodex");
    expect(await screen.findByText(/2 changes to look through/)).toBeTruthy();
    expect(inboxSnapshot).toHaveBeenCalledWith(
      {
        status: ["in_review", "approved"],
        waitingId: "agent:u1:Codex",
        page: 1,
        pageSize: 50,
      },
      expect.anything(),
    );
    const all = new URL(screen.getByText("View all").getAttribute("href") ?? "", "http://x");
    expect([all.searchParams.get("changeList"), all.searchParams.get("pile")]).toEqual([
      "review",
      "",
    ]);
    for (const tab of screen.getByTestId("list-tabs").querySelectorAll("a")) {
      expect(new URL(tab.href, "http://x").searchParams.get("pile"), tab.href).toBe("");
    }
  });

  it("takes the whole page with one tick; what is approved only has to be merged", async () => {
    const { onBatchReview } = open("changeList=review&inboxPage=1&pile=agent%3Au1%3ACodex");
    fireEvent.click(await screen.findByLabelText("Select all"));
    fireEvent.click(screen.getByRole("button", { name: "Approve & merge" }));
    expect(onBatchReview).toHaveBeenCalledWith("approveMerge", ["crq_1", "crq_2"], ["crq_2"]);
  });

  it("is not there without one", async () => {
    const { inboxSnapshot } = open("changeList=review");
    await screen.findByLabelText("Select all");
    expect(document.querySelector("[data-pile]")).toBeNull();
    expect(inboxSnapshot.mock.calls[0]?.[0]).toEqual({
      status: ["in_review"],
      page: 1,
      pageSize: 50,
    });
  });
});

describe("copies of one change", () => {
  const PILE = "changeList=review&inboxPage=1&pile=unassigned";
  const sent = [
    newRecord("crq_1", "approved", "Acme"),
    newRecord("crq_2", "approved", "Acme"),
    newRecord("crq_3", "approved", "Acme"),
    newRecord("crq_4", "in_review", "Globex"),
  ];
  const rows = () => screen.getAllByTestId("change-request-row").length;

  it("are one row, and one tick for the page leaves the hidden ones alone", async () => {
    const { onBatchReview } = open(PILE, [], sent);
    const more = await screen.findByRole("button", {
      name: "2 more with exactly the same content",
    });
    expect(rows()).toBe(2);
    fireEvent.click(screen.getByLabelText("Select all"));
    expect(screen.getByText("2 selected")).toBeTruthy();
    fireEvent.click(more);
    expect(rows()).toBe(4);
    fireEvent.click(screen.getByLabelText("Select all"));
    expect(screen.getByText("4 selected")).toBeTruthy();
    // Hidden again, they are not part of what the buttons act on.
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Approve & merge" }));
    expect(onBatchReview).toHaveBeenCalledWith("approveMerge", ["crq_1", "crq_4"], ["crq_1"]);
  });

  it("say in a mixed list which are approved already", async () => {
    open(PILE, [], sent);
    expect((await screen.findAllByText("Approved · ready to merge")).length).toBe(1);
  });

  it("say nothing about it where the list is of one status", async () => {
    open("changeList=approved", [], sent.slice(0, 3));
    await screen.findAllByTestId("change-request-row");
    expect(screen.queryByText("Approved · ready to merge")).toBeNull();
  });
});
