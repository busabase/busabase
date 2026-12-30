import type { ChangeRequestStatus } from "busabase-contract/types";
import type { CoreI18nMessages } from "../../../i18n";
import type { WaitingMessages } from "../../../i18n/waiting";

export type InboxViewKey =
  | "waiting"
  | "review"
  | "mentions"
  | "changes"
  | "created"
  | "approved"
  | "merged"
  | "rejected";

export const inboxTabLabel = (
  messages: CoreI18nMessages,
  waiting: Pick<WaitingMessages, "title">,
  key: InboxViewKey,
): string => {
  const labels: Record<InboxViewKey, string> = {
    waiting: waiting.title,
    approved: messages.inbox.approved,
    changes: messages.inbox.changesRequested,
    created: messages.inbox.created,
    merged: messages.inbox.merged,
    rejected: messages.inbox.closed,
    mentions: messages.inbox.mentions,
    review: messages.inbox.forReview,
  };
  return labels[key];
};

export const inboxTabFilter = (
  tab: InboxViewKey,
): { status?: ChangeRequestStatus[]; mine?: boolean } => {
  switch (tab) {
    case "changes":
      return { status: ["changes_requested"] };
    case "created":
      return { mine: true };
    case "approved":
      return { status: ["approved"] };
    case "merged":
      return { status: ["merged"] };
    case "rejected":
      return { status: ["rejected", "abandoned"] };
    default:
      return { status: ["in_review"] };
  }
};

export const getLocationPath = (location: string) => location.split("?")[0] || "/";

/**
 * Every Inbox tab, in display order — and the ONLY list of them.
 *
 * The toolbar used to keep its own hardcoded copy, which is why adding a key
 * here once shipped a tab that the URL accepted but no one could click. One
 * array, read by both the router-ish `readInboxView` and the tab bar.
 */
export const INBOX_VIEW_KEYS: readonly InboxViewKey[] = [
  // Everything that stops without the reader, whatever it is. The number on the
  // Inbox is this one. The tabs after it are about one kind of thing each.
  "waiting",
  "review",
  "mentions",
  "changes",
  "created",
  "approved",
  "merged",
  "rejected",
];

const isInboxViewKey = (value: string | null): value is InboxViewKey =>
  value !== null && (INBOX_VIEW_KEYS as readonly string[]).includes(value);

/**
 * The tab bar writes every `view` out rather than implying the first by a bare
 * `/inbox` — see the `href` comment in `BusabaseListToolbar` for why the bare
 * form could not navigate back. An absent or unrecognized `view` is what waits
 * for the reader: that is what the number beside the Inbox promises.
 */
export const readInboxView = (search: string): InboxViewKey => {
  const view = new URLSearchParams(search).get("view");
  return isInboxViewKey(view) ? view : "waiting";
};

export const INBOX_PAGE_SIZES = [25, 50, 100] as const;
export type InboxPageSize = (typeof INBOX_PAGE_SIZES)[number];
export interface InboxQueueContext {
  view: InboxViewKey;
  page: number;
  pageSize: InboxPageSize;
  /** Only the changes behind one line of what waits for the reader. */
  pile?: string;
}

/** In the review tab only; the tabs write it empty, since links keep the current query. */
export const readInboxPile = (search: string): string | undefined => {
  const params = new URLSearchParams(search);
  return (params.get("view") === "review" && params.get("pile")) || undefined;
};

export const inboxQueueFilter = ({
  pile,
  view,
}: Pick<InboxQueueContext, "pile" | "view">): ReturnType<typeof inboxTabFilter> & {
  waitingId?: string;
} =>
  // What is approved and waits to be merged is among them.
  pile ? { status: ["in_review", "approved"], waitingId: pile } : inboxTabFilter(view);

export const readInboxQueueContext = (search: string): InboxQueueContext | null => {
  const params = new URLSearchParams(search);
  const page = Number(params.get("inboxPage"));
  const pageSize = Number(params.get("inboxPageSize"));
  const view = params.get("view");
  if (
    !isInboxViewKey(view) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !INBOX_PAGE_SIZES.includes(pageSize as InboxPageSize)
  ) {
    return null;
  }
  const pile = readInboxPile(search);
  return { view, page, pageSize: pageSize as InboxPageSize, ...(pile ? { pile } : {}) };
};

export const writeInboxQueueContext = (search: string, context: InboxQueueContext): string => {
  const params = new URLSearchParams(search);
  params.set("view", context.view);
  params.set("inboxPage", String(context.page));
  params.set("inboxPageSize", String(context.pageSize));
  if (context.pile) params.set("pile", context.pile);
  else params.delete("pile");
  params.delete("inboxItem");
  return params.toString();
};

export const inboxNeighborPage = (
  ids: readonly string[],
  currentId: string,
  direction: "previous" | "next",
  page: number,
  totalPages: number,
): { id: string; page: number } | { page: number } | null => {
  const index = ids.indexOf(currentId);
  if (index < 0) return null;
  const neighbor = ids[index + (direction === "next" ? 1 : -1)];
  if (neighbor) return { id: neighbor, page };
  const adjacentPage = page + (direction === "next" ? 1 : -1);
  if (adjacentPage < 1 || adjacentPage > totalPages) return null;
  return { page: adjacentPage };
};
