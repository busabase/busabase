import "server-only";

import { ORPCError } from "@orpc/server";
import { nodeWebUrl } from "busabase-contract/node-web-url";
import type {
  CreateFormDTO,
  FormBoundFieldVO,
  FormFieldBindingVO,
  FormOptionsDTO,
  FormOptionsVO,
  FormShareVO,
  FormSubmitResultVO,
  FormVO,
  ListFormsDTO,
  ListFormsVO,
  SubmitFormDTO,
  UpdateFormDTO,
} from "busabase-contract/types";
import { and, desc, eq, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import {
  getContextNodeWebOrigin,
  getContextPublicSessionUserId,
  getContextSpaceId,
  isAnonymousVisitor,
  resolveActorId,
  resolveMemberRoster,
} from "../../../context";
import { getDb } from "../../../db";
import {
  busabaseBaseFields,
  busabaseBases,
  busabaseForms,
  busabaseNodes,
} from "../../../db/schema";
import { changedFields, insertAuditEvent } from "../../../logic/audit-writer";
import type { MergeCtx } from "../../../logic/cr-lifecycle";
import { id, now } from "../../../logic/kernel";
import { type MaterializeArgs, registerMaterializer } from "../../../logic/materialize";
import {
  assertNodePermission,
  buildNodeVisibilityCondition,
  getEffectiveNodeLevel,
  getPublicScopeOf,
  hasNodePermission,
} from "../../../logic/node-acl";
import { registerNodeRuntime } from "../../../logic/node-runtime";
import {
  expireElapsedNodeShares,
  getNodeShare,
  isShareLive,
  setNodeShare,
} from "../../../logic/node-share";
import { ensureReady } from "../../../logic/seed";
import { loadNodesByIds, toNodeVO } from "../../../logic/store";
import { isEmptyFieldValue, isFileFieldType } from "../../base/field-types";
import { getBase, listRecordsPage } from "../../base/logic/queries";
import {
  createFormSubmissionChangeRequest,
  resumeFormSubmissionChangeRequest,
} from "../../base/logic/record-ops";
import { getDateFieldOptions } from "../../base/utils/date-value";
import { getPrimaryField } from "../../base/utils/primary-field";
import type { FormPO } from "../schema";
import { type FormConfigurationIssue, getFormConfigurationIssues } from "../utils/field-support";
import {
  FORM_REQUIRED_WHITEBOARD_MESSAGE,
  FORM_WHITEBOARD_UNSUPPORTED_MESSAGE,
} from "../utils/field-support-errors";
import {
  FORM_SIGN_IN_REQUIRED_ERROR_CODE,
  FORM_SIGN_IN_REQUIRED_MESSAGE,
  FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE,
  FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
} from "../utils/submission-errors";
import {
  formSubmissionKey,
  formSubmissionPayloadHash,
  getFormSubmissionReceipt,
  saveFormSubmissionReceipt,
  withFormSubmissionLock,
} from "./submission-receipts";

const formNotFound = (nodeId: string) =>
  new ORPCError("NOT_FOUND", { message: `Form not found: ${nodeId}` });

const DEFAULT_SHARE: FormShareVO = { isPublic: false, anonymousSubmit: false };

export const FORM_ALREADY_EXISTS_ERROR_CODE = "FORM_ALREADY_EXISTS";
export const FORM_ALREADY_EXISTS_MESSAGE =
  "A form already exists for this node. Use the update form endpoint instead.";
export const INVALID_FORM_CURSOR_ERROR_CODE = "INVALID_FORM_CURSOR";
export const INVALID_FORM_CURSOR_MESSAGE = "The form cursor is invalid.";

const getFormSupportFields = async (db: Awaited<ReturnType<typeof getDb>>, targetBaseId: string) =>
  db
    .select({
      slug: busabaseBaseFields.slug,
      name: busabaseBaseFields.name,
      type: busabaseBaseFields.type,
      required: busabaseBaseFields.required,
      options: busabaseBaseFields.options,
    })
    .from(busabaseBaseFields)
    .where(and(eq(busabaseBaseFields.baseId, targetBaseId), isNull(busabaseBaseFields.deletedAt)));

const assertFormConfigurationSupported = (issues: ReadonlyArray<FormConfigurationIssue>) => {
  if (issues.includes("whiteboard_binding")) {
    throw new ORPCError("BAD_REQUEST", {
      message: FORM_WHITEBOARD_UNSUPPORTED_MESSAGE,
      data: { errorCode: "FORM_WHITEBOARD_UNSUPPORTED" },
    });
  }
  if (issues.includes("required_whiteboard")) {
    throw new ORPCError("BAD_REQUEST", {
      message: FORM_REQUIRED_WHITEBOARD_MESSAGE,
      data: { errorCode: "FORM_REQUIRED_WHITEBOARD" },
    });
  }
};

const assertFormSupported = async (
  db: Awaited<ReturnType<typeof getDb>>,
  targetBaseId: string,
  bindings: ReadonlyArray<FormFieldBindingVO>,
) => {
  assertFormConfigurationSupported(
    getFormConfigurationIssues(await getFormSupportFields(db, targetBaseId), bindings),
  );
};

/** Identity recorded for submissions that came in without a signed-in user. */
const ANONYMOUS_SUBMITTER = "anonymous";

const toFormVO = (po: FormPO): FormVO => ({
  id: po.id,
  nodeId: po.nodeId,
  spaceId: po.spaceId,
  targetBaseId: po.targetBaseId,
  name: po.name,
  description: po.description,
  bindings: po.bindings ?? [],
  boundFields: [],
  page: po.page ?? {},
  share: { ...DEFAULT_SHARE, ...(po.share ?? {}) },
  submissionCount: po.submissionCount ?? 0,
  status: po.status === "archived" ? "archived" : "active",
  createdBy: po.createdBy,
  createdAt: po.createdAt.toISOString(),
  updatedAt: po.updatedAt.toISOString(),
});

/** The node columns a Form's public address depends on. */
interface FormNodeLinkState {
  slug: string;
  effectivePublicScope: "read" | "submit" | null;
}

const formNodeLinkColumns = {
  slug: busabaseNodes.slug,
  effectivePublicScope: busabaseNodes.effectivePublicScope,
};

/**
 * Attach `share.publicUrl` — the address an anonymous visitor opens — but only
 * when one would actually work: the Form's own gate is open AND its node is
 * publicly reachable (its own share link or an inherited one). A Form that is
 * `isPublic` with no published node link sends visitors to the sign-in page,
 * and handing out that URL would be worse than handing out none.
 */
const withPublicUrl = <T extends FormVO>(form: T, node: FormNodeLinkState | undefined): T => {
  if (!form.share.isPublic || !node?.effectivePublicScope) return form;
  const origin = getContextNodeWebOrigin();
  if (!origin) return form;
  let publicUrl: string;
  try {
    publicUrl = nodeWebUrl({
      webOrigin: origin,
      spaceId: form.spaceId,
      nodeType: "form",
      nodeSlug: node.slug,
    });
  } catch {
    return form;
  }
  return { ...form, share: { ...form.share, publicUrl } };
};

const readFormNodeLinkState = async (
  db: Awaited<ReturnType<typeof getDb>>,
  nodeId: string,
): Promise<FormNodeLinkState | undefined> => {
  const [node] = await db
    .select(formNodeLinkColumns)
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, getContextSpaceId())))
    .limit(1);
  return node;
};

