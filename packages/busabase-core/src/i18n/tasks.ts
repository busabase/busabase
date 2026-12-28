import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/**
 * Tasks: one person asks another for one thing. The task page, the card beside
 * content, the comment box's "hand it over" and the draft on the review page.
 */
const en = {
  title: "Tasks",
  intro:
    "Everybody in this space can see these. With a lock, only the two people in it and space admins can.",
  search: "Search tasks or people",
  newTask: "New task",
  allTasks: "All tasks",
  loadFailed: "Could not load tasks.",
  notFound: "This task is not here",
  notFoundBody: "It may be limited to two people, or in another space.",
  emptyTitle: "No tasks yet",
  emptyBody:
    "Ask a teammate for one thing. They are told, their agent can prepare it, and you hear when it is done.",
  noMatch: "No task matches.",

  // Sections of the page.
  needsYou: "Waiting for you",
  yours: "You are on it",
  youWait: "You are waiting for",
  others: "Everybody else's",
  finished: "Finished",
  nothingWaiting: "Nothing is waiting for you.",
  groupProgress: "{done} of {total} done",

  // One short state.
  needsYourOk: "Needs your OK",
  needsOk: "Waiting for {name}'s OK",
  answerYou: "Waiting for your answer",
  answer: "Waiting for {name}'s answer",
  startYou: "Waiting for you",
  start: "Waiting for {name}",
  workingYou: "You are on it",
  working: "{name} is on it",
  reworking: "Being reworked",
  inReview: "In review",
  done: "Done",
  cancelled: "Called off",

  // The sentence that explains it.
  readyBy: "{agent} prepared a change. It takes effect when you say OK.",
  ready: "A change is prepared. It takes effect when you say OK.",
  notInEffect: "A change is prepared. It is not in effect yet.",
  sentBack: "Sent back: {text}",
  sentBackPlain: "Sent back. It has to be reworked.",
  reviewNote: "A reviewer has to approve the change. Then this is done.",
  reviewReturned: "A reviewer wants changes: {text}",
  saidAfterDraft: "{name} wrote this after the change was prepared:",
  asks: "{name} asks:",

  // Who asked whom, and when.
  askedYou: "{name} asked you",
  youAsked: "You asked {name}",
  asked: "{from} asked {to}",
  ownTask: "Your own task",
  due: "Due {day}",
  overdue: "Overdue, {day}",
  locked: "Only the two people in it and space admins can see this.",

  // What a person can do.
  look: "Take a look",
  complete: "Done",
  reply: "Reply",
  notDone: "Not finished",
  stillNeeded: "Still needed",
  more: "More actions",
  changeDay: "Change the day",
  handOver: "Hand it to somebody else",
  callOff: "Call it off",
  limit: "Limit it to the two people in it",
  limitBody:
    "Nobody else sees it any more, except space admins. This cannot be undone. Emails already sent stay where they are.",
  limitConfirm: "Limit it",
  callOffBody: "The other person is told. A prepared change is thrown away.",
  dropTitle: "Finish without the prepared change?",
  dropBody: "It never took effect. It is thrown away.",
  dropConfirm: "Finish",
  handOverTitle: "Who should do it instead?",
  handOverConfirm: "Hand it to {name}",

  // The one text box.
  sayTo: "Say something to {name}",
  say: "Say something",
  askPlaceholder: "Ask {name} something",
  answerPlaceholder: "Write an answer. Then it is {name}'s turn again.",
  toAgentPlaceholder: "What should be different?",
  notDonePlaceholder: "What is not finished yet?",
  send: "Send",
  goesToAgent: "For your agent: it reworks the change. Type @ to write to a person instead.",
  goesToAsked: "Then it waits for {names}. Remove the name if you need no answer.",
  goesToEverybody: "{names} will be told. No answer needed.",

  // What is in it.
  why: "Why",
  materials: "Material",
  doneWhen: "Done when",
  history: "What happened",
  eventCreated: "{who} created this",
  eventCompleted: "{who} finished it",
  eventReopened: "{who} says it is not finished",
  eventCancelled: "{who} called it off",
  eventReassigned: "{who} handed it from {from} to {to}",
  eventDue: "{who} set the day to {day}",
  eventNoDue: "{who} removed the day",
  eventLimited: "{who} limited it to the two people in it",
  eventEdited: "{who} changed what it says",
  eventApproved: "{who} said OK to the change",
  eventPrepared: "{who} made a change",
  eventSentBack: "{who} sent it back",
  eventReworked: "{who} reworked the change",

  // Asking somebody.
  what: "What needs doing",
  whatPlaceholder: "One sentence, for example: put the new price on the poster",
  who: "Who",
  addPerson: "Choose a person",
  addAnother: "Add another person",
  findPerson: "Find a person",
  noPerson: "Nobody matches.",
  noPersonHere: "Nobody matches. Only people who can open “{place}” are listed.",
  removePerson: "Remove {name}",
  eachOne: "Each of them gets their own task.",
  day: "By when",
  details: "More",
  lockLabel: "Only the two of us and space admins can see it",
  on: "On “{place}”",
  create: "Ask {name}",
  createMany: "Ask {count} people",
  createPlain: "Ask",
  creating: "Asking…",

  // Beside content.
  openHere: "Tasks, {count} open",
  draftHere: "A change is prepared, not in effect yet",
  finishedHere: "{count} finished",
  askHere: "Ask somebody",

  // In a comment.
  handTo: "Hand it to {names}",
  handToHint: "They get it as a task and finish it.",
  audience: "{count} people can see this",
  audienceIn: "{space}: {count} people can see this",

  // On the review page.
  preparedFor: "Prepared for the task “{title}”.",
  onlyTheySay: "Waiting for {name}'s OK. Nobody else can approve it.",
  yourOk: "Your OK",
  yourOkBody: "Not in effect yet. With your OK it takes effect and the task is done.",
  yourOkMany:
    "Not in effect yet. This task has {count} changes. With your OK all of them take effect and the task is done.",
  ok: "OK, use it",
  yourOkSome:
    "Not in effect yet. This task has {total} changes. With your OK {count} of them take effect; what you sent back is still being reworked.",
  okMany: "OK to all {count}",
  different: "I want it different",
  sendBack: "Send it back",
  reworkingNow:
    "You sent it back. Your agent reworks it the next time it runs, then you are asked again.",
  okDone: "It is in effect, and the task is done.",
  okSome: "It is in effect. What you sent back is still being reworked, then you are asked again.",
  openTask: "Open the task",

  // Refusals.
  failed: "Could not save that. Try again.",
  cannotOpen: "{names} cannot open this content. Give them access first, or ask somebody else.",
  draftsWaiting: "A change is prepared and waits for an OK. Look at it first.",
  alreadyClosed: "This task is closed already.",
  draftsChanged: "The change is no longer the one you were shown. Look at it again first.",
  draftHidden: "A change to something you cannot open",
  notApplied:
    "The change could not take effect, because the content is different by now. Ask for a new one.",
  onlyTwo:
    "Only two people may read this task, so it cannot go to somebody else. Create a new one.",
};

export type TaskMessages = { [K in keyof typeof en]: string };
export const taskMessages: Record<CoreLocale, TaskMessages> = localizedCopy(
  "tasks:taskMessages",
  en,
);
