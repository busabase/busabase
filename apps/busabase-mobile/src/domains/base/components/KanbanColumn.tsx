import type { BaseFieldVO, RecordVO, ViewConfigVO } from "busabase-contract/types";
import { getChoicePreset } from "busabase-core/base/choice-colors";
import { gridGroupFilter } from "busabase-core/dashboard/view-grouping";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Button } from "~/components/ui/Button";
import { useConnection } from "~/connection/connection-store";
import { useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useBucketRecords } from "../hooks/use-bucket-records";
import { LinkedRecordsProvider } from "../hooks/use-linked-record-titles";
import type { BoardColumn } from "../utils/board-columns";
import { coverImageUrl } from "../utils/cover-image";
import { recordFindErrorKey } from "../utils/record-find-fields";
import type { RecordFind } from "../utils/record-pagination";
import { collectRelationRecordIds } from "../utils/relation-ids";
import { KanbanCard } from "./KanbanCard";

interface KanbanColumnProps {
  baseId: string;
  viewId: string | null;
  column: BoardColumn;
  stackField: BaseFieldVO;
  coverField: BaseFieldVO | null;
  /** The view's visible fields, without the title and the stacking field. */
  fields: BaseFieldVO[];
  config: ViewConfigVO | undefined;
  find?: RecordFind;
  width: number;
  onMove: (record: RecordVO, from: BoardColumn) => void;
  onOpenRecord: (recordId: string) => void;
}

/** One board column. It pages its own cards, so a big Base opens as fast as a small one. */
export function KanbanColumn({
  baseId,
  viewId,
  column,
  stackField,
  coverField,
  fields,
  config,
  find,
  width,
  onMove,
  onOpenRecord,
}: KanbanColumnProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const { state } = useConnection();
  const serverUrl = state.status === "connected" ? state.connection.serverUrl : null;
  const { query, records, countLabel } = useBucketRecords({
    baseId,
    viewId,
    filter: gridGroupFilter(stackField, column.value),
    find,
  });
  // The "no value" column exists to catch strays; an empty one is only noise.
  if (column.value === null && !query.isError && records.length === 0) return null;

  const linkedRecordIds = collectRelationRecordIds(
    records.map((record) => record.headCommit.payload),
    fields,
  );
  const findError = query.error ? recordFindErrorKey(query.error) : null;

  return (
    <View
      style={[
        styles.column,
        { width, backgroundColor: tokens.surface, borderColor: tokens.border },
      ]}
    >
      <View style={[styles.header, { borderColor: tokens.border }]}>
        <View
          style={[
            styles.dot,
            { backgroundColor: getChoicePreset(column.color) ?? tokens.mutedForeground },
          ]}
        />
        <Text
          numberOfLines={1}
          accessibilityRole="header"
          style={[typography.bodyEm, styles.name, { color: tokens.foreground }]}
        >
          {column.name}
        </Text>
        <Text style={[typography.small, { color: tokens.mutedForeground }]}>{countLabel}</Text>
      </View>

      <LinkedRecordsProvider ids={linkedRecordIds}>
        <View style={styles.cards}>
          {query.isPending ? (
            <ActivityIndicator
              accessibilityLabel={t.recordGroups.loadingGroup}
              color={tokens.primary}
              style={styles.pending}
            />
          ) : records.length === 0 && !query.isError ? (
            <Text style={[typography.small, styles.empty, { color: tokens.mutedForeground }]}>
              {find ? t.recordFind.empty : t.recordGroups.emptyColumn}
            </Text>
          ) : (
            records.map((record) => (
              <KanbanCard
                key={record.id}
                record={record}
                fields={fields}
                coverUrl={coverImageUrl(record, coverField, serverUrl)}
                coverFit={config?.coverFit === "fit" ? "contain" : "cover"}
                showFieldLabels={config?.showFieldLabels ?? true}
                onMove={() => onMove(record, column)}
                onOpen={() => onOpenRecord(record.id)}
              />
            ))
          )}
          {query.isError ? (
            <>
              <Text style={[typography.small, { color: tokens.destructive }]}>
                {findError ? t.recordFind[findError] : t.recordGroups.groupLoadFailed}
              </Text>
              <Button
                label={t.recordGroups.retry}
                variant="secondary"
                onPress={() =>
                  void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())
                }
              />
            </>
          ) : query.hasNextPage ? (
            <Button
              label={t.recordGroups.loadMoreCards}
              variant="secondary"
              fullWidth
              loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()}
            />
          ) : null}
        </View>
      </LinkedRecordsProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  column: {
    alignSelf: "flex-start",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
  },
  header: {
    minHeight: 44,
    paddingHorizontal: spacing[3],
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[2],
  },
  dot: { width: 10, height: 10, borderRadius: radius.full },
  name: { flex: 1, minWidth: 0 },
  cards: { padding: spacing[2], gap: spacing[2] },
  pending: { paddingVertical: spacing[5] },
  empty: { paddingVertical: spacing[4], textAlign: "center" },
});
