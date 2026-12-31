import "server-only";

import { ORPCError } from "@orpc/server";
import type {
  AssetDetailVO,
  AssetDownloadVO,
  AssetUsageVO,
  AssetVO,
  ListAssetsDTO,
} from "busabase-contract/domains/assets/types";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import {
  abortMultipartUpload,
  type ConfirmUploadResult,
  completeMultipartUpload,
  confirmUpload,
  createMultipartUpload,
  deleteAttachmentSafely,
  getAttachmentUploadPolicy,
  requestUploadUrl,
  signMultipartUploadParts,
} from "open-domains/attachments/logic";
import type {
  AbortMultipartUploadDTO,
  CompleteMultipartUploadDTO,
  ConfirmUploadDTO,
  CreateMultipartUploadDTO,
  RequestUploadUrlDTO,
  SignMultipartPartsDTO,
} from "open-domains/attachments/types";
import { storage } from "openlib/storage";
import { getContextSpaceId, LOCAL_SPACE_ID, resolveActorId } from "../../context";
import { db, getDb } from "../../db";
import { attachments, busabaseBaseFields, busabaseBases, busabaseNodes } from "../../db/schema";
import { insertAuditEvent } from "../../logic/audit";
import { describeCaller } from "../../logic/caller-provenance";
import { id } from "../../logic/kernel";
import { hasNodePermission, hasWorkspacePermission } from "../../logic/node-acl";
import { ensureReady } from "../../logic/seed";
import { isFileFieldType, isFolderFieldType } from "../base/field-types";
import { driveEntryPath } from "../base/utils/drive-field-value";
import { dispatchWebhookEvent } from "../webhook/logic/dispatch";
import { resolveAssetContent } from "./logic/asset-content-logic";
import { countAssetMentions, listVisibleAssetMentions } from "./logic/asset-mentions";
import { assertAssetPermission } from "./logic/asset-permissions";
import {
  autoRegisterAssetText,
  deriveAssetTextStatus,
  gcTextObjectIfUnreferenced,
} from "./logic/asset-texts-logic";
import { resolveUploaders } from "./logic/asset-uploader";
import { notifySpaceStorageChanged } from "./logic/space-storage-changes";
import { withStorageKeyRegistration } from "./logic/storage-cleanup-logic";
import {
  assertLocalStoredUploadIntegrity,
  assertLocalUploadIntegrity,
} from "./logic/upload-integrity";
import { type AssetTextStatus, busabaseAssetTexts } from "./schema/asset-texts";
import {
  type AssetContentKind,
  type AssetUsageOwnerType,
  busabaseAssets,
  busabaseAssetUsages,
} from "./schema/assets";
import { extractAssetContentIds } from "./utils/asset-content-url";
import { contentKindForMimeType } from "./utils/content-kind";

interface AssetRow {
  id: string;
  attachmentId: string;
  name: string;
  contentKind: AssetContentKind;
  metadata: Record<string, unknown>;
  createdBy: string;
  createdAt: Date;
  storageKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string | null;
  textStatus: AssetTextStatus | null;
}

interface VisibleAssetRow {
  row: AssetRow;
  usageCount: number;
}

interface UpdateAssetMetadataInput {
  assetId: string;
  metadata: Record<string, unknown>;
  mode?: "merge" | "replace";
}

const assetNotFound = (assetId: string) =>
  new ORPCError("NOT_FOUND", { message: `Asset not found: ${assetId}` });

export interface ResolvedAssetFile {
  id: string;
  attachmentId: string;
  name: string;
  contentKind: AssetContentKind;
  metadata: Record<string, unknown>;
  fileName: string;
  mimeType: string;
  size: number;
  url: string;
  storageKey: string;
  contentHash: string | null;
  createdBy: string;
}

const toAssetVO = (row: AssetRow, usageCount: number): AssetVO => ({
  id: row.id,
  attachmentId: row.attachmentId,
  name: row.name,
  contentKind: row.contentKind,
  metadata: row.metadata ?? {},
  fileName: row.fileName,
  mimeType: row.mimeType,
  size: row.sizeBytes,
  url: storage.getPublicUrl(row.storageKey),
  contentHash: row.contentHash,
  usageCount,
  textStatus: deriveAssetTextStatus(row.textStatus),
  createdAt: row.createdAt.toISOString(),
});

const assetRowColumns = {
  id: busabaseAssets.id,
  attachmentId: busabaseAssets.attachmentId,
  name: busabaseAssets.name,
  contentKind: busabaseAssets.contentKind,
  metadata: busabaseAssets.metadata,
  createdBy: busabaseAssets.createdBy,
  createdAt: busabaseAssets.createdAt,
  storageKey: attachments.storageKey,
  fileName: attachments.fileName,
  mimeType: attachments.mimeType,
  sizeBytes: attachments.sizeBytes,
  contentHash: attachments.contentHash,
  textStatus: busabaseAssetTexts.status,
};

/** `assetRowColumns` needs this LEFT JOIN (0..1 `busabase_asset_texts` row) for `textStatus`. */
const withAssetTextJoin = eq(busabaseAssetTexts.assetId, busabaseAssets.id);

const sanitizeUploadError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\/\/([^:@/\s]+):([^@/\s]+)@/g, "//***:***@");
};

const assetUploadError = (action: string, error: unknown) => {
  if (error instanceof ORPCError) return error;
  const detail = sanitizeUploadError(error);
  // No `data: { error: … }` here. The `/api/v1` encoder already builds the
  // envelope's `error` from `message`, so a copy in `data` added nothing — but
  // it did route this error through the encoder's self-shaped-body branch,
  // where `code` used to be dropped. That made a failed upload look like a bare
  // `HTTP_500` to the SDK instead of `INTERNAL_SERVER_ERROR`.
  return new ORPCError("INTERNAL_SERVER_ERROR", {
    message: `Failed to ${action}: ${detail}`,
  });
};

