/**
 * Assets — VO Zod schemas (the contract's output source of truth). Pure zod, no
 * logic/db imports (client-safe). `schema/` holds the PO; these are the VOs the
 * `/assets` library and the "where-used" panel render.
 */
import { z } from "zod";
import { destructiveAutoMerge } from "../../contract/auto-merge";

/**
 * Derived text-slot status for an Asset (Drive Grep Retrieval). `missing` is
 * the absence of a `busabase_asset_texts` row (no writer has supplied text
 * yet, or a pre-existing asset hasn't been lazily self-healed by a grep call);
 * `present` / `none` / `stale` are the row's own `status` column.
 */
export const AssetTextStatusSchema = z.enum(["missing", "present", "none", "stale"]);
export type AssetTextStatus = z.infer<typeof AssetTextStatusSchema>;

/**
 * Who uploaded a file — enough to show a name and an avatar. Narrower than
 * `UserRef` (no email or role): a file list is readable by anyone who can open
 * the node it is mounted on.
 */
export const FileUploaderVOSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  image: z.string().nullable(),
});
export type FileUploaderVO = z.infer<typeof FileUploaderVOSchema>;

/**
 * Uploader attribution, shared by the Asset library and file-tree listings.
 * Optional because both keys are left out for public-share and embed visitors,
 * and by servers older than this field — absent never means "nobody".
 */
export const uploaderAttributionFields = {
  createdBy: z
    .string()
    .optional()
    .describe(
      "Actor id that first uploaded this file: a user, or an agent or Agent key acting for one. Replacing a Drive file's content at the same path keeps the first uploader. Absent on public-share and embed reads, and on older servers.",
    ),
  createdByUser: FileUploaderVOSchema.nullable()
    .optional()
    .describe(
      "`createdBy` resolved to a name and avatar; null when the id matches no known user. Absent whenever `createdBy` is.",
    ),
};

/** One library entry: the deduped file + its busabase metadata + usage count. */
export const AssetVOSchema = z.object({
  id: z.string(),
  attachmentId: z.string(),
  name: z.string(),
  contentKind: z.enum(["text", "binary"]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  url: z.string(),
  contentHash: z.string().nullable(),
  /** How many places reference this asset: content (Base records, Doc bodies), tasks and comments. */
  usageCount: z.number().int().nonnegative(),
  /** Drive Grep Retrieval text-slot status — see {@link AssetTextStatusSchema}. */
  textStatus: AssetTextStatusSchema,
  createdAt: z.string(),
  ...uploaderAttributionFields,
});
export type AssetVO = z.infer<typeof AssetVOSchema>;

/**
 * Optional bounds on `GET /assets`.
 *
 * The route took no input at all, so it always returned EVERY asset in the
 * space — 6.16 MB for 10,025 assets on a real workspace, which is more than an
 * agent's whole context and more than a mobile client should ever download.
 *
 * Both fields are optional and the response shape is unchanged, so an existing
 * caller that passes nothing still gets the full array it always got. Pass
 * `limit` to page: assets come back newest-first, and `cursor` is the `id` of
 * the last asset from the previous page. A page shorter than `limit` (including
 * an empty one) means there are no more.
 */
export const ListAssetsInputSchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Page size, 1-200. Omit for at most 1,000 assets (the historical call, now bounded) — page with `cursor` for the rest.",
      ),
    cursor: z
      .string()
      .optional()
      .describe("Asset id of the last row of the previous page. Requires `limit`."),
  })
  .optional();
export type ListAssetsDTO = z.infer<typeof ListAssetsInputSchema>;

/** One place an asset is referenced — the row behind "Where Used". */
export const AssetUsageVOSchema = z.object({
  ownerType: z.enum(["drive", "skill", "airapp", "base", "doc", "file_node"]),
  nodeId: z.string(),
  nodeName: z.string(),
  nodeType: z.string(),
  /** Node slug, so the UI can link to the owning Base/Doc (`/{type}/{slug}`). */
  nodeSlug: z.string(),
  /** Drive/Skill mounted path, or null when the usage is not path-based. */
  path: z.string().nullable(),
  /** Base record id, or null for whole-node usages (e.g. a Doc body). */
  recordId: z.string().nullable(),
  /** Attachment field slug, or null for whole-node usages. */
  fieldSlug: z.string().nullable(),
  /** Doc block id, or null when the usage is not block-based. */
  blockId: z.string().nullable(),
  createdAt: z.string(),
});
export type AssetUsageVO = z.infer<typeof AssetUsageVOSchema>;

