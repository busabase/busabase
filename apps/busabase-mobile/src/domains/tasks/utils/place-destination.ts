import type { NodeType } from "busabase-contract/domains";
import type { TaskPlaceVO } from "busabase-contract/domains/tasks/types";
import {
  getMobileNodeDestination,
  type MobileNodeDestination,
} from "~/domains/workspace/utils/node-navigation";

/**
 * Which screen shows what a task is about. The server's `href` is a path of the
 * web pages: `/<type>/<slug>`, with a record after its Base. Null when the
 * reader may not open it, or a phone cannot show it.
 */
export const placeDestination = (
  place: TaskPlaceVO | null,
): Omit<Extract<MobileNodeDestination, { status: "ready" }>, "status"> | null => {
  if (!place?.href) return null;
  if (place.recordId) return { pathname: "/records/[id]", params: { id: place.recordId } };
  const [type, slug] = place.href.split("/").filter(Boolean);
  if (!type || !slug) return null;
  const destination = getMobileNodeDestination({
    id: place.nodeId,
    slug: decodeURIComponent(slug),
    type: type as NodeType,
  });
  return destination.status === "ready"
    ? { pathname: destination.pathname, params: destination.params }
    : null;
};