export const createAsset = async (
  attachmentId: string,
  name: string,
  options?: {
    contentKind?: AssetContentKind;
    metadata?: Record<string, unknown>;
    createdBy?: string;
    retainInLibrary?: boolean;
  },
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<string> => {
  const db = tx ?? (await getDb());
  if (!tx) {
    const { assetId, ownerSpaceId } = await db.transaction(async (transaction) => {
      const created = await createAsset(
        attachmentId,
        name,
        options,
        transaction as unknown as typeof db,
      );
      // Read inside the transaction so the ownership checked is the one that was
      // just registered, not whatever a concurrent purge left behind.
      const [owner] = await transaction
        .select({ spaceId: attachments.spaceId })
        .from(attachments)
        .where(eq(attachments.id, attachmentId))
        .limit(1);
      return { assetId: created, ownerSpaceId: owner?.spaceId ?? null };
    });
    // A fresh upload's bytes were already billed by the upload policy. Only an
    // attachment registered by another space (or by none, before ownership was
    // tracked) becomes newly billable here.
    const spaceId = getContextSpaceId();
    if (ownerSpaceId !== spaceId) await notifySpaceStorageChanged(db, spaceId);
    return assetId;
  }
  const [registered] = await db
    .select({ storageKey: attachments.storageKey })
    .from(attachments)
    .where(eq(attachments.id, attachmentId))
    .limit(1);
  if (!registered) throw new ORPCError("NOT_FOUND", { message: "Attachment no longer exists" });
  return withStorageKeyRegistration(db, registered.storageKey, async (transaction) => {
    // Serialize adoption with retirement. A deduplicated upload response may
    // otherwise carry an attachment id that a concurrent purge already removed.
    const [attachment] = await transaction
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.id, attachmentId))
      .for("update")
      .limit(1);
    if (!attachment) throw new ORPCError("NOT_FOUND", { message: "Attachment no longer exists" });
    const assetId = id("ast");
    const [inserted] = await transaction
      .insert(busabaseAssets)
      .values({
        id: assetId,
        attachmentId,
        retainInLibrary: options?.retainInLibrary ?? false,
        name,
        contentKind: options?.contentKind ?? "binary",
        metadata: options?.metadata ?? {},
        createdBy: options?.createdBy ?? resolveActorId("local-producer"),
      })
      .returning();
    if (!inserted) throw new Error("Failed to create asset");
    return inserted.id;
  });
};

/**
 * Compatibility helper for old inline attachment references that carry only an
 * `attachmentId`. New file flows should call `createAsset` so each logical file
 * gets its own stable identity even when Attachment bytes are deduped.
 */
export const ensureAsset = async (
  attachmentId: string,
  name: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<string> => {
  const db = tx ?? (await getDb());
  const spaceId = getContextSpaceId();
  const policy = getAttachmentUploadPolicy();
  // The single-tenant OSS library historically accepts producer-owned legacy
  // rows. Tenant contexts must validate the attachment before adopting it.
  let attachment: typeof attachments.$inferSelect | undefined;
  if (policy || spaceId !== LOCAL_SPACE_ID) {
    [attachment] = await db
      .select()
      .from(attachments)
      .where(eq(attachments.id, attachmentId))
      .limit(1);
    const ownsLegacyAttachment =
      attachment?.spaceId === null && attachment.userId === resolveActorId("local");
    if (!attachment || (attachment.spaceId !== spaceId && !ownsLegacyAttachment)) {
      throw new ORPCError("NOT_FOUND", { message: "Attachment is not available in this space" });
    }
  }
  const [existing] = await db
    .select({ id: busabaseAssets.id })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.spaceId, spaceId), eq(busabaseAssets.attachmentId, attachmentId)))
    .limit(1);
  if (existing) return existing.id;
  if (!policy || !attachment || attachment.spaceId === spaceId) {
    return createAsset(attachmentId, name, undefined, db);
  }

  // An unscoped legacy attachment acquires billable ownership when this Asset
  // is inserted. Apply the same locked, post-insert quota check as an upload;
  // on rejection the Asset insert rolls back with the caller's transaction.
  const registered = attachment;
  let assetId: string | undefined;
  await policy.confirmUpload(
    {
      input: {
        storageKey: registered.storageKey,
        fileName: registered.fileName,
        mimeType: registered.mimeType,
        sizeBytes: registered.sizeBytes,
        spaceId,
      },
      userId: resolveActorId("local"),
      db,
      attachmentsTable: attachments,
      // Adopting bytes that are already stored: metered, but never rejected by
      // a per-upload rule (a per-file size limit) introduced after the upload.
      existingObject: true,
    },
    async (transaction) => {
      assetId = await createAsset(attachmentId, name, undefined, transaction);
      return {
        success: true,
        attachmentId,
        storageKey: registered.storageKey,
        publicUrl: storage.getPublicUrl(registered.storageKey),
      };
    },
  );
  if (!assetId) throw new Error("Failed to adopt attachment as an asset");
  return assetId;
};

/**
 * The type and content kind for an Asset over `attachmentId`, decided from the
 * type the registry actually stored — not from this request's declaration. The two
 * differ when a client declared only `application/octet-stream` (the registry
 * stores the extension's type instead) and when an upload deduplicated onto
 * bytes already stored with a known type; either way the stored type is the
 * one the file previews and downloads with, so it decides text vs binary too.
 */
const storedAttachmentType = async (
  attachmentId: string,
  declaredMimeType: string,
): Promise<{ mimeType: string; contentKind: AssetContentKind }> => {
  const [stored] = await db
    .select({ mimeType: attachments.mimeType })
    .from(attachments)
    .where(eq(attachments.id, attachmentId))
    .limit(1);
  const mimeType = stored?.mimeType ?? declaredMimeType;
  return { mimeType, contentKind: contentKindForMimeType(mimeType) };
};

/**
 * A new Asset over uploaded bytes: text-kind files are greppable immediately —
 * the text row points at this asset's own bytes, no writer/scan needed. Runs
 * for fresh uploads and for uploads that deduplicated onto stored bytes alike.
 * Isolated: a text-registration hiccup (e.g. the text table briefly
 * unavailable) must never fail an otherwise-successful upload.
 */
const createUploadedAsset = async (
  attachmentId: string,
  fileName: string,
  contentKind: AssetContentKind,
  metadata: Record<string, unknown> = {},
): Promise<string> => {
  const assetId = await createAsset(attachmentId, fileName, { contentKind, metadata });
  try {
    await autoRegisterAssetText(assetId, undefined, {
      knownContentKind: contentKind,
      knownMissing: true,
      warmSearchIndex: true,
    });
  } catch (error) {
    console.warn(`[assets] autoRegisterAssetText failed for asset ${assetId} (non-fatal):`, error);
  }
  return assetId;
};

