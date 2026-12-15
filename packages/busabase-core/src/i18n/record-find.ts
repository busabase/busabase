import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  label: "Find records in this view",
  placeholder: "Find records…",
  field: "Find in field",
  visibleFields: "Visible fields",
  inField: "In:",
  searchVisibleFields: "Search visible fields again",
  clear: "Clear find",
  close: "Close find",
  searching: "Finding records…",
  empty: "No matching records in this view.",
  calendarScope:
    "Find searches only the 42 displayed dates. Change the month to search another date range.",
  calendarEmpty: "No matching records in the displayed date range.",
  timelineWholeScope: "Find searches every record in this saved view.",
  timelinePeriodScope: "Find searches only this period. Change the period to search other dates.",
  timelinePeriodEmpty: "No matching records in this period.",
  timelineInvalidDates:
    "Among loaded matches, {count} records have missing or invalid start/end dates and cannot be drawn.",
  hidden: "Not shown in this view",
  hiddenHint: "Searches the fields shown in this view. To search a hidden field, pick it here.",
  filter: "Use filters",
  dynamic: "Computed values are not supported yet",
  relationTitle: "The linked record's primary field cannot be searched yet. Choose another field.",
  reverse: "Reverse relations are not supported yet",
  unsupported: "Not supported for find",
  removed: "Choose a field again",
};
type RecordFindMessages = { [K in keyof typeof en]: string };
export const recordFindMessages: Record<CoreLocale, RecordFindMessages> = localizedCopy(
  "record-find:recordFindMessages",
  en,
);

export function recordFindErrorMessage(locale: CoreLocale, error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("data" in error)) return undefined;
  const data = error.data;
  if (!data || typeof data !== "object" || !("reason" in data)) return undefined;
  const messages = recordFindMessages[locale];
  if (data.reason === "unknown_find_field") return messages.removed;
  if (data.reason === "unsupported_find_relation_title") return messages.relationTitle;
  if (data.reason === "unsupported_find_field") return messages.unsupported;
  return undefined;
}
