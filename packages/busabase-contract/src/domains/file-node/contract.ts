import { oc } from "@orpc/contract";
import { z } from "zod";
import { createMessageSchema } from "../../contract/create-message";
import { pendingChangeRequestSchema } from "../../contract/schemas";
import { FileNodeVOSchema, FileVersionListVOSchema } from "./types";

export const createFileNodeInputSchema = z.object({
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
  assetId: z.string().min(1),
  visibility: z
    .enum(["private", "workspace", "public"])
    .optional()
    .describe(
      'Who can see the new File node: "private" hides it from members who have not been granted access, "workspace" shows it to every member, "public" currently behaves as "workspace". Omit to follow the space default and the parent folder (a node is never more open than its strictest parent). On the review-first path the change request carries it and it applies when the request merges.',
    ),
  // Permission-aware default: omitted merges immediately if the actor has
  // write access on the parent node, otherwise falls back to a pending
  // ChangeRequest (status "in_review"). Pass explicit `autoMerge: false` to
  // force review even with write access.
  autoMerge: z.boolean().optional(),
});

// `list` and `get` are deliberately absent: `GET /files` and
// `GET /files/{nodeId}` were retired in favour of the unified Node surface.
// List File nodes with `GET /nodes?types=file` (lightweight summaries — the old
// list resolved a full AssetVO per row) and read one with `GET /nodes/{nodeId}`,
// which returns the same `FileNodeVOSchema` payload under `type: "file"`.
export const listFileVersionsInputSchema = z.object({
  nodeId: z.string().min(1).describe("File node id or slug."),
});

/** A merged-in-the-same-call create returns this (see `materializedBaseSchema`). */
export const materializedFileNodeSchema = FileNodeVOSchema.extend({
  materialized: z.literal(true),
});

export const fileContract = {
  create: oc
    .route({
      method: "POST",
      path: "/files",
      tags: ["Files"],
      summary: "Create File node",
      successDescription:
        "Merged in the same call when the actor has write access on the parent node — the materialized File node comes back (`materialized: true`). Review-first when the actor lacks write access or passes `autoMerge: false`: a pending ChangeRequest proposing the File node (`materialized: false`).",
    })
    .input(createFileNodeInputSchema)
    .output(z.union([materializedFileNodeSchema, pendingChangeRequestSchema])),
  listVersions: oc
    .route({
      method: "GET",
      path: "/files/{nodeId}/versions",
      tags: ["Files"],
      summary: "List a File node's versions",
      successDescription:
        'Every file this File node has pointed at, newest first, each with its file name, size, download `url`, who made it current, when, and with which message; `current` marks the one shown now. A new version is uploaded with `PUT /nodes/{nodeId}/content` and `{ kind: "file", assetId }`; restoring an earlier version is the same call with that version\'s `assetId` (the restore becomes the newest version). Requires read access on the node.',
    })
    .input(listFileVersionsInputSchema)
    .output(FileVersionListVOSchema),
};
