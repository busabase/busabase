import type { ActivityItemVO, RecordVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import {
  buildActivityEventFromItem,
  withoutRepeats,
} from "../src/domains/dashboard/helpers/activity-events";
import { coreMessagesByLocale } from "../src/i18n/catalog";

/**
 * `buildActivityEventFromItem` renders one server-paginated activity descriptor
 * into a feed row. The audit row's href resolves through the descriptor's own
 * `record` (server-resolved) rather than a client-side records map — these tests
 * pin that resolution (correct slug, graceful fallback, CR routing).
 */

const makeRecord = (id: string, slug: string): RecordVO =>
  ({
    id,
    baseId: "base1",
    headCommitId: "commit1",
    parentRecordId: null,
    parentCommitId: null,
    status: "active",
    createdBy: "user1",
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    base: { slug, name: "My Base", fields: [{ slug: "name", type: "text" }] },
    headCommit: { payload: { name: `title-${id}` } },
  }) as unknown as RecordVO;

const auditItem = (
  id: string,
  recordId: string | null,
  record: RecordVO | null,
  changeRequestId: string | null = null,
): ActivityItemVO =>
  ({
    kind: "audit",
    timestamp: "2026-01-02T00:00:00.000Z",
    auditEvent: {
      id,
      action: "record.viewed",
      actorId: "user1",
      actor: null,
      baseId: "base1",
      recordId,
      changeRequestId,
      operationId: null,
      commitId: null,
      metadata: {},
      createdAt: "2026-01-02T00:00:00.000Z",
    },
    record,
  }) as unknown as ActivityItemVO;

describe("buildActivityEventFromItem", () => {
  it("translates direct audit actions instead of displaying their raw enum", () => {
    const messages = coreMessagesByLocale["zh-CN"];
    const audit = auditItem("a0", null, null);
    if (audit.kind !== "audit") throw new Error("Expected audit event");

    const event = buildActivityEventFromItem(
      { ...audit, auditEvent: { ...audit.auditEvent, action: "node.purged" } },
      messages,
    );

    expect(event?.actionLabel).toBe(messages.activity.actions["node.purged"]);
    expect(event?.title).toBe(messages.activity.deletedContent);
    expect(event?.body).toBe("");
    expect(event?.title).not.toContain("node.purged");
    expect(event?.title).not.toBe(messages.activity.changeRequestMerged);
  });

  it("says that a task was passed on because somebody left", () => {
    const { activity } = coreMessagesByLocale["zh-CN"];
    const audit = auditItem("a-left", null, null);
    if (audit.kind !== "audit") throw new Error("Expected audit event");
    const label = (metadata: Record<string, unknown>) =>
      buildActivityEventFromItem(
        { ...audit, auditEvent: { ...audit.auditEvent, action: "task.reassigned", metadata } },
        coreMessagesByLocale["zh-CN"],
      )?.actionLabel;
    expect(label({ from: "a", to: "b" })).toBe(activity.taskActions.reassigned);
    expect(label({ from: "a", to: "b", left: "assignee" })).toBe(activity.taskActions.left);
  });

  it("translates review verdicts while preserving user-authored record titles", () => {
    const messages = coreMessagesByLocale.ja;
    const audit = auditItem("a-review", null, null);
    if (audit.kind !== "audit") throw new Error("Expected audit event");

    const event = buildActivityEventFromItem(
      {
        ...audit,
        auditEvent: {
          ...audit.auditEvent,
          action: "change_request.reviewed",
          metadata: { verdict: "approved" },
        },
      },
      messages,
    );

    expect(event?.title).toContain(messages.activity.verdictApproved);
    expect(event?.title).not.toContain("approved");
  });

  it("resolves an audit row's href from the descriptor's record", () => {
    const event = buildActivityEventFromItem(auditItem("a1", "rec1", makeRecord("rec1", "mybase")));
    expect(event?.id).toBe("audit:a1");
    expect(event?.href).toBe("/base/mybase/rec1");
    expect(event?.tone).toBe("audit");
  });

  it("falls back to /base/unknown when the descriptor carries no record", () => {
    const event = buildActivityEventFromItem(auditItem("a2", "missing", null));
    expect(event?.href).toBe("/base/unknown/missing");
  });

  it("routes an audit row with no record to its change request", () => {
    const event = buildActivityEventFromItem(auditItem("a3", null, null, "cr9"));
    expect(event?.href).toBe("/inbox/cr9");
  });

  it.each([
    ["node.visibility_updated", { to: "private" }, "受限 · 仅被授权的成员可见"],
    ["node.visibility_updated", { to: "workspace" }, "本空间所有成员"],
    ["node.visibility_updated", { from: "private", to: null }, "跟随所在文件夹"],
    ["node.access_granted", { principalName: "Mia", role: "write" }, "Mia · 可写入"],
    ["node.access_granted", { principalName: "Mia", role: "manage" }, "Mia · 可管理"],
    ["node.share_updated", { capability: "read" }, "只读"],
    // A name nobody translated is left out rather than shown as code.
    ["node.access_granted", { principalName: "Mia", role: "toString" }, "Mia"],
  ])("says what %s with %o set", (action, metadata, body) => {
    const item = auditItem("level", null, null);
    if (item.kind !== "audit") throw new Error("expected an audit item");
    const event = buildActivityEventFromItem(
      {
        ...item,
        auditEvent: { ...item.auditEvent, action: action as never, metadata },
        node: { id: "nod1", type: "doc", slug: "plan", name: "Plan" },
      },
      coreMessagesByLocale["zh-CN"],
    );
    expect(event).toMatchObject({ title: "Plan", body, href: "/doc/plan" });
  });

  it("names the new role of a member, and opens nothing for a change of the whole space", () => {
    const item = auditItem("role", null, null);
    if (item.kind !== "audit") throw new Error("expected an audit item");
    const of = (action: string, metadata: Record<string, unknown>) =>
      buildActivityEventFromItem(
        { ...item, auditEvent: { ...item.auditEvent, action: action as never, metadata } },
        coreMessagesByLocale["zh-CN"],
      );
    expect(of("member.role_updated", { principalName: "Mia", role: "admin" })).toMatchObject({
      title: "Mia",
      body: "管理员",
      href: null,
    });
    expect(of("space.instructions_updated", {})).toMatchObject({
      title: "整个空间",
      body: "",
      href: null,
    });
  });

  it("builds a record row from the descriptor's own record", () => {
    const item = {
      kind: "record",
      timestamp: "2026-01-01T00:00:00.000Z",
      record: makeRecord("rec5", "slug5"),
    } as unknown as ActivityItemVO;
    const event = buildActivityEventFromItem(item);
    expect(event?.id).toBe("record:rec5");
    expect(event?.href).toBe("/base/slug5/rec5");
    expect(event?.tone).toBe("record");
  });

  it("shows owner and channel without a credential label when no credential exists", () => {
    const item = {
      kind: "change_request",
      timestamp: "2026-01-01T00:00:00.000Z",
      changeRequest: {
        id: "cr1",
        status: "in_review",
        submittedBy: "usr_1",
        submittedByUser: { id: "usr_1", name: "Kelly", email: null, image: null, role: "owner" },
        sourceAttribution: { displayName: null, ownerName: "Kelly", channel: "web_ui" },
        sourceMeta: {},
        operations: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    } as unknown as ActivityItemVO;

    const event = buildActivityEventFromItem(item);
    expect(event?.actorName).toBe("Kelly");
    expect(event?.provenance?.byline).toBe("via Web UI");
    expect(event?.provenance?.channelLabel).toBe("Web UI");
    expect(event?.provenance?.ownerLabel).toBeUndefined();
  });

  it("uses provenance owner as the actor for user-channel writes", () => {
    const item = {
      kind: "change_request",
      timestamp: "2026-01-01T00:00:00.000Z",
      changeRequest: {
        id: "cr_owner",
        status: "in_review",
        submittedBy: "local-admin",
        submittedByUser: {
          id: "local-admin",
          name: "Local Admin",
          email: null,
          image: null,
          role: "owner",
        },
        sourceAttribution: { displayName: null, ownerName: "Kelly", channel: "cli" },
        sourceMeta: {},
        operations: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    } as unknown as ActivityItemVO;

    const event = buildActivityEventFromItem(item);
    expect(event?.actorName).toBe("Kelly");
    expect(event?.provenance?.byline).toBe("via CLI");
    expect(event?.provenance?.ownerLabel).toBeUndefined();
  });

  it("uses the owner as actor and keeps credential plus channel in a quiet byline", () => {
    const item = {
      kind: "change_request",
      timestamp: "2026-01-01T00:00:00.000Z",
      changeRequest: {
        id: "cr2",
        status: "in_review",
        submittedBy: "usr_1",
        submittedByUser: { id: "usr_1", name: "Kelly", email: null, image: null, role: "owner" },
        sourceAttribution: {
          displayName: "Writer integration",
          ownerName: "Kelly",
          channel: "sdk",
        },
        sourceMeta: {},
        operations: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    } as unknown as ActivityItemVO;

    const event = buildActivityEventFromItem(item);
    expect(event?.actorName).toBe("Kelly");
    expect(event?.provenance?.byline).toBe("via Writer integration · SDK");
    expect(event?.provenance?.channelLabel).toBe("SDK");
    expect(event?.provenance?.credentialLabel).toBe("Writer integration");
    expect(event?.provenance?.ownerLabel).toBeUndefined();
    expect(event?.provenance?.byline).not.toContain("Human");
    expect(event?.provenance?.byline).not.toContain("AI Agent");
    expect(event?.provenance?.byline).not.toContain("API Key:");
  });
});

const change = (status: string, operationCount = 1) => {
  const operation = (id: string, name: string) => ({
    id,
    operation: "record_create",
    status: "pending",
    headCommitId: `commit-${id}`,
    headCommit: { author: "bob", authorUser: null, payload: { name }, message: "" },
  });
  const operations = ["Ann", "Cy"]
    .slice(0, operationCount)
    .map((name, i) => operation(`op${i}`, name));
  return {
    id: "cr1",
    status,
    submittedBy: "bob",
    submittedByUser: { id: "bob", name: "Bob", email: null, image: null },
    sourceAttribution: null,
    sourceMeta: {},
    base: {
      id: "bse1",
      name: "Leads",
      slug: "leads",
      fields: [{ slug: "name", name: "Name", type: "text", required: true, options: {} }],
    },
    operations,
    operationCount,
    primaryOperation: operations[0],
  };
};
type Change = ReturnType<typeof change>;
const timestamp = "2026-01-01T00:00:00.000Z";
const sent = (changeRequest: Change) =>
  ({ kind: "change_request", timestamp, changeRequest }) as unknown as ActivityItemVO;
const part = (changeRequest: Change, operationId = "op0") =>
  ({ kind: "operation", timestamp, operationId, changeRequest }) as unknown as ActivityItemVO;
const did = (actorId: string, action: string, changeRequest: Change | null, verdict?: string) => {
  const item = auditItem(`${actorId}-${action}`, null, null, "cr1");
  if (item.kind !== "audit") throw new Error("expected an audit item");
  return {
    ...item,
    changeRequest,
    auditEvent: { ...item.auditEvent, actorId, action, metadata: { verdict } },
  } as unknown as ActivityItemVO;
};

describe("a change request in the feed", () => {
  const messages = coreMessagesByLocale.en;
  const words = messages.activity;

  it("does not say that whoever sent a change also merged or approved it", () => {
    const label = (status: string) =>
      buildActivityEventFromItem(sent(change(status)), messages)?.actionLabel;
    expect(label("merged")).toBe("had a change request merged");
    expect(label("approved")).toBe("had a change request approved");
    expect(label("in_review")).toBe(words.openedChangeRequest);
  });

  it("names the change somebody sent, reviewed or merged", () => {
    const rowOf = (action: string, verdict?: string) =>
      buildActivityEventFromItem(did("kim", action, change("in_review"), verdict), messages);
    const title = buildActivityEventFromItem(sent(change("in_review")), messages)?.title;
    expect(title).toContain("Ann");
    expect(rowOf("change_request.created")).toMatchObject({
      actionLabel: words.openedChangeRequest,
      sourceLabel: "Leads",
      title,
    });
    expect(rowOf("change_request.merged")).toMatchObject({
      actionLabel: words.mergedChangeRequest,
      title,
    });
    expect(rowOf("change_request.reviewed", "approved")?.actionLabel).toBe(
      words.approvedChangeRequest,
    );
    expect(rowOf("change_request.reviewed", "rejected")).toMatchObject({
      actionLabel: words.reviewedChangeRequest,
      body: words.verdictRejected,
    });
    // A comment on it, too.
    expect(rowOf("comment.created")?.title).toBe(title);
  });

  it("shows one thing once", () => {
    const open = change("in_review");
    const created = did("bob", "change_request.created", open);
    expect(withoutRepeats([created, sent(open), part(open)])).toEqual([created]);
    expect(withoutRepeats([sent(open), part(open)])).toEqual([sent(open)]);
    expect(withoutRepeats([part(open)])).toEqual([part(open)]);
  });

  it("shows one thing once without accounts, where the writer is always `producer`", () => {
    const open = { ...change("in_review"), submittedBy: "local-editor" };
    const larger = { ...change("in_review", 2), submittedBy: "local-editor" };
    for (const { headCommit } of [...open.operations, ...larger.operations]) {
      headCommit.author = "producer";
    }
    const created = did("local-editor", "change_request.created", open);
    expect(withoutRepeats([created, sent(open), part(open)])).toEqual([created]);
    const parts = [part(larger, "op0"), part(larger, "op1")];
    expect(withoutRepeats([sent(larger), ...parts])).toEqual([sent(larger), ...parts]);
    // Somebody else rewrote it since.
    const rewritten = { ...change("in_review"), submittedBy: "local-editor" };
    expect(withoutRepeats([sent(rewritten), part(rewritten)])).toHaveLength(2);
  });

  it("keeps what says something else", () => {
    const merged = change("merged");
    const byKim = did("kim", "change_request.merged", merged);
    const created = did("bob", "change_request.created", merged);
    // Kim merged it, Bob's was merged, and Bob sent it.
    expect(withoutRepeats([byKim, sent(merged), part(merged), created])).toEqual([
      byKim,
      sent(merged),
      created,
    ]);
    const larger = change("in_review", 2);
    const parts = [part(larger, "op0"), part(larger, "op1")];
    const event = did("bob", "change_request.created", larger);
    expect(withoutRepeats([event, sent(larger), ...parts])).toEqual([event, ...parts]);
    const comment = did("bob", "comment.created", merged);
    expect(withoutRepeats([comment, sent(merged)])).toEqual([comment, sent(merged)]);
  });
});
