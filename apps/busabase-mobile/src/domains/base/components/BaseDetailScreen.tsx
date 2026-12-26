import { useLocalSearchParams, useRouter } from "expo-router";
import { List, MoreHorizontal, Plus, Table2 } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";
import {
  NativeActionBar,
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
  NativeSegmentedControl,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, radius, spacing } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { type BaseDisplayMode, useBaseDetailController } from "../hooks/use-base-detail-controller";
import { recordFindErrorKey } from "../utils/record-find-fields";
import { BaseActionsSheet } from "./BaseActionsSheet";
import { BaseCalendarView } from "./BaseCalendarView";
import { BaseGalleryView } from "./BaseGalleryView";
import { BaseKanbanView } from "./BaseKanbanView";
import { BaseRecordList } from "./BaseRecordList";
import { BaseRecordTable } from "./BaseRecordTable";
import { BaseViewSelector } from "./BaseViewSelector";
import { GroupedRecords } from "./GroupedRecords";
import { RecordFindBar } from "./RecordFindBar";
import { ViewSummaryBar } from "./ViewSummaryBar";

function BaseDetailContent() {
  const params = useLocalSearchParams<{ slug?: string }>();
  const slug = typeof params.slug === "string" ? params.slug : "";
  const router = useRouter();
  const tokens = useTokens();
  const controller = useBaseDetailController(slug);
  const { t } = useI18n();
  const viewType = controller.activeView?.type ?? "table";
  const ownRenderer = viewType === "gallery" || viewType === "calendar" || viewType === "kanban";

  const openRecord = (id: string) => router.push({ pathname: "/records/[id]", params: { id } });
  const openNewRecord = () => {
    if (!controller.base) return;
    router.push({ pathname: "/base/[slug]/new", params: { slug: controller.base.slug } });
  };
  const openDesign = () => {
    if (!controller.base) return;
    controller.setActionsOpen(false);
    router.push({ pathname: "/base/[slug]/design", params: { slug: controller.base.slug } });
  };

  return (
    <DrawerScaffold
      title={controller.base?.name ?? t.nodeTypeNames.base}
      refreshing={controller.refreshing}
      onRefresh={controller.refresh}
      headerAction={
        controller.base ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.recordView.openBaseActions}
            hitSlop={mobile.hitSlop}
            style={[styles.moreButton, { backgroundColor: tokens.primaryMuted }]}
            onPress={() => controller.setActionsOpen(true)}
          >
            <MoreHorizontal size={21} color={tokens.foreground} />
          </Pressable>
        ) : undefined
      }
      footer={
        controller.base ? (
          <NativeActionBar>
            <Button
              label={t.recordView.newRecord}
              fullWidth
              leadingIcon={<Plus size={18} color={tokens.primaryForeground} />}
              onPress={openNewRecord}
            />
          </NativeActionBar>
        ) : undefined
      }
    >
      {controller.loading ? <NativeLoadingState label={t.recordView.loadingBase} /> : null}
      {controller.error ? (
        <NativeErrorState
          message={
            controller.findActive && recordFindErrorKey(controller.error)
              ? t.recordFind[recordFindErrorKey(controller.error) ?? "unsupported"]
              : controller.error.message
          }
          onRetry={controller.refresh}
        />
      ) : null}
      {!controller.loading && !controller.error && !controller.base ? (
        <NativeEmptyState
          title={t.recordView.baseNotFoundTitle}
          description={t.recordView.baseNotFoundDescription}
        />
      ) : null}

      {controller.base ? (
        <>
          <BaseViewSelector
            open={controller.viewPickerOpen}
            selectedId={controller.selectedViewId}
            selectedLabel={controller.selectedViewLabel}
            views={controller.views}
            onClose={() => controller.setViewPickerOpen(false)}
            onOpen={() => controller.setViewPickerOpen(true)}
            onSelect={(viewId) => {
              controller.setActiveViewId(viewId);
              controller.setViewPickerOpen(false);
            }}
          />
          {/* Gallery/Calendar/Kanban views are typed on the saved View itself (like
              web's renderer switch in `base-table.tsx`) — the List/Table toggle
              only applies when the View doesn't already dictate a renderer. */}
          {!ownRenderer ? (
            <View style={styles.displayMode}>
              <NativeSegmentedControl<BaseDisplayMode>
                value={controller.displayMode}
                options={[
                  { value: "list" as const, label: t.recordView.listMode, Icon: List },
                  { value: "table" as const, label: t.recordView.tableMode, Icon: Table2 },
                ]}
                onChange={controller.setDisplayMode}
              />
            </View>
          ) : null}
          {controller.findEnabled ? (
            <RecordFindBar
              find={controller.find}
              finding={controller.finding}
              fields={controller.base.fields}
              viewConfig={controller.activeView?.config}
            />
          ) : null}

          <ViewSummaryBar
            summaries={controller.summaries}
            bucket={controller.summaryBucket}
            failed={controller.summaryFailed}
          />

          {viewType === "kanban" ? (
            <BaseKanbanView
              key={controller.selectedViewId}
              base={controller.base}
              activeView={controller.activeView}
              fields={controller.previewFields}
              find={controller.findInput}
              onOpenRecord={openRecord}
            />
          ) : controller.grouping && controller.groups && controller.groups.length > 0 ? (
            <GroupedRecords
              key={controller.selectedViewId}
              baseId={controller.base.id}
              viewId={controller.selectedViewId}
              grouping={controller.grouping}
              groups={controller.groups}
              summaries={controller.summaries}
              find={controller.findInput}
              displayMode={controller.displayMode}
              fields={controller.previewFields}
              onOpenRecord={openRecord}
            />
          ) : viewType === "calendar" ? (
            <BaseCalendarView
              base={controller.base}
              activeView={controller.activeView}
              fields={controller.previewFields}
              onOpenRecord={openRecord}
            />
          ) : controller.records.length === 0 ? (
            controller.loading || controller.error ? null : (
              <NativeEmptyState
                title={controller.findActive ? t.recordFind.empty : t.recordView.noRecords}
              />
            )
          ) : viewType === "gallery" ? (
            <BaseGalleryView
              base={controller.base}
              activeView={controller.activeView}
              fields={controller.previewFields}
              records={controller.records}
              onOpenRecord={openRecord}
            />
          ) : controller.displayMode === "list" ? (
            <BaseRecordList
              records={controller.records}
              total={controller.recordTotal}
              onOpenRecord={openRecord}
            />
          ) : (
            <BaseRecordTable
              fields={controller.previewFields}
              records={controller.records}
              onOpenRecord={openRecord}
            />
          )}

          {/* Boards, groups and the calendar page their own slices —
              `recordsQuery`'s pagination is unrelated to what they show. */}
          {controller.listVisible && controller.recordsQuery.hasNextPage ? (
            <NativeActionBar>
              <Button
                label={t.recordView.loadMoreRecords}
                variant="secondary"
                loading={controller.recordsQuery.isFetchingNextPage}
                fullWidth
                onPress={() => void controller.recordsQuery.fetchNextPage()}
              />
            </NativeActionBar>
          ) : null}
          <BaseActionsSheet
            open={controller.actionsOpen}
            onClose={() => controller.setActionsOpen(false)}
            onEditDesign={openDesign}
          />
        </>
      ) : null}
    </DrawerScaffold>
  );
}

export default function BaseDetailScreen() {
  return (
    <ConnectionGuard>
      <BaseDetailContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  displayMode: { marginBottom: spacing[2] },
  moreButton: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
});
