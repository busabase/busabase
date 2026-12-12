import { z } from "zod";

/**
 * Folder focus ("folder mode"): one person narrows the workbench to a single
 * folder — the sidebar lists only that folder, the top-left shows the folder
 * instead of the space, and the URL carries the folder (`/f/<slug>/…`).
 *
 * It is a per-person, per-space VIEW preference. It never changes permissions,
 * the shared tree, or what an agent or the API can read.
 */

/** Just enough of a folder to render it in the selector and build its URL. */
export const FolderFocusRefVOSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  /** The node's custom icon (same shape as `NodeVO.icon`), `null` for the type default. */
  icon: z.unknown().nullable(),
});

/**
 * Why a folder is in the selector's "Mine" block. Order matters: the server
 * returns them in this priority and never repeats a folder in a later block.
 *
 * - `pinned`: a folder the person favorited (pinning does NOT subscribe).
 * - `active`: a top-level area the person changed BY HAND — web UI only. A
 *   change their agent made with their key (CLI, API, SDK, MCP, skill…) does
 *   not count, or a heavy agent user would get every area back.
 * - `recent`: folders the person entered recently.
 * - `default`: the space's default folder for new members, when set.
 */
export const FolderFocusMineVOSchema = z.object({
  pinned: z.array(FolderFocusRefVOSchema).default([]),
  active: z.array(FolderFocusRefVOSchema).default([]),
  recent: z.array(FolderFocusRefVOSchema).default([]),
});

export const FolderFocusStateVOSchema = z.object({
  /**
   * The folder this person last chose to work in, or `null` for the whole
   * space. `chosen: false` means they never chose either way — new members
   * then land in `defaultFolder` when one is set.
   */
  focusFolder: FolderFocusRefVOSchema.nullable(),
  chosen: z.boolean(),
  /** The space-level default folder for members who never chose (managers set it). */
  defaultFolder: FolderFocusRefVOSchema.nullable(),
  mine: FolderFocusMineVOSchema,
});

export const SetFolderFocusInputSchema = z.object({
  /** A folder node id in this space to work in, or `null` for the whole space. */
  folderNodeId: z.string().min(1).max(256).nullable(),
});

export const SetDefaultFocusFolderInputSchema = z.object({
  /** A folder node id in this space, or `null` to clear the default. */
  folderNodeId: z.string().min(1).max(256).nullable(),
});

export const FolderSubtreeInputSchema = z.object({
  /** A folder node id in this space. */
  folderNodeId: z.string().min(1).max(256),
});

/**
 * Which nodes sit under a folder, for narrowing the sidebar's Favorites group
 * to it. The tree is loaded lazily, so the client
 * cannot tell on its own whether a node three levels down is inside.
 */
export const FolderSubtreeVOSchema = z.object({
  /** Live nodes under the folder that this person can see, the folder excluded. */
  nodeIds: z.array(z.string()).default([]),
  /** True when the folder holds more than the server lists; the rest is not included. */
  truncated: z.boolean(),
});

export type FolderFocusRefVO = z.infer<typeof FolderFocusRefVOSchema>;
export type FolderFocusMineVO = z.infer<typeof FolderFocusMineVOSchema>;
export type FolderFocusStateVO = z.infer<typeof FolderFocusStateVOSchema>;
export type SetFolderFocusInput = z.infer<typeof SetFolderFocusInputSchema>;
export type SetDefaultFocusFolderInput = z.infer<typeof SetDefaultFocusFolderInputSchema>;
export type FolderSubtreeInput = z.infer<typeof FolderSubtreeInputSchema>;
export type FolderSubtreeVO = z.infer<typeof FolderSubtreeVOSchema>;
