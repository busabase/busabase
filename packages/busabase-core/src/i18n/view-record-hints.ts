import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/**
 * Hints that keep a record from silently disappearing behind a view's filters:
 * the new-record form's prefill line, the record page's "not in this view"
 * notice, and the find box's "matches elsewhere in this table" list.
 */
const en = {
  prefilled: "Prefilled from the filters of view “{view}”: {fields}",
  /** Joins the prefilled field names. */
  fieldSeparator: ", ",
  notInView:
    "This record isn't in view “{view}” — it doesn't match the view's filters, so you won't see it there.",
  outsideOne: "1 matching record in this table isn't shown in this view:",
  outsideMany: "{count} matching records in this table aren't shown in this view:",
  outsideMore: "and {count} more",
};
type ViewRecordHintMessages = { [K in keyof typeof en]: string };
export const viewRecordHintMessages: Record<CoreLocale, ViewRecordHintMessages> = localizedCopy(
  "view-record-hints:viewRecordHintMessages",
  en,
);
