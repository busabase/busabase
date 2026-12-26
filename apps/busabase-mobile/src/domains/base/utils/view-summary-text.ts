import type { ViewSummaryFunction } from "busabase-contract/types";
import {
  computeSummaryValue,
  formatSummaryValue,
  type ResolvedFieldSummary,
  type SummaryBucket,
} from "busabase-core/dashboard/view-summaries";
import { iStringParse } from "openlib/i18n/i-string";
import type { RecordGroupsMessages } from "~/i18n/record-groups";

const SUMMARY_LABEL: Record<ViewSummaryFunction, keyof RecordGroupsMessages> = {
  sum: "sum",
  avg: "avg",
  min: "min",
  max: "max",
  filled: "filled",
  empty: "empty",
  percent_filled: "percent_filled",
  checked: "checkedSummary",
  unchecked: "uncheckedSummary",
  percent_checked: "percent_checked",
};

export interface SummaryItem {
  slug: string;
  /** "合同金额 求和" */
  label: string;
  value: string;
}

/**
 * The summaries of one bucket (the whole view, or one group) as label + value.
 * `null` for a bucket whose aggregates the server could not compute: the counts
 * are still right, so the caller drops the summaries rather than show zeros.
 */
export const summaryItems = (
  summaries: Iterable<ResolvedFieldSummary>,
  bucket: SummaryBucket,
  messages: RecordGroupsMessages,
  locale: string,
): SummaryItem[] | null => {
  if (bucket.count > 0 && !bucket.aggregates) return null;
  return [...summaries].map((summary) => ({
    slug: summary.field.slug,
    label: `${iStringParse(summary.field.name)} ${messages[SUMMARY_LABEL[summary.fn]]}`,
    value: formatSummaryValue(summary, computeSummaryValue(summary, bucket), locale),
  }));
};
