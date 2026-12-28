import { oc } from "@orpc/contract";
import { z } from "zod";
import { createMessageSchema } from "../../contract/create-message";
import {
  changeRequestSchema,
  nodeSchema,
  pendingChangeRequestSchema,
} from "../../contract/schemas";
import { uploaderAttributionFields } from "../assets/types";

export interface FileTreeKindConfig {
  type: string;
  label: string;
  icon: string;
  routeBase: string;
  tag: string;
  entryFile: string;
}

export const fileTreeFileSchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number(),
  updatedAt: z.string().nullable(),
  mimeType: z.string().nullable(),
  assetId: z.string(),
  displayName: z.string().nullable(),
  contentHash: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Upload/write-time recorded content hash, normalized to `sha256:<hex>`. Direct file-tree writes compute it server-side; S3/R2 direct uploads may record an uploader-supplied hash without server-side byte verification. Null means no stored hash; absent on older servers. Listing does not read file bytes or verify integrity.",
    ),
  ...uploaderAttributionFields,
});

/**
 * The optimistic-concurrency baseline: the file's content hash as of when the
 * caller last read it. Must match the server's stored hash format exactly
 * (`hashText`/`hashBuffer` in busabase-core's kernel), or the merge-time
 * comparison always mismatches — a bare hex digest (no `sha256:` prefix) is
 * the most common mistake and reads as "file changed" even when it hasn't.
 */
const baseContentHashSchema = z
  .string()
  .regex(/^sha256:[a-f0-9]{64}$/, "must be sha256:<64 lowercase hex characters>")
  .optional()
  .describe(
    "Optimistic-concurrency baseline hash of the file's current content, formatted exactly as `sha256:<64 lowercase hex characters>` (matches the `contentHash` on the file's backing Asset). Omit to skip the conflict check.",
  );

const assetFileInputSchema = z
  .object({
    path: z.string().min(1),
    assetId: z.string().min(1),
    displayName: z.string().optional(),
    mimeType: z.string().optional(),
  })
  .strict();

const textFileInputSchema = z
  .object({
    path: z.string().min(1),
    content: z.string().default(""),
    mimeType: z.string().optional(),
  })
  .strict();

const assetFileOperationInputSchema = z
  .object({
    kind: z.enum(["create", "update"]),
    path: z.string().min(1),
    assetId: z.string().min(1),
    displayName: z.string().optional(),
    mimeType: z.string().optional(),
    baseContentHash: baseContentHashSchema,
  })
  .strict();

const textFileOperationInputSchema = z
  .object({
    kind: z.enum(["create", "update"]),
    path: z.string().min(1),
    content: z.string(),
    mimeType: z.string().optional(),
    baseContentHash: baseContentHashSchema,
  })
  .strict();

export const fileTreeNodeSchema = z.object({
  node: nodeSchema,
  entryFile: z.string(),
  visibility: z.enum(["private", "workspace", "public"]),
  version: z.string(),
  files: z.array(fileTreeFileSchema),
  /**
   * Total files on the node. `files` stops at the server's inline limit; read
   * the rest with `GET /file-trees/{nodeId}/files?limit=&after=`. Absent on
   * older servers, which never truncated — fall back to `files.length`.
   */
  fileCount: z.number().int().nonnegative().optional(),
  /** True when `files` is only the first page of `fileCount`. Absent means complete. */
  filesTruncated: z.boolean().optional(),
  // Paths silently dropped from this create call by an uploaded `.gitignore`
  // (upload-safety layer 1 — see `logic/upload-safety.ts`). Empty on
  // ordinary get/list responses and on creates that didn't include a
  // `.gitignore`.
  skippedGitignorePaths: z.array(z.string()).optional().default([]),
});