/** A task or a comment that shows a file. Only the ones the caller can open are listed. */
export const AssetMentionVOSchema = z.object({
  kind: z.enum(["task", "comment"]),
  id: z.string(),
  /** The task's title, or the name of what the comment is on. */
  title: z.string().nullable(),
  /** Page that shows it, or null when there is none. */
  href: z.string().nullable(),
});
export type AssetMentionVO = z.infer<typeof AssetMentionVOSchema>;

/** Asset detail = the library entry plus every place it is used. */
export const AssetDetailVOSchema = z.object({
  asset: AssetVOSchema,
  usages: z.array(AssetUsageVOSchema),
  mentions: z
    .array(AssetMentionVOSchema)
    .default([])
    .describe(
      "Tasks and comments that show this file, newest first. `asset.usageCount` counts these too, also the ones you cannot open.",
    ),
});
export type AssetDetailVO = z.infer<typeof AssetDetailVOSchema>;

// ── Drive Grep Retrieval ──────────────────────────────────────────────────────
// Busabase stores, indexes, and searches text; it never generates it — every
// Asset gets a *text* slot (not "extract"/"extractedText") filled either
// automatically (text-kind files point at their own bytes) or by an external
// writer via `putText` (agents, future Outgoing-Hook extractors).

/** `PUT /assets/{assetId}/text` — exactly one of `text` | `storageKey` | `none` must be set. */
export const PutTextInputSchema = z.object({
  assetId: z.string(),
  /** Inline text body, ≤ 1 MB. For larger text, use `createTextUploadUrl` + bind by `storageKey`. */
  text: z.string().optional(),
  /** Bind a presigned-uploaded text object (a temp `asset-texts/pending/*.txt` key). */
  storageKey: z.string().optional(),
  /**
   * Claimed content hash for the `storageKey` bind path (`sha256:<hex>`, echoing
   * `createTextUploadUrl`'s input like `open-domains/attachments`' confirm step).
   * The server always computes the ACTUAL hash from the bytes during the
   * confirm scan and rejects a mismatch (hash-poisoning defense) — this field
   * is only an optional early-mismatch check, never trusted for addressing.
   */
  contentHash: z.string().optional(),
  /** Mark as having no extractable text (e.g. a scanned, image-only PDF). */
  none: z.boolean().optional(),
});
export type PutTextInput = z.infer<typeof PutTextInputSchema>;

/** Result of a `putText` write — the text slot's new state. */
export const AssetTextVOSchema = z.object({
  assetId: z.string(),
  textStatus: AssetTextStatusSchema,
  lineCount: z.number().int().nonnegative(),
  charCount: z.number().int().nonnegative(),
  byteCount: z.number().int().nonnegative(),
});
export type AssetTextVO = z.infer<typeof AssetTextVOSchema>;

/** `POST /assets/text/upload-urls` — presigned URL for a large text write. */
export const CreateTextUploadUrlInputSchema = z.object({
  assetId: z.string(),
  sizeBytes: z.number().int().positive(),
  /** Optional claim, mirrors `RequestUploadUrlDTO.contentHash` (never trusted for addressing). */
  contentHash: z.string().optional(),
});
export type CreateTextUploadUrlInput = z.infer<typeof CreateTextUploadUrlInputSchema>;

export const CreateTextUploadUrlVOSchema = z.object({
  uploadUrl: z.string(),
  storageKey: z.string(),
  expiresIn: z.number().int().nonnegative(),
});
export type CreateTextUploadUrlVO = z.infer<typeof CreateTextUploadUrlVOSchema>;

/** Files-only grep scope used by the shared scanner and SDK compatibility adapter. */
export const GrepScopeSchema = z.object({
  assetIds: z.array(z.string()).optional(),
  /** Drive/Skill mounted path prefix (matches `busabase_asset_usages.path`). */
  drivePath: z.string().optional(),
  mimeTypes: z.array(z.string()).optional(),
});
export type GrepScope = z.infer<typeof GrepScopeSchema>;