/**
 * Making a Form public over the API publishes its node link too — the same two
 * steps the dashboard's "public link" switch takes. `isPublic` alone only opens
 * the Form's own gate; without a live node share an anonymous visitor is sent
 * to sign in, so an agent that set `isPublic: true` used to believe it had
 * published a link nobody could open.
 *
 * Mirrors the switch exactly: a node that was never shared gets a link that
 * accepts submissions; a revoked or expired link is re-enabled with its stored
 * capability and password (expiry cleared only when it had elapsed); a live
 * link — or one inherited from a parent folder that already accepts
 * submissions — is left alone.
 */
const publishFormNodeLink = async (
  db: Awaited<ReturnType<typeof getDb>>,
  nodeId: string,
): Promise<void> => {
  const share = await getNodeShare(nodeId);
  if (share && isShareLive(share)) return;
  if (!share && (await readFormNodeLinkState(db, nodeId))?.effectivePublicScope === "submit") {
    return;
  }
  const expired = share?.expiresAt != null && share.expiresAt.getTime() <= Date.now();
  await setNodeShare(nodeId, {
    scope: "public",
    ...(share ? {} : { capability: "submit" as const }),
    ...(expired ? { expiresAt: null } : {}),
  });
};

const formAlreadyExists = (nodeId: string) =>
  new ORPCError("CONFLICT", {
    message: FORM_ALREADY_EXISTS_MESSAGE,
    data: { errorCode: FORM_ALREADY_EXISTS_ERROR_CODE, nodeId },
  });

const encodeFormCursor = (createdAt: Date, formId: string): string =>
  Buffer.from(`${createdAt.toISOString()}|${formId}`, "utf8").toString("base64");