export const requestAssetUploadUrl = async (input: RequestUploadUrlDTO) => {
  try {
    const result = await requestUploadUrl(
      { ...input, spaceId: input.spaceId ?? getContextSpaceId() },
      resolveActorId("local"),
      db,
      attachments,
    );
    if (result.duplicate && result.attachmentId) {
      // A legacy registry row may still point at bytes truncated by the old
      // upload relay. Reuse only bytes that actually match this upload.
      await assertLocalStoredUploadIntegrity({ ...input, storageKey: result.storageKey });
      const { contentKind } = await storedAttachmentType(result.attachmentId, input.mimeType);
      const assetId = await createUploadedAsset(result.attachmentId, input.fileName, contentKind);
      return { ...result, assetId };
    }
    return result;
  } catch (error) {
    throw assetUploadError("create asset upload URL", error);
  }
};

export const confirmAssetUpload = async (input: ConfirmUploadDTO) => {
  try {
    const spaceId = input.spaceId ?? getContextSpaceId();
    const actorId = resolveActorId("local");
    await assertLocalUploadIntegrity(input, actorId);
    const result = await confirmUpload({ ...input, spaceId }, actorId, db, attachments);
    return await registerConfirmedAsset(input, spaceId, result);
  } catch (error) {
    throw assetUploadError("confirm asset upload", error);
  }
};

// ── Multipart (large files) ──────────────────────────────────────────────────
// Same space scoping, actor and Asset registration as the single-PUT pair
// above; the shared logic enforces the key namespace, the size ceiling and the
// host upload policy (Cloud: per-plan per-file limit + storage quota).

export const createAssetMultipartUpload = async (input: CreateMultipartUploadDTO) => {
  try {
    const result = await createMultipartUpload(
      { ...input, spaceId: input.spaceId ?? getContextSpaceId() },
      resolveActorId("local"),
      db,
      attachments,
    );
    if (result.duplicate && result.attachmentId) {
      // A legacy registry row may still point at bytes truncated by the old
      // upload relay. Reuse only bytes that actually match this upload.
      await assertLocalStoredUploadIntegrity({ ...input, storageKey: result.storageKey });
      const { contentKind } = await storedAttachmentType(result.attachmentId, input.mimeType);
      const assetId = await createUploadedAsset(result.attachmentId, input.fileName, contentKind);
      return { ...result, assetId };
    }
    return result;
  } catch (error) {
    throw assetUploadError("create multipart upload", error);
  }
};

export const signAssetMultipartParts = async (input: SignMultipartPartsDTO) => {
  try {
    return await signMultipartUploadParts(input, resolveActorId("local"));
  } catch (error) {
    throw assetUploadError("sign multipart upload parts", error);
  }
};

export const completeAssetMultipartUpload = async (input: CompleteMultipartUploadDTO) => {
  try {
    const spaceId = input.spaceId ?? getContextSpaceId();
    const result = await completeMultipartUpload(
      { ...input, spaceId },
      resolveActorId("local"),
      db,
      attachments,
    );
    const { uploadId: _uploadId, ...confirmed } = input;
    return await registerConfirmedAsset(confirmed, spaceId, result);
  } catch (error) {
    throw assetUploadError("complete multipart upload", error);
  }
};

export const abortAssetMultipartUpload = async (input: AbortMultipartUploadDTO) => {
  try {
    return await abortMultipartUpload(input, resolveActorId("local"));
  } catch (error) {
    throw assetUploadError("abort multipart upload", error);
  }
};

/**
 * After an upload is confirmed (single PUT or multipart): surface it as a
 * logical Asset, register text-kind content for grep, and fire
 * `asset.uploaded` for binary files.
 */
const registerConfirmedAsset = async (
  input: ConfirmUploadDTO,
  spaceId: string,
  result: ConfirmUploadResult,
) => {
  // Surface every uploaded file as a logical Asset. Attachment rows/objects may
  // dedupe by content hash, but Asset identity is not deduped.
  const { mimeType, contentKind } = await storedAttachmentType(result.attachmentId, input.mimeType);
  const assetId = await createUploadedAsset(
    result.attachmentId,
    input.fileName,
    contentKind,
    input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
      ? (input.metadata as Record<string, unknown>)
      : {},
  );
  // Drive Grep Retrieval's missing link: a binary (non-text) upload starts
  // `textStatus: "missing"` and nothing else ever automatically supplies the
  // extracted text — fire `asset.uploaded` so a space admin can configure a
  // rule (e.g. `run_function` calling an external extraction service, then
  // `putText`ing the result back) to close that loop. Text-kind uploads
  // auto-register as "present" immediately above and never need external
  // extraction, so they're excluded here — firing for them would just be
  // noise. `baseId: null` because assets aren't scoped to a Base the way
  // records are, so this can only ever match space-wide rules (see
  // dispatchWebhookEvent's rule-matching in dispatch.ts). Fire-and-forget —
  // NOT awaited — exactly like the `record.created` dispatch in
  // cr-lifecycle.ts: this must never add latency (including up to a
  // `run_function` rule's 5s timeoutMs) to the upload-confirm response.
  // `dispatchWebhookEvent` itself never throws internally, but the
  // `.catch()` here is defensive belt-and-suspenders, matching that call
  // site's own style.
  if (contentKind !== "text") {
    void dispatchWebhookEvent(db, {
      spaceId,
      baseId: null,
      eventType: "asset.uploaded",
      payload: {
        assetId,
        fileName: input.fileName,
        mimeType,
        textStatus: "missing",
      },
    }).catch((error) => {
      console.error("[busabase] asset.uploaded webhook dispatch failed", error);
    });
  }
  return { ...result, assetId };
};

/**
 * Assets the caller may actually see, in input order.
 *
 * Split out of {@link listAssets} so a paginated call can run it per batch. It
 * is why a SQL `LIMIT` alone is not enough here: visibility is decided in JS
 * after the query, so `limit` rows in can be fewer than `limit` rows out, and a
 * page that stopped there would look like the end of the list when it wasn't.
 */
