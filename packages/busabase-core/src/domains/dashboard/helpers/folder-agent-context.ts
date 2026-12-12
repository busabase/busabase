/**
 * What an agent chat treats as "where the user is working" in folder mode.
 *
 * Folder mode narrows what a person SEES to one folder; this is the matching
 * half for what their agent DOES. It reuses the agent chat's existing page
 * reference (the removable chip above the composer, resolved and authorized
 * by the server at send time) rather than adding a second context channel:
 *
 * - A node is open → that node is the context, exactly as outside folder mode.
 * - Nothing is open (an inbox, the agents list, any page without a node) →
 *   the folder is the context.
 * - Whenever the context IS the folder, it is sent as a `"location"`, so the
 *   server tells the agent to create new nodes in it and search playbooks
 *   nearest to it, instead of just handing it over as reading material.
 *
 * Pure: no React, no store. The agents domain calls it with the main-area node
 * and `useFolderScope()`.
 */

import type { AgentContextReferenceKind } from "busabase-contract/domains/agents/types";
import type { FolderScope } from "../components/folder-mode-router";
import type { LoadedNode } from "../node-detail-registry";

/** The folder a folder-mode workbench is narrowed to, as a chip-ready node. */
export const folderScopeContextNode = (scope: FolderScope | null): LoadedNode | null =>
  scope
    ? { id: scope.id, type: "folder", name: scope.name, slug: scope.slug, icon: scope.icon ?? null }
    : null;

/** The open node wins; with nothing open, folder mode falls back to its folder. */
export const agentContextNodeWithFolderFallback = (
  node: LoadedNode | null,
  scope: FolderScope | null,
): LoadedNode | null => node ?? folderScopeContextNode(scope);

/** `"location"` only for the very folder the workbench is narrowed to. */
export const agentContextReferenceKind = (
  node: Pick<LoadedNode, "id" | "type">,
  scope: FolderScope | null,
): Extract<AgentContextReferenceKind, "reference" | "location"> =>
  scope && node.type === "folder" && node.id === scope.id ? "location" : "reference";
