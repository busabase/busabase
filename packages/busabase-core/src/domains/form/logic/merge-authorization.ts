import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { ORPCError } from "@orpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { getContextSpaceId, isAnonymousVisitor, resolveActorId } from "../../../context";
import { getDb } from "../../../db";
import {
  busabaseChangeRequests,
  busabaseCommits,
  busabaseForms,
  busabaseNodes,
  busabaseOperations,
} from "../../../db/schema";
import { getPublicScopeOf } from "../../../logic/node-acl";

const authorizedChangeRequest = new AsyncLocalStorage<string>();

/**
 * A request-local capability for one newly-created Form response. It never
 * changes visitor identity, node permissions, or the public CR read surface.
 */
export const hasFormSubmissionMergeAuthorization = (changeRequestId: string) =>
  authorizedChangeRequest.getStore() === changeRequestId;

export const runWithFormSubmissionMergeAuthorization = async <T>(
  formNodeId: string,
  baseId: string,
  changeRequestId: string,
  write: () => Promise<T>,
): Promise<T> => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [form] = await db
    .select({ share: busabaseForms.share, bindings: busabaseForms.bindings })
    .from(busabaseForms)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseForms.nodeId))
    .where(
      and(
        eq(busabaseForms.nodeId, formNodeId),
        eq(busabaseForms.targetBaseId, baseId),
        eq(busabaseForms.spaceId, spaceId),
        eq(busabaseForms.status, "active"),
        isNull(busabaseForms.archivedAt),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  const [proposal] = await db
    .select()
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, spaceId),
        eq(busabaseChangeRequests.baseId, baseId),
      ),
    )
    .limit(1);
  const operations = await db
    .select({ operation: busabaseOperations, payload: busabaseCommits.payload })
    .from(busabaseOperations)
    .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
    .where(eq(busabaseOperations.changeRequestId, changeRequestId));
  const operation = operations[0];
  const allowedFields = new Set(form?.bindings.map((binding) => binding.fieldSlug));
  const originalIntent = proposal?.sourceMeta.formSubmission as
    | { saveDirect?: boolean }
    | undefined;
  if (
    !isAnonymousVisitor() ||
    !form?.share.isPublic ||
    (form.share.submissionMode === "review" && originalIntent?.saveDirect !== true) ||
    (await getPublicScopeOf(formNodeId)) !== "submit" ||
    !proposal ||
    proposal.submittedBy !== resolveActorId("anonymous") ||
    proposal.sourceMeta.formSubmissionOrigin !== formNodeId ||
    (proposal.status !== "in_review" && proposal.status !== "approved") ||
    operations.length !== 1 ||
    !operation ||
    operation.operation.operation !== "record_create" ||
    operation.operation.baseId !== baseId ||
    operation.operation.targetRecordId !== null ||
    Object.keys(operation.payload).some((field) => !allowedFields.has(field))
  ) {
    throw new ORPCError("FORBIDDEN", { message: "This Form response cannot be saved directly." });
  }
  return authorizedChangeRequest.run(changeRequestId, write);
};
