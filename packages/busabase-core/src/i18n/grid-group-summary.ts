import type { ViewSummaryFunction } from "busabase-contract/types";
import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  // Grouping
  groupTitle: "Group",
  groupedBy: "Grouped by {field}",
  groupBy: "Group by",
  groupNone: "None",
  groupNoFields: "Add a single select or checkbox field to group records.",
  groupOrder: "Order",
  orderSelectAsc: "Choice order",
  orderSelectDesc: "Reverse choice order",
  orderCheckboxAsc: "Unchecked first",
  orderCheckboxDesc: "Checked first",
  apply: "Apply",
  propose: "Submit for review",
  groupPending: "Grouping submitted for review. It will change after approval and merge.",
  groupFailed: "Could not save grouping. Try again.",
  emptyGroup: "No value",
  checked: "Checked",
  unchecked: "Unchecked",
  collapseGroup: "Collapse {group}",
  expandGroup: "Expand {group}",
  loadMore: "Load {count} more",
  groupLoadFailed: "Could not load this group.",
  retry: "Retry",
  // Column summaries
  summaries: "Column summaries",
  horizontalScroll: "Horizontal scroll",
  summarize: "Summarize",
  summaryNone: "None",
  sum: "Sum",
  avg: "Average",
  min: "Min",
  max: "Max",
  filled: "Filled",
  empty: "Empty",
  percent_filled: "Percent filled",
  menuChecked: "Checked",
  menuUnchecked: "Unchecked",
  percent_checked: "Percent checked",
  shortSum: "Sum",
  shortAvg: "Avg",
  shortMin: "Min",
  shortMax: "Max",
  shortFilled: "Filled",
  shortEmpty: "Empty",
  shortPercentFilled: "Filled",
  shortChecked: "Checked",
  shortUnchecked: "Unchecked",
  shortPercentChecked: "Checked",
  summaryUnavailable: "Summary unavailable",
  summaryPending: "Summary submitted for review. It will show after approval and merge.",
  summaryFailed: "Could not save the summary. Try again.",
  pendingReview: "Pending review",
  notSaved: "Not saved",
  summaryRule: "Summary",
};
export type GridGroupSummaryMessages = { [K in keyof typeof en]: string };

export const gridGroupSummaryMessages: Record<CoreLocale, GridGroupSummaryMessages> = localizedCopy(
  "grid-group-summary:gridGroupSummaryMessages",
  en,
);

/** Short label shown next to a summary value in a footer or group header cell. */
export const shortSummaryLabel = (
  messages: GridGroupSummaryMessages,
  fn: ViewSummaryFunction,
): string =>
  ({
    sum: messages.shortSum,
    avg: messages.shortAvg,
    min: messages.shortMin,
    max: messages.shortMax,
    filled: messages.shortFilled,
    empty: messages.shortEmpty,
    percent_filled: messages.shortPercentFilled,
    checked: messages.shortChecked,
    unchecked: messages.shortUnchecked,
    percent_checked: messages.shortPercentChecked,
  })[fn];

/** Menu (and change-request diff) label for a summary function. */
export const summaryMenuLabel = (
  messages: GridGroupSummaryMessages,
  fn: ViewSummaryFunction,
): string =>
  ({
    sum: messages.sum,
    avg: messages.avg,
    min: messages.min,
    max: messages.max,
    filled: messages.filled,
    empty: messages.empty,
    percent_filled: messages.percent_filled,
    checked: messages.menuChecked,
    unchecked: messages.menuUnchecked,
    percent_checked: messages.percent_checked,
  })[fn];
