import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import type { Href } from "expo-router";
import { mentionDestination, mentionHref } from "~/domains/review/utils/mention-destination";

export type WaitingDestination =
  /** A screen of this app. */
  | { href: Href }
  /** The app has none for it: the web page has. */
  | { url: string };

const id = (value: string | undefined) => (value ? decodeURIComponent(value) : undefined);

/**
 * Where a waiting thing is dealt with on a phone. The server's `href` is a path
 * of the web pages, so only the shapes this app has a screen for are taken from
 * it. The rest opens in the browser: somebody waits, so "you cannot do this
 * here" is not an answer.
 */
export const waitingDestination = (item: WaitingItemVO): WaitingDestination | null => {
  const { comment, href, id: itemId, kind, task, url } = item;
  const [draft] = task?.drafts ?? [];
  if (draft) {
    return { href: { pathname: "/change-requests/[id]", params: { id: draft.changeRequestId } } };
  }
  if (task) return { href: { pathname: "/tasks/[id]", params: { id: task.taskId } } };
  if (kind === "agent_changes") {
    return { href: { pathname: "/drawer/change-requests", params: { pile: itemId } } };
  }
  if (kind === "personal_task") {
    return { href: { pathname: "/drawer/tasks", params: { layout: "list", tab: "personal" } } };
  }
  const onPhone = mentionHref(
    mentionDestination(href, comment ?? { subjectType: "", subjectId: "" }),
  );
  if (onPhone) return { href: onPhone };
  if (kind === "workflow_approval") return { href: "/approvals" };
  const [, page, slug] = href?.split(/[/?#]/) ?? [];
  if (page === "agents" && slug) {
    return { href: { pathname: "/agents/[slug]", params: { slug: id(slug) ?? slug } } };
  }
  return url ? { url } : null;
};
