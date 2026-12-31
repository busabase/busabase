"use client";

import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import { useWorkspacePermissionLevel } from "../components/split-submit-button";

/**
 * What this viewer may do on ONE node, from its `nodes.get` detail.
 *
 * A node can grant somebody more than the space gives its members, and the
 * server accepts their writes on that basis, so an editor that asked only for
 * the workspace level would keep its Save button from exactly the person it was
 * opened up for. Falls back to the workspace level for a server that does not
 * send the node's own.
 */
export const useNodePermissionLevel = (
  detail: { viewerPermissionLevel?: ApiKeyPermissionLevel } | null | undefined,
): ApiKeyPermissionLevel => {
  const workspaceLevel = useWorkspacePermissionLevel();
  return detail?.viewerPermissionLevel ?? workspaceLevel;
};
