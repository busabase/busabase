// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { CommentVO } from "busabase-contract/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentsClient } from "../helpers/comments-client";
import { DashboardOrpcProvider } from "../orpc-context";
import { SubjectCommentThread } from "./comments";

const allowed = { edit: true, delete: true, resolve: true, reopen: true };

const comment = (id: string, over: Partial<CommentVO> = {}): CommentVO =>
  ({
    id,
    subjectType: "node",
    subjectId: "nod_1",
    nodeId: "nod_1",
    recordId: null,
    changeRequestId: null,
    operationId: null,
    commitId: null,
    rootCommentId: null,
    authorId: "alice",
    author: { id: "alice", name: "Alice", email: null, image: null },
    via: null,
    body: `body of ${id}`,
    mentions: [],
    resolvedAt: null,
    resolvedBy: null,
    editedAt: null,
    deletedAt: null,
    createdAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
    permissions: allowed,
    ...over,
  }) as CommentVO;

const makeClient = (comments: CommentVO[]) => {
  const client = {
    createComment: vi.fn(async () => comment("new")),
    createTasks: vi.fn(async () => ({ groupId: null, tasks: [] })),
    deleteComment: vi.fn(async (commentId: string) => ({ commentId })),
    listAgentCatalog: vi.fn(async () => []),
    listComments: vi.fn(async () => comments),
    listMentionableMembers: vi.fn(async () => [
      { id: "bob", name: "Bob", email: null, image: null },
    ]),
    reopenComment: vi.fn(async () => comment("reopened")),
    resolveComment: vi.fn(async () => comment("resolved")),
    updateComment: vi.fn(async () => comment("updated")),
  };
  return client as typeof client & CommentsClient;
};

const show = (
  client: CommentsClient,
  props: Partial<Parameters<typeof SubjectCommentThread>[0]> = {},
) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SubjectCommentThread client={client} subjectId="nod_1" subjectType="node" {...props} />
    </QueryClientProvider>,
  );

const type = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value, selectionStart: value.length } });

