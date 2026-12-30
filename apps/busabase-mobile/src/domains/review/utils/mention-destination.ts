import type { Href } from "expo-router";

/**
 * Where a mention row goes on the phone.
 *
 * `MentionInboxItemVO.href` is a DASHBOARD path — the web app's routes, not
 * this app's — so it cannot be handed to the router as-is. The server builds
 * exactly five shapes (`logic/mention-inbox.ts`'s `hrefFor`):
 *
 *   /inbox/{changeRequestId}/{operationId}  → an operation-scoped comment
 *   /inbox/{changeRequestId}                → a change-request comment
 *   /base/{baseSlug}/{recordId}             → a record comment
 *   /{nodeType}/{slug}?comment={commentId}  → a comment on a node itself
 *   /tasks/{taskId}                         → words in a task
 *
 * plus `null` for a `commit`-scoped comment, which the dashboard has no page
 * for either.
 *
 * The node shape carries a slug, and the comments screen needs the node's id,
 * so that one is read from the mention's own subject instead of the path.
 */
export type MentionDestination =
  | { kind: "change-request"; changeRequestId: string }
  | { kind: "operation"; changeRequestId: string; operationId: string }
  | { kind: "record"; recordId: string }
  | { kind: "node"; nodeId: string }
  | { kind: "task"; taskId: string }
  /**
   * Nothing to open. The row is still rendered — see the contract's own note:
   * dropping it would be the one case where being mentioned silently never
   * reaches the person it was aimed at.
   */
  | { kind: "none" };

/**
 * Translate a dashboard href into a mobile destination.
 *
 * An unrecognised shape resolves to `none` rather than to a guess. The server
 * may grow another shape before this app ships an update for it, and a row
 * that quietly opens the wrong screen is worse than one that opens nothing:
 * the reader would have no way to tell they were sent somewhere else.
 */
export const mentionDestination = (
  href: string | null | undefined,
  subject: { subjectType: string; subjectId: string },
): MentionDestination => {
  if (!href) return { kind: "none" };
  if (subject.subjectType === "node") return { kind: "node", nodeId: subject.subjectId };
  if (subject.subjectType === "task") return { kind: "task", taskId: subject.subjectId };
  const segments = href.split("/").filter(Boolean);

  if (segments[0] === "inbox" && segments[1]) {
    return segments[2]
      ? { kind: "operation", changeRequestId: segments[1], operationId: segments[2] }
      : { kind: "change-request", changeRequestId: segments[1] };
  }
  // `/base/{baseSlug}/{recordId}` — the phone opens the record directly; it has
  // a record route and does not need the Base slug to reach it.
  if (segments[0] === "base" && segments[2]) {
    return { kind: "record", recordId: segments[2] };
  }
  return { kind: "none" };
};

/** The same as a screen of this app, or null when there is none. */
export const mentionHref = (destination: MentionDestination): Href | null => {
  switch (destination.kind) {
    case "change-request":
      return { pathname: "/change-requests/[id]", params: { id: destination.changeRequestId } };
    case "operation":
      return {
        pathname: "/change-requests/[id]/operations/[operationId]",
        params: { id: destination.changeRequestId, operationId: destination.operationId },
      };
    case "record":
      return { pathname: "/records/[id]", params: { id: destination.recordId } };
    case "node":
      return { pathname: "/comments/[nodeId]", params: { nodeId: destination.nodeId } };
    case "task":
      return { pathname: "/tasks/[id]", params: { id: destination.taskId } };
    default:
      return null;
  }
};