export const createFileTreeInputSchema = z.object({
  parentNodeId: z
    .string()
    .optional()
    .describe(
      "Parent node id. Must be a folder or the space root; container-incapable node types (Base, Doc, AirApp, etc.) cannot hold children.",
    ),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  description: z.string().optional().default(""),
  message: createMessageSchema,
  // No default: an omitted visibility declares nothing, so the node follows the
  // space's default and its parent folder exactly like a Doc or Base does. A
  // "private" default here silently hid every new Skill/AirApp/Drive from the
  // rest of the space, because the node ACL enforces this value.
  visibility: z.enum(["private", "workspace", "public"]).optional(),
  version: z.string().optional().default("0.1.0"),
  /**
   * Extra node metadata, stored alongside the server-owned keys.
   *
   * Rides along the change request on the review-first path, so it lands when a
   * human merges. That is the whole point: an ownership stamp applied only
   * after an immediate create would silently never be applied to a node that
   * was proposed instead — leaving the app unable to recognise its own
   * resources on the DEFAULT install path. Server-owned keys (`visibility`,
   * `version`) always win, so a caller cannot use this to rewrite them.
   */
  metadata: z.record(z.string(), z.unknown()).optional(),
  files: z
    .array(z.union([assetFileInputSchema, textFileInputSchema]))
    .optional()
    .default([]),
  // Permission-aware default: omitted merges immediately if the actor has
  // write access on the parent node, otherwise falls back to a pending
  // ChangeRequest (status "in_review"). Pass explicit `autoMerge: false` to
  // force review even with write access.
  autoMerge: z.boolean().optional(),
  // "merge" (default): `files` is layered on top of the config's default seed
  // files by path — a caller supplying just a couple of extra files (e.g. a
  // Skill's own reference doc) still gets the default scaffold (SKILL.md,
  // skill.json, ...) for any path they didn't provide themselves. "replace":
  // `files` replaces the defaults entirely — for a caller handing over a
  // complete, different-shaped project (e.g. an AirApp seeded with a Vite
  // project instead of the default Hono template) who does NOT want leftover
  // default files with unrelated content mixed in.
  mergeMode: z.enum(["merge", "replace"]).optional().default("merge"),
});

export const fileTreeFileOperationInputSchema = z.union([
  assetFileOperationInputSchema,
  textFileOperationInputSchema,
  z
    .object({
      kind: z.literal("delete"),
      path: z.string().min(1),
      baseContentHash: baseContentHashSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("metadata_update"),
      metadata: z
        .object({
          entryFile: z.string().optional(),
          visibility: z.enum(["private", "workspace", "public"]).optional(),
          version: z.string().optional(),
        })
        .default({}),
    })
    .strict(),
]);

export const createFileTreeChangeRequestInputSchema = z.object({
  message: z
    .string()
    .optional()
    .default("Update file tree")
    .describe(
      'Explanation shown to the human reviewer. Write a conventional-commit style subject — imperative verb + what + why, e.g. "Rewrite README.md quickstart for the new auth flow".',
    ),
  submittedBy: z
    .string()
    .optional()
    .default("local-producer")
    .describe(
      "Producer label for hosts with no authentication (the open-source single-user build). A host that authenticates the caller — Busabase Cloud — attributes the proposal to that account and ignores this value.",
    ),
  operations: z.array(fileTreeFileOperationInputSchema).min(1),
  // Permission-aware for every operation kind, deletes included. A batch
  // containing a `delete` used to be pinned review-first regardless of this
  // flag; it no longer is (see `contract/auto-merge.ts`) — deleting a file from
  // a Skill/Drive/AirApp keeps its previous bytes in the ChangeRequest history,
  // and forcing a solo owner to approve their own cleanup was friction, not
  // safety. Pass explicit `false` for the batches that should stop for a human.
  autoMerge: z
    .boolean()
    .optional()
    .describe(
      "Whether to approve and merge these file changes immediately. Omitted defaults to merging immediately if the actor has write access on the node, otherwise falling back to a pending Change Request; pass explicit false to force review even with write access. Applies to every operation kind, deletes included.",
    ),
});

/** Node types whose content is an Asset-backed file tree. Every one of them is
 *  served by the single `/file-trees` surface below — they differ only in their
 *  seed files and entry file, which is a `FileTreeKindConfig` concern (server
 *  side), not a transport one. */
export const FILE_TREE_NODE_TYPES = ["skill", "drive", "airapp"] as const;
export type FileTreeNodeType = (typeof FILE_TREE_NODE_TYPES)[number];
export const fileTreeNodeTypeSchema = z.enum(FILE_TREE_NODE_TYPES);

