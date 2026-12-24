import type { liveEventSchema } from "busabase-contract/contract/busabase";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import {
  classifyLiveInvalidation,
  createLiveInvalidationBatcher,
  LIVE_INVALIDATION_WINDOW_MS,
  type LiveInvalidationBatch,
  NODE_METADATA_INVALIDATION_WINDOW_MS,
} from "./live-invalidation";

type BusabaseLiveEvent = z.infer<typeof liveEventSchema>;

const event = (
  kind: BusabaseLiveEvent["kind"],
  overrides: Partial<BusabaseLiveEvent> = {},
): BusabaseLiveEvent => ({
  kind,
  spaceId: "space-1",
  actorId: "user-1",
  changeRequestId: kind === "node.metadata_updated" ? null : "cr-1",
  baseId: null,
  nodeIds: [],
  recordIds: [],
  viewIds: [],
  operationCount: 0,
  ...overrides,
});

afterEach(() => vi.useRealTimers());

describe("live invalidation classification", () => {
  it("uses pending_review only as a notification signal", () => {
    const batch = classifyLiveInvalidation(event("change_request.pending_review"));
    expect([...batch.targets]).toEqual([]);
    expect([...batch.baseIds]).toEqual([]);
  });

  it("keeps node metadata updates away from ChangeRequest queries", () => {
    const batch = classifyLiveInvalidation(
      event("node.metadata_updated", { nodeIds: ["node-1"], baseId: "base-1" }),
    );
    expect([...batch.targets].sort()).toEqual([
      "archivedNodes",
      "auditEvents",
      "nodeDetail",
      "nodeRouteState",
      "nodes",
    ]);
    expect(batch.targets).not.toContain("records");
    expect(batch.targets).not.toContain("bases");
  });

  it("refreshes permission-dependent data only for explicitly marked ACL changes", () => {
    const batch = classifyLiveInvalidation(
      event("node.metadata_updated", {
        nodeIds: ["node-1"],
        reason: "acl",
      }),
    );
    expect([...batch.targets].sort()).toEqual([
      "archivedBases",
      "archivedNodes",
      "auditEvents",
      "bases",
      "memberAccess",
      "nodeDetail",
      "nodeRouteState",
      "nodes",
      "recordDetail",
      "recordHistory",
      "records",
      "recordsCount",
      "recordsPage",
    ]);
  });

  it("refreshes materialized resources only for merge events", () => {
    const created = classifyLiveInvalidation(
      event("change_request.created", { baseId: "base-1", recordIds: ["record-1"] }),
    );
    expect(created.targets).not.toContain("records");

    const merged = classifyLiveInvalidation(
      event("change_request.merged", {
        baseId: "base-1",
        nodeIds: ["node-1"],
        recordIds: ["record-1"],
      }),
    );
    expect(merged.targets).toContain("records");
    expect(merged.targets).toContain("nodes");
    expect(merged.targets).toContain("memberAccess");
    expect(merged.targets).toContain("nodeRouteState");
    expect(merged.baseIds).toContain("base-1");
  });
});

describe("live invalidation batching", () => {
  it("refreshes ACL-dependent records on the fast metadata window without review queries", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createLiveInvalidationBatcher(flush, NODE_METADATA_INVALIDATION_WINDOW_MS);
    batcher.push(event("node.metadata_updated", { reason: "acl", nodeIds: ["node-1"] }));
    vi.advanceTimersByTime(NODE_METADATA_INVALIDATION_WINDOW_MS - 1);
    expect(flush).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(flush).toHaveBeenCalledTimes(1);
    const batch = flush.mock.calls[0]?.[0] as LiveInvalidationBatch;
    expect(batch.targets).toContain("recordDetail");
    expect(batch.targets).toContain("recordsPage");
    expect(batch.targets).not.toContain("changeRequests");
    expect(batch.targets).not.toContain("inboxSnapshot");
  });

  it("refreshes the review queue when pending_review is the only received event", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createLiveInvalidationBatcher(flush, 50);
    batcher.push(event("change_request.pending_review"));
    vi.advanceTimersByTime(50);

    expect(flush).toHaveBeenCalledTimes(1);
    const batch = flush.mock.calls[0]?.[0] as LiveInvalidationBatch;
    expect([...batch.targets].sort()).toEqual([
      "changeRequestCounts",
      "changeRequests",
      "changeRequestsPaged",
      "inboxSnapshot",
      "recordHistory",
    ]);
  });

  it("bounds a 100-event CR burst to one invalidation batch", () => {
    vi.useFakeTimers();
    const flushed: LiveInvalidationBatch[] = [];
    const batcher = createLiveInvalidationBatcher((batch) => flushed.push(batch));

    for (let index = 0; index < 100; index++) {
      batcher.push(event("change_request.created", { changeRequestId: `cr-${index}` }));
      batcher.push(event("change_request.pending_review", { changeRequestId: `cr-${index}` }));
    }

    vi.advanceTimersByTime(LIVE_INVALIDATION_WINDOW_MS - 1);
    expect(flushed).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(flushed).toHaveLength(1);
    expect([...(flushed[0]?.targets ?? [])].sort()).toEqual([
      "auditEvents",
      "changeRequestCounts",
      "changeRequests",
      "changeRequestsPaged",
      "inboxSnapshot",
      "recordHistory",
    ]);
  });

  it("starts a new bounded window after the previous batch flushes", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createLiveInvalidationBatcher(flush, 50);
    batcher.push(event("change_request.updated"));
    vi.advanceTimersByTime(50);
    batcher.push(event("change_request.reviewed"));
    vi.advanceTimersByTime(50);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("flushes pending targets immediately in stale-only mode", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createLiveInvalidationBatcher(flush, 50);
    batcher.push(event("change_request.created"));

    batcher.flush({ refetchType: "none" });

    expect(flush).toHaveBeenCalledTimes(1);
    const [batch, options] = flush.mock.calls[0] as [
      LiveInvalidationBatch,
      { refetchType: "none" },
    ];
    expect(batch.targets).toContain("changeRequests");
    expect(options).toEqual({ refetchType: "none" });

    // The superseded timer must not flush the same batch a second time.
    vi.advanceTimersByTime(50);
    expect(flush).toHaveBeenCalledTimes(1);
  });
});

describe("record history live scopes", () => {
  it("batches identified records once and widens when a pending event lost its persisted pair", () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const batcher = createLiveInvalidationBatcher(flush, 50);
    for (let i = 0; i < 100; i++)
      batcher.push(event("change_request.merged", { recordIds: ["r1"] }));
    vi.advanceTimersByTime(50);
    expect(flush).toHaveBeenCalledTimes(1);
    expect([...flush.mock.calls[0][0].historyRecordIds]).toEqual(["r1"]);
    batcher.push(event("change_request.created", { changeRequestId: "one", recordIds: ["r1"] }));
    batcher.push(event("change_request.pending_review", { changeRequestId: "missed" }));
    vi.advanceTimersByTime(50);
    expect(flush.mock.calls[1][0].targets).toContain("recordHistory");
    expect(flush.mock.calls[1][0].historyRecordIds).toBeUndefined();
  });
});