describe("SubjectCommentThread", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(cleanup);

  it("posts a reply into the discussion it belongs to", async () => {
    const client = makeClient([comment("root"), comment("child", { rootCommentId: "root" })]);
    show(client);
    const reply = await screen.findByText("body of child");
    const item = reply.closest("[data-comment-id]") as HTMLElement;
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    type(screen.getByPlaceholderText("Write a reply…"), "agreed");
    const replyButtons = screen.getAllByRole("button", { name: "Reply" });
    fireEvent.click(replyButtons.at(-1) as HTMLElement);
    await waitFor(() =>
      expect(client.createComment).toHaveBeenCalledWith(
        expect.objectContaining({ body: "agreed", replyToCommentId: "root" }),
      ),
    );
    await waitFor(() => expect(screen.queryByPlaceholderText("Write a reply…")).toBeNull());
  });

  it("keeps the text when posting fails, and a second try reuses the key", async () => {
    const client = makeClient([]);
    client.createComment.mockRejectedValueOnce(new Error("offline"));
    show(client);
    const box = await screen.findByPlaceholderText(/Add a comment/);
    type(box, "do not lose me");
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((box as HTMLTextAreaElement).value).toBe("do not lose me");

    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""));
    const keys = client.createComment.mock.calls.map(
      ([payload]: unknown[]) => (payload as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("folds resolved discussions away and opens them for a linked comment", async () => {
    const comments = [
      comment("open"),
      comment("done", { resolvedAt: "2026-12-25T09:00:00.000Z", resolvedBy: "alice" }),
    ];
    show(makeClient(comments));
    await screen.findByText("body of open");
    expect(screen.queryByText("body of done")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1 resolved" }));
    expect(screen.getByText("body of done")).toBeTruthy();
    cleanup();

    show(makeClient(comments), { highlightCommentId: "done" });
    expect(await screen.findByText("body of done")).toBeTruthy();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("offers only what the server allows", async () => {
    show(
      makeClient([
        comment("theirs", {
          permissions: { edit: false, delete: false, resolve: false, reopen: true },
        }),
      ]),
    );
    await screen.findByText("body of theirs");
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
  });

  it("tells the page that lists all discussions, which may be open beside it", async () => {
    const client = makeClient([comment("root")]);
    const listDiscussions = vi.fn(async () => ({ hasMore: false, items: [] }));
    const orpc = createTanstackQueryUtils({
      comments: { listDiscussions },
    } as unknown as BusabaseORPCClient);
    const Discussions = () => {
      useQuery(orpc.comments.listDiscussions.queryOptions({ input: { view: "open" } }));
      return null;
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DashboardOrpcProvider orpc={orpc}>
          <Discussions />
          <SubjectCommentThread client={client} subjectId="nod_1" subjectType="node" />
        </DashboardOrpcProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(listDiscussions).toHaveBeenCalledTimes(2));
  });

  it("resolves a discussion", async () => {
    const client = makeClient([comment("root")]);
    show(client);
    fireEvent.click(await screen.findByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(client.resolveComment).toHaveBeenCalledWith("root"));
  });

  describe("when it waits for the reader", () => {
    const mention = comment("ask", {
      body: "@Bob print it on Friday?\nThe big one",
      mentions: [
        {
          type: "member",
          id: "bob",
          targetId: "bob",
          label: "Bob",
          start: 0,
          end: 4,
          dispatchStatus: "not_applicable",
          sessionId: null,
          error: null,
        },
      ],
      waitsForYou: true,
    });

    it("is answered with one press, in the same discussion", async () => {
      const client = makeClient([mention, comment("other")]);
      show(client);
      // Only what waits has the button.
      expect(await screen.findAllByRole("button", { name: "Got it" })).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
      await waitFor(() =>
        expect(client.createComment).toHaveBeenCalledWith(
          expect.objectContaining({ body: "Got it", replyToCommentId: "ask" }),
        ),
      );
      expect(client.createTasks).not.toHaveBeenCalled();
    });

    it("becomes a task of theirs that knows where it came from", async () => {
      const client = makeClient([mention]);
      show(client);
      fireEvent.keyDown(await screen.findByRole("button", { name: "More actions" }), {
        key: "Enter",
      });
      fireEvent.click(await screen.findByRole("menuitem", { name: "I'll do it" }));
      await waitFor(() => expect(client.createTasks).toHaveBeenCalled());
      const [sent] = client.createTasks.mock.calls[0] as unknown as [Record<string, unknown>];
      expect(sent).toEqual({
        // Pressing twice is still one task.
        idempotencyKey: "take-ask",
        // What it is about comes from the comment too.
        sourceCommentId: "ask",
        tasks: [
          {
            assignee: "me",
            brief: { why: "print it on Friday?\nThe big one" },
            title: "print it on Friday?",
          },
        ],
      });
    });

    it("offers neither to somebody who may only read", async () => {
      show(makeClient([mention]), { readOnly: true });
      await screen.findByText(/The big one/);
      expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
      expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    });
  });

  it("offers the people who can open the content, not only earlier authors", async () => {
    const client = makeClient([]);
    show(client);
    type(await screen.findByPlaceholderText(/Add a comment/), "@Bo");
    expect(await screen.findByText("Bob")).toBeTruthy();
  });

  it("shows a deleted comment as a placeholder above its replies", async () => {
    show(
      makeClient([
        comment("root", { body: "", deletedAt: "2026-12-25T09:00:00.000Z" }),
        comment("child", { rootCommentId: "root" }),
      ]),
    );
    expect(await screen.findByText("This comment was deleted.")).toBeTruthy();
    expect(screen.getByText("body of child")).toBeTruthy();
  });

  it("says loading failed instead of claiming there are no comments", async () => {
    const client = makeClient([]);
    client.listComments.mockRejectedValue(new Error("down"));
    show(client);
    expect(await screen.findByText("Couldn't load comments.")).toBeTruthy();
    expect(screen.queryByText("No comments yet.")).toBeNull();
  });

  it("is read-only when asked", async () => {
    show(makeClient([comment("root")]), { readOnly: true });
    await screen.findByText("body of root");
    for (const name of ["Reply", "Resolve", "More actions", "Comment"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });
});
