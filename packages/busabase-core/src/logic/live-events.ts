import type { liveEventSchema } from "busabase-contract/contract/busabase";
import { publishRealtimeMessage, subscribeRealtimeMessages } from "openlib/realtime";
import type { z } from "zod";
import { getContextTask } from "../context";
import { announceChangeRequestPendingReview } from "./node-subscriptions";

export type BusabaseLiveEvent = z.infer<typeof liveEventSchema>;

const channelForSpace = (spaceId: string) => `busabase:live:${spaceId}`;

export const publishBusabaseLiveEvent = async (event: BusabaseLiveEvent) => {
  await publishRealtimeMessage(channelForSpace(event.spaceId), event);
};

export interface ChangeRequestPendingReviewArgs {
  spaceId: string;
  baseId: string | null;
  changeRequestId: string;
  /** Whoever submitted the change request — excluded from its own notification. */
  submittedBy: string;
}

/**
 * The live-SSE half of `publishChangeRequestPendingReview` on its own. Only for
 * the two record paths (create/update) that historically broadcast BEFORE
 * deciding whether to auto-merge: they keep that live-event timing unchanged,
 * and announce the notification separately, only once the change request has
 * really been left for review.
 */
export const broadcastChangeRequestPendingReview = async (
  args: ChangeRequestPendingReviewArgs,
): Promise<void> => {
  // Held for the person who has the task: there is nothing to review yet.
  if (getContextTask()?.heldFor) return;
  try {
    await publishBusabaseLiveEvent({
      kind: "change_request.pending_review",
      spaceId: args.spaceId,
      actorId: args.submittedBy,
      changeRequestId: args.changeRequestId,
      baseId: args.baseId,
      nodeIds: [],
      recordIds: [],
      viewIds: [],
      operationCount: 0,
    });
  } catch {
    // Best-effort — a live-event/notification failure must never fail the
    // change-request creation that already committed above (Redis network
    // errors in cloud mode; a throwing subscriber re-entering synchronously
    // in local mode).
  }
};

/**
 * Fire whenever a change request freshly lands in `in_review` status — i.e. it
 * now needs a human reviewer and won't get one automatically. Called from every
 * `create*ChangeRequest` entry point that can produce an `in_review` row:
 * `record-ops.ts` (record create/update/delete/restore), `field-ops.ts` (base
 * field create/update/delete/convert/reorder/restore), `view-ops.ts` (view
 * create/update/delete/restore), `doc/handlers.ts` and `filetree/handlers.ts`
 * (doc/drive file edits), and `nodes.ts`'s `createNodeChangeRequest` when its
 * caller didn't pass `autoMerge` (the UI's default "New base/skill/folder" flow).
 * Skipped wherever a change auto-merges instead of entering review (e.g.
 * `autoMerge: true` callers, or code paths that call `recordMergedOperation`
 * directly) — those never sit in anyone's inbox, so there is nothing to notify.
 *
 * Two independent effects:
 *  - Always: broadcast an ephemeral `change_request.pending_review` live event
 *    over the space's SSE channel. Every connected dashboard tab decides for
 *    itself whether to pop a desktop Notification (open source's path — no
 *    persistence; see `use-live-sync.ts`).
 *  - `announceChangeRequestPendingReview`: auto-subscribe the submitter to the
 *    Change Request's node, then hand a `change_request.pending_review`
 *    notification event to the host's `onNotificationEvent` (busabase-cloud
 *    notifies the node's subscribers). Best-effort — a notification failure
 *    must never fail the change-request creation that triggered it.
 */
export const publishChangeRequestPendingReview = async (
  args: ChangeRequestPendingReviewArgs,
): Promise<void> => {
  await broadcastChangeRequestPendingReview(args);
  await announceChangeRequestPendingReview(args);
};

/**
 * Fire after a node's metadata is written directly — `updateNodeMetadata`, the
 * one node write that bypasses the change-request flow entirely (agents and the
 * SDK calling `PATCH /api/v1/nodes/{nodeId}/metadata`, and every rich-node
 * editor's Save button). Without this, such a write produced NO realtime signal
 * at all: other tabs kept rendering the previous whiteboard/workflow/HTML
 * document until their next window-focus refetch or a full page reload.
 *
 * `nodeIds` carrying the touched node is what makes `use-live-sync.ts`
 * invalidate the node-tree queries; `changeRequestId` is null because there is
 * no change request behind this event.
 */
export const publishNodeMetadataUpdated = async (args: {
  spaceId: string;
  nodeId: string;
  actorId: string;
  baseId: string | null;
  reason?: "acl";
}): Promise<void> => {
  try {
    await publishBusabaseLiveEvent({
      kind: "node.metadata_updated",
      ...(args.reason ? { reason: args.reason } : {}),
      spaceId: args.spaceId,
      actorId: args.actorId,
      changeRequestId: null,
      baseId: args.baseId,
      nodeIds: [args.nodeId],
      recordIds: [],
      viewIds: [],
      operationCount: 0,
    });
  } catch {
    // Best-effort, exactly like `publishChangeRequestPendingReview` above: the
    // metadata write has already committed, and a Redis hiccup (cloud) or a
    // throwing subscriber (local) must never turn a successful save into an error.
  }
};

/** ACL recomputation must refresh derived values, unlike ordinary content saves. */
export const publishNodeAclUpdated = async (args: {
  spaceId: string;
  nodeId: string;
  actorId: string;
  baseId: string | null;
}): Promise<void> => publishNodeMetadataUpdated({ ...args, reason: "acl" });

export async function* subscribeBusabaseLiveEvents(
  spaceId: string,
  signal?: AbortSignal,
): AsyncGenerator<BusabaseLiveEvent> {
  const queue: BusabaseLiveEvent[] = [];
  let wake: (() => void) | null = null;

  const unsubscribe = subscribeRealtimeMessages<BusabaseLiveEvent>(
    channelForSpace(spaceId),
    (event) => {
      queue.push(event);
      wake?.();
      wake = null;
    },
    signal,
  );

  try {
    while (!signal?.aborted) {
      const next = queue.shift();
      if (next) {
        yield next;
        continue;
      }

      await new Promise<void>((resolve) => {
        wake = resolve;
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  } finally {
    unsubscribe();
  }
}
