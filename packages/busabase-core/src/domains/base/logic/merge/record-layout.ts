import "server-only";

import { ORPCError } from "@orpc/server";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getContextSpaceId } from "../../../../context";
import {
  busabaseBaseFields,
  busabaseBases,
  busabaseOperations,
  busabaseRecordLayouts,
  type CommitPO,
  type OperationPO,
} from "../../../../db/schema";
import { parseCommitPayload } from "../../../../logic/commit-payload-schemas";
import type { MergeCtx } from "../../../../logic/cr-lifecycle";
import { requireBaseId } from "../../../../logic/kernel";
import {
  assertLayoutNameAvailable,
  findLayout,
  layoutConflict,
  resolveLayoutFields,
} from "../record-layouts";

/** The Base merge transaction holds the Base row lock shared by field and
 * layout changes. Re-read the target and schema here, never from proposal time.
 */
export const mergeRecordLayout = async (ctx: MergeCtx, item: OperationPO, commit: CommitPO) => {
  const { db, timestamp } = ctx;
  const { operation } = item;
  if (
    operation !== "record_layout_create" &&
    operation !== "record_layout_update" &&
    operation !== "record_layout_delete" &&
    operation !== "record_layout_restore"
  ) {
    throw new Error("Expected a record layout operation");
  }
  const baseId = requireBaseId(item.baseId, operation);
  const { layoutId, name, description, config, before } = parseCommitPayload(
    operation,
    commit.payload,
  );
  const [active] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(
      and(
        eq(busabaseBases.id, baseId),
        eq(busabaseBases.spaceId, getContextSpaceId()),
        isNull(busabaseBases.archivedAt),
        isNull(busabaseBases.deletedAt),
      ),
    );
  if (!active) throw new ORPCError("CONFLICT", { message: "The Base is no longer active." });

  const creating = operation === "record_layout_create";
  const archiving = operation === "record_layout_delete";
  const restoring = operation === "record_layout_restore";
  const current = creating ? null : await findLayout(db, baseId, layoutId);
  if (
    !creating &&
    (!current ||
      current.status !== (restoring ? "archived" : "active") ||
      current.updatedAt.toISOString() !== before?.updatedAt)
  ) {
    throw layoutConflict(
      "The record layout changed during review. Submit a fresh proposal.",
      layoutId,
    );
  }
  if (!archiving) {
    await assertLayoutNameAvailable(db, baseId, layoutId, name);
    const fields = await db
      .select({
        id: busabaseBaseFields.id,
        slug: busabaseBaseFields.slug,
        type: busabaseBaseFields.type,
      })
      .from(busabaseBaseFields)
      .where(and(eq(busabaseBaseFields.baseId, baseId), isNull(busabaseBaseFields.deletedAt)))
      .orderBy(asc(busabaseBaseFields.position));
    resolveLayoutFields(fields, config, { phase: "merge", layoutId });
  }

  if (creating) {
    await db.insert(busabaseRecordLayouts).values({
      id: layoutId,
      baseId,
      name,
      description,
      config,
      createdBy: ctx.actorId,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  } else if (current) {
    // Keep the edit token monotonic even for writes within one millisecond.
    const updatedAt = new Date(Math.max(timestamp.getTime(), current.updatedAt.getTime() + 1));
    await db
      .update(busabaseRecordLayouts)
      .set({
        name,
        description,
        config,
        status: archiving ? "archived" : "active",
        archivedAt: archiving ? timestamp : null,
        updatedAt,
      })
      .where(eq(busabaseRecordLayouts.id, layoutId));
  }
  await db
    .update(busabaseOperations)
    .set({ status: "merged", updatedAt: timestamp })
    .where(eq(busabaseOperations.id, item.id));
  return layoutId;
};
