import "server-only";

import { ORPCError } from "@orpc/server";
import { and, count, eq, ne } from "drizzle-orm";
import type { z } from "zod";
import { getContextSpaceId, resolveActorId, withContextSourceMeta } from "../../../context";
import { getDb } from "../../../db";
import {
  busabaseChangeRequests,
  busabaseCommits,
  busabaseOperations,
  busabaseViews,
} from "../../../db/schema";
import { insertAuditEvent } from "../../../logic/audit";
import { insertCommit } from "../../../logic/commits";
import {
  getChangeRequest,
  mergeChangeRequest,
  reviewChangeRequest,
} from "../../../logic/cr-lifecycle";
import { id, now } from "../../../logic/kernel";
import { publishChangeRequestPendingReview } from "../../../logic/live-events";
import {
  assertBaseChangeRequestPermission,
  hasNodePermission,
  shouldAutoMerge,
} from "../../../logic/node-acl";
import { ensureReady } from "../../../logic/seed";
import {
  createViewInputSchema,
  deleteViewInputSchema,
  restoreViewInputSchema,
  updateViewInputSchema,
} from "../../../logic/store";
import { normalizeViewConfig } from "../../../logic/vo";
import { deriveViewSlug } from "../utils/view-slug";
import { baseNotFound, lastViewDeleteRejected } from "./errors";
import { getBase, listViews } from "./queries";
import { assertViewConfigQueryableOrThrow } from "./reverse-relations";
import { assertViewPresentationConfig } from "./view-presentation";

export {
  createViewInputSchema,
  deleteViewInputSchema,
  restoreViewInputSchema,
  updateViewInputSchema,
};

/** Caller-supplied viewId doesn't resolve (or isn't active) — a genuine "not found" client error. */
const viewNotFound = (viewId: string) =>
  new ORPCError("NOT_FOUND", { message: `View not found: ${viewId}` });

/**
 * Shared tail for all four view proposals: read the change request back and,
 * when the actor may auto-merge, approve + merge it in the same call so the
 * caller gets the materialized View instead of having to poll/approve/merge
 * itself in three separate calls.
 *
 * Node-scoped on purpose (not `reviewChangeRequest`/`mergeChangeRequest`'s own
 * internal workspace-level check), consistent with createBase / createDoc /
 * createFileNode / createFileTreeNode / the record endpoints: an actor
 * restricted by node ACL still can't auto-merge onto a Base they don't hold
 * node-level `write` on.
 */
const finalizeViewChangeRequest = async (args: {
  changeRequestId: string;
  baseId: string;
  baseNodeId: string;
  requestedAutoMerge: boolean | undefined;
  submittedBy: string;
  label: string;
}) => {
  const autoMerge = shouldAutoMerge(
    args.requestedAutoMerge,
    await hasNodePermission(args.baseNodeId, "write", args.submittedBy),
  );

  if (!autoMerge) {
    // Emitted HERE, not at the call sites: a CR that is about to be auto-merged
    // never becomes reviewable, so announcing it as pending review pings a human
    // about work that vanishes microseconds later. Publishing before deciding
    // (which is what the four callers used to do) produced exactly that phantom
    // notification.
    await publishChangeRequestPendingReview({
      spaceId: getContextSpaceId(),
      baseId: args.baseId,
      changeRequestId: args.changeRequestId,
      submittedBy: resolveActorId(args.submittedBy),
    });
    const changeRequest = await getChangeRequest(args.changeRequestId);
    if (!changeRequest) {
      throw new Error(`Failed to create view ${args.label} change request`);
    }
    return { ...changeRequest, materialized: false as const };
  }

  await reviewChangeRequest(args.changeRequestId, { verdict: "approved" }, { automatic: true });
  const merged = await mergeChangeRequest(args.changeRequestId, { automatic: true });
  if (!merged.view) {
    throw new Error(`Auto-merge did not produce a view (${args.label})`);
  }
  return { ...merged.view, materialized: true as const };
};

