"use client";

import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import { useWorkspacePermissionLevel } from "../../dashboard/components/split-submit-button";
import { useIsAnonymousVisitor } from "../../dashboard/visitor-context";

/**
 * Whether this viewer may change what the PUBLIC sees on an AirApp website:
 * go live, turn the site back on, roll it back, bind a domain or make one
 * primary. The server requires `manage` for these (`SITE_PUBLISH_LEVEL` in
 * `logic/site-engine.ts`), the same level as sharing a node publicly, so this
 * is decided exactly as the Share button decides it (`node-share-button.tsx`).
 *
 * A member without it keeps every `write` action: the private preview,
 * taking the site offline and removing a domain.
 */
export const useHasSitePublishAccess = (): boolean => {
  const isAnonymous = useIsAnonymousVisitor();
  const permission = useWorkspacePermissionLevel();
  return !isAnonymous && hasApiKeyLevel(permission, "manage");
};
