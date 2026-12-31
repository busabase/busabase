// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { ChangeRequestVO, CommentVO, ReviewVO } from "busabase-contract/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ChangeRequestDiscussion, FinishReviewComposer } from "./change-request-review";

const lin = { id: "lin", name: "Lin", email: "lin@example.com", image: null };
const claude = {
  slug: "claude-acp",
  name: "Claude Code",
  transport: "stdio",
  available: true,
  connectedAgents: [],
};

const change = (over: Partial<ChangeRequestVO> = {}) =>
  ({
    id: "crq_1",
    status: "in_review",
    submittedBy: "lin",
    submittedByUser: lin,
    reviews: [],
    operations: [],
    ...over,
  }) as unknown as ChangeRequestVO;

const makeClient = (over: Record<string, unknown> = {}) =>
  ({
    listAgentCatalog: vi.fn(async () => [claude]),
    listComments: vi.fn(async () => []),
    listMentionableMembers: vi.fn(async () => [lin]),
    ...over,
  }) as unknown as BusabaseDashboardApiClient;

const show = (client = makeClient(), changeRequest = change()) => {
  const onApprove = vi.fn();
  const onReject = vi.fn();
  const { hook, history } = memoryLocation({ path: "/inbox/crq_1", record: true });
  const queries = new QueryClient();
  const view = (shown: ChangeRequestVO) => (
    <QueryClientProvider client={queries}>
      <Router hook={hook}>
        <FinishReviewComposer
          changeRequest={shown}
          client={client}
          onApprove={onApprove}
          onClose={vi.fn()}
          onMerge={vi.fn()}
          onReject={onReject}
          pendingAction={null}
        />
      </Router>
    </QueryClientProvider>
  );
  const { rerender } = render(view(changeRequest));
  return {
    client,
    history,
    onApprove,
    onReject,
    update: (next: ChangeRequestVO) => rerender(view(next)),
  };
};
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const type = (value: string) =>
  fireEvent.change(box(), { target: { value, selectionStart: value.length } });
const requestChanges = () =>
  fireEvent.click(screen.getByRole("radio", { name: /Request changes/ }));
const send = () => fireEvent.click(screen.getByRole("button", { name: "Request changes" }));

