import { oc } from "@orpc/contract";
import {
  FolderFocusStateVOSchema,
  FolderSubtreeInputSchema,
  FolderSubtreeVOSchema,
  SetDefaultFocusFolderInputSchema,
  SetFolderFocusInputSchema,
} from "./types";

/**
 * Folder focus is a person's own sidebar view, so it is dashboard-only: none of
 * these procedures declares a `.route(...)`. Without one they stay out of the
 * OpenAPI spec, the generated SDKs, every MCP tool catalog and the CLI, and the
 * dashboard reaches them over `/api/rpc` with a browser session. Each `/api/v1`
 * router also drops `folderFocus` by hand, because a route-less procedure is
 * otherwise still served at the path oRPC infers (see `nodes.purge`).
 *
 * - `get` — the folder this person last chose (`null` = whole space), whether
 *   they ever chose, the space's default folder for new members, and the
 *   selector's Mine block: pinned (favorited) folders, top-level areas the
 *   person changed by hand in the web UI over the last 90 days (changes made
 *   through the CLI, API, SDK or MCP do not count), and recently entered folders.
 * - `set` — enter a folder, or `null` for the whole space; only this person's view.
 * - `setDefault` — space managers choose or clear the folder members who never
 *   chose open in. Moves nobody who already chose; changes no permissions.
 * - `subtree` — the ids of the live nodes under a folder that this person can
 *   see, so the sidebar's Favorites can be narrowed to it.
 */
export const folderFocusContract = {
  get: oc.output(FolderFocusStateVOSchema),
  set: oc.input(SetFolderFocusInputSchema).output(FolderFocusStateVOSchema),
  setDefault: oc.input(SetDefaultFocusFolderInputSchema).output(FolderFocusStateVOSchema),
  subtree: oc.input(FolderSubtreeInputSchema).output(FolderSubtreeVOSchema),
};
