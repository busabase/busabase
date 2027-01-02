import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** The card behind the name of a person or an agent, and the page of a person. */
const en = {
  ask: "Ask them to do something",
  details: "View details",
  left: "Left this space",
  roleOwner: "Owner",
  roleAdmin: "Admin",
  roleMember: "Member",
  openTasks: "Open tasks: {count}",
  noTasks: "No open tasks",
  tasksTitle: "Open tasks",
  changesTitle: "Latest changes",
  noChanges: "No changes yet.",
  onlyYours: "Only what you can open is listed here.",
  notFound: "This person is not here",
  notFoundBody: "They may belong to another space.",
  loadFailed: "Could not load this person.",
  chat: "Chat",
  connectedBy: "Connected by {name}",
};

export type PeopleMessages = { [K in keyof typeof en]: string };
export const peopleMessages: Record<CoreLocale, PeopleMessages> = localizedCopy(
  "people:peopleMessages",
  en,
);
