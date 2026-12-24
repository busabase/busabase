import { useLocalSearchParams, useRouter } from "expo-router";
import { List, MoreHorizontal, Plus, Table2 } from "lucide-react-native";
import { Pressable, StyleSheet } from "react-native";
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
import { mobile, radius } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { type BaseDisplayMode, useBaseDetailController } from "../hooks/use-base-detail-controller";
import { BaseActionsSheet } from "./BaseActionsSheet";
import { BaseCalendarView } from "./BaseCalendarView";
import { BaseGalleryView } from "./BaseGalleryView";
import { BaseRecordList } from "./BaseRecordList";
import { BaseRecordTable } from "./BaseRecordTable";
import { BaseViewSelector } from "./BaseViewSelector";

function BaseDetailContent() {
  const params = useLocalSearchParams<{ slug?: string }>();
  const slug = typeof params.slug === "string" ? params.slug : "";
  const router = useRouter();
  const tokens = useTokens();
  const controller = useBaseDetailController(slug);
  const { t } = useI18n();
  const viewType = controller.activeView?.type ?? "table";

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
      title={controller.base?.name ?? "Base"}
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
        <NativeErrorState message={controller.error.message} onRetry={controller.refresh} />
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
          {/* Gallery/Calendar views are typed on the saved View itself (like web's
              renderer switch in `base-table.tsx`) — the List/Table toggle only
              applies when the View doesn't already dictate a renderer. */}
          {viewType !== "gallery" && viewType !== "calendar" ? (
            <NativeSegmentedControl<BaseDisplayMode>
              value={controller.displayMode}
              options={[
                { value: "list" as const, label: t.recordView.listMode, Icon: List },
                { value: "table" as const, label: t.recordView.tableMode, Icon: Table2 },
              ]}
              onChange={controller.setDisplayMode}
            />
          ) : null}

          {viewType === "calendar" ? (
            <BaseCalendarView
              base={controller.base}
              activeView={controller.activeView}
              fields={controller.previewFields}
              onOpenRecord={openRecord}
            />
          ) : controller.records.length === 0 ? (
            <NativeEmptyState title={t.recordView.noRecords} />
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

          {/* Calendar drains its own month-scoped query independently —
              `recordsQuery`'s pagination is unrelated to what it's showing. */}
          {viewType !== "calendar" && controller.recordsQuery.hasNextPage ? (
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
  moreButton: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
});
