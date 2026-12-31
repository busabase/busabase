/**
 * Unified Node detail VO — the output of the single `GET /nodes/{nodeId}`
 * operation that replaced `docs.get`, `files.get`, `folders.get`, and
 * `fileTrees.get`.
 *
 * An agent that holds a node id should not have to discover the node's type
 * first and then pick one of four type-specific get operations. The type is a
 * property of the node, not a property of the caller's intent, so it belongs on
 * the RESPONSE as a discriminator rather than in the path.
 *
 * Backward-compatible on purpose: each variant is the exact detail VO the
 * retired operation returned, plus a top-level `type` literal. A caller that
 * already reads `.node` / `.body` / `.asset` / `.children` / `.files` keeps
 * working once it narrows on `type`.
 *
 * Pure zod — no db/logic/server imports (this file is pulled into the browser
 * bundle and the React Native client is generated from its type graph).
 */

import { z } from "zod";
import { docSchema } from "../domains/doc/contract";
import { FileNodeVOSchema } from "../domains/file-node/types";
import { fileTreeNodeSchema } from "../domains/filetree/contract";
import { folderSchema } from "../domains/folder/contract";
import { NODE_TYPES, type NodeType } from "../domains/registry";
import {
  HtmlDocumentSchema,
  WhiteboardDocumentSchema,
  WorkflowDocumentSchema,
} from "../domains/rich-node/types";
import { nodeSchema, userRefSchema } from "./schemas";

/** Detail-only: who made it, and what the caller may do. Omitted on public reads and by older servers. */
const callerFields = {
  /**
   * What the caller may do on THIS node: the space's member default, raised by
   * any grant on the node, capped by the credential. The same answer every
   * write is checked against, so a page can offer exactly what will be accepted.
   */
  viewerPermissionLevel: z
    .enum(["read", "changeRequest", "write", "manage"])
    .optional()
    .describe("What you may do on this node, including any access granted to you on it."),
  attribution: z
    .object({
      createdBy: z.string().nullable(),
      createdByUser: userRefSchema.nullable(),
      updatedBy: z.string().nullable(),
      updatedByUser: userRefSchema.nullable(),
    })
    .optional(),
};

/**
 * The fallback shape for a registered node type that has no richer typed detail
 * of its own yet (`base`). Returning the plain node row is strictly
 * additive — neither had a typed get before — and keeps the union exhaustive
 * so the server can never be asked for a type it cannot answer.
 */
const genericNodeDetailSchema = <T extends NodeType>(type: T) =>
  z.object({
    ...callerFields,
    type: z.literal(type),
    node: nodeSchema,
  });

/**
 * whiteboard/workflow/html now carry their document explicitly: it moved out
 * of `node.metadata` into object storage (spec D2's `busabase/nodes/{id}/...`
 * paths), so a bare `{ node }` detail would leave the client with no way to
 * read the content at all. Each variant's `document` field is the SAME zod
 * schema `PUT /nodes/{nodeId}/content` accepts for that kind
 * (`contract/node-content-schemas.ts`) — read and write agree on shape.
 *
 * `documentSchema` is typed `z.ZodType<TDocument>` (a generic, not the untyped
 * `z.ZodTypeAny`) so the inferred `document` field carries the CALLER's
 * specific schema output (`WhiteboardDocument`/`WorkflowDocument`/
 * `HtmlDocument`), not `unknown`. `ZodTypeAny` looks equivalent but is not —
 * it is deliberately unconstrained so it can accept z.object/z.string/etc as a
 * PARAMETER type, at the cost of erasing the caller's specific output type in
 * the RETURN type. A client reading `detail.document` needs that output type
 * back, so every caller of this file must narrow with `TDocument`.
 */
const richNodeDetailSchema = <T extends "whiteboard" | "workflow" | "html", TDocument>(
  type: T,
  documentSchema: z.ZodType<TDocument>,
) =>
  z.object({
    ...callerFields,
    type: z.literal(type),
    node: nodeSchema,
    document: documentSchema,
  });

