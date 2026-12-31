import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** The page that finds a discussion again, wherever in the space it is. */
const en = {
  mentions: "Mentions you",
  joined: "You took part",
  open: "Unresolved",
  joinedEmpty: "You have not commented anywhere yet",
  joinedEmptyBody: "Discussions you write in are listed here, wherever they are.",
  openEmpty: "No discussion is open",
  openEmptyBody: "What nobody has marked as resolved yet comes here, whoever wrote it.",
  loadFailed: "Could not load the comments.",
  ended: "Closed",
};

export type DiscussionMessages = { [K in keyof typeof en]: string };
export const discussionMessages: Record<CoreLocale, DiscussionMessages> = localizedCopy(
  "discussions:discussionMessages",
  en,
);