const decodeFormCursor = (cursor: string): { createdAt: Date; id: string } | null => {
  try {
    const decoded = Buffer.from(cursor, "base64").toString("utf8");
    const separator = decoded.indexOf("|");
    if (separator < 0) return null;
    const createdAt = new Date(decoded.slice(0, separator));
    const id = decoded.slice(separator + 1);
    if (Number.isNaN(createdAt.getTime()) || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
};

export const listForms = async (input: ListFormsDTO): Promise<ListFormsVO> => {
  await ensureReady();
  // Public-share expiry is materialized lazily on anonymous requests. Sweep
  // before building URLs here as well, so authenticated API callers never
  // receive an address that has already stopped working.
  await expireElapsedNodeShares();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [targetBase] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseBases)
    .where(and(eq(busabaseBases.id, input.targetBaseId), eq(busabaseBases.spaceId, spaceId)))
    .limit(1);
  if (!targetBase) {
    throw new ORPCError("NOT_FOUND", { message: `Base not found: ${input.targetBaseId}` });
  }
  await assertNodePermission(targetBase.nodeId, "read");

  const visible = buildNodeVisibilityCondition(db);
  const filters: SQL[] = [
    eq(busabaseForms.spaceId, spaceId),
    eq(busabaseForms.targetBaseId, input.targetBaseId),
    eq(busabaseForms.status, "active"),
    isNull(busabaseForms.archivedAt),
    eq(busabaseNodes.spaceId, spaceId),
    eq(busabaseNodes.type, "form"),
    isNull(busabaseNodes.archivedAt),
    isNull(busabaseNodes.deletedAt),
    ...(visible ? [visible] : []),
  ];
  if (input.cursor) {
    const cursor = decodeFormCursor(input.cursor);
    if (!cursor) {
      throw new ORPCError("BAD_REQUEST", {
        message: INVALID_FORM_CURSOR_MESSAGE,
        data: { errorCode: INVALID_FORM_CURSOR_ERROR_CODE },
      });
    }
    filters.push(
      or(
        lt(busabaseForms.createdAt, cursor.createdAt),
        and(eq(busabaseForms.createdAt, cursor.createdAt), lt(busabaseForms.id, cursor.id)),
      ) as SQL,
    );
  }

  const limit = input.limit ?? 50;
  const rows = await db
    .select({ form: busabaseForms, node: formNodeLinkColumns })
    .from(busabaseForms)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseForms.nodeId))
    .where(and(...filters))
    .orderBy(desc(busabaseForms.createdAt), desc(busabaseForms.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1]?.form;
  return {
    forms: page.map((row) => withPublicUrl(toFormVO(row.form), row.node)),
    nextCursor: hasMore && last ? encodeFormCursor(last.createdAt, last.id) : null,
  };
};

/**
 * Load an active form by its node id OR the node's slug (the detail route passes
 * whichever `:slug` param is in the URL, which is the node slug). Space-scoped.
 * Server callers that already resolved a node use `exactNodeId` so another
 * node's slug cannot redirect that authorized lookup to a different Form.
 */
