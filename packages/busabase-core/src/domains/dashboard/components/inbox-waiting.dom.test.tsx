// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { WaitingVO } from "busabase-contract/domains/waiting/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { waitingFixture, waitingListFixture } from "../../waiting/utils/waiting-fixture";
import { InboxView } from "./inbox";

const NO_COUNTS = { approved: 0, changes: 0, created: 0, merged: 0, rejected: 0, review: 0 };

const open = (waiting: WaitingVO | Error) => {
  const server = {
    waiting: {
      list: vi.fn(async (): Promise<WaitingVO> => {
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
          activeView="waiting"
          isBatchPending={false}
          onBatchReview={() => {}}
          orpc={orpc}
        />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return server;
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

afterEach(cleanup);

describe("the Inbox's first tab", () => {
  it("stays put when the server fails, and tries again when asked to", async () => {
    const server = open(
      Object.assign(new Error("Internal server error"), { code: "INTERNAL_SERVER_ERROR" }),
    );
    const again = await screen.findByRole("button", { name: "Retry" }, { timeout: 4000 });
    expect(screen.queryByText("Internal server error"), "in words for the reader").toBeNull();
    const tab = screen.getByTestId("inbox-view-tabs").querySelector("a");
    expect(tab?.textContent, "a 0 would say that nothing waits").toBe("Waiting for you");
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
    expect(tab?.textContent).toBe("Waiting for you1");
  });

  it("shows what is in review on a server without the list, and asks it once", async () => {
    const server = open(Object.assign(new Error("Not Found"), { code: "NOT_FOUND" }));
    await waitFor(() => expect(server.changeRequests.inboxSnapshot).toHaveBeenCalled());
    await settled();
    expect(server.waiting.list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("does not say that nothing waits when it could read only a part", async () => {
    open({ ...waitingListFixture(), incomplete: true });
    expect(await screen.findByText(/there may be more/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