const filterVisibleAssets = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  rows: AssetRow[],
): Promise<VisibleAssetRow[]> => {
  if (rows.length === 0) return [];
  const visibleRows: VisibleAssetRow[] = [];
  const usages = await db
    .select({ assetId: busabaseAssetUsages.assetId, nodeId: busabaseAssetUsages.nodeId })
    .from(busabaseAssetUsages)
    .where(
      and(
        eq(busabaseAssetUsages.spaceId, spaceId),
        inArray(
          busabaseAssetUsages.assetId,
          rows.map((row) => row.id),
        ),
      ),
    );
  const visibleNodeEntries = await Promise.all(
    [...new Set(usages.map((usage) => usage.nodeId))].map(
      async (nodeId) => [nodeId, await hasNodePermission(nodeId, "read", undefined, db)] as const,
    ),
  );
  const visibleNodeIds = new Set(
    visibleNodeEntries.filter(([, visible]) => visible).map(([nodeId]) => nodeId),
  );
  const usageByAsset = new Map<string, typeof usages>();
  for (const usage of usages) {
    const list = usageByAsset.get(usage.assetId) ?? [];
    list.push(usage);
    usageByAsset.set(usage.assetId, list);
  }
  for (const row of rows) {
    const assetUsages = usageByAsset.get(row.id) ?? [];
    const visibleUsageCount = assetUsages.filter((usage) =>
      visibleNodeIds.has(usage.nodeId),
    ).length;
    if (
      visibleUsageCount > 0 ||
      // Unmounted (no usages): visible to a manager, or to whoever staged it.
      // `manage` rather than `write` — a `member` baseline is `write` now.
      (assetUsages.length === 0 &&
        (hasWorkspacePermission("manage") || row.createdBy === resolveActorId("local-producer")))
    ) {
      visibleRows.push({ row, usageCount: visibleUsageCount });
    }
  }
  const mentions = await countAssetMentions(
    db,
    visibleRows.map(({ row }) => row),
  );
  for (const visible of visibleRows) visible.usageCount += mentions.get(visible.row.id) ?? 0;
  return visibleRows;
};

/** How many rows to pull per batch while filling one visible page. */
const ASSET_SCAN_BATCH = 200;
/** Stops a space full of invisible assets from scanning the whole table for one page. */
const ASSET_SCAN_MAX_BATCHES = 20;

/**
 * What an unpaged `assets.list` returns before it asks the caller to page.
 *
 * The historical call returned the space's entire library in one response, so
 * the Assets gallery cost one query and one payload per asset ever uploaded.
 * `limit` + `cursor` already exist, so the unpaged call is bounded here the
 * same way the file tree's is: a first page, a log line naming whoever wanted
 * the whole thing, and paging for the rest.
 */
const ASSET_UNPAGED_LIMIT = 1_000;
/** One log line per space per window, so a polling caller cannot flood the logs. */
const ASSET_UNPAGED_LOG_WINDOW_MS = 10 * 60 * 1000;
const unpagedAssetListings = new Map<string, { since: number; calls: number }>();

const noteUnpagedAssetListing = (spaceId: string, limit: number) => {
  const now = Date.now();
  const entry = unpagedAssetListings.get(spaceId);
  if (entry && now - entry.since < ASSET_UNPAGED_LOG_WINDOW_MS) {
    entry.calls += 1;
    return;
  }
  const previous = entry ? ` (${entry.calls} unpaged calls in the previous window)` : "";
  unpagedAssetListings.set(spaceId, { since: now, calls: 1 });
  console.warn(
    `[assets.list] no limit given for space ${spaceId}; returning at most ${limit} assets${previous}. ` +
      `Page with limit + cursor. ${describeCaller()}`,
  );
};

export const listAssets = async (input?: ListAssetsDTO): Promise<AssetVO[]> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const paged = input?.limit !== undefined;
  const limit = input?.limit ?? ASSET_UNPAGED_LIMIT;

  const selectRows = (after: { createdAt: Date; id: string } | null, take?: number) => {
    const query = db
      .select(assetRowColumns)
      .from(busabaseAssets)
      .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
      .leftJoin(busabaseAssetTexts, withAssetTextJoin)
      .where(
        after
          ? and(
              eq(busabaseAssets.spaceId, spaceId),
              or(
                lt(busabaseAssets.createdAt, after.createdAt),
                and(eq(busabaseAssets.createdAt, after.createdAt), lt(busabaseAssets.id, after.id)),
              ),
            )
          : eq(busabaseAssets.spaceId, spaceId),
      )
      .orderBy(desc(busabaseAssets.createdAt), desc(busabaseAssets.id));
    return take === undefined ? query : query.limit(take);
  };

  let after = input?.cursor ? await resolveAssetCursor(db, spaceId, input.cursor) : null;
  const page: VisibleAssetRow[] = [];
  for (let batch = 0; batch < ASSET_SCAN_MAX_BATCHES && page.length < limit; batch += 1) {
    const rows = await selectRows(after, Math.max(limit - page.length, ASSET_SCAN_BATCH));
    if (rows.length === 0) break;
    page.push(...(await filterVisibleAssets(db, spaceId, rows)));
    const last = rows[rows.length - 1];
    after = { createdAt: last.createdAt, id: last.id };
  }
  const visible = page.slice(0, limit);
  if (!paged && visible.length >= ASSET_UNPAGED_LIMIT) {
    noteUnpagedAssetListing(spaceId, ASSET_UNPAGED_LIMIT);
  }
  const uploaderOf = await resolveUploaders(visible.map(({ row }) => row.createdBy));
  return visible.map(({ row, usageCount }) => ({
    ...toAssetVO(row, usageCount),
    ...uploaderOf(row.createdBy),
  }));
};

/**
 * Turn the caller's cursor — the id of the last asset they received — into the
 * keyset position to resume from. An unknown id is a caller error, not an empty
 * page: silently returning the first page again would make a paging loop repeat
 * forever without ever saying why.
 */
const resolveAssetCursor = async (
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  cursor: string,
): Promise<{ createdAt: Date; id: string }> => {
  const [row] = await db
    .select({ id: busabaseAssets.id, createdAt: busabaseAssets.createdAt })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.spaceId, spaceId), eq(busabaseAssets.id, cursor)))
    .limit(1);
  if (!row) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Unknown assets cursor: ${cursor}. Pass the \`id\` of the last asset from the previous page.`,
    });
  }
  return { createdAt: row.createdAt, id: row.id };
};

