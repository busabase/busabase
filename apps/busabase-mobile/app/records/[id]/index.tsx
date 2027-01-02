import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChangeRequestVO } from "busabase-contract/types";
import { getChangeRequestTitle, getRecordTitle } from "busabase-core/dashboard/change-request";
import { formatMemberChipLabel } from "busabase-core/dashboard/format";
import { markPeople } from "busabase-core/domains/people/people-in-text";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  ArrowLeft,
  ChevronRight,
  GitPullRequest,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeBottomSheet,
  NativeEmptyState,
  NativeErrorState,
  NativeInlineError,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { RecordReadingFields } from "~/domains/base/components/RecordReadingFields";
import { LinkedRecordsProvider } from "~/domains/base/hooks/use-linked-record-titles";
import { useRecordLayouts } from "~/domains/base/hooks/use-record-layouts";
import { pendingChangeRequestId } from "~/domains/base/utils/change-request-result";
import { collectRelationRecordIds } from "~/domains/base/utils/relation-ids";
import { PeopleInText } from "~/domains/people/components/PersonName";
import { usePeopleCopy } from "~/domains/people/hooks/use-people-copy";
import { CommentsSection } from "~/domains/review/components/CommentsSection";
import { StatusBadge, useStatusLabel } from "~/domains/review/components/StatusBadge";
import { SUBMITTED_BY } from "~/domains/review/utils/submitted-by";
import { ContentTasks } from "~/domains/tasks/components/ContentTasks";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useCurrentWorkspaceScope } from "~/domains/workspace/hooks/use-current-workspace-scope";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { invalidateWorkspaceWrite } from "~/domains/workspace/utils/invalidate-workspace-write";
import { fmt, useI18n } from "~/i18n";
import { formatDate, shortId } from "~/lib/format";
import { mobile, radius } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

/**
 * The record screen shows only the most recent change requests, as web does
 * (#7749): a record's full history can run to thousands of entries, and the
 * whole of it now lives on the record's Activity screen, a page at a time.
 */
const HISTORY_PREVIEW_LIMIT = 5;