export const getFormByNodeId = async (
  nodeIdOrSlug: string,
  options: { exactNodeId?: boolean } = {},
): Promise<(FormVO & { configurationIssues: FormConfigurationIssue[] }) | null> => {
  await ensureReady();
  // Keep `share.publicUrl` truthful for authenticated reads too. The public
  // route performs this sweep in its anonymous host context, but API callers
  // can reach this logic without passing through that host.
  await expireElapsedNodeShares();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const visible = buildNodeVisibilityCondition(db);
  const [row] = await db
    .select({ form: busabaseForms, node: formNodeLinkColumns })
    .from(busabaseForms)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseForms.nodeId))
    .where(
      and(
        eq(busabaseForms.spaceId, spaceId),
        eq(busabaseForms.status, "active"),
        isNull(busabaseForms.archivedAt),
        eq(busabaseNodes.spaceId, spaceId),
        eq(busabaseNodes.type, "form"),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
        options.exactNodeId
          ? eq(busabaseForms.nodeId, nodeIdOrSlug)
          : or(eq(busabaseForms.nodeId, nodeIdOrSlug), eq(busabaseNodes.slug, nodeIdOrSlug)),
        visible,
      ),
    )
    .orderBy(desc(busabaseForms.createdAt), desc(busabaseForms.id))
    .limit(1);
  if (!row) return null;
  const form = withPublicUrl(toFormVO(row.form), row.node);
  if (isAnonymousVisitor() && !form.share.isPublic) return null;
  const [targetBase] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseBases)
    .where(and(eq(busabaseBases.id, row.form.targetBaseId), eq(busabaseBases.spaceId, spaceId)))
    .limit(1);
  if (!targetBase) return null;
  // A public Form is the disclosure boundary: visitors may render its curated
  // page and bindings without gaining read access to the private target Base.
  // Members still need normal Base visibility so a Form cannot reveal a Base
  // that has been hidden from them.
  if (!isAnonymousVisitor() && !(await hasNodePermission(targetBase.nodeId, "read"))) return null;

  // Read all definitions to catch an unbound required whiteboard, but disclose
  // only the curated bound-field metadata and issue codes to the client.
  const boundFieldRows = await getFormSupportFields(db, form.targetBaseId);
  const fieldsBySlug = new Map(boundFieldRows.map((field) => [field.slug, field]));

  return {
    ...form,
    configurationIssues: getFormConfigurationIssues(boundFieldRows, form.bindings),
    boundFields: form.bindings.flatMap((binding) => {
      const field = fieldsBySlug.get(binding.fieldSlug);
      return field
        ? [
            {
              slug: field.slug,
              name: field.name,
              type: field.type,
              ...(field.required ? { required: true } : {}),
              ...(field.options.help ? { help: field.options.help } : {}),
              choices: (field.options.choices ?? []).map((choice) => ({
                id: choice.id,
                name: choice.name,
                ...(choice.color ? { color: choice.color } : {}),
              })),
              // A date field's time settings, so the Form offers a date-time
              // picker in the right zone (a plain date picker otherwise).
              ...(field.type === "date" && getDateFieldOptions(field.options).includeTime
                ? { date: getDateFieldOptions(field.options) }
                : {}),
              // A drive field takes the same per-field file limits as an attachment field.
              ...(isFileFieldType(field.type) &&
              (field.options as { attachment?: FormBoundFieldVO["attachment"] }).attachment
                ? {
                    attachment: (field.options as { attachment?: FormBoundFieldVO["attachment"] })
                      .attachment,
                  }
                : {}),
              ...(field.type === "relation" && field.options.targetBaseId
                ? {
                    relation: {
                      targetBaseId: field.options.targetBaseId,
                      multiple: field.options.multiple,
                    },
                  }
                : {}),
              ...(field.type === "member" ? { member: { multiple: field.options.multiple } } : {}),
            },
          ]
        : [];
    }),
  };
};

const optionRecordTitle = (value: unknown, fallback: string): string => {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string").join(", ");
  return fallback;
};

/**
 * Read the options for one field already bound to a Form.
 *
 * `getFormByNodeId` may intentionally return a public Form without granting
 * access to its target Base. Do not weaken that boundary here: option lists
 * require a signed-in workspace member, and relation options also resolve the
 * linked Base through its normal node-visibility gate.
 */
export const getFormFieldOptions = async (input: FormOptionsDTO): Promise<FormOptionsVO> => {
  if (isAnonymousVisitor()) {
    throw new ORPCError("FORBIDDEN", { message: "Public forms cannot read selectable options." });
  }
  const form = await getFormByNodeId(input.nodeId);
  if (!form) throw formNotFound(input.nodeId);
  if (!form.bindings.some((binding) => binding.fieldSlug === input.fieldSlug)) {
    throw new ORPCError("NOT_FOUND", {
      message: `Field is not bound to this form: ${input.fieldSlug}`,
    });
  }
  const db = await getDb();
  const [field] = await db
    .select({
      slug: busabaseBaseFields.slug,
      type: busabaseBaseFields.type,
      options: busabaseBaseFields.options,
    })
    .from(busabaseBaseFields)
    .where(
      and(
        eq(busabaseBaseFields.baseId, form.targetBaseId),
        eq(busabaseBaseFields.slug, input.fieldSlug),
        isNull(busabaseBaseFields.deletedAt),
      ),
    )
    .limit(1);
  if (!field || (field.type !== "relation" && field.type !== "member")) {
    throw new ORPCError("NOT_FOUND", {
      message: `Field has no selectable options: ${input.fieldSlug}`,
    });
  }
  const query = input.query?.trim() ?? "";
  if (field.type === "member") {
    const needle = query.toLocaleLowerCase();
    const members = (await resolveMemberRoster()).filter(
      (member) =>
        !needle ||
        `${member.name ?? ""} ${member.email ?? ""}`.toLocaleLowerCase().includes(needle),
    );
    return { kind: "member", members };
  }
  const targetBaseId = field.options.targetBaseId;
  if (!targetBaseId) {
    throw new ORPCError("BAD_REQUEST", { message: "Relation field has no target Base." });
  }
  const targetBase = await getBase(targetBaseId);
  if (!targetBase) {
    throw new ORPCError("NOT_FOUND", { message: "Linked Base not found." });
  }
  const primary = getPrimaryField(targetBase);
  const records = await listRecordsPage({
    baseId: targetBase.id,
    page: input.page,
    pageSize: input.pageSize,
    ...(query && primary
      ? {
          filters: [
            {
              fieldSlug: primary.slug,
              fieldType: primary.type,
              operator: "contains",
              value: query,
            },
          ],
        }
      : {}),
  });
  return {
    kind: "relation",
    records: records.records.map((record) => ({
      id: record.id,
      title: optionRecordTitle(
        primary ? record.headCommit.payload[primary.slug] : undefined,
        record.id,
      ),
    })),
    page: records.page,
    totalPages: records.totalPages,
  };
};