/**
 * One variant per registered node type, keyed by that type.
 *
 * `satisfies Record<NodeType, unknown>` is the exhaustiveness gate: registering
 * a new first-party node type in `domains/registry.ts` without adding a variant
 * here fails `tsc` at the contract (missing key), and a variant for a type that
 * is not registered fails too (excess key). The alternative — discovering it at
 * runtime when `nodes.get` meets a node it cannot describe — is exactly the
 * "unknown node type -> malformed VO" failure this union exists to prevent.
 */
export const NODE_DETAIL_VARIANTS = {
  folder: folderSchema.extend({ ...callerFields, type: z.literal("folder") }),
  doc: docSchema.extend({ ...callerFields, type: z.literal("doc") }),
  file: FileNodeVOSchema.extend({ ...callerFields, type: z.literal("file") }),
  // Skills, Drives, and AirApps are one server-side shape (`fileTreeNodeSchema`)
  // but three real node types — there is no synthetic "file-tree" node type, so
  // each gets its own discriminated variant rather than a shared alias.
  skill: fileTreeNodeSchema.extend({ ...callerFields, type: z.literal("skill") }),
  drive: fileTreeNodeSchema.extend({ ...callerFields, type: z.literal("drive") }),
  airapp: fileTreeNodeSchema.extend({ ...callerFields, type: z.literal("airapp") }),
  base: genericNodeDetailSchema("base"),
  form: genericNodeDetailSchema("form"),
  whiteboard: richNodeDetailSchema("whiteboard", WhiteboardDocumentSchema),
  workflow: richNodeDetailSchema("workflow", WorkflowDocumentSchema),
  html: richNodeDetailSchema("html", HtmlDocumentSchema),
} satisfies Record<NodeType, unknown>;

export const NodeDetailVOSchema = z.discriminatedUnion("type", [
  NODE_DETAIL_VARIANTS.folder,
  NODE_DETAIL_VARIANTS.doc,
  NODE_DETAIL_VARIANTS.file,
  NODE_DETAIL_VARIANTS.skill,
  NODE_DETAIL_VARIANTS.drive,
  NODE_DETAIL_VARIANTS.airapp,
  NODE_DETAIL_VARIANTS.base,
  NODE_DETAIL_VARIANTS.form,
  NODE_DETAIL_VARIANTS.whiteboard,
  NODE_DETAIL_VARIANTS.workflow,
  NODE_DETAIL_VARIANTS.html,
]);

export type NodeDetailVO = z.infer<typeof NodeDetailVOSchema>;

/**
 * `nodeId` accepts a node id OR a slug — every retired typed get did. A slug is
 * only unique *within* a type, so `type` disambiguates it; a node id needs no
 * hint. An ambiguous slug with no `type` is refused rather than silently
 * resolved to whichever row sorts first.
 */
/**
 * One ancestor in `nodes.ancestors`, root-first. A name/slug/type projection,
 * not a `NodeVO`: the sidebar still expands from `ancestorIds`, and the header
 * breadcrumb needs a label and a route without a second fetch per folder.
 * Ancestors the caller cannot see are omitted here (their ids may still be
 * listed in `ancestorIds` so the sidebar can try to expand them).
 */
export const nodeAncestorSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  type: z.enum(NODE_TYPES),
});

export type NodeAncestorSummary = z.infer<typeof nodeAncestorSummarySchema>;

/**
 * `nodes.ancestors` output — the node's ancestors, ROOT-FIRST, excluding the
 * node itself and the workspace root. `ancestorIds` is the expand list the
 * sidebar already uses. `ancestors` is the same chain reduced to the rows this
 * caller can see, so a breadcrumb can name each folder on a cold load (the
 * depth-bounded tree has not fetched them yet).
 */
export const nodeAncestorsVOSchema = z.object({
  ancestorIds: z.array(z.string()),
  ancestors: z.array(nodeAncestorSummarySchema),
});

export const getNodeInputSchema = z.object({
  nodeId: z.string().describe("Node id, or a slug that is unique within its type."),
  type: z
    .enum(NODE_TYPES)
    .optional()
    .describe(
      "Optional disambiguation hint, only needed when `nodeId` is a slug that exists under more than one node type.",
    ),
});
