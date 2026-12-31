import type {
  ListWaitingInput,
  WaitingItemVO,
  WaitingVO,
} from "busabase-contract/domains/waiting/types";
import type { ChangeRequestVO } from "busabase-contract/types";
import { getOperationMessage, getOperationTitle } from "../../dashboard/helpers/change-request";
import { resolveSubmissionIdentity } from "../../dashboard/helpers/source-attribution";
import { REVIEW_RULES, WAITS_FOR_REVIEW } from "./changes";

const toItem = (change: ChangeRequestVO): WaitingItemVO => {
  const [first, ...more] = change.operations;
  const title =
    getOperationMessage(first) || getOperationTitle(first, change.base, undefined, change.node);
  // Named as the review page names them: a person, and what they used.
  const { credentialLabel, ownerLabel } = resolveSubmissionIdentity(
    change.submittedByUser,
    change.submittedBy,
    change.sourceAttribution,
  );
  return {
    kind: "change_request",
    id: change.id,
    what: WAITS_FOR_REVIEW,
    ...REVIEW_RULES,
    from: change.submittedByUser ?? {
      id: change.submittedBy,
      name: ownerLabel,
      email: null,
      image: null,
    },
    via: credentialLabel,
    text: (more.length > 0 ? `${title} (+${more.length})` : title) || null,
    place: change.node?.name ?? change.base?.name ?? null,
    space: null,
    since: change.createdAt,
    dueAt: null,
    endsAt: null,
    href: `/inbox/${change.id}`,
    url: null,
    quiet: false,
    comment: null,
    task: null,
  };
};

/**
 * The demo keeps nothing about its visitor, so the only things waiting for them
 * are the ones it shows on the review page: the same ones, and as many.
 */
export const listDemoWaiting = (
  changeRequests: readonly ChangeRequestVO[],
  { kinds, limit }: Pick<ListWaitingInput, "kinds" | "limit">,
): WaitingVO => {
  const all = changeRequests
    .filter(({ status }) => status === "in_review")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const toReview = !kinds || kinds.includes("change_request") ? all : [];
  return {
    needsYou: {
      count: toReview.length,
      items: toReview.slice(0, limit).map(toItem),
      inOtherSpaces: [],
      byKind: all.length > 0 ? { change_request: all.length } : {},
    },
    youWaitFor: { count: 0, items: [] },
    answered: { count: 0, items: [] },
  };
};
