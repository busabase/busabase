import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  select: "Select an option…",
  selectMultiple: "Select options…",
  search: "Search options",
  clearSearch: "Clear search",
  clearSelection: "Clear selection",
  remove: "Remove {name}",
  more: "{count} more options",
  less: "Show fewer options",
  noOptions: "No options configured",
  noMatches: "No matching options",
  unavailable: "Unavailable option",
  ambiguous: "Ambiguous option",
  done: "Done",
  selected: "{count} selected",
};

type ChoiceFieldMessages = { [K in keyof typeof en]: string };

/** Kept together so new picker copy is complete in every shared-dashboard locale. */
export const choiceFieldMessages: Record<CoreLocale, ChoiceFieldMessages> = localizedCopy(
  "choice-field:choiceFieldMessages",
  en,
);
