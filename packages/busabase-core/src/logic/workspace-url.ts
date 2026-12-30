import "server-only";

import { getContextNodeWebOrigin, getContextSpaceId } from "../context";

/**
 * The absolute address of a page in a space, for a reader who is not in it right
 * now: an agent passing a link on, or a person in another space. Null on a host
 * that does not know its own address.
 */
export const workspaceUrl = (path: string, spaceId = getContextSpaceId()): string | null => {
  const origin = getContextNodeWebOrigin();
  return origin
    ? `${origin.replace(/\/$/, "")}/dashboard/${encodeURIComponent(spaceId)}${path}`
    : null;
};
