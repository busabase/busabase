import type { ChangeRequestStatus } from "busabase-contract/types";
import type { CoreI18nMessages } from "../../../i18n";
import type { WaitingMessages } from "../../../i18n/waiting";

/** What `/change-requests` can show. The first is the reader's part of the Inbox. */
export const CHANGE_LISTS = [
  "waiting",
  "review",
  "changes",
  "created",
  "approved",
  "merged",
  "rejected",
] as const;
export type ChangeListKey = (typeof CHANGE_LISTS)[number];

const LIST_PARAM = "changeList";
export const CHANGE_BY_PARAM = "changeBy";
/** What waits for the reader, and what they sent themselves, is not narrowed to a person. */
const isByAnybody = (list: ChangeListKey) => list !== "waiting" && list !== "created";

export const changeListLabel = (
  messages: CoreI18nMessages,
  waiting: Pick<WaitingMessages, "yourTurn">,
  key: ChangeListKey,
): string => {
  const labels: Record<ChangeListKey, string> = {
    waiting: waiting.yourTurn,
    approved: messages.inbox.approved,
    changes: messages.inbox.changesRequested,
    created: messages.inbox.created,
    merged: messages.inbox.merged,
    rejected: messages.inbox.closed,
    review: messages.inbox.forReview,
  };
  return labels[key];
};

const changeListFilter = (
  key: ChangeListKey,
): { status?: ChangeRequestStatus[]; mine?: boolean } => {
  switch (key) {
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

const isChangeListKey = (value: string | null): value is ChangeListKey =>
  value !== null && (CHANGE_LISTS as readonly string[]).includes(value);

/** The list the address names, or null: then it is the reader's part, if there is one. */
export const readChangeList = (search: string): ChangeListKey | null => {
  const key = new URLSearchParams(search).get(LIST_PARAM);
  return isChangeListKey(key) ? key : null;
};

export const INBOX_PAGE_SIZES = [25, 50, 100] as const;
export type InboxPageSize = (typeof INBOX_PAGE_SIZES)[number];
export interface ChangeQueueContext {
  list: ChangeListKey;
  page: number;
  pageSize: InboxPageSize;
  /** Only the changes behind one line of what waits for the reader. */
  pile?: string;
  /** Only what this member sent. */
  by?: string;
}

/**
 * Always names its list, page and pile: links keep what is in the address
 * already, so whatever they left out would stay.
 */
export const changeListHref = (list: ChangeListKey, pile = ""): string =>
  `/change-requests?${LIST_PARAM}=${list}&inboxPage=1&pile=${encodeURIComponent(pile)}${isByAnybody(list) ? "" : `&${CHANGE_BY_PARAM}=`}`;

export const readChangeBy = (search: string, list: ChangeListKey): string | undefined =>
  (isByAnybody(list) && new URLSearchParams(search).get(CHANGE_BY_PARAM)) || undefined;

/** In the review list only. */
export const readPile = (search: string): string | undefined => {
  const params = new URLSearchParams(search);
  return (params.get(LIST_PARAM) === "review" && params.get("pile")) || undefined;
};

export const changeQueueFilter = ({
  by,
  list,
  pile,
}: Pick<ChangeQueueContext, "by" | "list" | "pile">): ReturnType<typeof changeListFilter> & {
  submittedBy?: string;
  waitingId?: string;
} => ({
  // What is approved and waits to be merged is among them.
  ...(pile
    ? { status: ["in_review", "approved"] satisfies ChangeRequestStatus[], waitingId: pile }
    : changeListFilter(list)),
  ...(by ? { submittedBy: by } : {}),
});

export const readChangeQueue = (search: string): ChangeQueueContext | null => {
  const params = new URLSearchParams(search);
  const page = Number(params.get("inboxPage"));
  const pageSize = Number(params.get("inboxPageSize"));
  const list = readChangeList(search);
  if (
    !list ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !INBOX_PAGE_SIZES.includes(pageSize as InboxPageSize)
  ) {
    return null;
  }
  const pile = readPile(search);
  const by = readChangeBy(search, list);
  return {
    list,
    page,
    pageSize: pageSize as InboxPageSize,
    ...(pile ? { pile } : {}),
    ...(by ? { by } : {}),
  };
};

export const writeChangeQueue = (search: string, context: ChangeQueueContext): string => {
  const params = new URLSearchParams(search);
  params.set(LIST_PARAM, context.list);
  params.set("inboxPage", String(context.page));
  params.set("inboxPageSize", String(context.pageSize));
  if (context.pile) params.set("pile", context.pile);
  else params.delete("pile");
  if (context.by) params.set(CHANGE_BY_PARAM, context.by);
  else params.delete(CHANGE_BY_PARAM);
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