export const GREP_DEFAULT_MAX_MATCHES = 100;
export const GREP_HARD_MAX_MATCHES = 1000;
export const GREP_DEFAULT_CONTEXT_LINES = 0;
export const GREP_MAX_CONTEXT_LINES = 10;

/** Files-only grep input used internally and by the SDK's `assets.grep` convenience adapter. */
export const GrepInputSchema = z.object({
  pattern: z.string().min(1),
  /** JS RegExp flags, e.g. `"i"` for case-insensitive. `g`/`y` are ignored (grep always scans every match per line). */
  flags: z.string().optional().default(""),
  scope: GrepScopeSchema.optional(),
  maxMatches: z.coerce
    .number()
    .int()
    .min(1)
    .max(GREP_HARD_MAX_MATCHES)
    .optional()
    .default(GREP_DEFAULT_MAX_MATCHES),
  contextLines: z.coerce
    .number()
    .int()
    .min(0)
    .max(GREP_MAX_CONTEXT_LINES)
    .optional()
    .default(GREP_DEFAULT_CONTEXT_LINES),
});
/** Caller input before Zod applies defaults. */
export type GrepInputDTO = z.input<typeof GrepInputSchema>;
/** Parsed input consumed by the files scanner. */
export type GrepInput = z.infer<typeof GrepInputSchema>;

/**
 * The node a matched file belongs to — so a hit in `SKILL.md` says WHICH skill
 * it is, not just "a SKILL.md somewhere". Resolved from the asset's usage rows:
 * the usage under the requested `drivePath` when one was given, else the first
 * usage on a node the caller can read.
 */
export const GrepMatchOwnerVOSchema = z.object({
  nodeId: z.string(),
  /** The owning node's type, e.g. `skill`, `drive`, `airapp`, `base`, `doc`, `file`. */
  nodeType: z.string(),
  nodeName: z.string(),
  /**
   * Folder names from just under the workspace root down to the owner's parent.
   * Folders the caller cannot read are left out rather than named.
   */
  path: z.array(z.string()),
});
export type GrepMatchOwnerVO = z.infer<typeof GrepMatchOwnerVOSchema>;

/** One match — real line/column numbers (1-based), so a caller can `readLines` right around it. */
export const GrepMatchVOSchema = z.object({
  assetId: z.string(),
  fileName: z.string(),
  /** Drive/Skill mounted path, or "" when the asset isn't path-mounted (e.g. a File node). */
  drivePath: z.string(),
  /**
   * The node this file belongs to. Absent for an unmounted staging upload (no
   * usage row yet) — and from servers older than owner attribution.
   */
  owner: GrepMatchOwnerVOSchema.optional(),
  line: z.number().int().positive(),
  /** 1-based character column (not byte offset) of the match start within the line. */
  column: z.number().int().positive(),
  /** The matching line, truncated if it exceeds the long-line guard. */
  text: z.string(),
  before: z.array(z.string()),
  after: z.array(z.string()),
});
export type GrepMatchVO = z.infer<typeof GrepMatchVOSchema>;