export const getAsset = async (assetId: string): Promise<AssetDetailVO> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const visibleNodeIds = await assertAssetPermission(assetId, "read");

  const [row] = await db
    .select(assetRowColumns)
    .from(busabaseAssets)
    .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
    .leftJoin(busabaseAssetTexts, withAssetTextJoin)
    .where(and(eq(busabaseAssets.id, assetId), eq(busabaseAssets.spaceId, spaceId)))
    .limit(1);
  if (!row) {
    throw assetNotFound(assetId);
  }

  const usageRows = await db
    .select({
      ownerType: busabaseAssetUsages.ownerType,
      nodeId: busabaseAssetUsages.nodeId,
      path: busabaseAssetUsages.path,
      recordId: busabaseAssetUsages.recordId,
      fieldSlug: busabaseAssetUsages.fieldSlug,
      blockId: busabaseAssetUsages.blockId,
      createdAt: busabaseAssetUsages.createdAt,
      nodeName: busabaseNodes.name,
      nodeType: busabaseNodes.type,
      nodeSlug: busabaseNodes.slug,
    })
    .from(busabaseAssetUsages)
    .innerJoin(busabaseNodes, eq(busabaseAssetUsages.nodeId, busabaseNodes.id))
    .where(
      and(
        eq(busabaseAssetUsages.assetId, assetId),
        eq(busabaseAssetUsages.spaceId, spaceId),
        visibleNodeIds.size > 0
          ? inArray(busabaseAssetUsages.nodeId, [...visibleNodeIds])
          : sql`false`,
      ),
    )
    .orderBy(desc(busabaseAssetUsages.createdAt));

  const usages: AssetUsageVO[] = usageRows.map((u) => ({
    ownerType: u.ownerType,
    nodeId: u.nodeId,
    nodeName: u.nodeName,
    nodeType: u.nodeType,
    nodeSlug: u.nodeSlug,
    path: u.path === "" ? null : u.path,
    recordId: u.recordId === "" ? null : u.recordId,
    fieldSlug: u.fieldSlug === "" ? null : u.fieldSlug,
    blockId: u.blockId === "" ? null : u.blockId,
    createdAt: u.createdAt.toISOString(),
  }));

  const [uploaderOf, mentions, mentionCounts] = await Promise.all([
    resolveUploaders([row.createdBy]),
    listVisibleAssetMentions(db, row),
    countAssetMentions(db, [row]),
  ]);
  const usageCount = usages.length + (mentionCounts.get(assetId) ?? 0);
  return {
    asset: { ...toAssetVO(row, usageCount), ...uploaderOf(row.createdBy) },
    usages,
    mentions,
  };
};

/**
 * `GET /assets/{assetId}/content` — see `AssetDownloadVOSchema` for why this
 * resolves a URL instead of streaming raw bytes through oRPC. Reuses the same
 * `storage.getPublicUrl` the library list/detail views already return in
 * `AssetVO.url`. No current storage backend presigns here, so the URL is
 * static and non-expiring; persist the asset id, not
 * this URL.
 */
export const downloadAsset = async (assetId: string): Promise<AssetDownloadVO> => {
  // The ACL + location resolution itself lives in `logic/asset-content-logic.ts`
  // so the app-level raw-bytes route (`/api/assets/{assetId}/raw`, which 302s
  // instead of returning JSON) shares this exact gate rather than reimplementing
  // it. This handler is now purely the VO shaping for the JSON surface.
  const content = await resolveAssetContent(assetId);
  return {
    assetId: content.assetId,
    downloadUrl: content.url,
    fileName: content.fileName,
    mimeType: content.mimeType,
    size: content.sizeBytes,
    contentHash: content.contentHash,
  };
};

const resolveAssetFileInternal = async (
  assetId: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
  authorize = true,
): Promise<ResolvedAssetFile> => {
  await ensureReady();
  const db = tx ?? (await getDb());
  const spaceId = getContextSpaceId();
  if (authorize) await assertAssetPermission(assetId, "read", db);

  const [row] = await db
    .select(assetRowColumns)
    .from(busabaseAssets)
    .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
    .leftJoin(busabaseAssetTexts, withAssetTextJoin)
    .where(and(eq(busabaseAssets.id, assetId), eq(busabaseAssets.spaceId, spaceId)))
    .limit(1);
  if (!row) {
    throw assetNotFound(assetId);
  }

  return {
    id: row.id,
    attachmentId: row.attachmentId,
    name: row.name,
    contentKind: row.contentKind,
    metadata: row.metadata ?? {},
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.sizeBytes,
    url: storage.getPublicUrl(row.storageKey),
    storageKey: row.storageKey,
    createdBy: row.createdBy,
    contentHash: row.contentHash,
  };
};

export const resolveAssetFile = async (
  assetId: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<ResolvedAssetFile> => resolveAssetFileInternal(assetId, tx);

/** Merge/materializer-only resolver after the owning CR/node gate has passed. */
export const resolveAssetFileForMaterialization = async (
  assetId: string,
  tx: Awaited<ReturnType<typeof getDb>>,
): Promise<ResolvedAssetFile> => resolveAssetFileInternal(assetId, tx, false);

export const updateAssetMetadata = async (
  input: UpdateAssetMetadataInput,
): Promise<AssetDetailVO> => {
  await ensureReady();
  const db = await getDb();
  const spaceId = getContextSpaceId();
  await assertAssetPermission(input.assetId, "write");
  const [asset] = await db
    .select({ id: busabaseAssets.id, metadata: busabaseAssets.metadata })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.id, input.assetId), eq(busabaseAssets.spaceId, spaceId)))
    .limit(1);
  if (!asset) {
    throw assetNotFound(input.assetId);
  }
  const nextMetadata =
    input.mode === "replace" ? input.metadata : { ...(asset.metadata ?? {}), ...input.metadata };
  await db
    .update(busabaseAssets)
    .set({ metadata: nextMetadata })
    .where(eq(busabaseAssets.id, input.assetId));
  await insertAuditEvent(db, {
    action: "asset.metadata_updated",
    metadata: { assetId: input.assetId, mode: input.mode },
  });
  return getAsset(input.assetId);
};

/**
 * Delete an Asset row. Refused while it is still referenced: by content (the
 * Where-Used index doubles as the delete guard), or by a task or a comment that
 * shows it (`logic/asset-mentions.ts`). `attachmentId` is a loose text ref, not
 * an FK — other Asset rows (e.g. two file names deduped onto one Attachment,
 * or the row we just repointed onto this Attachment during a file-tree
 * replace) can legitimately still point at the same bytes, so the physical
 * Attachment is only removed via `deleteAttachmentSafely` once no other
 * `busabase_assets` row references it.
 */