function RecordDetailContent() {
  const params = useLocalSearchParams<{ id?: string }>();
  const router = useRouter();
  const tokens = useTokens();
  const { locale, t } = useI18n();
  const statusLabel = useStatusLabel();
  const { nameOf } = usePeopleCopy();
  const buda = useBusabaseOrpc();
  const currentScope = useCurrentWorkspaceScope(buda?.scopeKey);
  const queryClient = useQueryClient();
  const recordId = typeof params.id === "string" ? params.id : "";
  const [actionsSheetOpen, setActionsSheetOpen] = useState(false);
  const [deleteSheetOpen, setDeleteSheetOpen] = useState(false);

  const recordQuery = useQuery(
    buda && recordId
      ? buda.orpc.records.get.queryOptions({ input: { recordId } })
      : { queryKey: ["no-connection", "record", recordId], queryFn: skipToken },
  );
  const recordLayouts = useRecordLayouts(recordQuery.data?.baseId);
  const historyQuery = useQuery(
    buda && recordId
      ? buda.orpc.records.listChangeRequests.queryOptions({
          input: { recordId, limit: HISTORY_PREVIEW_LIMIT },
        })
      : { queryKey: ["no-connection", "record-history", recordId], queryFn: skipToken },
  );
  useMobileQueryRecovery(
    buda && recordId
      ? [
          buda.orpc.records.get.queryOptions({ input: { recordId } }).queryKey,
          buda.orpc.records.listChangeRequests.queryOptions({
            input: { recordId, limit: HISTORY_PREVIEW_LIMIT },
          }).queryKey,
        ]
      : [],
  );

  const record = recordQuery.data ?? null;
  // An older server ignores `limit` and returns the full history; stay bounded anyway.
  const history = ((historyQuery.data as ChangeRequestVO[] | undefined) ?? []).slice(
    0,
    HISTORY_PREVIEW_LIMIT,
  );
  const openActivity = () =>
    router.push({ pathname: "/records/[id]/activity", params: { id: recordId } });

  const deleteMutation = useMutation({
    mutationFn: async ({ workspace, id }: { workspace: NonNullable<typeof buda>; id: string }) =>
      workspace.client.records.changeRequest({
        operation: "delete",
        recordId: id,
        message: t.recordView.deleteRecord,
        submittedBy: SUBMITTED_BY,
      }),
    onSuccess: (outcome, { workspace }) => {
      invalidateWorkspaceWrite(queryClient, workspace, outcome);
      if (currentScope.current !== workspace.scopeKey) return;
      setDeleteSheetOpen(false);
      const reviewId = pendingChangeRequestId(outcome);
      if (reviewId) {
        router.replace({ pathname: "/change-requests/[id]", params: { id: reviewId } });
        return;
      }
      // Already deleted — there is no record to return to and no review page,
      // so leave the detail screen instead of navigating into a dead id.
      router.back();
    },
  });

  const headerLeading = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.recordView.goBack}
      hitSlop={mobile.hitSlop}
      style={[styles.backButton, { backgroundColor: tokens.primaryMuted }]}
      onPress={() => (router.canGoBack() ? router.back() : router.replace("/drawer/records"))}
    >
      <ArrowLeft size={22} color={tokens.foreground} />
    </Pressable>
  );

  if (recordQuery.isLoading) {
    return (
      <DrawerScaffold title={t.recordView.title} headerLeading={headerLeading}>
        <NativeLoadingState label={t.recordView.loading} />
      </DrawerScaffold>
    );
  }

  if (recordQuery.error && !record) {
    return (
      <DrawerScaffold
        title={t.recordView.title}
        subtitle={shortId(recordId)}
        headerLeading={headerLeading}
      >
        <NativeErrorState
          message={recordQuery.error.message}
          onRetry={() => void recordQuery.refetch()}
        />
      </DrawerScaffold>
    );
  }

  if (!record) {
    return (
      <DrawerScaffold
        title={t.recordView.title}
        subtitle={shortId(recordId)}
        headerLeading={headerLeading}
      >
        <NativeEmptyState
          title={t.recordView.notFoundTitle}
          description={t.recordView.notFoundDescription}
        />
      </DrawerScaffold>
    );
  }

  const people = markPeople((user) => formatMemberChipLabel(user, record.createdBy));
  const linkedRecordIds = collectRelationRecordIds([record.headCommit.payload], record.base.fields);

  return (
    <DrawerScaffold
      title={getRecordTitle(record)}
      titleNumberOfLines={2}
      subtitle={`${record.base.name} · ${formatDate(record.updatedAt, locale)}`}
      headerLeading={headerLeading}
      headerAction={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.recordView.openActions}
          hitSlop={mobile.hitSlop}
          style={[styles.moreButton, { backgroundColor: tokens.primaryMuted }]}
          onPress={() => setActionsSheetOpen(true)}
        >
          <MoreHorizontal size={21} color={tokens.foreground} />
        </Pressable>
      }
      footer={
        <NativeActionBar>
          {deleteMutation.error ? (
            <NativeInlineError
              message={deleteMutation.error.message}
              onReset={() => deleteMutation.reset()}
            />
          ) : null}
          <Button
            label={t.recordView.editRecord}
            variant="secondary"
            fullWidth
            leadingIcon={<Pencil size={18} color={tokens.foreground} />}
            onPress={() =>
              router.push({ pathname: "/records/[id]/edit", params: { id: record.id } })
            }
          />
        </NativeActionBar>
      }
    >
      <NativeSection title={t.recordView.statusSection}>
        <NativeRow
          title={statusLabel(record.status)}
          subtitle={
            <PeopleInText
              parts={people.split(
                fmt(t.recordView.commitBy, {
                  commit: shortId(record.headCommitId),
                  name: people.nameOf(record.createdByUser),
                }),
              )}
            />
          }
          last
        />
      </NativeSection>

      <NativeSection title={t.recordView.fieldsSection}>
        <LinkedRecordsProvider ids={linkedRecordIds}>
          <RecordReadingFields
            record={record}
            layouts={recordLayouts.layouts}
            layout={recordLayouts.layout}
            onSelectLayout={recordLayouts.select}
          />
        </LinkedRecordsProvider>
      </NativeSection>

      <NativeSection title={t.recordView.reviewHistorySection}>
        {history.length === 0 ? (
          <NativeRow
            title={t.recordView.noChangeRequests}
            leading={<GitPullRequest size={18} color={tokens.mutedForeground} />}
          />
        ) : (
          history.map((changeRequest) => (
            <NativeRow
              key={changeRequest.id}
              title={getChangeRequestTitle(changeRequest)}
              subtitle={`${nameOf(changeRequest.submittedByUser, changeRequest.submittedBy)} · ${formatDate(changeRequest.updatedAt, locale)}`}
              trailing={<StatusBadge status={changeRequest.status} />}
              onPress={() =>
                router.push({
                  pathname: "/change-requests/[id]",
                  params: { id: changeRequest.id },
                })
              }
            />
          ))
        )}
        <NativeRow
          title={t.recordView.seeAllActivity}
          trailing={<ChevronRight size={18} color={tokens.mutedForeground} />}
          last
          onPress={openActivity}
        />
      </NativeSection>

      <ContentTasks content={{ recordId: record.id, name: getRecordTitle(record) }} />
      <CommentsSection subjectType="record" subjectId={record.id} />

      <NativeBottomSheet
        visible={actionsSheetOpen}
        title={t.recordView.actionsTitle}
        showCloseButton
        onClose={() => setActionsSheetOpen(false)}
        footer={
          <NativeActionBar>
            <Button
              label={t.recordView.createDeleteChangeRequest}
              variant="destructive"
              loading={deleteMutation.isPending}
              fullWidth
              leadingIcon={<Trash2 size={18} color={tokens.destructiveForeground} />}
              onPress={() => {
                setActionsSheetOpen(false);
                setDeleteSheetOpen(true);
              }}
            />
          </NativeActionBar>
        }
      />

      <NativeBottomSheet
        visible={deleteSheetOpen}
        title={t.recordView.deleteConfirmTitle}
        description={t.recordView.deleteConfirmDescription}
        showCloseButton
        onClose={() => setDeleteSheetOpen(false)}
        footer={
          <NativeActionBar>
            {deleteMutation.error ? (
              <NativeInlineError
                message={deleteMutation.error.message}
                onReset={() => deleteMutation.reset()}
              />
            ) : null}
            <Button
              label={t.recordView.createDeleteChangeRequest}
              variant="destructive"
              loading={deleteMutation.isPending}
              fullWidth
              leadingIcon={<Trash2 size={18} color={tokens.destructiveForeground} />}
              onPress={() => {
                if (buda && recordId) deleteMutation.mutate({ workspace: buda, id: recordId });
              }}
            />
            <Button
              label={t.common.cancel}
              variant="ghost"
              disabled={deleteMutation.isPending}
              fullWidth
              onPress={() => setDeleteSheetOpen(false)}
            />
          </NativeActionBar>
        }
      />
    </DrawerScaffold>
  );
}

export default function RecordDetailScreen() {
  return (
    <ConnectionGuard>
      <RecordDetailContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  backButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  moreButton: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
});
