import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";
import { LIN } from "../../tasks/utils/task-fixture";

/** What waits, for tests: Lin mentioned the reader in a comment. */
export const waitingFixture = (over: Partial<WaitingItemVO> = {}): WaitingItemVO => ({
  kind: "comment",
  id: "com_1",
  what: "Mentioned you in a comment. No answer yet.",
  from: LIN,
  via: null,
  text: "@Zhe is this the new price?",
  place: "Poster",
  space: null,
  since: "2026-12-27T08:00:00.000Z",
  dueAt: null,
  endsAt: null,
  quiet: false,
  href: "/doc/poster?comment=com_1",
  url: null,
  agentMay: "Draft an answer.",
  askFirst: "Send it.",
  comment: {
    commentId: "com_1",
    discussionId: "com_0",
    subjectType: "node",
    subjectId: "nod_1",
    inReplyTo: null,
  },
  task: null,
  ...over,
});

const list = (items: WaitingItemVO[]) => ({ count: items.length, items });

export const waitingListFixture = ({
  answered = [],
  needsYou = [],
  youWaitFor = [],
}: {
  answered?: WaitingItemVO[];
  needsYou?: WaitingItemVO[];
  youWaitFor?: WaitingItemVO[];
} = {}): WaitingVO => ({
  needsYou: { ...list(needsYou), inOtherSpaces: [] },
  youWaitFor: list(youWaitFor),
  answered: list(answered),
});
