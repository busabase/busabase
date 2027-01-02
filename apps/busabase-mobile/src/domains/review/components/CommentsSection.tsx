import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MAX_TASK_TITLE_CHARS } from "busabase-contract/domains/tasks/types";
import type { CommentMentionVO, CommentSubjectType, CommentVO } from "busabase-contract/types";
import { toTaskWords } from "busabase-core/domains/tasks/utils/task-words";
import {
  attemptKey,
  groupCommentDiscussions,
  newCommentIdempotencyKey,
  type SendAttempt,
  trimmedSubmission,
} from "busabase-core/logic/comment-mentions";
import { CheckCircle2, MessageCircle, Send } from "lucide-react-native";
import { markdownOneLine } from "openlib/utils/markdown-preview";
import { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeBottomSheet,
  NativeInlineError,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { RichText } from "~/components/RichText";
import { Button } from "~/components/ui/Button";
import { IdentityLink, PersonName } from "~/domains/people/components/PersonName";
import { useWaitingCopy } from "~/domains/waiting/hooks/use-waiting";
import { fmt, useI18n } from "~/i18n";
import { formatDate } from "~/lib/format";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useComments } from "../hooks/use-comments";
import { useMentionDraft } from "../hooks/use-mention-draft";
import { MentionInput } from "./MentionInput";

interface CommentsSectionProps {
  subjectType: CommentSubjectType;
  subjectId: string;
}

/** What the open composer will do when it is sent. */
type ComposerTarget =
  | { kind: "new" }
  | { kind: "reply"; rootCommentId: string }
  | { kind: "edit"; comment: CommentVO };

