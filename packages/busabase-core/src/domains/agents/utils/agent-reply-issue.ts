import type { AgentReplyIssue, AgentSessionEventVO } from "busabase-contract/domains/agents/types";

/**
 * Why a reply from someone's own computer ended early, as it is stored with the conversation.
 * The page shows its own words for these, in the reader's language.
 */
export const REPLY_ISSUE_MESSAGES: Record<AgentReplyIssue, string> = {
  sign_in: "The agent is not signed in on this computer. Sign in there, then send this again.",
  usage_limit:
    "The account this agent uses on the computer has reached its limit. Wait until it resets, or raise it there.",
  failed: "The agent stopped with an error before finishing. What it already did is kept.",
  interrupted:
    "The connection to the computer was lost during this reply, so its last part may be missing here. Check what was done before asking again.",
};

/** Why a conversation could not be opened on the computer. */
export type AgentStartIssue = Exclude<AgentReplyIssue, "interrupted"> | "never_asks";

/** Kept as the conversation's error while it is so; the page shows its own words here too. */
export const START_ISSUE_MESSAGES: Record<AgentStartIssue, string> = {
  sign_in:
    "The agent is not signed in on this computer. Sign in there, and this conversation continues by itself.",
  usage_limit:
    "The account this agent uses on the computer has reached its limit. This conversation continues by itself once that resets.",
  failed:
    "The agent could not start on this computer. Run it once in a terminal there to see what it needs, then start a new conversation.",
  never_asks:
    "The agent runs everything on this computer without asking. Change that in its own settings there, then start a new conversation.",
};

export const startIssueOf = (text: string | null | undefined): AgentStartIssue | undefined =>
  (Object.keys(START_ISSUE_MESSAGES) as AgentStartIssue[]).find(
    (issue) => START_ISSUE_MESSAGES[issue] === text,
  );

/** Which reply issue a line in the conversation is, or undefined for any other text. */
export const replyIssueOf = (text: string): AgentReplyIssue | undefined =>
  (Object.keys(REPLY_ISSUE_MESSAGES) as AgentReplyIssue[]).find(
    (issue) => REPLY_ISSUE_MESSAGES[issue] === text,
  );

export const replyIssueText = (event: AgentSessionEventVO): string | undefined =>
  event.kind === "error" && event.replyIssue ? REPLY_ISSUE_MESSAGES[event.replyIssue] : undefined;
