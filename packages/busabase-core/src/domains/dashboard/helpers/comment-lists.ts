/** What `/comments` can show. The first is the reader's part of the Inbox. */
const COMMENT_LISTS = ["waiting", "mentions", "joined", "open"] as const;
export type CommentListKey = (typeof COMMENT_LISTS)[number];

const LIST_PARAM = "commentList";

export const commentListHref = (list: CommentListKey): string => `/comments?${LIST_PARAM}=${list}`;

/** The list the address names, or null. */
export const readCommentList = (search: string): CommentListKey | null => {
  const asked = new URLSearchParams(search).get(LIST_PARAM);
  return COMMENT_LISTS.find((list) => list === asked) ?? null;
};