export const deleteAssetRow = async (
  assetId: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<{ deleted: boolean }> => {
  const db = tx ?? (await getDb());
  const spaceId = getContextSpaceId();

  const [asset] = await db
    .select({
      id: busabaseAssets.id,
      attachmentId: busabaseAssets.attachmentId,
      createdBy: busabaseAssets.createdBy,
    })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.id, assetId), eq(busabaseAssets.spaceId, spaceId)))
    .limit(1);
  if (!asset) {
    return { deleted: false };
  }

  const [usageCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(busabaseAssetUsages)
    .where(eq(busabaseAssetUsages.assetId, assetId));
  const mentions = await countAssetMentions(db, [asset]);
  const references = (usageCount?.count ?? 0) + (mentions.get(assetId) ?? 0);
  if (references > 0) {
    // A reason the caller can act on: a plain Error reaches them as "Internal server error, retry".
    throw new ORPCError("CONFLICT", {
      message: `Asset is still referenced by ${references} place(s); remove those references first.`,
    });
  }

  // Drive Grep Retrieval: `busabase_asset_texts.assetId` cascade-deletes with
  // the asset (`onDelete: "cascade"`), but nothing else garbage-collects the
  // derived-text blob that row pointed at — capture its identity BEFORE the
  // delete cascades the row away, since nothing can look it up afterward.
  const [textRow] = await db
    .select({
      textContentHash: busabaseAssetTexts.textContentHash,
      textStorageKey: busabaseAssetTexts.textStorageKey,
      writtenBy: busabaseAssetTexts.writtenBy,
    })
    .from(busabaseAssetTexts)
    .where(eq(busabaseAssetTexts.assetId, assetId))
    .limit(1);

  await db.delete(busabaseAssets).where(eq(busabaseAssets.id, assetId));

  // Auto-registered rows never own a separate blob (they just point at the
  // asset's own attachment bytes, cleaned up below via `deleteAttachmentSafely`)
  // — only derived (`putText`-written) text has a content-addressed object
  // that can leak once its row is gone.
  if (textRow && textRow.writtenBy !== "auto" && textRow.textContentHash) {
    await gcTextObjectIfUnreferenced(textRow.textContentHash, null, db, textRow.textStorageKey);
  }

  const [stillSharedByOtherAsset] = await db
    .select({ id: busabaseAssets.id })
    .from(busabaseAssets)
    .where(eq(busabaseAssets.attachmentId, asset.attachmentId))
    .limit(1);
  if (!stillSharedByOtherAsset) {
    await deleteAttachmentSafely(asset.attachmentId, db, attachments);
  }

  // Direct delete (no change request) — record it so the audit trail is complete.
  await insertAuditEvent(db, {
    action: "asset.deleted",
    metadata: { assetId, attachmentId: asset.attachmentId },
  });
  // The space's billable bytes just shrank; a host that keeps a counter must
  // hear about it here, because the attachment row may survive for another space.
  await notifySpaceStorageChanged(db, spaceId);
  return { deleted: true };
};

export const deleteAsset = async (assetId: string): Promise<{ deleted: boolean }> => {
  await assertAssetPermission(assetId, "write");
  const result = await deleteAssetRow(assetId);
  if (!result.deleted) {
    throw assetNotFound(assetId);
  }
  return result;
};

// --- where-used sync (Base attachment fields) ------------------------------

interface AttachmentFieldRef {
  attachmentId?: unknown;
  assetId?: unknown;
  id?: unknown;
  fileName?: unknown;
  /** `drive` cells only — where the file sits in the cell's tree. */
  path?: unknown;
}

export interface AssetUsageInput {
  assetId: string;
  ownerType: AssetUsageOwnerType;
  nodeId: string;
  path?: string;
  recordId?: string;
  fieldSlug?: string;
  blockId?: string;
  metadata?: Record<string, unknown>;
}

/** Mounts serialize with permanent deletion and never revive a deleted node. */
const lockAssetUsageTargets = async (
  db: Awaited<ReturnType<typeof getDb>>,
  nodeId: string,
  assetIds: string[],
  nodeLock: "update" | "share" = "update",
): Promise<void> => {
  const [node] = await db
    .select({ deletedAt: busabaseNodes.deletedAt })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, getContextSpaceId())))
    .for(nodeLock)
    .limit(1);
  if (!node || node.deletedAt)
    throw new ORPCError("NOT_FOUND", { message: "Content no longer exists" });
  const uniqueIds = [...new Set(assetIds)].sort();
  if (!uniqueIds.length) return;
  const assets = await db
    .select({ id: busabaseAssets.id })
    .from(busabaseAssets)
    .where(
      and(eq(busabaseAssets.spaceId, getContextSpaceId()), inArray(busabaseAssets.id, uniqueIds)),
    )
    .orderBy(busabaseAssets.id)
    .for("update");
  if (assets.length !== uniqueIds.length)
    throw new ORPCError("NOT_FOUND", { message: "Asset no longer exists" });
};

