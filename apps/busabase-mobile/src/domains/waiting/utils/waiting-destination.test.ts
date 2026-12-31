import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import { describe, expect, it } from "vitest";
import { waitingDestination } from "./waiting-destination";

const item = (given: Partial<WaitingItemVO>): WaitingItemVO => ({
  agentMay: "",
  askFirst: "",
  comment: null,
  dueAt: null,
  endsAt: null,
  from: null,
  href: null,
  id: "x1",
  kind: "comment",
  place: null,
  quiet: false,
  since: "2026-12-28T00:00:00.000Z",
  space: null,
  task: null,
  text: null,
  url: null,
  via: null,
  what: "Something new",
  ...given,
});

const task = (drafts: { changeRequestId: string }[] = []) => ({
  drafts: drafts.map((draft) => ({ message: null, place: null, ...draft })),
  newWords: null,
  overdue: false,
  state: "asked",
  taskId: "tsk1",
});

const comment = (subjectType: string, subjectId: string) => ({
  commentId: "c1",
  discussionId: "c1",
  inReplyTo: null,
  subjectId,
  subjectType,
});

describe("where a waiting thing opens on the phone", () => {
  it("opens a prepared change itself, one step less than its task", () => {
    expect(
      waitingDestination(
        item({ href: "/tasks/tsk1", kind: "task", task: task([{ changeRequestId: "crq1" }]) }),
      ),
    ).toEqual({ href: { params: { id: "crq1" }, pathname: "/change-requests/[id]" } });
    expect(waitingDestination(item({ href: "/tasks/tsk1", kind: "task", task: task() }))).toEqual({
      href: { params: { id: "tsk1" }, pathname: "/tasks/[id]" },
    });
  });

  it("opens what one agent proposed as a list of just those", () => {
    expect(
      waitingDestination(
        item({
          href: "/inbox?view=review&inboxPage=1&pile=agent%3Au1%3ACodex",
          id: "agent:u1:Codex",
          kind: "agent_changes",
          url: "https://shop.test/inbox",
        }),
      ),
    ).toEqual({
      href: { params: { pile: "agent:u1:Codex" }, pathname: "/drawer/change-requests" },
    });
  });

  it("opens the comment where it was written", () => {
    expect(
      waitingDestination(item({ comment: comment("node", "nod1"), href: "/doc/a?comment=c1" })),
    ).toEqual({ href: { params: { nodeId: "nod1" }, pathname: "/comments/[nodeId]" } });
    expect(
      waitingDestination(item({ comment: comment("record", "rec1"), href: "/base/b/rec1" })),
    ).toEqual({ href: { params: { id: "rec1" }, pathname: "/records/[id]" } });
  });

  it("opens what broke on the web, which is where it is repaired", () => {
    const url = "https://busabase.com/x";
    for (const [kind, href] of [
      ["broken_connection", "/home?settings=account&tab=integrations"],
      ["workflow_failure", "/workflow/refunds#failed-run1"],
      ["expiring_key", "/home?settings=account&tab=api-keys"],
      ["plan_limit", "/home?settings=space&tab=billing"],
      ["plan_full", "/home?settings=space&tab=billing"],
    ]) {
      expect(waitingDestination(item({ href, kind, url }))).toEqual({ url });
    }
  });

  it("knows the screens of reviews, approvals, agents and reminders", () => {
    const url = "https://busabase.com/x";
    expect(waitingDestination(item({ href: "/inbox/crq1", kind: "change_request", url }))).toEqual({
      href: { params: { id: "crq1" }, pathname: "/change-requests/[id]" },
    });
    expect(
      waitingDestination(
        item({ href: "/workflow/refunds#approval-run1", kind: "workflow_approval", url }),
      ),
    ).toEqual({ href: "/approvals" });
    expect(
      waitingDestination(item({ href: "/agents/my%20agent", kind: "agent_question", url })),
    ).toEqual({ href: { params: { slug: "my agent" }, pathname: "/agents/[slug]" } });
    expect(
      waitingDestination(item({ href: "/tasks/personal", kind: "personal_task", url })),
    ).toEqual({ href: { params: { layout: "list", tab: "personal" }, pathname: "/drawer/tasks" } });
  });

  it("opens the web page for what the app has no screen for, known or not", () => {
    const url = "https://busabase.com/invite/accept?id=1";
    expect(waitingDestination(item({ kind: "invitation", url }))).toEqual({ url });
    expect(
      waitingDestination(item({ href: "/home?settings=space", kind: "join_request", url })),
    ).toEqual({ url });
    expect(waitingDestination(item({ href: "/new/thing", kind: "from_the_future", url }))).toEqual({
      url,
    });
    expect(waitingDestination(item({ kind: "from_the_future" }))).toBeNull();
  });
});