describe("the box a change is sent back from", () => {
  afterEach(cleanup);

  it("asks nobody anything before `@` is typed", () => {
    const { client } = show();
    requestChanges();
    type("shorten the title");
    expect(client.listAgentCatalog).not.toHaveBeenCalled();
    expect(client.listMentionableMembers).not.toHaveBeenCalled();
    expect(screen.getByText("Type @ to mention a teammate or an agent.")).toBeTruthy();
  });

  it("offers agents and people for `@`, and sends along who was picked", async () => {
    const { client, onReject } = show();
    requestChanges();
    type("  shorten it @");
    const agent = await screen.findByRole("button", { name: /Claude Code/ });
    expect(screen.getByRole("button", { name: /Lin/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect an agent" })).toBeNull();
    expect(client.listMentionableMembers).toHaveBeenCalledWith({
      subjectId: "crq_1",
      subjectType: "change_request",
    });

    fireEvent.mouseDown(agent);
    expect(box().value).toBe("  shorten it @Claude Code ");
    expect(screen.getByText(/mentioned agent will start working/)).toBeTruthy();
    send();
    // The offsets are those of the words as they are saved.
    expect(onReject).toHaveBeenCalledWith("crq_1", "shorten it @Claude Code", [
      { type: "agent", id: "claude-acp", start: 11, end: 23 },
    ]);
  });

  it("keeps who was picked when the verdict changes to approving", async () => {
    const { onApprove } = show();
    requestChanges();
    type("@L");
    fireEvent.mouseDown(await screen.findByRole("button", { name: /Lin/ }));
    type("@Lin thanks");
    fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onApprove).toHaveBeenCalledWith("crq_1", "@Lin thanks", [
      { type: "member", id: "lin", start: 0, end: 4 },
    ]);
  });

  it("says how to get an agent when there is none", async () => {
    const { history } = show(makeClient({ listAgentCatalog: vi.fn(async () => []) }));
    requestChanges();
    type("@");
    fireEvent.mouseDown(await screen.findByRole("button", { name: "Connect an agent" }));
    expect(history).toEqual(["/inbox/crq_1", "/agents/new"]);
  });

  it("offers people only to somebody who may not use agents, without an error", async () => {
    const forbidden = Object.assign(new Error("Requires write"), { code: "FORBIDDEN" });
    show(makeClient({ listAgentCatalog: vi.fn().mockRejectedValue(forbidden) }));
    requestChanges();
    type("@");
    expect(await screen.findByRole("button", { name: /Lin/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Loading agents…")).toBeNull());
    expect(screen.queryByRole("button", { name: "Connect an agent" })).toBeNull();
    expect(screen.queryByText("Couldn't load agents.")).toBeNull();
  });

  it("says that agents are still to come, and stays in view as they come in", async () => {
    let answer = (_: unknown[]) => {};
    const catalog = new Promise<unknown[]>((resolve) => {
      answer = resolve;
    });
    // The list grows below a box that may be the last thing on the page.
    const reveal = vi.fn();
    Element.prototype.scrollIntoView = reveal;
    show(makeClient({ listAgentCatalog: vi.fn(() => catalog) }));
    requestChanges();
    type("@");
    expect(await screen.findByRole("button", { name: /Lin/ })).toBeTruthy();
    expect(screen.getByText("Loading agents…")).toBeTruthy();
    expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
    reveal.mockClear();
    answer([claude]);
    expect(await screen.findByRole("button", { name: /Claude Code/ })).toBeTruthy();
    expect(screen.queryByText("Loading agents…")).toBeNull();
    expect(reveal).toHaveBeenCalled();
  });

  it("says so when the agents could not be loaded, and tries again", async () => {
    const listAgentCatalog = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([claude]);
    show(makeClient({ listAgentCatalog }));
    requestChanges();
    type("@");
    expect(await screen.findByText("Couldn't load agents.")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: /Claude Code/ })).toBeTruthy();
  });

  it("closes the list with Escape and keeps the words", async () => {
    show();
    requestChanges();
    type("mail me @");
    await screen.findByRole("button", { name: /Claude Code/ });
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("button", { name: /Claude Code/ })).toBeNull();
    expect(box().value).toBe("mail me @");
  });

  it("is empty again once the change was sent back", () => {
    const { update } = show();
    requestChanges();
    type("shorten it");
    update(change({ status: "changes_requested" }));
    expect(box().value).toBe("");
  });
});

describe("the words of a review below it", () => {
  afterEach(cleanup);

  const review = {
    id: "rev_1",
    reviewerId: "kim",
    reviewer: { id: "kim", name: "Kim", email: null, image: null },
    verdict: "rejected",
    reason: "@Claude shorten it",
    createdAt: "2026-12-31T08:00:00.000Z",
  } as unknown as ReviewVO;
  const comment = (over: Partial<CommentVO> = {}) =>
    ({
      id: "com_1",
      authorId: "kim",
      author: review.reviewer,
      body: "@Claude shorten it",
      mentions: [
        {
          id: "cmn_1",
          type: "agent",
          targetId: "claude-acp",
          label: "Claude",
          start: 0,
          end: 7,
          dispatchStatus: "linked",
          sessionId: "ses_1",
          error: null,
        },
      ],
      rootCommentId: null,
      resolvedAt: null,
      deletedAt: null,
      editedAt: null,
      createdAt: review.createdAt,
      ...over,
    }) as unknown as CommentVO;
  const showDiscussion = (comments: CommentVO[]) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChangeRequestDiscussion
          auditEvents={[]}
          changeRequest={change({ status: "changes_requested", reviews: [review] })}
          client={makeClient({ listComments: vi.fn(async () => comments) })}
        />
      </QueryClientProvider>,
    );

  it("says them once, in the comment that shows how the agent is doing", async () => {
    showDiscussion([comment()]);
    expect(await screen.findByRole("button", { name: "Open session" })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/shorten it/)).toHaveLength(1));
    expect(screen.getByText(/requested changes/i)).toBeTruthy();
  });

  it("keeps them on the review when that comment is gone or folded away", async () => {
    showDiscussion([comment({ resolvedAt: "2026-12-31T09:00:00.000Z" })]);
    await screen.findByRole("button", { name: "1 resolved" });
    expect(screen.getAllByText(/shorten it/)).toHaveLength(1);
  });
});
