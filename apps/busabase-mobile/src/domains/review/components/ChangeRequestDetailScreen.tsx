import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChangeRequestVO } from "busabase-contract/types";
import { getChangeRequestTitle, getOperationSubject } from "busabase-core/dashboard/change-request";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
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
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { TextInput } from "~/components/ui/TextInput";
import {
  DraftChangesSection,
  DraftReviewSection,
  YourOkBar,
} from "~/domains/tasks/components/DraftReview";
import { useHeldDraftIds } from "~/domains/tasks/hooks/use-held-drafts";
import { useTaskCopy } from "~/domains/tasks/hooks/use-task-copy";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useCurrentWorkspaceScope } from "~/domains/workspace/hooks/use-current-workspace-scope";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { invalidateWorkspaceWrite } from "~/domains/workspace/utils/invalidate-workspace-write";
import { useI18n } from "~/i18n";
import { formatDate, shortId } from "~/lib/format";
import { mobile, radius } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import {
  ChangeRequestOperationsSection,
  ChangeRequestSummarySection,
  ReviewActionBar,
  ReviewHistorySection,
} from "./ChangeRequestDetailSections";
import { CommentsSection } from "./CommentsSection";
import { ReviewerSection } from "./ReviewerSection";

type ReviewVerdict = "approved" | "rejected";