export const replaceAssetUsageRows = async (
  where: {
    ownerType: AssetUsageOwnerType;
    nodeId: string;
    path?: string;
    recordId?: string;
    fieldSlug?: string;
    blockId?: string;
  },
  rows: AssetUsageInput[],
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<void> => {
  const db = tx ?? (await getDb());
  if (!tx)
    return db.transaction((transaction) =>
      replaceAssetUsageRows(where, rows, transaction as unknown as typeof db),
    );
  await lockAssetUsageTargets(
    db,
    where.nodeId,
    rows.map((row) => row.assetId),
  );
  const conditions = [
    eq(busabaseAssetUsages.spaceId, getContextSpaceId()),
    eq(busabaseAssetUsages.ownerType, where.ownerType),
    eq(busabaseAssetUsages.nodeId, where.nodeId),
  ];
  if (where.path !== undefined) conditions.push(eq(busabaseAssetUsages.path, where.path));
  if (where.recordId !== undefined) {
    conditions.push(eq(busabaseAssetUsages.recordId, where.recordId));
  }
  if (where.fieldSlug !== undefined) {
    conditions.push(eq(busabaseAssetUsages.fieldSlug, where.fieldSlug));
  }
  if (where.blockId !== undefined) conditions.push(eq(busabaseAssetUsages.blockId, where.blockId));

  await db.delete(busabaseAssetUsages).where(and(...conditions));
  if (rows.length > 0) {
    await db
      .insert(busabaseAssetUsages)
      .values(
        rows.map((row) => ({
          id: id("aus"),
          assetId: row.assetId,
          ownerType: row.ownerType,
          nodeId: row.nodeId,
          path: row.path ?? "",
          recordId: row.recordId ?? "",
          fieldSlug: row.fieldSlug ?? "",
          blockId: row.blockId ?? "",
          metadata: row.metadata ?? {},
        })),
      )
      .onConflictDoNothing();
  }
};

const isAssetId = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("ast");

interface ExtractedAttachmentRef {
  assetId: string | null;
  attachmentId: string | null;
  fileName: string;
  /** The ref's own `path`, when it carries one (`drive` cells). */
  path: string | undefined;
}

/** Pull asset/attachment ids out of an attachment or drive cell (array of refs). */
const extractAttachmentRefs = (value: unknown): ExtractedAttachmentRef[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const refs: ExtractedAttachmentRef[] = [];
  for (const item of value) {
    if (item && typeof item === "object") {
      const ref = item as AttachmentFieldRef;
      const explicitAssetId = typeof ref.assetId === "string" && ref.assetId ? ref.assetId : null;
      const assetId = explicitAssetId ?? (isAssetId(ref.id) ? ref.id : null);
      const attachmentId =
        typeof ref.attachmentId === "string" && ref.attachmentId
          ? ref.attachmentId
          : !assetId && typeof ref.id === "string" && ref.id
            ? ref.id
            : null;
      if (assetId || attachmentId) {
        const fallbackName = attachmentId ?? assetId ?? "asset";
        refs.push({
          assetId,
          attachmentId,
          fileName: typeof ref.fileName === "string" ? ref.fileName : fallbackName,
          path: typeof ref.path === "string" ? ref.path : undefined,
        });
      }
    }
  }
  return refs;
};

const resolveAssetRef = async (
  ref: Pick<ExtractedAttachmentRef, "assetId" | "attachmentId" | "fileName">,
  tx: Awaited<ReturnType<typeof getDb>>,
): Promise<string | null> => {
  if (ref.assetId) {
    const [asset] = await tx
      .select({ id: busabaseAssets.id })
      .from(busabaseAssets)
      .where(
        and(eq(busabaseAssets.id, ref.assetId), eq(busabaseAssets.spaceId, getContextSpaceId())),
      )
      .limit(1);
    if (asset) {
      return asset.id;
    }
  }
  return ref.attachmentId ? ensureAsset(ref.attachmentId, ref.fileName, tx) : null;
};

/** Attachment ids the record's file cells already held before this write. */
const carriedAttachmentIds = (
  previousFields: Record<string, unknown> | undefined,
  fileSlugs: ReadonlySet<string>,
): Set<string> => {
  const ids = new Set<string>();
  if (!previousFields) return ids;
  for (const [fieldSlug, value] of Object.entries(previousFields)) {
    if (!fileSlugs.has(fieldSlug)) continue;
    for (const ref of extractAttachmentRefs(value)) {
      if (ref.attachmentId) ids.add(ref.attachmentId);
    }
  }
  return ids;
};

/**
 * `resolveAssetRef`, except that a file the record already held before this
 * write, whose attachment is gone (purged, or never registered: demo seeds,
 * imported records), resolves to `null` instead of failing the write. Editing
 * a record's other fields must not be blocked by a file nobody touched; that
 * file simply gets no where-used row, which it could not have anyway. A file the
 * write itself introduces stays strict: that is a broken upload to fix.
 */
const resolveRecordFileRef = async (
  ref: ExtractedAttachmentRef,
  tx: Awaited<ReturnType<typeof getDb>>,
  carried: ReadonlySet<string>,
): Promise<string | null> => {
  try {
    return await resolveAssetRef(ref, tx);
  } catch (error) {
    const missing = error instanceof ORPCError && error.code === "NOT_FOUND";
    if (missing && ref.attachmentId && carried.has(ref.attachmentId)) return null;
    throw error;
  }
};

/**
 * Reconcile the where-used index for one merged Base record: for every
 * file-holding field (`attachment`, `drive`), ensure each referenced file has a
 * library asset and record a usage row against the Base's node — for a `drive`
 * cell under the file's path in that cell, the way a Drive node records it. Replace semantics — stale rows for
 * this record are cleared first, so removing a file from a record drops its usage.
 * Called from the Base record merge handlers (canonical state only, never CR previews).
 * `previousFields` is the record's state before this write; files it already
 * held are tolerated when missing (see `resolveRecordFileRef`).
 */
export const syncRecordAssetUsages = async (
  baseId: string,
  recordId: string,
  fields: Record<string, unknown>,
  tx?: Awaited<ReturnType<typeof getDb>>,
  previousFields?: Record<string, unknown>,
): Promise<void> => {
  const db = tx ?? (await getDb());
  if (!tx)
    return db.transaction((transaction) =>
      syncRecordAssetUsages(
        baseId,
        recordId,
        fields,
        transaction as unknown as typeof db,
        previousFields,
      ),
    );
  await syncBatchRecordAssetUsages(db, baseId, [{ recordId, fields, previousFields }]);
};

export type RecordAssetFields = { attachmentSlugs: Set<string>; driveSlugs: Set<string> };

export const syncBatchRecordAssetUsages = async (
  db: Awaited<ReturnType<typeof getDb>>,
  baseId: string,
  records: ReadonlyArray<{
    recordId: string;
    fields: Record<string, unknown>;
    /** The record before this write; omitted for a new record (every file is new). */
    previousFields?: Record<string, unknown>;
  }>,
  cache?: Map<string, RecordAssetFields>,
) => {
  if (!records.length) return;

  // A Base with no attachment field — live OR soft-deleted — can never own an
  // asset-usage row, so there is nothing to add and nothing stale to clear.
  // Checking this FIRST keeps the common case (Bases that hold no files at all)
  // at one query instead of three per merged record, which on a bulk import is
  // a large share of the write cost. Deleted fields are deliberately still
  // counted here (no `deletedAt IS NULL` filter, as before): a since-deleted
  // attachment field's usage rows must still get cleared by the DELETE below.
  let config = cache?.get(baseId);
  if (!config) {
    const fieldRows = await db
      .select({ slug: busabaseBaseFields.slug, type: busabaseBaseFields.type })
      .from(busabaseBaseFields)
      .where(eq(busabaseBaseFields.baseId, baseId));
    config = {
      attachmentSlugs: new Set(
        fieldRows.filter((field) => isFileFieldType(field.type)).map((field) => field.slug),
      ),
      driveSlugs: new Set(
        fieldRows.filter((field) => isFolderFieldType(field.type)).map((field) => field.slug),
      ),
    };
    cache?.set(baseId, config);
  }
  const { attachmentSlugs, driveSlugs } = config;
  if (attachmentSlugs.size === 0) {
    return;
  }

  const [base] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseBases)
    .where(eq(busabaseBases.id, baseId))
    .limit(1);
  if (!base) {
    return;
  }

  const rows: {
    id: string;
    assetId: string;
    nodeId: string;
    ownerType: AssetUsageOwnerType;
    path?: string;
    recordId: string;
    fieldSlug: string;
    blockId?: string;
    metadata?: Record<string, unknown>;
  }[] = [];
  for (const { recordId, fields, previousFields } of records) {
    const carried = carriedAttachmentIds(previousFields, attachmentSlugs);
    for (const [fieldSlug, value] of Object.entries(fields)) {
      if (!attachmentSlugs.has(fieldSlug)) {
        continue;
      }
      for (const ref of extractAttachmentRefs(value)) {
        const assetId = await resolveRecordFileRef(ref, db, carried);
        if (assetId) {
          rows.push({
            id: id("aus"),
            assetId,
            ownerType: "base",
            nodeId: base.nodeId,
            ...(driveSlugs.has(fieldSlug) ? { path: driveEntryPath(ref) } : {}),
            recordId,
            fieldSlug,
          });
        }
      }
    }
  }
  await lockAssetUsageTargets(
    db,
    base.nodeId,
    rows.map((row) => row.assetId),
    "share",
  );
  await db.delete(busabaseAssetUsages).where(
    and(
      eq(busabaseAssetUsages.nodeId, base.nodeId),
      inArray(
        busabaseAssetUsages.recordId,
        records.map((record) => record.recordId),
      ),
      eq(busabaseAssetUsages.spaceId, getContextSpaceId()),
    ),
  );
  for (let offset = 0; offset < rows.length; offset += 1000) {
    await db
      .insert(busabaseAssetUsages)
      .values(rows.slice(offset, offset + 1000))
      .onConflictDoNothing();
  }
};