export const createViewChangeRequest = async (
  baseId: string,
  input: z.input<typeof createViewInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const base = await getBase(baseId);
  if (!base) {
    throw baseNotFound(baseId);
  }
  // Proposing needs changeRequest on the Base — the level the API-key policy
  // declares; a web session is held to it only by this check.
  await assertBaseChangeRequestPermission(base.id);

  const rawParsed = createViewInputSchema.parse(input);
  assertViewPresentationConfig(base.fields, rawParsed.config);
  assertViewConfigQueryableOrThrow(base.fields, rawParsed.config);
  const existingViews = await listViews(base.id);
  const takenSlugs = new Set(existingViews.map((view) => view.slug));
  if (rawParsed.slug !== undefined && takenSlugs.has(rawParsed.slug)) {
    throw new ORPCError("CONFLICT", {
      message: `View slug already exists: "${rawParsed.slug}". Pass a different slug, or omit it to have one generated.`,
    });
  }
  const parsed = {
    ...rawParsed,
    slug: rawParsed.slug ?? deriveViewSlug(rawParsed.name, takenSlugs),
  };

  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  const timestamp = now();
  const fields = {
    config: parsed.config,
    description: parsed.description,
    name: parsed.name,
    slug: parsed.slug,
    type: parsed.type,
  };

  await insertCommit(db, {
    id: commitId,
    baseId: base.id,
    operationId: null,
    parentCommitId: null,
    payload: fields,
    operation: "view_create",
    message: parsed.message,
    author: resolveActorId(parsed.submittedBy),
    createdAt: timestamp,
  });
  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId: base.id,
    status: "in_review",
    submittedBy: resolveActorId(parsed.submittedBy),
    sourceMeta: withContextSourceMeta({ subject: "view", viewSlug: parsed.slug }),
    reviewPolicySnapshot: base.reviewPolicy,
    mergeSummary: {},
    rejectedReason: null,
    reviewedAt: null,
    mergedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.insert(busabaseOperations).values({
    id: operationId,
    changeRequestId,
    baseId: base.id,
    operation: "view_create",
    status: "pending",
    targetRecordId: null,
    targetViewId: null,
    sourceRecordId: null,
    sourceCommitId: null,
    baseCommitId: null,
    headCommitId: commitId,
    deleteMode: "archive",
    mergedRecordId: null,
    mergedViewId: null,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.update(busabaseCommits).set({ operationId }).where(eq(busabaseCommits.id, commitId));
  await insertAuditEvent(db, {
    action: "change_request.created",
    actorId: parsed.submittedBy,
    baseId: base.id,
    changeRequestId,
    commitId,
    operationId,
    metadata: { operation: "view_create", viewSlug: parsed.slug },
  });
  return finalizeViewChangeRequest({
    changeRequestId,
    baseId: base.id,
    baseNodeId: base.nodeId,
    requestedAutoMerge: parsed.autoMerge,
    submittedBy: parsed.submittedBy,
    label: "create",
  });
};

export const createUpdateViewChangeRequest = async (
  viewId: string,
  input: z.input<typeof updateViewInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const [view] = await db
    .select()
    .from(busabaseViews)
    .where(and(eq(busabaseViews.id, viewId), eq(busabaseViews.spaceId, getContextSpaceId())))
    .limit(1);
  if (!view || view.status !== "active") {
    throw viewNotFound(viewId);
  }
  const base = await getBase(view.baseId);
  if (!base) {
    // view.baseId is an internal FK we just resolved the view through, not a
    // client-supplied id — a miss here means the data is inconsistent, not that
    // the caller passed a bad id. Keep as a plain Error (500) to surface the bug.
    throw new Error(`Base not found: ${view.baseId}`);
  }
  // Proposing needs changeRequest on the Base — the level the API-key policy
  // declares; a web session is held to it only by this check.
  await assertBaseChangeRequestPermission(base.id);

  const parsed = updateViewInputSchema.parse(input);
  assertViewConfigQueryableOrThrow(base.fields, parsed.config);
  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  const timestamp = now();
  // Persist only the metadata the caller actually changed. In particular a
  // pending rename must never restore its old field-visibility snapshot.
  // Keep a full config for review, but retain a merge baseline only for keys
  // the caller supplied. Undefined means omitted; null and empty arrays clear.
  const configPatch = parsed.config
    ? Object.fromEntries(Object.entries(parsed.config).filter(([, value]) => value !== undefined))
    : undefined;
  assertViewPresentationConfig(base.fields, configPatch);
  const currentConfig = normalizeViewConfig(view.config);
  const fields = {
    ...(configPatch !== undefined
      ? {
          config: { ...currentConfig, ...configPatch },
          configPatch,
          configBase: Object.fromEntries(
            Object.keys(configPatch).map((key) => [
              key,
              currentConfig[key as keyof typeof currentConfig],
            ]),
          ),
        }
      : {}),
    ...(parsed.description !== undefined ? { description: parsed.description } : {}),
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    ...(parsed.type !== undefined ? { type: parsed.type } : {}),
    ...(parsed.position !== undefined ? { position: parsed.position } : {}),
  };

  await insertCommit(db, {
    id: commitId,
    baseId: view.baseId,
    operationId: null,
    parentCommitId: null,
    payload: fields,
    operation: "view_update",
    message: parsed.message,
    author: resolveActorId(parsed.submittedBy),
    createdAt: timestamp,
  });
  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId: view.baseId,
    status: "in_review",
    submittedBy: resolveActorId(parsed.submittedBy),
    sourceMeta: withContextSourceMeta({ subject: "view", viewId: view.id }),
    reviewPolicySnapshot: base.reviewPolicy,
    mergeSummary: {},
    rejectedReason: null,
    reviewedAt: null,
    mergedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.insert(busabaseOperations).values({
    id: operationId,
    changeRequestId,
    baseId: view.baseId,
    operation: "view_update",
    status: "pending",
    targetRecordId: null,
    targetViewId: view.id,
    sourceRecordId: null,
    sourceCommitId: null,
    baseCommitId: null,
    headCommitId: commitId,
    deleteMode: "archive",
    mergedRecordId: null,
    mergedViewId: null,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.update(busabaseCommits).set({ operationId }).where(eq(busabaseCommits.id, commitId));
  await insertAuditEvent(db, {
    action: "change_request.updated",
    actorId: parsed.submittedBy,
    baseId: view.baseId,
    changeRequestId,
    commitId,
    operationId,
    metadata: { operation: "view_update", viewId: view.id },
  });
  return finalizeViewChangeRequest({
    changeRequestId,
    baseId: base.id,
    baseNodeId: base.nodeId,
    requestedAutoMerge: parsed.autoMerge,
    submittedBy: parsed.submittedBy,
    label: "update",
  });
};

export const createDeleteViewChangeRequest = async (
  viewId: string,
  input?: z.input<typeof deleteViewInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const [view] = await db
    .select()
    .from(busabaseViews)
    .where(and(eq(busabaseViews.id, viewId), eq(busabaseViews.spaceId, getContextSpaceId())))
    .limit(1);
  if (!view || view.status !== "active") {
    throw viewNotFound(viewId);
  }
  const base = await getBase(view.baseId);
  if (!base) {
    // Internal FK, not client input — see comment in createUpdateViewChangeRequest.
    throw new Error(`Base not found: ${view.baseId}`);
  }
  // Proposing needs changeRequest on the Base — the level the API-key policy
  // declares; a web session is held to it only by this check.
  await assertBaseChangeRequestPermission(base.id);

  // A Base keeps at least one view (it opens on the leftmost). Checked here so
  // the caller hears it immediately instead of after a reviewer approves, and
  // again inside the merge transaction (mergeViewDelete) for the race where two
  // pending deletes would each remove one of the last two views.
  const [remaining] = await db
    .select({ total: count() })
    .from(busabaseViews)
    .where(
      and(
        eq(busabaseViews.baseId, view.baseId),
        eq(busabaseViews.status, "active"),
        ne(busabaseViews.id, view.id),
      ),
    );
  if (Number(remaining?.total ?? 0) === 0) {
    throw lastViewDeleteRejected();
  }

  const parsed = deleteViewInputSchema.parse(input);
  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  const timestamp = now();
  const fields = {
    config: normalizeViewConfig(view.config),
    description: view.description,
    name: view.name,
    slug: view.slug,
  };

  await insertCommit(db, {
    id: commitId,
    baseId: view.baseId,
    operationId: null,
    parentCommitId: null,
    payload: fields,
    operation: "view_delete",
    message: parsed.message,
    author: resolveActorId(parsed.submittedBy),
    createdAt: timestamp,
  });
  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId: view.baseId,
    status: "in_review",
    submittedBy: resolveActorId(parsed.submittedBy),
    sourceMeta: withContextSourceMeta({ subject: "view", viewId: view.id }),
    reviewPolicySnapshot: base.reviewPolicy,
    mergeSummary: {},
    rejectedReason: null,
    reviewedAt: null,
    mergedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.insert(busabaseOperations).values({
    id: operationId,
    changeRequestId,
    baseId: view.baseId,
    operation: "view_delete",
    status: "pending",
    targetRecordId: null,
    targetViewId: view.id,
    sourceRecordId: null,
    sourceCommitId: null,
    baseCommitId: null,
    headCommitId: commitId,
    deleteMode: "archive",
    mergedRecordId: null,
    mergedViewId: null,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.update(busabaseCommits).set({ operationId }).where(eq(busabaseCommits.id, commitId));
  await insertAuditEvent(db, {
    action: "change_request.deleted",
    actorId: parsed.submittedBy,
    baseId: view.baseId,
    changeRequestId,
    commitId,
    operationId,
    metadata: { operation: "view_delete", viewId: view.id },
  });
  return finalizeViewChangeRequest({
    changeRequestId,
    baseId: base.id,
    baseNodeId: base.nodeId,
    requestedAutoMerge: parsed.autoMerge,
    submittedBy: parsed.submittedBy,
    label: "delete",
  });
};

export const createRestoreViewChangeRequest = async (
  viewId: string,
  input?: z.input<typeof restoreViewInputSchema>,
) => {
  await ensureReady();
  const db = await getDb();
  const [view] = await db
    .select()
    .from(busabaseViews)
    .where(and(eq(busabaseViews.id, viewId), eq(busabaseViews.spaceId, getContextSpaceId())))
    .limit(1);
  if (!view) {
    throw viewNotFound(viewId);
  }
  if (view.status !== "archived") {
    throw new Error(`View is not archived: ${viewId}`);
  }
  const base = await getBase(view.baseId);
  if (!base) {
    // Internal FK, not client input — see comment in createUpdateViewChangeRequest.
    throw new Error(`Base not found: ${view.baseId}`);
  }
  // Proposing needs changeRequest on the Base — the level the API-key policy
  // declares; a web session is held to it only by this check.
  await assertBaseChangeRequestPermission(base.id);

  const parsed = restoreViewInputSchema.parse(input ?? {});
  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  const timestamp = now();
  const fields = {
    config: normalizeViewConfig(view.config),
    description: view.description,
    name: view.name,
    slug: view.slug,
  };

  await insertCommit(db, {
    id: commitId,
    baseId: view.baseId,
    operationId: null,
    parentCommitId: null,
    payload: fields,
    operation: "view_restore",
    message: parsed.message,
    author: resolveActorId(parsed.submittedBy),
    createdAt: timestamp,
  });
  await db.insert(busabaseChangeRequests).values({
    id: changeRequestId,
    baseId: view.baseId,
    status: "in_review",
    submittedBy: resolveActorId(parsed.submittedBy),
    sourceMeta: withContextSourceMeta({ subject: "view", viewId: view.id }),
    reviewPolicySnapshot: base.reviewPolicy,
    mergeSummary: {},
    rejectedReason: null,
    reviewedAt: null,
    mergedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.insert(busabaseOperations).values({
    id: operationId,
    changeRequestId,
    baseId: view.baseId,
    operation: "view_restore",
    status: "pending",
    targetRecordId: null,
    targetViewId: view.id,
    sourceRecordId: null,
    sourceCommitId: null,
    baseCommitId: null,
    headCommitId: commitId,
    deleteMode: "archive",
    mergedRecordId: null,
    mergedViewId: null,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await db.update(busabaseCommits).set({ operationId }).where(eq(busabaseCommits.id, commitId));
  await insertAuditEvent(db, {
    action: "change_request.created",
    actorId: parsed.submittedBy,
    baseId: view.baseId,
    changeRequestId,
    commitId,
    operationId,
    metadata: { operation: "view_restore", viewId: view.id },
  });
  return finalizeViewChangeRequest({
    changeRequestId,
    baseId: base.id,
    baseNodeId: base.nodeId,
    requestedAutoMerge: parsed.autoMerge,
    submittedBy: parsed.submittedBy,
    label: "restore",
  });
};