function ChangeRequestDetailContent() {
  const { locale } = useI18n();
  const params = useLocalSearchParams<{ id?: string }>();
  const router = useRouter();
  const tokens = useTokens();
  const buda = useBusabaseOrpc();
  const currentScope = useCurrentWorkspaceScope(buda?.scopeKey);
  const queryClient = useQueryClient();
  const { copy: taskCopy } = useTaskCopy();
  const changeRequestId = typeof params.id === "string" ? params.id : "";
  const [rejectMode, setRejectMode] = useState(false);
  const [discardRejectOpen, setDiscardRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  const crQuery = useQuery(
    buda && changeRequestId
      ? buda.orpc.changeRequests.get.queryOptions({ input: { changeRequestId } })
      : { queryKey: ["no-connection", "change-request", changeRequestId], queryFn: skipToken },
  );
  const changeRequest = (crQuery.data as ChangeRequestVO | undefined) ?? null;
  const heldDraftIds = useHeldDraftIds(changeRequest);
  useMobileQueryRecovery(
    buda && changeRequestId
      ? [buda.orpc.changeRequests.get.queryOptions({ input: { changeRequestId } }).queryKey]
      : [],
  );

  const reviewMutation = useMutation({
    mutationFn: async ({
      workspace,
      ids,
      verdict,
      reason,
    }: {
      workspace: NonNullable<typeof buda>;
      ids: string[];
      verdict: ReviewVerdict;
      reason?: string;
    }) =>
      workspace.client.changeRequests.review({
        changeRequestIds: ids,
        verdict,
        reason,
      }),
    onSuccess: (_outcome, { workspace, verdict }) => {
      invalidateWorkspaceWrite(queryClient, workspace, "reviewed");
      if (currentScope.current !== workspace.scopeKey) return;
      if (verdict === "rejected") {
        setRejectMode(false);
        setRejectReason("");
      }
    },
  });

  const mergeMutation = useMutation({
    mutationFn: async ({ workspace, id }: { workspace: NonNullable<typeof buda>; id: string }) =>
      workspace.client.changeRequests.merge({ changeRequestIds: [id] }),
    onSuccess: (_outcome, { workspace }) => {
      invalidateWorkspaceWrite(queryClient, workspace, "merged");
    },
  });

  const approveMergeMutation = useMutation({
    mutationFn: async ({ workspace, id }: { workspace: NonNullable<typeof buda>; id: string }) => {
      await workspace.client.changeRequests.review({
        changeRequestIds: [id],
        verdict: "approved",
      });
      return workspace.client.changeRequests.merge({ changeRequestIds: [id] });
    },
    onSuccess: (_outcome, { workspace }) => {
      invalidateWorkspaceWrite(queryClient, workspace, "merged");
    },
  });

  const actionError =
    reviewMutation.error?.message ??
    mergeMutation.error?.message ??
    approveMergeMutation.error?.message ??
    null;
  const anyPending =
    reviewMutation.isPending || mergeMutation.isPending || approveMergeMutation.isPending;

  const headerLeading = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Go back"
      hitSlop={mobile.hitSlop}
      style={[styles.backButton, { backgroundColor: tokens.primaryMuted }]}
      onPress={() => (router.canGoBack() ? router.back() : router.replace("/drawer/inbox"))}
    >
      <ArrowLeft size={22} color={tokens.foreground} />
    </Pressable>
  );

  if (crQuery.isLoading) {
    return (
      <DrawerScaffold title="Change Request" headerLeading={headerLeading}>
        <NativeLoadingState label="Loading change request" />
      </DrawerScaffold>
    );
  }

  if (crQuery.error && !changeRequest) {
    return (
      <DrawerScaffold
        title="Change Request"
        subtitle={shortId(changeRequestId)}
        headerLeading={headerLeading}
      >
        <NativeErrorState message={crQuery.error.message} onRetry={() => void crQuery.refetch()} />
      </DrawerScaffold>
    );
  }

  if (!changeRequest) {
    return (
      <DrawerScaffold
        title="Change Request"
        subtitle={shortId(changeRequestId)}
        headerLeading={headerLeading}
      >
        <NativeEmptyState
          title="Change Request not found"
          description="This change request is no longer available."
        />
      </DrawerScaffold>
    );
  }

  // Prepared for somebody's task: only their OK counts, and it is not a review.
  const { task } = changeRequest;
  const isHeld = Boolean(task?.heldFor);
  const yourTaskId = task?.heldForYou ? task.id : null;
  const canReview = changeRequest.status === "in_review" && !isHeld;
  const canMerge = changeRequest.status === "approved" && !isHeld;
  const canSayOk =
    changeRequest.status === "in_review" || changeRequest.status === "changes_requested";
  const operations = [...changeRequest.operations].sort((a, b) => a.position - b.position);
  const scopeName = changeRequest.base?.name ?? changeRequest.node?.name ?? "Node tree";
  const heldTitle =
    heldDraftIds.length > 1
      ? (task?.title ?? scopeName)
      : (changeRequest.base?.name ??
        changeRequest.node?.name ??
        (operations[0] ? getOperationSubject(operations[0]) : scopeName));
  const rejectSheetVisible = rejectMode && !discardRejectOpen;
  const closeRejectSheet = () => {
    if (reviewMutation.isPending) {
      return;
    }
    if (rejectReason.trim()) {
      setDiscardRejectOpen(true);
      return;
    }
    setRejectMode(false);
  };
  const discardRejectReason = () => {
    if (reviewMutation.isPending) {
      return;
    }
    setRejectReason("");
    setRejectMode(false);
    setDiscardRejectOpen(false);
    reviewMutation.reset();
  };
  const footer =
    yourTaskId && canSayOk ? (
      <YourOkBar
        changeRequest={changeRequest}
        onDifferent={() => setRejectMode(true)}
        taskId={yourTaskId}
      />
    ) : canReview || canMerge || actionError ? (
      <ReviewActionBar
        actionError={actionError}
        anyPending={anyPending}
        canMerge={canMerge}
        canReview={canReview}
        onApprove={() => {
          if (buda)
            reviewMutation.mutate({
              workspace: buda,
              ids: [changeRequestId],
              verdict: "approved",
            });
        }}
        onApproveMerge={() => {
          if (buda) approveMergeMutation.mutate({ workspace: buda, id: changeRequestId });
        }}
        onMerge={() => {
          if (buda) mergeMutation.mutate({ workspace: buda, id: changeRequestId });
        }}
        onResetError={() => {
          reviewMutation.reset();
          mergeMutation.reset();
          approveMergeMutation.reset();
        }}
        onRequestChanges={() => setRejectMode(true)}
        approveLoading={reviewMutation.isPending}
        approveMergeLoading={approveMergeMutation.isPending}
        mergeLoading={mergeMutation.isPending}
      />
    ) : undefined;

  return (
    <DrawerScaffold
      title={isHeld ? heldTitle : getChangeRequestTitle(changeRequest)}
      titleNumberOfLines={2}
      subtitle={
        isHeld
          ? formatDate(changeRequest.updatedAt, locale)
          : `${scopeName} · ${formatDate(changeRequest.updatedAt, locale)}`
      }
      headerLeading={headerLeading}
      footer={footer}
    >
      {task ? <DraftReviewSection changeRequest={changeRequest} task={task} /> : null}
      {isHeld ? (
        <DraftChangesSection changeRequest={changeRequest} />
      ) : (
        <>
          <ChangeRequestSummarySection changeRequest={changeRequest} />
          <ReviewerSection changeRequestId={changeRequest.id} />
          <ChangeRequestOperationsSection
            operations={operations}
            onOpenOperation={(operation) =>
              router.push({
                pathname: "/change-requests/[id]/operations/[operationId]",
                params: { id: changeRequest.id, operationId: operation.id },
              })
            }
          />
          <ReviewHistorySection changeRequest={changeRequest} />
        </>
      )}
      <CommentsSection subjectType="change_request" subjectId={changeRequest.id} />
      <NativeBottomSheet
        visible={rejectSheetVisible}
        title={isHeld ? taskCopy.different : "Request changes"}
        showCloseButton
        onClose={closeRejectSheet}
        footer={
          <NativeActionBar>
            {reviewMutation.error ? (
              <NativeInlineError
                message={reviewMutation.error.message}
                onReset={() => reviewMutation.reset()}
              />
            ) : null}
            <Button
              label={isHeld ? taskCopy.sendBack : "Send back for changes"}
              variant={isHeld ? "primary" : "destructive"}
              loading={reviewMutation.isPending}
              disabled={reviewMutation.isPending || (isHeld && !rejectReason.trim())}
              fullWidth
              onPress={() => {
                if (!buda) return;
                reviewMutation.mutate({
                  workspace: buda,
                  ids: isHeld ? heldDraftIds : [changeRequestId],
                  verdict: "rejected",
                  reason: rejectReason.trim() || undefined,
                });
              }}
            />
          </NativeActionBar>
        }
      >
        <TextInput
          label={isHeld ? taskCopy.toAgentPlaceholder : "What should change?"}
          value={rejectReason}
          multiline
          style={styles.reasonInput}
          textAlignVertical="top"
          placeholder="Describe the revision the agent should make"
          onChangeText={setRejectReason}
        />
      </NativeBottomSheet>
      <NativeBottomSheet
        visible={discardRejectOpen}
        title="Discard request?"
        description="This closes the request changes sheet and removes the unsent reason."
        showCloseButton
        onClose={() => setDiscardRejectOpen(false)}
        footer={
          <NativeActionBar>
            <Button
              label="Discard reason"
              variant="destructive"
              disabled={reviewMutation.isPending}
              fullWidth
              onPress={discardRejectReason}
            />
            <Button
              label="Keep editing"
              variant="ghost"
              disabled={reviewMutation.isPending}
              fullWidth
              onPress={() => setDiscardRejectOpen(false)}
            />
          </NativeActionBar>
        }
      />
    </DrawerScaffold>
  );
}

export default function ChangeRequestDetailScreen() {
  return (
    <ConnectionGuard>
      <ChangeRequestDetailContent />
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
  reasonInput: { minHeight: 94, paddingTop: 12 },
});
