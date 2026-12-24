import "server-only";

import type { FileUploaderVO } from "busabase-contract/domains/assets/types";
import { isPublicVisitor, resolveUserRefs } from "../../../context";

interface UploaderAttribution {
  createdBy?: string;
  createdByUser?: FileUploaderVO | null;
}

/**
 * Resolve who uploaded a page of files, in one lookup for the whole page.
 *
 * Returns nothing for a guest or an embed link: a publicly readable file does
 * not expose the workspace's members (same rule as `nodes.get` attribution).
 * Email and role are dropped for everyone else — a file list is readable by
 * anyone who can open the node.
 */
export const resolveUploaders = async (
  createdBy: Iterable<string>,
): Promise<(createdBy: string) => UploaderAttribution> => {
  if (isPublicVisitor()) return () => ({});
  const users = await resolveUserRefs(createdBy);
  return (actorId) => {
    const user = users.get(actorId);
    return {
      createdBy: actorId,
      createdByUser: user ? { id: user.id, name: user.name, image: user.image } : null,
    };
  };
};
