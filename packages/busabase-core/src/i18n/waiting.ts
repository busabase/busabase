import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** "What needs me?": Home, the Inbox and the space menu, on the web and on the phone. */
const en = {
  title: "Waiting for you",
  empty: "Nothing is waiting for you",
  emptyBody:
    "What people ask of you, what you have to approve, what you wanted to be reminded of and what broke comes here.",
  loadFailed: "Could not load what is waiting for you.",
  incomplete: "Some of it could not be read just now, so there may be more.",
  /** The kinds in the Inbox; the ones with a page have the name of that page. */
  all: "All",
  other: "Other",
  /** The same things, on the page that has nothing but their kind. */
  yourTurn: "Your turn",
  yourTurnEmpty: "Nothing here is waiting for you",
  yourTurnEmptyBody: "What needs you on this page comes here, and into your Inbox.",
  viewAll: "View all",
  toInbox: "Open Inbox",
  toTasks: "Open Tasks",
  allTasks: "All tasks",
  allChanges: "All change requests",
  allComments: "All comments",
  allClear: "Nothing is waiting for you",
  /** Below a list that holds only the first ones. */
  more: "{count} more",
  youWait: "You are waiting for",
  nobody: "Nobody has these yet",
  via: "through {agent}",

  // What somebody did, right after their name.
  task: "asks you to do this",
  taskQuestion: "asks you in a task",
  comment: "mentioned you",
  changeRequest: "proposed a change",
  approvedChange: "had this approved",
  returnedChange: "wants your change different",
  workflowApproval: "started this workflow",
  accessRequest: "wants to see this",
  joinRequest: "wants to join this space",
  invitation: "invites you to join",
  unassignedTask: "asked for this",
  answered: "answered you",

  // The same where nobody is behind it.
  ownTask: "Your own task",
  workflowStopped: "A workflow stopped",
  agentQuestion: "An agent stopped and asks you",
  agentStopped: "{agent} stopped and asks you",
  personalTask: "You wanted to be reminded",
  personalTaskVia: "{agent} reminds you",
  brokenConnection: "A connection stopped working",
  workflowFailure: "A workflow failed",
  expiringKey: "This Agent key has to be extended",
  planLimit: "Your plan is running out of room",
  planFull: "Your plan has no room left",
  theirChanges: "proposed changes",
  agentChanges: "Your agent proposed changes",
  agentChangesVia: "{agent} proposed changes for you",
  changesCount: "{count} changes to look through",
  openReviews: "{count} changes have nobody looking after them. You may take them.",

  // What runs out, before how much of it is used.
  records: "Records",
  nodes: "Nodes",
  storage: "Storage",

  // How it stands.
  toReview: "Waiting for your review",
  toMerge: "Approved, not merged yet",
  toRedo: "Has to be reworked",
  toApprove: "Waiting for your approval",
  toAnswer: "Waiting for your answer",
  toDecide: "Waiting for your decision",
  quiet: "Quiet for 3 days",

  // The one button.
  look: "Take a look",
  reply: "Reply",
  review: "Review",
  merge: "Merge",
  approve: "Approve",
  answer: "Answer",
  decide: "Decide",
  done: "Done",
  take: "I'll do it",
  reconnect: "Reconnect",
  seeWhy: "See why",
  extend: "Extend",
  seeUsage: "See usage",
  gotIt: "Got it",
  gotItHint: "Answers “Got it” for you",
  failed: "That did not work. Try again.",

  // The space menu.
  elsewhere: "{count} waiting for you",
};

export type WaitingMessages = { [K in keyof typeof en]: string };
export const waitingMessages: Record<CoreLocale, WaitingMessages> = localizedCopy(
  "waiting:waitingMessages",
  en,
);
