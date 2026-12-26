import type { BaseFieldVO, BaseVO, RecordVO, ViewVO } from "busabase-contract/types";
import { isCoverFieldType } from "busabase-core/base/field-types";
import { getRecordTitle } from "busabase-core/dashboard/change-request";
import { resolveStackByField } from "busabase-core/domains/base/utils/view-field-resolution";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { NativeEmptyState } from "~/components/native-screen";
import { fmt, useI18n } from "~/i18n";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useMoveRecord } from "../hooks/use-move-record";
import { type BoardColumn, boardColumns, moveTargets } from "../utils/board-columns";
import type { RecordFind } from "../utils/record-pagination";
import { KanbanColumn } from "./KanbanColumn";
import { KanbanMoveSheet } from "./KanbanMoveSheet";

const MAX_COLUMN_WIDTH = 320;

interface BaseKanbanViewProps {
  base: BaseVO;
  activeView: ViewVO | null;
  /** The view's visible fields without the title. */
  fields: BaseFieldVO[];
  find?: RecordFind;
  onOpenRecord: (recordId: string) => void;
}

export function BaseKanbanView({
  base,
  activeView,
  fields,
  find,
  onOpenRecord,
}: BaseKanbanViewProps) {
  const tokens = useTokens();
  const router = useRouter();
  const { t } = useI18n();
  const { width: windowWidth } = useWindowDimensions();
  const [moving, setMoving] = useState<{ record: RecordVO; from: BoardColumn } | null>(null);
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);
  const move = useMoveRecord((requestId) => {
    setMoving(null);
    setPendingRequestId(requestId);
  });

  const config = activeView?.config;
  const stackField = resolveStackByField(base, base.fields, config?.stackByFieldSlug);
  if (!stackField) return <NativeEmptyState title={t.recordGroups.noSelectField} />;

  const columns = boardColumns(stackField, t.recordGroups.uncategorized);
  // Covers are opt-in on a board, as on the web: a Base that merely has a file
  // field must not get taller cards.
  const coverField = config?.coverFieldSlug
    ? (base.fields.find(
        (field) => isCoverFieldType(field.type) && field.slug === config.coverFieldSlug,
      ) ?? null)
    : null;
  const cardFields = fields.filter((field) => field.slug !== stackField.slug);
  // Leaves the next column's edge in view, so it is clear there is more to the side.
  const columnWidth = Math.min(MAX_COLUMN_WIDTH, Math.round(windowWidth * 0.78));

  const openMove = (record: RecordVO, from: BoardColumn) => {
    move.reset();
    setPendingRequestId(null);
    setMoving({ record, from });
  };
  const moveTo = (column: BoardColumn) => {
    if (!moving) return;
    move.move({
      record: moving.record,
      fieldSlug: stackField.slug,
      value: column.value,
      message: fmt(t.recordGroups.moveMessage, {
        record: getRecordTitle(moving.record),
        column: column.name,
      }),
    });
  };

  return (
    <>
      {pendingRequestId ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.notice, { backgroundColor: tokens.muted }]}
        >
          <Text style={[typography.small, styles.noticeText, { color: tokens.foreground }]}>
            {t.recordGroups.moveSubmitted}
          </Text>
          <Pressable
            accessibilityRole="link"
            hitSlop={mobile.hitSlop}
            onPress={() =>
              router.push({ pathname: "/change-requests/[id]", params: { id: pendingRequestId } })
            }
          >
            <Text style={[typography.small, styles.noticeLink, { color: tokens.primary }]}>
              {t.recordGroups.viewRequest}
            </Text>
          </Pressable>
        </View>
      ) : null}
      <ScrollView
        horizontal
        nestedScrollEnabled
        // A swipe settles on a column instead of halfway between two.
        snapToInterval={columnWidth + spacing[3]}
        decelerationRate="fast"
        style={styles.board}
        contentContainerStyle={styles.boardContent}
      >
        {columns.map((column) => (
          <KanbanColumn
            key={column.id}
            baseId={base.id}
            viewId={activeView?.id ?? null}
            column={column}
            stackField={stackField}
            coverField={coverField}
            fields={cardFields}
            config={config}
            find={find}
            width={columnWidth}
            onMove={openMove}
            onOpenRecord={onOpenRecord}
          />
        ))}
      </ScrollView>
      <KanbanMoveSheet
        title={moving ? getRecordTitle(moving.record) : ""}
        open={moving !== null}
        columns={moveTargets(columns, stackField)}
        currentId={moving?.from.id ?? null}
        moving={move.moving}
        error={move.error?.message ?? null}
        onClose={() => {
          if (!move.moving) setMoving(null);
        }}
        onSelect={moveTo}
      />
    </>
  );
}

const styles = StyleSheet.create({
  board: { flexGrow: 0, marginTop: spacing[3] },
  boardContent: { paddingHorizontal: spacing[5], gap: spacing[3] },
  notice: {
    marginHorizontal: spacing[5],
    marginTop: spacing[3],
    padding: spacing[3],
    borderRadius: radius.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[3],
  },
  noticeText: { flex: 1, minWidth: 0 },
  noticeLink: { textDecorationLine: "underline" },
});
