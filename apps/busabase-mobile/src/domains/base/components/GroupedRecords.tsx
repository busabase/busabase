import type { BaseFieldVO } from "busabase-contract/types";
import {
  type GridGroupBucket,
  gridGroupFilter,
  type ResolvedViewGrouping,
} from "busabase-core/dashboard/view-grouping";
import type { ResolvedFieldSummary } from "busabase-core/dashboard/view-summaries";
import { ChevronDown, ChevronRight } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { NativeActionBar } from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { fmt, useI18n } from "~/i18n";
import type { RecordGroupsMessages } from "~/i18n/record-groups";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useBucketRecords } from "../hooks/use-bucket-records";
import { BUCKET_PAGE_SIZE } from "../utils/record-buckets";
import type { RecordFind } from "../utils/record-pagination";
import { BaseRecordList } from "./BaseRecordList";
import { BaseRecordTable } from "./BaseRecordTable";
import { FieldValue } from "./FieldValue";
import { SummaryList } from "./ViewSummaryBar";

/**
 * Groups that start open. The web opens every group and loads each one as it
 * scrolls near; this screen is one plain scroll view, so opening them all would
 * read every group at once. The rest show their count and summaries, and load
 * when tapped.
 */
const INITIALLY_OPEN_GROUPS = 3;

const groupLabel = (group: GridGroupBucket, messages: RecordGroupsMessages): string => {
  if (group.kind === "checked") return messages.checked;
  if (group.kind === "unchecked") return messages.unchecked;
  if (group.kind === "empty") return messages.emptyGroup;
  return group.choice?.name ?? group.key ?? "";
};

interface GroupedRecordsProps {
  baseId: string;
  viewId: string | null;
  grouping: ResolvedViewGrouping;
  groups: GridGroupBucket[];
  summaries: ReadonlyMap<string, ResolvedFieldSummary>;
  find?: RecordFind;
  displayMode: "list" | "table";
  fields: BaseFieldVO[];
  onOpenRecord: (recordId: string) => void;
}

export function GroupedRecords({ groups, ...shared }: GroupedRecordsProps) {
  // Only what the reader changed; everything else follows the starting rule.
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  return (
    <View style={styles.groups}>
      {groups.map((group, index) => {
        const open = toggled[group.id] ?? index < INITIALLY_OPEN_GROUPS;
        return (
          <RecordGroup
            key={group.id}
            {...shared}
            group={group}
            open={open}
            onToggle={() => setToggled((current) => ({ ...current, [group.id]: !open }))}
          />
        );
      })}
    </View>
  );
}

interface RecordGroupProps extends Omit<GroupedRecordsProps, "groups"> {
  group: GridGroupBucket;
  open: boolean;
  onToggle: () => void;
}

function RecordGroup({
  baseId,
  viewId,
  grouping,
  group,
  summaries,
  find,
  displayMode,
  fields,
  open,
  onOpenRecord,
  onToggle,
}: RecordGroupProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const messages = t.recordGroups;
  const { query, records } = useBucketRecords(
    { baseId, viewId, filter: gridGroupFilter(grouping.field, group.key), find },
    open,
  );
  const label = groupLabel(group, messages);
  const Chevron = open ? ChevronDown : ChevronRight;
  const remaining = Math.min(BUCKET_PAGE_SIZE, Math.max(0, group.count - records.length));

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${fmt(open ? messages.collapseGroup : messages.expandGroup, {
          group: label,
        })}, ${fmt(messages.groupCount, { count: group.count })}`}
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [
          styles.header,
          { backgroundColor: tokens.muted, opacity: pressed ? 0.72 : 1 },
        ]}
        onPress={onToggle}
      >
        <Chevron size={18} color={tokens.mutedForeground} />
        <View style={styles.headerText}>
          <View style={styles.headerLine}>
            <View style={styles.label}>
              {group.kind === "choice" ? (
                <FieldValue field={grouping.field} value={group.key} interactive={false} />
              ) : (
                <Text
                  numberOfLines={1}
                  style={[
                    typography.bodyEm,
                    { color: group.kind === "empty" ? tokens.mutedForeground : tokens.foreground },
                  ]}
                >
                  {label}
                </Text>
              )}
            </View>
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {fmt(messages.groupCount, { count: group.count })}
            </Text>
          </View>
          <SummaryList summaries={summaries} bucket={group} />
        </View>
      </Pressable>

      {open && query.isPending ? (
        <ActivityIndicator
          accessibilityLabel={messages.loadingGroup}
          color={tokens.primary}
          style={styles.pending}
        />
      ) : null}
      {open && records.length > 0 ? (
        displayMode === "list" ? (
          <BaseRecordList bare records={records} onOpenRecord={onOpenRecord} />
        ) : (
          <BaseRecordTable bare fields={fields} records={records} onOpenRecord={onOpenRecord} />
        )
      ) : null}
      {open && query.isError ? (
        <View style={styles.footer}>
          <Text style={[typography.small, { color: tokens.destructive }]}>
            {messages.groupLoadFailed}
          </Text>
          <Button
            label={messages.retry}
            variant="secondary"
            onPress={() =>
              void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())
            }
          />
        </View>
      ) : open && query.hasNextPage && remaining > 0 ? (
        <View style={styles.footer}>
          <NativeActionBar>
            <Button
              label={fmt(messages.loadMore, { count: remaining })}
              variant="secondary"
              fullWidth
              loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()}
            />
          </NativeActionBar>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  groups: { marginTop: spacing[3], gap: spacing[3] },
  header: {
    minHeight: mobile.minTouchTarget,
    marginHorizontal: spacing[5],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderRadius: radius.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[2],
  },
  headerText: { flex: 1, minWidth: 0, gap: spacing[1] },
  headerLine: { flexDirection: "row", alignItems: "center", gap: spacing[2] },
  label: { flex: 1, minWidth: 0 },
  pending: { paddingVertical: spacing[5] },
  footer: { marginHorizontal: spacing[5], marginTop: spacing[2], gap: spacing[2] },
});