export const GrepResultVOSchema = z.object({
  matches: z.array(GrepMatchVOSchema),
  filesScanned: z.number().int().nonnegative(),
  /** Asset ids in scope with no text yet (contentKind text-or-writable-binary, no row). */
  missing: z.array(z.string()),
  /** Asset ids in scope whose derived text is stale (source replaced since it was written). */
  stale: z.array(z.string()),
  /** Count of assets in scope explicitly marked `none` (no extractable text). */
  unsearchable: z.number().int().nonnegative(),
  /**
   * Asset ids whose scan was attempted but failed (storage error, corrupt
   * cache file, object deleted mid-flight) — NOT counted in `filesScanned`.
   * Honest coverage: these were not actually searched, so a caller must not
   * treat their absence from `matches` as a clean "no match".
   */
  errored: z.array(z.string()),
  /**
   * Count of in-scope, present-and-searchable assets the scan never even
   * reached because the deadline or `maxMatches` budget ran out first. Only
   * nonzero when `truncated` is true.
   */
  notReached: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type GrepResultVO = z.infer<typeof GrepResultVOSchema>;

/** `GET /assets/{assetId}/text/lines?startLine&endLine` — range capped at 2000 lines. */
export const ReadTextLinesInputSchema = z.object({
  assetId: z.string(),
  startLine: z.coerce
    .number()
    .int()
    .min(1)
    .describe("First line to read. 1-indexed, and INCLUSIVE."),
  endLine: z.coerce
    .number()
    .int()
    .min(1)
    .describe(
      "Last line to read, INCLUSIVE. A range wider than 2000 lines is silently narrowed to " +
        "the first 2000 rather than rejected — the response reports `lineCountCapped` when " +
        "that happened, so check it before concluding the file ends there.",
    ),
});
export type ReadTextLinesInput = z.infer<typeof ReadTextLinesInputSchema>;

export const ReadLinesVOSchema = z.object({
  lines: z.array(z.string()),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  totalLines: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ReadLinesVO = z.infer<typeof ReadLinesVOSchema>;

// ── editContent — string-replace edits to a mounted file, via ChangeRequest ──
// A coding-agent-style Edit-tool shape (oldString → newString, same/first vs
// replaceAll), applied to the CURRENT, REAL, canonical file content of an asset
// mounted in a Drive or Skill. Unlike `putText` (derived/extracted text, direct
// write, disposable), this edits the file's actual bytes and goes through the
// existing filetree ChangeRequest pipeline, so the edit always leaves a
// reviewable before/after. Whether it stops for a human is permission-aware,
// same as every other write (see `contract/auto-merge.ts`).

/** One string-replace edit — mirrors a coding-agent Edit tool's exact semantics. */
export const AssetContentEditSchema = z
  .object({
    oldString: z.string().min(1),
    newString: z.string(),
    /** Replace every occurrence instead of requiring a single unique match. */
    replaceAll: z.boolean().optional().default(false),
  })
  .strict();
export type AssetContentEdit = z.infer<typeof AssetContentEditSchema>;

/**
 * `POST /assets/{assetId}/edit-content` — apply `edits` sequentially (each
 * against the result of the previous one) to the asset's current mounted Drive/
 * Skill text content, then propose the result as a `content`-shaped `update`
 * operation on the existing filetree ChangeRequest pipeline (`baseContentHash`
 * threaded through for the same optimistic-concurrency conflict check any other
 * file edit gets). Requires the asset to be mounted in exactly one Drive/Skill
 * location — ambiguous or absent mounts are rejected rather than guessed at.
 */
export const EditAssetContentInputSchema = z.object({
  assetId: z.string(),
  edits: z.array(AssetContentEditSchema).min(1),
  message: z
    .string()
    .optional()
    .default("Edit file content")
    .describe(
      'Explanation shown to the human reviewer. Write a conventional-commit style subject — imperative verb + what + why, e.g. "Fix typo in setup instructions".',
    ),
  submittedBy: z.string().optional().default("agent"),
  autoMerge: destructiveAutoMerge(
    "This rewrites the real mounted file bytes; the previous content stays in the Change Request history, so it is recoverable but not one-click undoable.",
  ),
});
export type EditAssetContentInput = z.infer<typeof EditAssetContentInputSchema>;

/**
 * `GET /assets/{assetId}/content` result. oRPC contracts here are JSON in/out
 * (no raw binary passthrough exists anywhere else in this codebase — grepped
 * the assets/drive domains and the Drive Grep Retrieval streaming reads, which
 * all stay server-side/byte-range, never a raw-binary oRPC response), so the
 * pragmatic, consistent-with-`AssetVO.url` shape is a resolved download URL:
 * `storage.getPublicUrl(storageKey)` — a static local/dev-proxy path, or the
 * public CDN/bucket URL in cloud deployments. It is NOT presigned and does not
 * expire; it is not re-gated by Busabase permissions once handed out, and it
 * moves if storage is reconfigured. Callers (browsers, `busabase-dump`) do a
 * plain HTTP GET against `downloadUrl` right away; anything that persists a
 * reference stores the assetId and resolves it again. `/api/assets/{assetId}/raw`
 * is the stable address for browsers (permission check, then 302 to the current
 * URL); on Cloud it authenticates by session only, not by Agent key.
 */
export const AssetDownloadInputSchema = z.object({ assetId: z.string() });
export type AssetDownloadInput = z.infer<typeof AssetDownloadInputSchema>;

export const AssetDownloadVOSchema = z.object({
  assetId: z.string(),
  downloadUrl: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  contentHash: z.string().nullable(),
});
export type AssetDownloadVO = z.infer<typeof AssetDownloadVOSchema>;
