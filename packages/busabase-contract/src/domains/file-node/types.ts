import { z } from "zod";
import { nodeSchema } from "../../contract/schemas";
import { AssetVOSchema } from "../assets/types";

export const FileNodeMetadataSchema = z.object({
  assetId: z.string(),
});
export type FileNodeMetadata = z.infer<typeof FileNodeMetadataSchema>;

export const FileNodeVOSchema = z.object({
  node: nodeSchema,
  asset: AssetVOSchema,
});
export type FileNodeVO = z.infer<typeof FileNodeVOSchema>;

/** Who made a version current — enough to show a name and an avatar. */
export const FileVersionAuthorVOSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  image: z.string().nullable(),
});
export type FileVersionAuthorVO = z.infer<typeof FileVersionAuthorVOSchema>;

/**
 * One version of a File node: the file it pointed at from `createdAt` until the
 * next version replaced it. `current` marks the one the node shows now. A
 * restore is a version too (it re-uses an earlier `assetId`), so the list is a
 * timeline of what the node pointed at, not a set of distinct files.
 */
export const FileVersionVOSchema = z.object({
  /** The Asset holding this version's bytes. Pass it to `nodes.updateContent` to restore it. */
  assetId: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  url: z.string(),
  current: z.boolean(),
  /** `created`: the file the node was created with. `version`: an uploaded new version or a restore. */
  kind: z.enum(["created", "version"]),
  /** When this version became the node's current file (ISO 8601). */
  createdAt: z.string(),
  author: FileVersionAuthorVOSchema.nullable(),
  /** The change message the version was written with. */
  message: z.string().nullable(),
  /** The Change Request that made it current; null for versions that predate history. */
  changeRequestId: z.string().nullable(),
});
export type FileVersionVO = z.infer<typeof FileVersionVOSchema>;

export const FileVersionListVOSchema = z.object({
  nodeId: z.string(),
  /** Newest first. The first entry is normally the current one. */
  versions: z.array(FileVersionVOSchema).default([]),
});
export type FileVersionListVO = z.infer<typeof FileVersionListVOSchema>;