const FORM_PARTS = ["name", "description", "bindings", "page", "share"] as const;

export const createForm = async (input: CreateFormDTO): Promise<FormVO> => {
  await ensureReady();
  await expireElapsedNodeShares();
  await assertNodePermission(input.nodeId, "manage");
  const db = await getDb();
  const [targetBase] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseBases)
    .where(
      and(eq(busabaseBases.id, input.targetBaseId), eq(busabaseBases.spaceId, getContextSpaceId())),
    )
    .limit(1);
  if (!targetBase) {
    throw new ORPCError("NOT_FOUND", { message: `Base not found: ${input.targetBaseId}` });
  }
  await assertNodePermission(targetBase.nodeId, "manage");
  const [existing] = await db
    .select({ id: busabaseForms.id })
    .from(busabaseForms)
    .where(
      and(eq(busabaseForms.nodeId, input.nodeId), eq(busabaseForms.spaceId, getContextSpaceId())),
    )
    .limit(1);
  if (existing) {
    throw formAlreadyExists(input.nodeId);
  }
  await assertFormSupported(db, input.targetBaseId, input.bindings ?? []);
  const timestamp = now();
  const formId = id("fom");
  const created = await db.transaction(async (tx) => {
    const [form] = await tx
      .insert(busabaseForms)
      .values({
        id: formId,
        spaceId: getContextSpaceId(),
        nodeId: input.nodeId,
        targetBaseId: input.targetBaseId,
        name: input.name,
        description: input.description ?? "",
        bindings: input.bindings ?? [],
        page: input.page ?? {},
        share: { ...DEFAULT_SHARE, showSubmitAnother: true, ...(input.share ?? {}) },
        status: "active",
        createdBy: resolveActorId("local-producer"),
        archivedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .returning();
    if (!form) throw new Error("Failed to create form");
    await insertAuditEvent(tx, {
      action: "form.created",
      nodeId: form.nodeId,
      metadata: { formId: form.id, isPublic: form.share.isPublic },
    });
    return form;
  });
  if (created.share.isPublic) await publishFormNodeLink(db, created.nodeId);
  return withPublicUrl(toFormVO(created), await readFormNodeLinkState(db, created.nodeId));
};

/** Owner-managed config edit (bindings/page/share/name) — NOT a ChangeRequest. */
export const updateForm = async (nodeId: string, input: UpdateFormDTO): Promise<FormVO> => {
  await ensureReady();
  await expireElapsedNodeShares();
  await assertNodePermission(nodeId, "manage");
  const db = await getDb();
  const [existing] = await db
    .select()
    .from(busabaseForms)
    .where(and(eq(busabaseForms.nodeId, nodeId), eq(busabaseForms.spaceId, getContextSpaceId())))
    .orderBy(desc(busabaseForms.createdAt), desc(busabaseForms.id))
    .limit(1);
  if (!existing || existing.status !== "active") {
    throw formNotFound(nodeId);
  }
  const changesSubmissionMode =
    input.share?.submissionMode !== undefined &&
    input.share.submissionMode !== (existing.share.submissionMode ?? "direct");
  const publishesDirectForm =
    input.share?.isPublic === true &&
    !existing.share.isPublic &&
    (input.share.submissionMode ?? existing.share.submissionMode ?? "direct") === "direct";
  if (changesSubmissionMode || publishesDirectForm) {
    const [targetBase] = await db
      .select({ nodeId: busabaseBases.nodeId })
      .from(busabaseBases)
      .where(
        and(
          eq(busabaseBases.id, existing.targetBaseId),
          eq(busabaseBases.spaceId, getContextSpaceId()),
        ),
      )
      .limit(1);
    if (!targetBase) throw formNotFound(nodeId);
    await assertNodePermission(targetBase.nodeId, "manage");
  }
  // Managers must still be able to make a legacy invalid Form private. Only
  // configuration writes that set bindings are subject to the new binding gate.
  if (input.bindings !== undefined) {
    await assertFormSupported(db, existing.targetBaseId, input.bindings);
  }
  const updated = await db.transaction(async (tx) => {
    const [form] = await tx
      .update(busabaseForms)
      .set({
        name: input.name ?? existing.name,
        description: input.description ?? existing.description,
        bindings: input.bindings ?? existing.bindings,
        page: input.page ?? existing.page,
        share: input.share
          ? {
              ...DEFAULT_SHARE,
              ...input.share,
              // Older clients know nothing about this policy. Preserve an
              // explicit choice when they replace the other sharing settings.
              ...(input.share.submissionMode === undefined &&
              existing.share.submissionMode !== undefined
                ? { submissionMode: existing.share.submissionMode }
                : {}),
            }
          : existing.share,
        updatedAt: now(),
      })
      .where(eq(busabaseForms.id, existing.id))
      .returning();
    if (!form) throw formNotFound(nodeId);
    const changed = changedFields(existing, form, FORM_PARTS);
    if (changed.length > 0)
      await insertAuditEvent(tx, {
        action: "form.updated",
        nodeId: form.nodeId,
        metadata: {
          formId: form.id,
          changed,
          isPublic: form.share.isPublic,
          wasPublic: existing.share.isPublic,
        },
      });
    return form;
  });
  // Any write that leaves the Form public makes sure its link is published —
  // including one that only repeats `isPublic: true` on a Form whose link was
  // never turned on, which is how an agent repairs that state.
  if (updated.share.isPublic && input.share?.isPublic === true) {
    await publishFormNodeLink(db, updated.nodeId);
  }
  return withPublicUrl(toFormVO(updated), await readFormNodeLinkState(db, updated.nodeId));
};

/**
 * Submit a filled-in form. Translates `{inputName: value}` to `{fieldSlug: value}`
 * via the binding contract, applies per-form required overrides, then delegates
 * to the base's `createChangeRequest` — so the submission becomes a
 * record-create ChangeRequest (validated by validateRecordFields) rather than a
 * raw write. Public responses follow the stored submissionMode (direct when
 * missing); internal submissions use the ordinary permission-aware default.
 *
 * Access is gated on the form's own `share` settings — there is no shareToken:
 *   private                        → caller must be a space member
 *   public + anonymousSubmit=true  → anyone, no login
 *   public + anonymousSubmit=false → any logged-in user, anonymous rejected
 * `submitLimit` is enforced HERE (server-side) — APITable's equivalent only
 * checked it in the browser, which is no enforcement at all.
 */
export const submitForm = async (
  nodeId: string,
  input: SubmitFormDTO,
  caller: { isAnonymous?: boolean } = {},
): Promise<FormSubmitResultVO> => {
  const form = await getFormByNodeId(nodeId);
  if (!form) {
    throw formNotFound(nodeId);
  }
  if (!isAnonymousVisitor()) {
    await assertNodePermission(form.nodeId, "changeRequest");
  }

  // ── Access gate (§5.1 of the spec) ──
  const publicVisitor = isAnonymousVisitor() || caller.isAnonymous;
  if (publicVisitor) {
    if (!form.share.isPublic) {
      throw new ORPCError("FORBIDDEN", { message: "This form is not public." });
    }
    if (!form.share.anonymousSubmit && !getContextPublicSessionUserId()) {
      throw new ORPCError("FORBIDDEN", {
        message: FORM_SIGN_IN_REQUIRED_MESSAGE,
        data: { errorCode: FORM_SIGN_IN_REQUIRED_ERROR_CODE },
      });
    }
  }

  // Authoritative read/submit capability check, on the node this submission
  // actually resolved to. The router's anonymous guard runs first, but it only
  // has the caller's id-or-slug ref. Typed slugs are space-unique, but checking
  // the resolved id here still keeps this write bound to the exact node that
  // `getFormByNodeId` returned.
  //
  // Keyed on the CONTEXT (`isAnonymousVisitor`), not on the `caller` hint: a
  // public-link visitor is a property of the request the host pinned, so a
  // transport that forgets to pass `isAnonymous` cannot bypass this — which is
  // exactly how the anonymous path broke before.
  if (isAnonymousVisitor() && (await getPublicScopeOf(form.nodeId)) !== "submit") {
    throw new ORPCError("FORBIDDEN", { message: "This form's public link is read-only." });
  }
  // getFormByNodeId already read the current Base field definitions and calculated
  // configurationIssues. Reuse that authoritative snapshot instead of issuing a
  // second identical field query during every submission.
  assertFormConfigurationSupported(form.configurationIssues);

  const db = await getDb();
  const submittedBy = resolveActorId(caller.isAnonymous ? ANONYMOUS_SUBMITTER : "local-producer");
  const idempotencyKey = formSubmissionKey(form.id, input.idempotencyKey);
  const payloadHash = idempotencyKey ? formSubmissionPayloadHash(input.values) : undefined;
  return withFormSubmissionLock(
    idempotencyKey ? `${getContextSpaceId()}:${submittedBy}:${idempotencyKey}` : undefined,
    async () => {
      if (idempotencyKey) {
        const receipt = await getFormSubmissionReceipt(
          db,
          form.id,
          form.targetBaseId,
          submittedBy,
          idempotencyKey,
          payloadHash ?? "",
          isAnonymousVisitor()
            ? (changeRequestId) =>
                resumeFormSubmissionChangeRequest(form.nodeId, form.targetBaseId, changeRequestId)
            : undefined,
        );
        // A retry of the last available slot is still successful after the cap is hit.
        if (receipt) return receipt;
      }

      // ── Server-side submit limit ──
      if (form.share.submitLimit != null && form.submissionCount >= form.share.submitLimit) {
        throw new ORPCError("TOO_MANY_REQUESTS", {
          message: FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
          data: { errorCode: FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE },
        });
      }

      // Translate input names → target field slugs via the binding contract. Inputs
      // with no binding are ignored (the page may have decorative/non-data inputs).
      const fields: Record<string, unknown> = {};
      for (const binding of form.bindings) {
        const value = input.values[binding.inputName];
        if (value !== undefined) {
          fields[binding.fieldSlug] = value;
        }
      }

      // Per-form required overrides (in addition to the Base-level validation that
      // createChangeRequest → validateRecordFields already enforces).
      const missing = form.bindings
        .filter((b) => b.required)
        .filter((b) => isEmptyFieldValue(fields[b.fieldSlug]))
        .map((b) => b.label ?? b.fieldSlug);
      if (missing.length > 0) {
        throw new ORPCError("BAD_REQUEST", {
          message: `Missing required fields: ${missing.join(", ")}`,
          data: { missing },
        });
      }

      // The record entry reads the stored public policy itself. Its scoped Form
      // authorization can merge this response without granting the visitor Base
      // permissions. Internal callers retain ordinary permission-aware merging.
      const result = await createFormSubmissionChangeRequest(
        form.nodeId,
        form.targetBaseId,
        {
          fields,
          message: `Form submission: ${form.name}`,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          // Non-anonymous submissions resolve to the host's real actor.
          ...(caller.isAnonymous ? { submittedBy: ANONYMOUS_SUBMITTER } : {}),
        },
        payloadHash,
      );
      if (!result.materialized && idempotencyKey && payloadHash) {
        const receipt = await getFormSubmissionReceipt(
          db,
          form.id,
          form.targetBaseId,
          submittedBy,
          idempotencyKey,
          payloadHash,
          isAnonymousVisitor()
            ? (changeRequestId) =>
                resumeFormSubmissionChangeRequest(form.nodeId, form.targetBaseId, changeRequestId)
            : undefined,
        );
        if (receipt) return receipt;
      }

      // Count accepted responses without losing increments from simultaneous
      // writers. The admission check above remains approximate: a few requests
      // already in flight can pass the same remaining slot.
      if (!payloadHash) {
        await db
          .update(busabaseForms)
          .set({ submissionCount: sql`${busabaseForms.submissionCount} + 1`, updatedAt: now() })
          .where(eq(busabaseForms.id, form.id));
      }

      const response: FormSubmitResultVO = result.materialized
        ? {
            changeRequestId: result.changeRequestId,
            status: "merged" as const,
            ...(!isAnonymousVisitor() ? { recordId: result.id } : {}),
          }
        : { changeRequestId: result.id, status: "pending_review" as const };
      if (payloadHash) await saveFormSubmissionReceipt(db, form.id, response, payloadHash);
      return response;
    },
  );
};

// ── node_create materialization ──────────────────────────────────────────────

/**
 * Metadata keys the generic New-item flow carries on a `form` node_create
 * operation. They are CREATE INPUT, not node state: once this materializer has
 * written the `busabase_forms` row, that row IS the binding contract, so the
 * keys are stripped from `busabase_nodes.metadata` rather than kept as a
 * second, drifting copy of the same fact (`materializeFileNode` strips
 * `metadata.assetId` for exactly this reason).
 */
const FORM_CREATE_TARGET_BASE_KEY = "targetBaseId";
const FORM_CREATE_BINDINGS_KEY = "formBindings";

/**
 * Narrow one untrusted entry of `metadata.formBindings` to a binding.
 *
 * Hand-rolled rather than reusing `FormFieldBindingSchema`: `busabase-contract`
 * re-exports the form module's TYPES only, and the alternative — reaching past
 * the package's public surface for the zod value — would couple the merge
 * kernel to the contract package's internal file layout.
 */
const toFormBinding = (value: unknown): FormFieldBindingVO | null => {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const inputName = typeof candidate.inputName === "string" ? candidate.inputName.trim() : "";
  const fieldSlug = typeof candidate.fieldSlug === "string" ? candidate.fieldSlug.trim() : "";
  if (!inputName || !fieldSlug) return null;
  return {
    inputName,
    fieldSlug,
    ...(typeof candidate.required === "boolean" ? { required: candidate.required } : {}),
    ...(typeof candidate.label === "string" ? { label: candidate.label } : {}),
    ...(typeof candidate.help === "string" ? { help: candidate.help } : {}),
  };
};

/**
 * Materialize a Form node AND the `busabase_forms` config row it is meaningless
 * without, in the merge transaction, from one `node_create` operation.
 *
 * This is what lets a human create a Form at all. `busabase_forms.target_base_id`
 * is NOT NULL and the node row alone carries no binding contract, so before this
 * existed a Form built through the New-item flow opened to "Form not set up yet"
 * with nothing behind it — which is why the node type was `hidden` from every
 * create surface and only an agent calling `forms.create` could produce a
 * working one.
 *
 * Both create paths land here, which is the point: "Create now" (auto-merged)
 * and "propose for review" (merged later by an approver) run the SAME
 * materializer, so a Form born through review is configured exactly like one
 * born immediately. Chaining a second `forms.create` call from the client would
 * have covered only the first path, and non-atomically — a failed second call
 * leaves an orphan node.
 *
 * Permission: binding a Form to a Base is what opens an inbound write funnel
 * into it (a public form's submissions become record-create change requests on
 * the target Base), so it takes `manage` on the TARGET Base's node — the same
 * bar `createForm` applies. Checked against the merging actor, because the merge
 * is the act that makes the binding real. Failing closed here means the merge
 * itself fails with a readable reason instead of quietly producing a Form node
 * bound to a Base its creator may not administer.
 */
export const materializeFormNode = async (
  ctx: MergeCtx,
  args: MaterializeArgs,
): Promise<string> => {
  const { db, timestamp } = ctx;
  const { parentNode, fields } = args;
  const {
    [FORM_CREATE_TARGET_BASE_KEY]: rawTargetBaseId,
    [FORM_CREATE_BINDINGS_KEY]: rawBindings,
    ...metadata
  } = fields.metadata ?? {};

  const nodeId = id("nod");
  await db.insert(busabaseNodes).values({
    id: nodeId,
    parentId: parentNode.id,
    type: "form",
    slug: fields.slug as string,
    name: fields.name as string,
    description: fields.description ?? "",
    metadata,
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const targetBaseId = typeof rawTargetBaseId === "string" ? rawTargetBaseId.trim() : "";
  if (!targetBaseId) {
    // No target Base was asked for (an API/mobile caller that only sent the
    // generic node fields). The node still exists and the Form detail view's
    // empty state can bind it in place, so this degrades to "not set up yet"
    // instead of failing someone else's change request.
    return nodeId;
  }

  const [targetBase] = await db
    .select({ id: busabaseBases.id, nodeId: busabaseBases.nodeId })
    .from(busabaseBases)
    .where(and(eq(busabaseBases.id, targetBaseId), eq(busabaseBases.spaceId, getContextSpaceId())))
    .limit(1);
  if (!targetBase) {
    throw new ORPCError("NOT_FOUND", { message: `Base not found: ${targetBaseId}` });
  }
  await assertNodePermission(targetBase.nodeId, "manage", ctx.actorId, db);

  const bindings = Array.isArray(rawBindings)
    ? rawBindings.flatMap((entry) => {
        const binding = toFormBinding(entry);
        return binding ? [binding] : [];
      })
    : [];
  await assertFormSupported(db, targetBase.id, bindings);

  await db.insert(busabaseForms).values({
    id: id("fom"),
    spaceId: getContextSpaceId(),
    nodeId,
    targetBaseId: targetBase.id,
    name: (fields.name as string) ?? "",
    description: fields.description ?? "",
    bindings,
    page: {},
    share: { ...DEFAULT_SHARE, showSubmitAnother: true },
    status: "active",
    createdBy: ctx.actorId,
    archivedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  return nodeId;
};

registerMaterializer("form", materializeFormNode);

const getFormNodeDetail = async (node: typeof busabaseNodes.$inferSelect) => {
  const [nodeMap, viewerPermissionLevel] = await Promise.all([
    loadNodesByIds([node.id]),
    getEffectiveNodeLevel(node.id),
  ]);
  return {
    type: "form" as const,
    node: nodeMap.get(node.id) ?? toNodeVO(node, null),
    viewerPermissionLevel: viewerPermissionLevel ?? "read",
  };
};

registerNodeRuntime("form", { hydrateDetail: getFormNodeDetail });
