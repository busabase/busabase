// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { waitingListFixture } from "../../waiting/utils/waiting-fixture";
import { InboxView } from "./inbox";

const COUNTS = { approved: 9, changes: 0, created: 0, merged: 0, rejected: 0, review: 1000 };

const change = (id: string, status: string) => ({
  id,
  status,
  operations: [],
  reviews: [],
  operationCount: 0,
  submittedBy: "u1",
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
});

const open = (search: string) => {
  const inboxSnapshot = vi.fn(async (_input: unknown) => ({
    changeRequests: [change("crq_1", "in_review"), change("crq_2", "approved")],
    counts: COUNTS,
    page: 1,
    pageSize: 50,
    total: 2,
    totalPages: 1,
  }));
  const server = {
    waiting: { list: vi.fn(async () => waitingListFixture()) },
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
  const { hook, searchHook } = memoryLocation({ path: `/inbox?${search}` });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <Router hook={hook} searchHook={searchHook}>
          <InboxView
            activeView="review"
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

describe("the changes behind one line", () => {
  it("lists those only, says how many, and leads to all of them", async () => {
    const { inboxSnapshot } = open("view=review&inboxPage=1&pile=agent%3Au1%3ACodex");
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
    expect([all.searchParams.get("view"), all.searchParams.get("pile")]).toEqual(["review", ""]);
    for (const tab of screen.getByTestId("inbox-view-tabs").querySelectorAll("a")) {
      expect(new URL(tab.href, "http://x").searchParams.get("pile"), tab.href).toBe("");
    }
  });

  it("takes the whole page with one tick; what is approved only has to be merged", async () => {
    const { onBatchReview } = open("view=review&inboxPage=1&pile=agent%3Au1%3ACodex");
    fireEvent.click(await screen.findByLabelText("Select all"));
    fireEvent.click(screen.getByRole("button", { name: "Approve & merge" }));
    expect(onBatchReview).toHaveBeenCalledWith("approveMerge", ["crq_1", "crq_2"], ["crq_2"]);
  });

  it("is not there without one", async () => {
    const { inboxSnapshot } = open("view=review");
    await screen.findByLabelText("Select all");
    expect(document.querySelector("[data-pile]")).toBeNull();
    expect(inboxSnapshot.mock.calls[0]?.[0]).toEqual({
      status: ["in_review"],
      page: 1,
      pageSize: 50,
    });
  });
});
