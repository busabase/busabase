import "server-only";

import { ORPCError } from "@orpc/server";
import type {
  createRecordLayoutInputSchema,
  deleteRecordLayoutInputSchema,
  restoreRecordLayoutInputSchema,
  updateRecordLayoutInputSchema,
} from "busabase-contract/domains/base/contract/record-layout-schemas";
import type { z } from "zod";
import { resolveActorId, withContextSourceMeta } from "../../../context";
import { getDb } from "../../../db";
import { busabaseChangeRequests, busabaseOperations } from "../../../db/schema";
import { insertAuditEvent } from "../../../logic/audit";
import { insertCommit } from "../../../logic/commits";
import { finalizeChangeRequest } from "../../../logic/cr-lifecycle";
import { id, now } from "../../../logic/kernel";
import { assertNodePermission } from "../../../logic/node-acl";
import { baseNotFound } from "./errors";
import { getBase } from "./queries";
import {
  assertLayoutNameAvailable,
  findLayout,
  reconcileSavedLayout,
  resolveLayoutFields,
  toRecordLayoutVO,
} from "./record-layouts";

type LayoutProposal =
  | ({ operation: "record_layout_create" } & z.output<typeof createRecordLayoutInputSchema>)
  | ({ operation: "record_layout_update" } & z.output<typeof updateRecordLayoutInputSchema>)
  | ({ operation: "record_layout_delete" } & z.output<typeof deleteRecordLayoutInputSchema>)
  | ({ operation: "record_layout_restore" } & z.output<typeof restoreRecordLayoutInputSchema>);

const snapshotLayout = async (input: LayoutProposal, baseId: string) => {
  if (input.operation === "record_layout_create") return null;
  const row = await findLayout(await getDb(), baseId, input.layoutId);
  const expected = input.operation === "record_layout_restore" ? "archived" : "active";
  if (!row || row.status !== expected) {
    throw new ORPCError("NOT_FOUND", { message: `Record layout not found: ${input.layoutId}` });
  }
  return {
    name: row.name,
    description: row.description,
    config: row.config,
    updatedAt: row.updatedAt.toISOString(),
  };
};

export const proposeRecordLayout = async (input: LayoutProposal) => {
  const base = await getBase(input.baseId);
  if (!base || base.archivedAt) throw baseNotFound(input.baseId);
  const actorId = resolveActorId(input.submittedBy);
  await assertNodePermission(base.nodeId, "changeRequest", actorId);
  const db = await getDb();
  const { operation } = input;
  const layoutId = operation === "record_layout_create" ? id("rly") : input.layoutId;
  const before = await snapshotLayout(input, base.id);
  const patch =
    operation === "record_layout_create" || operation === "record_layout_update" ? input : null;
  const name = patch?.name ?? before?.name;
  const description = patch?.description ?? before?.description;
  let config = before?.config;
  if (patch?.config) {
    config = resolveLayoutFields(base.fields, patch.config, { phase: "proposal" });
  } else if (config && operation !== "record_layout_delete") {
    // Show repairs in the review diff. Merge still validates the reviewed IDs under lock.
    config = reconcileSavedLayout(base.fields, config);
  }
  if (!name || !config || description === undefined) {
    throw new ORPCError("BAD_REQUEST", { message: "Incomplete record layout" });
  }
  if (operation !== "record_layout_delete") {
    await assertLayoutNameAvailable(db, base.id, layoutId, name);
  }

  const timestamp = now();
  const changeRequestId = id("crq");
  const operationId = id("opr");
  const commitId = id("cmt");
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as typeof db;
    await tx.insert(busabaseChangeRequests).values({
      id: changeRequestId,
      baseId: base.id,
      submittedBy: actorId,
      sourceMeta: withContextSourceMeta({ subject: "record_layout", layoutId }),
      reviewPolicySnapshot: base.reviewPolicy,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await insertCommit(tx, {
      id: commitId,
      baseId: base.id,
      operationId,
      operation,
      payload: { layoutId, name, description, config, before },
      message: input.message,
      author: actorId,
      createdAt: timestamp,
    });
    await tx.insert(busabaseOperations).values({
      id: operationId,
      changeRequestId,
      baseId: base.id,
      operation,
      headCommitId: commitId,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await insertAuditEvent(tx, {
      action: "change_request.created",
      actorId,
      baseId: base.id,
      changeRequestId,
      operationId,
      commitId,
      metadata: { operation, layoutId },
    });
  });

  const change = await finalizeChangeRequest({
    changeRequestId,
    baseId: base.id,
    nodeId: base.nodeId,
    requestedAutoMerge: base.reviewPolicy.requiredApprovals > 1 ? false : input.autoMerge,
    submittedBy: actorId,
    label: operation,
    kind: "structural",
  });
  if (change.status !== "merged") return { ...change, materialized: false as const };
  const layout = await findLayout(db, base.id, layoutId);
  if (!layout) throw new Error("Merged record layout is missing");
  return { ...toRecordLayoutVO(layout), materialized: true as const };
};
