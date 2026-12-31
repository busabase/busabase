import "server-only";

import { ORPCError } from "@orpc/server";
import {
  type CustomAgentPrompts,
  customAgentPromptsSchema,
} from "busabase-contract/contract/node-agent-prompt-schemas";
import type {
  getFieldAgentPromptsInputSchema,
  updateFieldAgentPromptsInputSchema,
} from "busabase-contract/domains/base/contract/base-schemas";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { getContextSpaceId, resolveActorId } from "../../../context";
import { getDb } from "../../../db";
import { busabaseBaseFields } from "../../../db/schema";
import { changedFields, insertAuditEvent } from "../../../logic/audit-writer";
import { publishNodeMetadataUpdated } from "../../../logic/live-events";
import { assertNodePermission } from "../../../logic/node-acl";
import { baseNotFound } from "./errors";
import { getBase } from "./queries";

/**
 * A `skill` column's custom agent prompts: the column's version of
 * `getNodeAgentPrompts` / `updateNodeAgentPrompts`, with the same format, limits
 * and permission levels. They live in the field's `options` bag and only these
 * two functions read or write them.
 */
export interface FieldAgentPrompts {
  fieldId: string;
  agentPrompts: CustomAgentPrompts | null;
}

const requireSkillField = async (
  input: z.infer<typeof getFieldAgentPromptsInputSchema>,
  level: "read" | "write",
) => {
  const db = await getDb();
  const base = await getBase(input.baseId);
  if (!base) throw baseNotFound(input.baseId);
  await assertNodePermission(base.nodeId, level);

  const [field] = await db
    .select()
    .from(busabaseBaseFields)
    .where(
      and(
        eq(busabaseBaseFields.id, input.fieldId),
        eq(busabaseBaseFields.baseId, base.id),
        isNull(busabaseBaseFields.deletedAt),
      ),
    )
    .limit(1);
  if (!field) {
    throw new ORPCError("NOT_FOUND", { message: `Field not found: ${input.fieldId}` });
  }
  if (field.type !== "skill") {
    throw new ORPCError("BAD_REQUEST", {
      message: `Only skill fields have custom agent prompts; "${field.slug}" is a ${field.type} field. For the whole Base, use nodes.updateAgentPrompts.`,
    });
  }
  return { base, db, field };
};

export const getFieldAgentPrompts = async (
  input: z.infer<typeof getFieldAgentPromptsInputSchema>,
): Promise<FieldAgentPrompts> => {
  const { field } = await requireSkillField(input, "read");
  const stored = customAgentPromptsSchema.safeParse(field.options.agentPrompts);
  return { fieldId: field.id, agentPrompts: stored.success ? stored.data : null };
};

/** Replace, never merge — for the reason given on `updateNodeAgentPrompts`. */
export const updateFieldAgentPrompts = async (
  input: z.infer<typeof updateFieldAgentPromptsInputSchema>,
): Promise<FieldAgentPrompts> => {
  const { base, db, field } = await requireSkillField(input, "write");
  const actorId = resolveActorId("local-user");
  const { agentPrompts } = input;

  await db.transaction(async (tx) => {
    // One key, changed in place: a read-modify-write of the whole bag would undo
    // a column edit that merges at the same moment.
    await tx
      .update(busabaseBaseFields)
      .set({
        options: agentPrompts
          ? sql`jsonb_set(${busabaseBaseFields.options}, '{agentPrompts}', ${JSON.stringify(agentPrompts)}::text::jsonb)`
          : sql`${busabaseBaseFields.options} - 'agentPrompts'`,
      })
      .where(eq(busabaseBaseFields.id, field.id));

    if (changedFields(field.options, { agentPrompts }, ["agentPrompts"]).length === 0) return;
    await insertAuditEvent(tx, {
      action: "node.agent_prompts_updated",
      actorId,
      baseId: base.id,
      nodeId: base.nodeId,
      // Same rule as the node's: that the list changed and its length, never the text.
      metadata: {
        fieldId: field.id,
        fieldSlug: field.slug,
        promptCount: agentPrompts?.length ?? null,
      },
    });
  });
  await publishNodeMetadataUpdated({
    spaceId: getContextSpaceId(),
    nodeId: base.nodeId,
    actorId,
    baseId: base.id,
  });
  return { fieldId: field.id, agentPrompts };
};
