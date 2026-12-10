import "server-only";

import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { FormSubmitResultVO } from "busabase-contract/types";
import { and, eq, sql } from "drizzle-orm";
import { getContextSpaceId, isAnonymousVisitor } from "../../../context";
import type { getDb } from "../../../db";
import { busabaseChangeRequests, busabaseForms, busabaseOperations } from "../../../db/schema";
import { stableStringify } from "../../rich-node/utils/stable-json";
import {
  FORM_SUBMISSION_KEY_CONFLICT_ERROR_CODE,
  FORM_SUBMISSION_KEY_CONFLICT_MESSAGE,
} from "../utils/submission-errors";

type Database = Awaited<ReturnType<typeof getDb>>;

const pendingSubmissions = new Map<string, Promise<unknown>>();

/** Collapse same-process simultaneous browser retries before creating a CR. */
export const withFormSubmissionLock = async <T>(
  key: string | undefined,
  submit: () => Promise<T>,
): Promise<T> => {
  if (!key) return submit();
  const previous = pendingSubmissions.get(key);
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  pendingSubmissions.set(key, current);
  try {
    if (previous) await previous;
    return await submit();
  } finally {
    release();
    if (pendingSubmissions.get(key) === current) pendingSubmissions.delete(key);
  }
};

/** Form-scoped so two forms writing to the same Base can reuse a client key. */
export const formSubmissionKey = (formId: string, clientKey: string | undefined) =>
  clientKey ? `form:${formId}:${clientKey}` : undefined;

export const formSubmissionPayloadHash = (values: Record<string, unknown>) =>
  createHash("sha256").update(stableStringify(values)).digest("hex");

/**
 * Read only an authorized submitter's receipt. It records the ORIGINAL response,
 * so a later approval does not disclose a private record id on a public retry.
 */
export const getFormSubmissionReceipt = async (
  db: Database,
  formId: string,
  baseId: string,
  submittedBy: string,
  idempotencyKey: string,
  payloadHash: string,
  resume?: (changeRequestId: string) => Promise<FormSubmitResultVO>,
): Promise<FormSubmitResultVO | null> => {
  const [row] = await db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      sourceMeta: busabaseChangeRequests.sourceMeta,
      mergeSummary: busabaseChangeRequests.mergeSummary,
    })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        eq(busabaseChangeRequests.baseId, baseId),
        eq(busabaseChangeRequests.submittedBy, submittedBy),
        eq(busabaseChangeRequests.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (!row) return null;
  const receipt = row.sourceMeta.formSubmission as
    | {
        formId?: unknown;
        payloadHash?: unknown;
        saveDirect?: boolean;
        ready?: boolean;
        result?: Partial<FormSubmitResultVO>;
      }
    | undefined;
  let result = receipt?.result;
  if (receipt?.formId === formId && receipt.payloadHash === payloadHash && !result) {
    if (row.status === "merged") {
      const recordIds = row.mergeSummary.recordIds as string[] | undefined;
      result = {
        changeRequestId: row.id,
        status: "merged",
        ...(!isAnonymousVisitor() && recordIds?.[0] ? { recordId: recordIds[0] } : {}),
      };
    } else if (
      receipt.saveDirect === true &&
      receipt.ready &&
      (row.status === "in_review" || row.status === "approved") &&
      resume
    ) {
      result = await resume(row.id);
    } else if (receipt.saveDirect === false && receipt.ready && row.status === "in_review") {
      const operations = await db
        .select({ id: busabaseOperations.id })
        .from(busabaseOperations)
        .where(eq(busabaseOperations.changeRequestId, row.id));
      if (operations.length === 1) result = { changeRequestId: row.id, status: "pending_review" };
    }
    if (!result) {
      throw new ORPCError("CONFLICT", {
        message: "This response is still being saved. Retry with the same submission key.",
      });
    }
    await saveFormSubmissionReceipt(db, formId, result as FormSubmitResultVO, payloadHash);
  }
  if (
    receipt?.formId !== formId ||
    result?.changeRequestId !== row.id ||
    (result.status !== "pending_review" && result.status !== "merged") ||
    (result.recordId !== undefined && typeof result.recordId !== "string")
  ) {
    // A key also used by an unrelated Base write must never become a Form receipt.
    throw new ORPCError("CONFLICT", { message: "This submission key is already in use." });
  }
  if (receipt?.payloadHash !== payloadHash) {
    throw new ORPCError("CONFLICT", {
      message: FORM_SUBMISSION_KEY_CONFLICT_MESSAGE,
      data: { errorCode: FORM_SUBMISSION_KEY_CONFLICT_ERROR_CODE },
    });
  }
  return {
    changeRequestId: row.id,
    status: result.status,
    ...(result.recordId ? { recordId: result.recordId } : {}),
  };
};

/** Persist the small original response for common sequential/network retries. */
export const saveFormSubmissionReceipt = async (
  db: Database,
  formId: string,
  result: FormSubmitResultVO,
  payloadHash: string,
) =>
  db.transaction(async (tx) => {
    const [row] = await tx
      .select({ sourceMeta: busabaseChangeRequests.sourceMeta })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.id, result.changeRequestId),
          eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        ),
      )
      .for("update")
      .limit(1);
    if (!row) throw new Error("Form submission change request was not created.");
    const receipt = row.sourceMeta.formSubmission as { counted?: boolean } | undefined;
    if (!receipt?.counted) {
      await tx
        .update(busabaseForms)
        .set({ submissionCount: sql`${busabaseForms.submissionCount} + 1`, updatedAt: new Date() })
        .where(eq(busabaseForms.id, formId));
    }
    await tx
      .update(busabaseChangeRequests)
      .set({
        sourceMeta: {
          ...row.sourceMeta,
          formSubmission: { formId, payloadHash, result, counted: true },
        },
      })
      .where(eq(busabaseChangeRequests.id, result.changeRequestId));
  });