/** Drop every where-used row for a record (called when the record is deleted). */
export const removeRecordAssetUsages = async (
  recordId: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<void> => {
  const db = tx ?? (await getDb());
  await db
    .delete(busabaseAssetUsages)
    .where(
      and(
        eq(busabaseAssetUsages.recordId, recordId),
        eq(busabaseAssetUsages.spaceId, getContextSpaceId()),
      ),
    );
};

/**
 * Reconcile the where-used index for a Doc node from its markdown body.
 * Whole-node usage, so `recordId`/`fieldSlug` are "". Replace semantics —
 * re-merging the Doc refreshes its usages, and removing an embed drops the
 * usage. Called from the Doc merge.
 *
 * Only **stable content URLs** (`/api/assets/{assetId}/raw`) are indexed — what
 * the editor has written ever since assets replaced resolved storage URLs. The
 * id is right there in the body, so this is one indexed `IN (…)` lookup with no
 * scanning. The lookup is not a formality: it also proves the id names a real
 * asset *in this space*, so a hand-typed or cross-space id can never mint a
 * usage row.
 *
 * **Legacy storage URLs are deliberately NOT indexed.** A body written before
 * the switch embeds the resolved storage path, which carries no asset id, so
 * the only way to match one was to pull every attachment in the space and
 * `body.includes(storageKey)` each — an O(space attachments) scan run on every
 * Doc merge, whether or not the edit touched an image, purely to keep the
 * reference count in `deleteAsset` accurate for pre-switch bodies.
 *
 * What that trade costs is narrow, and it is not broken images: a resolved
 * storage URL is served straight from storage and never passes through the
 * asset ACL, so those embeds render exactly as before. A pre-switch body loses
 * only the `deleteAsset` guard — nothing warns "still referenced by N places"
 * if someone deletes that image from the library — and only from the next time
 * that Doc is merged, since usages are recomputed on merge alone. There is no
 * automatic sweep of unreferenced assets, so nothing acts on this on its own.
 */
export const syncDocAssetUsages = async (
  nodeId: string,
  body: string,
  tx?: Awaited<ReturnType<typeof getDb>>,
): Promise<void> => {
  const db = tx ?? (await getDb());
  if (!tx)
    return db.transaction((transaction) =>
      syncDocAssetUsages(nodeId, body, transaction as unknown as typeof db),
    );
  const spaceId = getContextSpaceId();

  // Asset ids parsed straight out of the body, then existence-checked. Nothing
  // downstream has to dedupe: `extractAssetContentIds` already returns unique
  // ids and the lookup matches them by primary key, so one body reference can
  // never yield two rows for the same asset.
  const referencedAssetIds = extractAssetContentIds(body);
  const known =
    referencedAssetIds.length > 0
      ? await db
          .select({ id: busabaseAssets.id })
          .from(busabaseAssets)
          .where(
            and(
              eq(busabaseAssets.spaceId, spaceId),
              inArray(busabaseAssets.id, referencedAssetIds),
            ),
          )
      : [];
  const rows: {
    id: string;
    assetId: string;
    ownerType: AssetUsageOwnerType;
    nodeId: string;
    recordId: string;
    fieldSlug: string;
  }[] = known.map((asset) => ({
    id: id("aus"),
    assetId: asset.id,
    ownerType: "doc",
    nodeId,
    recordId: "",
    fieldSlug: "",
  }));

  // Replace the Doc's whole-node usages (recordId/fieldSlug both "").
  await lockAssetUsageTargets(
    db,
    nodeId,
    rows.map((row) => row.assetId),
  );
  await db
    .delete(busabaseAssetUsages)
    .where(
      and(
        eq(busabaseAssetUsages.nodeId, nodeId),
        eq(busabaseAssetUsages.ownerType, "doc"),
        eq(busabaseAssetUsages.recordId, ""),
        eq(busabaseAssetUsages.fieldSlug, ""),
      ),
    );
  if (rows.length > 0) {
    await db.insert(busabaseAssetUsages).values(rows).onConflictDoNothing();
  }
};
