import type { ReviewerVO } from "busabase-contract/domains/reviewers/types";
import { fmt } from "./fmt";
import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** Who reviews a change, on its page and in the settings of content. */
const en = {
  title: "Reviewer",
  defaultTitle: "Default reviewer",
  nobody: "Nobody has been asked",
  byDefault: "Default reviewer",
  byDefaultAbove: "Default of {place}",
  byTask: "Asked for this task",
  byProposer: "Their agent proposed it",
  take: "I'll review it",
  change: "Change",
  ask: "Ask somebody",
  backToDefault: "Back to the default",
  clearDefault: "No default here",
  defaultHint:
    "Changes to this, and to what is in it, wait for them. Others who may approve still can.",
  failed: "That did not work. Try again.",
};

export type ReviewerMessages = { [K in keyof typeof en]: string };
export const reviewerMessages: Record<CoreLocale, ReviewerMessages> = localizedCopy(
  "reviewers:reviewerMessages",
  en,
);

/** Why it is this person or group, when nobody named them on the change itself. */
export const whyThisReviewer = (
  { by, from }: Pick<ReviewerVO, "by" | "from">,
  copy: ReviewerMessages,
): string | null => {
  if (by === "default") {
    return from ? fmt(copy.byDefaultAbove, { place: from.name }) : copy.byDefault;
  }
  return by === "task" ? copy.byTask : by === "proposer" ? copy.byProposer : null;
};