export const filePreviewProviderSchema = z.enum(["builtin", "previewfile"]);
export const filePreviewCredentialSourceSchema = z.enum(["environment", "vault", "none"]);
export const filePreviewConfigurationStatusSchema = z.enum([
  "ready",
  "not_configured",
  "invalid_configuration",
]);
export const filePreviewUnavailableReasonSchema = z.enum([
  "not_configured",
  "invalid_configuration",
  "file_too_large",
  "unsupported",
  "authentication_failed",
  "rate_limited",
  "timeout",
  "service_unavailable",
  "invalid_response",
]);

export const filePreviewConfigSchema = z.object({
  provider: filePreviewProviderSchema,
  status: filePreviewConfigurationStatusSchema,
  credentialSource: filePreviewCredentialSourceSchema,
  credentialConfigured: z.boolean(),
  maxFileSizeBytes: z.number().int().positive(),
  sessionTtlMinutes: z.number().int().positive(),
  vaultEncryptionConfigured: z.boolean().nullable(),
});

export const filePreviewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("builtin"), provider: z.literal("builtin") }),
  z.object({
    state: z.literal("ready"),
    provider: z.literal("previewfile"),
    previewUrl: z.string().url(),
    expiresAt: z.string().datetime(),
  }),
  z.object({
    state: z.literal("unavailable"),
    provider: z.literal("previewfile"),
    reason: filePreviewUnavailableReasonSchema,
    retryable: z.boolean(),
  }),
]);

const fileTreeRefSchema = z.object({
  nodeId: z
    .string()
    .describe(
      "A node id OR a slug. A slug is only unique WITHIN a type, so pass `type` alongside one; " +
        "a node id needs no hint.",
    ),
  type: fileTreeNodeTypeSchema
    .optional()
    .describe("Disambiguates a slug. Unnecessary — and ignored — when `nodeId` is an id."),
});

// `list` and `get` are deliberately absent: `GET /file-trees` and
// `GET /file-trees/{nodeId}` were retired in favour of the unified Node surface.
// List file-tree nodes with `GET /nodes?types=skill&types=drive&types=airapp`
// (lightweight summaries — the old list built a full file inventory per node)
// and read one with `GET /nodes/{nodeId}`, which returns the same
// `fileTreeNodeSchema` payload under `type: "skill" | "drive" | "airapp"`.
export const fileTreeFolderEntrySchema = z.object({
  /** Full folder path from the node root, no trailing slash (`docs/guides`). */
  path: z.string(),
  /** Last segment of `path`. */
  name: z.string(),
});

export const fileTreeEntriesSchema = z.object({
  /** The folder that was listed; `""` is the node root. */
  folder: z.string(),
  /** Direct subfolders, ordered by name. */
  folders: z.array(fileTreeFolderEntrySchema),
  /** True when the folder has more subfolders than one response carries. */
  foldersTruncated: z.boolean(),
  /**
   * Pass as `foldersAfter` to read the next page of `folders`; `null` when there
   * is none. Non-null only while `foldersTruncated` is true.
   */
  foldersNextCursor: z.string().nullable(),
  /** One page of the folder's direct files (not files in subfolders), ordered by path. */
  files: z.array(fileTreeFileSchema),
  /** Pass as `after` to read the next page of `files`; `null` when there is none. */
  nextCursor: z.string().nullable(),
});

/** A merged-in-the-same-call create returns this (see `materializedBaseSchema`). */
export const materializedFileTreeNodeSchema = fileTreeNodeSchema.extend({
  materialized: z.literal(true),
});

