import type { ResolvedFieldSummary, SummaryBucket } from "busabase-core/dashboard/view-summaries";
import { StyleSheet, Text, View } from "react-native";
import { useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { summaryItems } from "../utils/view-summary-text";

interface SummaryListProps {
  summaries: ReadonlyMap<string, ResolvedFieldSummary>;
  /** `undefined` while the server is still counting. */
  bucket: SummaryBucket | undefined;
  failed?: boolean;
}

/** One bucket's summaries: "合同金额 求和 ¥338,000.00", wrapping onto more lines. */
export function SummaryList({ summaries, bucket, failed }: SummaryListProps) {
  const tokens = useTokens();
  const { t, locale } = useI18n();
  if (summaries.size === 0) return null;
  const items = bucket ? summaryItems(summaries.values(), bucket, t.recordGroups, locale) : null;
  if (failed || (bucket && !items)) {
    return (
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>
        {t.recordGroups.summaryUnavailable}
      </Text>
    );
  }
  if (!items) {
    return <Text style={[typography.small, { color: tokens.mutedForeground }]}>…</Text>;
  }
  return (
    <View style={styles.items}>
      {items.map((item) => (
        // Two texts, not one with a bold part: Android sizes a mixed-weight line
        // as two, and a long field name must never cut the number off.
        <View key={item.slug} style={styles.item}>
          <Text
            numberOfLines={1}
            style={[typography.small, styles.label, { color: tokens.mutedForeground }]}
          >
            {item.label}
          </Text>
          <Text
            numberOfLines={1}
            style={[typography.small, styles.value, { color: tokens.foreground }]}
          >
            {item.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The view's saved column summaries, over every record in it. The web prints
 * them in a footer under each column; on a phone the columns run off the side
 * and the footer sits below a long list, so they lead the records instead.
 */
export function ViewSummaryBar(props: SummaryListProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  if (props.summaries.size === 0) return null;
  return (
    <View style={[styles.bar, { backgroundColor: tokens.surface, borderColor: tokens.border }]}>
      <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
        {t.recordGroups.summaries}
      </Text>
      <SummaryList {...props} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    marginHorizontal: spacing[5],
    marginTop: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    gap: spacing[1],
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
  },
  items: { flexDirection: "row", flexWrap: "wrap", columnGap: spacing[4], rowGap: 2 },
  item: { flexDirection: "row", columnGap: spacing[1], maxWidth: "100%" },
  label: { flexShrink: 1 },
  value: { fontWeight: "600", fontVariant: ["tabular-nums"] },
});