export function CommentsSection({ subjectType, subjectId }: CommentsSectionProps) {
  const tokens = useTokens();
  const { locale, t } = useI18n();
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const [composerOpen, setComposerOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [target, setTarget] = useState<ComposerTarget>({ kind: "new" });
  const [deleting, setDeleting] = useState<CommentVO | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  // The same text sent again is a retry and keeps its key; changed text is not.
  const attempt = useRef<SendAttempt["current"]>(null);

  const commentsQuery = useComments(subjectType, subjectId);
  const comments = useMemo(() => commentsQuery.data ?? [], [commentsQuery.data]);
  const discussions = useMemo(() => groupCommentDiscussions(comments), [comments]);
  const openDiscussions = discussions.filter(({ root }) => !root.resolvedAt);
  const resolvedDiscussions = discussions.filter(({ root }) => root.resolvedAt);
  // A server from before node comments refuses the subject itself.
  const needsServerUpdate =
    subjectType === "node" &&
    (commentsQuery.error as { code?: string } | null)?.code === "BAD_REQUEST";

  const knownPeople = useMemo(
    () => comments.map((comment) => ({ id: comment.authorId, user: comment.author })),
    [comments],
  );
  const draft = useMentionDraft({
    isWriting: composerOpen,
    knownPeople,
    subjectId,
    subjectType,
    withAgents: target.kind !== "edit",
  });
  const { body } = draft;

  const postMutation = useMutation({
    mutationFn: async () => {
      if (!buda) throw new Error("Not connected");
      // Same shared arithmetic the web composer uses, so a mention posted from
      // a phone lands on exactly the offsets a mention posted from the browser
      // would — that parity is the whole point of sharing these helpers.
      const submission = trimmedSubmission(body, draft.mentions);
      if (target.kind === "edit") {
        return buda.client.comments.update({ commentId: target.comment.id, ...submission });
      }
      const replyToCommentId = target.kind === "reply" ? target.rootCommentId : undefined;
      return buda.client.comments.create({
        subjectType,
        subjectId,
        body: submission.body,
        mentions: submission.mentions,
        replyToCommentId,
        idempotencyKey: attemptKey(attempt, [replyToCommentId ?? null, submission]),
      });
    },
    onSuccess: () => {
      attempt.current = null;
      clearComposer();
      void refresh();
    },
  });

  const actionMutation = useMutation({
    mutationFn: async (input: { action: "resolve" | "reopen" | "delete"; commentId: string }) => {
      if (!buda) throw new Error("Not connected");
      await buda.client.comments[input.action]({ commentId: input.commentId });
    },
    onSuccess: () => {
      setDeleting(null);
      void refresh();
    },
  });

  const { copy: waitingCopy, whyFailed } = useWaitingCopy();
  /** A comment that waits for the reader, dealt with in one press. */
  const answerMutation = useMutation({
    mutationFn: async ({
      act,
      comment: { body: asked, id, mentions },
      rootCommentId,
    }: {
      act: "got-it" | "take";
      comment: CommentVO;
      rootCommentId: string;
    }) => {
      if (!buda) throw new Error("Not connected");
      if (act === "got-it") {
        await buda.client.comments.create({
          body: waitingCopy.gotIt,
          idempotencyKey: newCommentIdempotencyKey(),
          replyToCommentId: rootCommentId,
          subjectId,
          subjectType,
        });
        return;
      }
      const words = toTaskWords(asked, mentions ?? []);
      await buda.client.tasks.create({
        // Pressed twice, it is still one task.
        idempotencyKey: `take-${id}`,
        sourceCommentId: id,
        tasks: [
          {
            assignee: "me",
            brief: words?.why ? { why: words.why } : {},
            title: words?.title ?? asked.trim().slice(0, MAX_TASK_TITLE_CHARS),
          },
        ],
      });
    },
    onSuccess: () => {
      void refresh();
      void queryClient.invalidateQueries({ queryKey: buda?.orpc.tasks.key() });
    },
  });

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: buda?.orpc.comments.list.key({ input: { subjectType, subjectId } }),
      }),
      queryClient.invalidateQueries({ queryKey: buda?.orpc.waiting.key() }),
    ]);

  const clearComposer = () => {
    draft.start();
    setComposerOpen(false);
    setDiscardOpen(false);
  };

  const openComposer = (next: ComposerTarget) => {
    postMutation.reset();
    setTarget(next);
    const editing = next.kind === "edit" ? next.comment : null;
    draft.start(
      editing?.body,
      (editing?.mentions ?? []).map((mention) => ({
        type: mention.type,
        id: mention.targetId,
        start: mention.start,
        end: mention.end,
        label: (editing?.body ?? "").slice(mention.start, mention.end),
      })),
    );
    setComposerOpen(true);
  };

  const submit = () => {
    if (body.trim()) postMutation.mutate();
  };

  const closeComposer = () => {
    if (postMutation.isPending) {
      return;
    }
    const saved = target.kind === "edit" ? target.comment.body : "";
    if (body.trim() && body !== saved) {
      setDiscardOpen(true);
      return;
    }
    setComposerOpen(false);
  };

  const discardComment = () => {
    if (postMutation.isPending) {
      return;
    }
    clearComposer();
    postMutation.reset();
  };

  const renderAction = (label: string, onPress: () => void, destructive = false) => (
    <Pressable
      accessibilityRole="button"
      disabled={actionMutation.isPending || answerMutation.isPending}
      hitSlop={mobile.hitSlop}
      key={label}
      onPress={onPress}
      style={styles.action}
    >
      <Text
        style={[
          typography.small,
          { color: destructive ? tokens.destructive : tokens.mutedForeground },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const renderComment = (comment: CommentVO, rootCommentId: string) => {
    const isRoot = comment.id === rootCommentId;
    const indent = isRoot ? undefined : [styles.reply, { borderColor: tokens.border }];
    if (comment.deletedAt) {
      return (
        <View key={comment.id} style={indent}>
          <NativeRow title={t.recordView.deletedComment} />
        </View>
      );
    }
    // Absent on a server from before replies existed, which would file a reply
    // as a separate comment. Offer nothing there that it cannot do.
    const allowed = comment.permissions;
    return (
      <View key={comment.id} style={indent}>
        <NativeRow
          title={<PersonName fallbackId={comment.authorId} user={comment.author} />}
          meta={[
            comment.via ? fmt(t.recordView.via, { client: comment.via }) : null,
            formatDate(comment.createdAt, locale),
            comment.editedAt ? t.recordView.edited : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <RichText mentions={comment.mentions}>{comment.body}</RichText>
          <AgentMentionStatus mentions={comment.mentions} color={tokens.ai.text} />
          {allowed ? (
            <View style={styles.actions}>
              {renderAction(t.recordView.reply, () =>
                openComposer({ kind: "reply", rootCommentId }),
              )}
              {comment.waitsForYou
                ? renderAction(waitingCopy.gotIt, () =>
                    answerMutation.mutate({ act: "got-it", comment, rootCommentId }),
                  )
                : null}
              {comment.waitsForYou && (subjectType === "node" || subjectType === "record")
                ? renderAction(waitingCopy.take, () =>
                    answerMutation.mutate({ act: "take", comment, rootCommentId }),
                  )
                : null}
              {isRoot && !comment.resolvedAt && allowed.resolve
                ? renderAction(t.recordView.resolve, () =>
                    actionMutation.mutate({ action: "resolve", commentId: comment.id }),
                  )
                : null}
              {isRoot && comment.resolvedAt && allowed.reopen
                ? renderAction(t.recordView.reopen, () =>
                    actionMutation.mutate({ action: "reopen", commentId: comment.id }),
                  )
                : null}
              {allowed.edit
                ? renderAction(t.common.edit, () => openComposer({ kind: "edit", comment }))
                : null}
              {allowed.delete
                ? renderAction(t.recordView.deleteComment, () => setDeleting(comment), true)
                : null}
            </View>
          ) : null}
        </NativeRow>
      </View>
    );
  };

  const renderDiscussion = ({ replies, root }: (typeof discussions)[number]) =>
    [root, ...replies].map((comment) => renderComment(comment, root.id));

  const composerTitle =
    target.kind === "edit"
      ? t.recordView.editComment
      : target.kind === "reply"
        ? t.recordView.replyTitle
        : t.recordView.addComment;

  if (needsServerUpdate) {
    return (
      <NativeSection title={t.recordView.commentsSection}>
        <NativeRow
          title={t.recordView.commentsNeedUpdate}
          subtitle={t.recordView.commentsNeedUpdateHint}
          subtitleLines={0}
          leading={<MessageCircle size={18} color={tokens.mutedForeground} />}
          last
        />
      </NativeSection>
    );
  }

  return (
    <>
      <NativeSection title={t.recordView.commentsSection} caption={`${comments.length}`}>
        {commentsQuery.isLoading ? (
          <NativeRow
            title={t.recordView.loadingComments}
            leading={<MessageCircle size={18} color={tokens.mutedForeground} />}
          />
        ) : commentsQuery.isError && comments.length === 0 ? (
          <NativeRow
            title={t.recordView.commentsFailed}
            meta={t.common.retry}
            onPress={() => void commentsQuery.refetch()}
          />
        ) : comments.length === 0 ? (
          <NativeRow
            title={t.recordView.noComments}
            leading={<MessageCircle size={18} color={tokens.mutedForeground} />}
          />
        ) : (
          <>
            {openDiscussions.map(renderDiscussion)}
            {resolvedDiscussions.length > 0 ? (
              <NativeRow
                title={fmt(t.recordView.resolvedCount, {
                  count: String(resolvedDiscussions.length),
                })}
                leading={<CheckCircle2 size={18} color={tokens.mutedForeground} />}
                onPress={() => setShowResolved((current) => !current)}
              />
            ) : null}
            {showResolved ? resolvedDiscussions.map(renderDiscussion) : null}
          </>
        )}
        {answerMutation.error ? (
          <NativeInlineError
            message={whyFailed(answerMutation.error, waitingCopy.failed)}
            onReset={() => answerMutation.reset()}
          />
        ) : null}
        {actionMutation.error && !deleting ? (
          <NativeInlineError
            message={actionMutation.error.message}
            onReset={() => actionMutation.reset()}
          />
        ) : null}
        <NativeRow
          title={t.recordView.addComment}
          leading={<MessageCircle size={18} color={tokens.mutedForeground} />}
          onPress={() => openComposer({ kind: "new" })}
          last
        />
      </NativeSection>

      <NativeBottomSheet
        visible={composerOpen && !discardOpen}
        title={composerTitle}
        showCloseButton
        onClose={closeComposer}
        footer={
          <NativeActionBar>
            {postMutation.error ? (
              <NativeInlineError
                message={postMutation.error.message}
                onReset={() => postMutation.reset()}
              />
            ) : null}
            <Button
              label={target.kind === "edit" ? t.recordView.saveComment : t.recordView.postComment}
              leadingIcon={<Send size={18} color={tokens.primaryForeground} />}
              loading={postMutation.isPending}
              disabled={postMutation.isPending || body.trim().length === 0}
              fullWidth
              onPress={submit}
            />
            <Button
              label={t.common.cancel}
              variant="ghost"
              disabled={postMutation.isPending}
              fullWidth
              onPress={closeComposer}
            />
          </NativeActionBar>
        }
      >
        <MentionInput
          draft={draft}
          label={t.recordView.commentLabel}
          placeholder={t.recordView.commentPlaceholder}
        />
      </NativeBottomSheet>
      <NativeBottomSheet
        visible={discardOpen}
        title={t.recordView.discardCommentTitle}
        description={t.recordView.discardCommentDescription}
        showCloseButton
        onClose={() => setDiscardOpen(false)}
        footer={
          <NativeActionBar>
            <Button
              label={t.recordView.discardComment}
              variant="destructive"
              disabled={postMutation.isPending}
              fullWidth
              onPress={discardComment}
            />
            <Button
              label={t.recordView.keepEditing}
              variant="ghost"
              disabled={postMutation.isPending}
              fullWidth
              onPress={() => setDiscardOpen(false)}
            />
          </NativeActionBar>
        }
      />
      <NativeBottomSheet
        visible={deleting !== null}
        title={t.recordView.deleteCommentTitle}
        description={deleting ? markdownOneLine(deleting.body) : undefined}
        showCloseButton
        onClose={() => setDeleting(null)}
        footer={
          <NativeActionBar>
            {actionMutation.error ? (
              <NativeInlineError
                message={actionMutation.error.message}
                onReset={() => actionMutation.reset()}
              />
            ) : null}
            <Button
              label={t.recordView.deleteComment}
              variant="destructive"
              loading={actionMutation.isPending}
              disabled={actionMutation.isPending}
              fullWidth
              onPress={() => {
                if (deleting) actionMutation.mutate({ action: "delete", commentId: deleting.id });
              }}
            />
            <Button
              label={t.common.cancel}
              variant="ghost"
              disabled={actionMutation.isPending}
              fullWidth
              onPress={() => setDeleting(null)}
            />
          </NativeActionBar>
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  action: { paddingVertical: spacing[1] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing[4], marginTop: spacing[1] },
  reply: { borderLeftWidth: 2, marginLeft: spacing[4] },
  status: { marginTop: spacing[1] },
});

/** Mirrors the web status strip: an agent mention always shows what happened to it. */
function AgentMentionStatus({
  mentions,
  color,
}: {
  mentions: readonly CommentMentionVO[];
  color: string;
}) {
  const tokens = useTokens();
  const agentMentions = mentions.filter((mention) => mention.type === "agent");
  if (agentMentions.length === 0) return null;
  return (
    <View style={styles.status}>
      {agentMentions.map((mention) => (
        <Text
          key={mention.id}
          style={[
            typography.small,
            { color: mention.dispatchStatus === "failed" ? tokens.destructive : color },
          ]}
        >
          {mention.dispatchStatus === "queued" ? "Starting " : null}
          <IdentityLink who={{ agent: { name: mention.label, slug: mention.targetId } }}>
            {mention.label}
          </IdentityLink>
          {mention.dispatchStatus === "failed"
            ? ` couldn't start — ${mention.error ?? "no reason reported"}`
            : mention.dispatchStatus === "queued"
              ? "…"
              : " was asked to help."}
        </Text>
      ))}
    </View>
  );
}