export const fileTreeContract = {
  previewConfig: oc
    .route({
      method: "GET",
      path: "/file-trees/preview-config",
      tags: ["File Trees"],
      summary: "Get Drive file preview configuration",
      successDescription:
        "Resolved preview provider state without exposing the configured API key.",
    })
    .output(filePreviewConfigSchema),
  preparePreview: oc
    .route({
      method: "POST",
      path: "/file-trees/{nodeId}/preview",
      tags: ["File Trees"],
      summary: "Prepare a Drive file preview",
      successDescription:
        "Returns the built-in provider, a short-lived PreviewFile URL, or a recoverable provider failure.",
    })
    .input(
      z.object({
        nodeId: z.string().min(1),
        filePath: z.string().min(1),
        type: z.literal("drive"),
      }),
    )
    .output(filePreviewSchema),
  create: oc
    .route({
      method: "POST",
      path: "/file-trees",
      tags: ["File Trees"],
      summary: "Create file-tree node",
      successDescription:
        "Merged in the same call when the actor has write access on the target node — the materialized node comes back (`materialized: true`). Review-first when the actor lacks write access or passes `autoMerge: false`: a pending ChangeRequest proposing the node (`materialized: false`).",
    })
    .input(createFileTreeInputSchema.extend({ type: fileTreeNodeTypeSchema }))
    .output(z.union([materializedFileTreeNodeSchema, pendingChangeRequestSchema])),
  listFiles: oc
    .route({
      method: "GET",
      path: "/file-trees/{nodeId}/files",
      tags: ["File Trees"],
      summary: "List file-tree files",
      successDescription:
        "One page of asset-backed files mounted under the node, ordered by path, each with who uploaded it (`createdBy` / `createdByUser`). A page shorter than `limit` is the last one.",
    })
    .input(
      fileTreeRefSchema.extend({
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(5000)
          .optional()
          .describe(
            "Files per page (1-5000). Omitted means 5000, not the whole list. To read everything, pass the last `path` of each page as `after` until a short page arrives.",
          ),
        after: z
          .string()
          .optional()
          .describe(
            "Cursor: return files whose path sorts after this one. Use the last `path` of the previous page. Takes precedence over `offset`.",
          ),
        offset: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Files to skip, ordered by path. Kept for compatibility; slower than `after` on large nodes.",
          ),
      }),
    )
    .output(z.array(fileTreeFileSchema)),
  listEntries: oc
    .route({
      method: "GET",
      path: "/file-trees/{nodeId}/entries",
      tags: ["File Trees"],
      summary: "List one folder of a file tree",
      successDescription:
        "The folder's direct subfolders and one page of its direct files. Browse a large Drive one folder at a time instead of listing every file.",
    })
    .input(
      fileTreeRefSchema.extend({
        folder: z
          .string()
          .optional()
          .describe(
            "Folder path relative to the node root, e.g. `docs/guides`. Omit or pass an empty string for the root.",
          ),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(5000)
          .optional()
          .describe("Files per page (1-5000, default 1000)."),
        after: z
          .string()
          .optional()
          .describe("Cursor from the previous page's `nextCursor` (files)."),
        foldersAfter: z
          .string()
          .optional()
          .describe(
            "Cursor from the previous page's `foldersNextCursor` (subfolders). A `foldersAfter` " +
              "request returns subfolders only; an `after` request returns files only.",
          ),
      }),
    )
    .output(fileTreeEntriesSchema),
  readFile: oc
    .route({
      method: "GET",
      path: "/file-trees/{nodeId}/files/{+filePath}",
      tags: ["File Trees"],
      summary: "Read file-tree file",
      successDescription: "File content and content hash.",
    })
    .input(fileTreeRefSchema.extend({ filePath: z.string() }))
    .output(
      z.object({
        nodeId: z.string(),
        path: z.string(),
        encoding: z.enum(["utf8", "url"]),
        content: z.string(),
        mimeType: z.string(),
        assetId: z.string(),
        displayName: z.string().nullable(),
        assetUrl: z.string().nullable(),
        contentHash: z.string(),
      }),
    ),
  createChangeRequest: oc
    .route({
      method: "POST",
      path: "/file-trees/{nodeId}/change-requests",
      tags: ["File Trees", "Change Requests"],
      summary: "Create file-tree change request",
      successDescription:
        "Created file-tree change request for the node. `create` adds a path that must not exist yet; `update` changes a path that must already exist — an `update` of a missing path is a 404 telling you to use `create` (a path an earlier `create` in the same batch adds counts as existing).",
    })
    .input(createFileTreeChangeRequestInputSchema.extend(fileTreeRefSchema.shape))
    .output(changeRequestSchema),
};
