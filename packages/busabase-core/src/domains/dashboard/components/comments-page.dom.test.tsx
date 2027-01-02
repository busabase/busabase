// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { WaitingVO } from "busabase-contract/domains/waiting/types";
import type { DiscussionVO, ListDiscussionsInput } from "busabase-contract/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { waitingFixture, waitingListFixture } from "../../waiting/utils/waiting-fixture";
import { CommentsView } from "./comments-page";

const person = (name: string) => ({ id: name, name, email: null, image: null });
const said = (name: string, body: string): DiscussionVO["first"] => ({
  commentId: `com_${body}`,
  authorId: name,
  author: person(name),
  via: null,
  body,
  createdAt: "2026-12-28T00:00:00.000Z",
});
const discussion = (body: string, more: Partial<DiscussionVO> = {}): DiscussionVO => ({
  id: body,
  subjectType: "node",
  subjectId: "nod_1",
  place: "Spring menu",
  href: "/doc/menu?comment=com_1",
  open: true,
  replies: 0,
  first: said("Lin", body),
  last: null,
  ...more,
});

/** A server of today counts by kind. */
const waitingOn = (needsYou: ReturnType<typeof waitingFixture>[]): WaitingVO => {
  const waiting = waitingListFixture({ needsYou });
  const byKind: Record<string, number> = {};
  for (const { kind } of needsYou) byKind[kind] = (byKind[kind] ?? 0) + 1;
  return { ...waiting, needsYou: { ...waiting.needsYou, byKind } };
};

const open = (search: string, waiting: WaitingVO = waitingOn([])) => {
  window.history.replaceState(null, "", `/comments${search}`);
  const server = {
    spaces: { members: vi.fn(async () => [person("Lin"), person("Mei")]) },
    waiting: { list: vi.fn(async () => waiting) },
    comments: {
      listMentions: vi.fn(async () => ({
        items: [
          {
            commentId: "com_1",
            subjectType: "node",
            subjectId: "nod_1",
            body: "@Mei which price?",
            authorId: "Lin",
            author: person("Lin"),
            createdAt: "2026-12-28T00:00:00.000Z",
            unread: true,
            href: "/doc/menu?comment=com_1",
            place: "Spring menu",
          },
        ],
        total: 1,
        unreadCount: 1,
      })),
      markMentionsRead: vi.fn(async (_input: unknown) => ({ marked: 1, unreadCount: 0 })),
      listDiscussions: vi.fn(async ({ page }: ListDiscussionsInput) =>
        page === 1
          ? {
              items: [
                discussion("Which cake?", {
                  open: false,
                  replies: 2,
                  last: said("Bo", "The round one"),
                }),
                discussion("Tea for 72?"),
              ],
              hasMore: true,
            }
          : // One of them was answered meanwhile, and stands on both pages now.
            { items: [discussion("Tea for 72?"), discussion("Open on Sunday?")], hasMore: false },
      ),
    },
  };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <CommentsView orpc={createTanstackQueryUtils(server as unknown as BusabaseORPCClient)} />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return server.comments;
};
const rows = () => [...document.querySelectorAll("[data-comment-row]")];
const listOpen = () => document.querySelector("[data-list][aria-current=page]")?.textContent;

afterEach(cleanup);

describe("the comments page", () => {
  it("can be narrowed to one person, and keeps them from one list to the next", async () => {
    const comments = open("?commentList=open", waitingOn([]));
    fireEvent.click(await screen.findByRole("button", { name: "Person" }));
    fireEvent.click(screen.getByRole("button", { name: /Lin$/ }));
    await vi.waitFor(() =>
      expect(comments.listDiscussions).toHaveBeenLastCalledWith(
        expect.objectContaining({ authorId: "Lin", page: 1, view: "open" }),
        expect.anything(),
      ),
    );
    expect(window.location.search).toBe("?commentList=open&commentBy=Lin");
    fireEvent.click(screen.getByRole("link", { name: /^Mentions you/ }));
    await vi.waitFor(() =>
      expect(comments.listMentions).toHaveBeenCalledWith(
        expect.objectContaining({ authorId: "Lin" }),
        expect.anything(),
      ),
    );
  });

  it("opens on what waits for an answer, and else on what mentions the reader", async () => {
    open(
      "",
      waitingOn([
        waitingFixture({ kind: "comment", id: "com_1", text: "Which price?" }),
        waitingFixture({ kind: "task", id: "tsk_1", text: "Hang the lights" }),
      ]),
    );
    expect(await screen.findByText("Which price?")).toBeTruthy();
    expect(screen.queryByText("Hang the lights")).toBeNull();
    expect(listOpen()).toBe("Your turn1");
    cleanup();

    open("");
    expect(await screen.findByText("@Mei which price?")).toBeTruthy();
    // How many of them are unread, also seen from the other tabs.
    await vi.waitFor(() => expect(listOpen()).toBe("Mentions you1"));
  });

  it("stays on what waits when part of it could not be read, and does not say it is nothing", async () => {
    open("", { ...waitingOn([]), incomplete: true });
    await vi.waitFor(() => expect(listOpen()).toBe("Your turn"));
    expect(screen.queryByText("@Mei which price?")).toBeNull();
  });

  it("offers only what an older server has", async () => {
    const comments = open("?commentList=open", waitingListFixture());
    expect(await screen.findByText("@Mei which price?")).toBeTruthy();
    expect([...document.querySelectorAll("[data-list]")].map((tab) => tab.textContent)).toEqual([
      "Your turn0",
      "Mentions you1",
    ]);
    expect(rows()).toHaveLength(1);
    // Asked once at most, before it was known what this server can do.
    expect(comments.listDiscussions.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("says who, where and whether it was read, and marks it as read on the way there", async () => {
    const comments = open("?commentList=mentions");
    const row = await screen.findByText("@Mei which price?");
    expect(rows()[0]?.textContent).toMatch(/Lin· Spring menuUnread/);
    fireEvent.click(row);
    await vi.waitFor(() =>
      expect(comments.markMentionsRead.mock.calls[0]?.[0]).toEqual({ commentId: "com_1" }),
    );
  });

  it("shows a discussion by its first word and its latest, and each one once", async () => {
    const comments = open("?commentList=joined");
    await screen.findByText(/The round one/);
    expect(rows()[0]?.textContent).toContain("Bo: The round one");
    expect(rows()[0]?.textContent).toContain("Closed");
    expect(rows()[1]?.textContent).not.toContain("Closed");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Open on Sunday?")).toBeTruthy();
    expect(rows()).toHaveLength(3);
    expect(comments.listDiscussions.mock.calls.map(([input]) => input)).toEqual([
      { page: 1, pageSize: 25, view: "joined" },
      { page: 2, pageSize: 25, view: "joined" },
    ]);
  });
});
