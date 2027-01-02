import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** What a list can be narrowed to: on Activity, the tasks, the change requests and the comments. */
const en = {
  label: "Filters",
  person: "Person",
  everybody: "Everyone",
  findPerson: "Find a person",
  noPerson: "Nobody matches.",
  type: "Type",
  allTypes: "All types",
  changes: "Changes",
  tasks: "Tasks",
  comments: "Comments",
  views: "Viewed records",
  agents: "Agents and workflows",
  access: "Members and access",
  settings: "Settings and integrations",
  time: "Time",
  anyTime: "Any time",
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
  status: "Status",
  allStatuses: "Any status",
  open: "Not finished",
  closed: "Finished",
  clear: "Clear filters",
  noMatch: "Nothing matches",
  noMatchBody: "Choose something else, or clear the filters.",
  theirTurn: "{name} has to do",
  theirPart: "Everything {name} has a part in",
};

export type ListFilterMessages = { [K in keyof typeof en]: string };
export const listFilterMessages: Record<CoreLocale, ListFilterMessages> = localizedCopy(
  "list-filters:listFilterMessages",
  en,
);
