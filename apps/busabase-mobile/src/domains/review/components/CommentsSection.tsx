import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import type { CommentMentionVO, CommentSubjectType, CommentVO } from "busabase-contract/types";
import { normalizeAgentTargets } from "busabase-core/domains/agents/utils/agent-targets";
import {
  applyMentionPick,
  type DraftCommentMention,
  findMentionQuery,
  groupCommentDiscussions,
  newCommentIdempotencyKey,
  reanchorMentions,
  trimmedSubmission,
} from "busabase-core/logic/comment-mentions";
import { Bot, CheckCircle2, MessageCircle, Send, UserRound } from "lucide-react-native";
import { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeBottomSheet,
  NativeInlineError,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { TextInput } from "~/components/ui/TextInput";
import { fmt, useI18n } from "~/i18n";
import { formatDate } from "~/lib/format";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

interface CommentsSectionProps {
  subjectType: CommentSubjectType;
  subjectId: string;
}

interface MentionCandidate {
  type: "member" | "agent";
  id: string;
  label: string;
  hint?: string | null;
}

/** What the open composer will do when it is sent. */
type ComposerTarget =
  | { kind: "new" }
  | { kind: "reply"; rootCommentId: string }
  | { kind: "edit"; comment: CommentVO };

const authorName = (comment: CommentVO) =>
  comment.author?.name?.trim() || comment.author?.email?.trim() || comment.authorId;

export function CommentsSection({ subjectType, subjectId }: CommentsSectionProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState<DraftCommentMention[]>([]);
  const [caret, setCaret] = useState(0);
  const [composerOpen, setComposerOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [target, setTarget] = useState<ComposerTarget>({ kind: "new" });
  const [deleting, setDeleting] = useState<CommentVO | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  // The same text sent again is a retry and keeps its key; changed text is not.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  const commentsQuery = useQuery(
    buda
      ? buda.orpc.comments.list.queryOptions({ input: { subjectType, subjectId } })
      : { queryKey: ["no-connection", "comments", subjectType, subjectId], queryFn: skipToken },
  );
  const comments = useMemo(() => commentsQuery.data ?? [], [commentsQuery.data]);
  const discussions = useMemo(() => groupCommentDiscussions(comments), [comments]);
  const openDiscussions = discussions.filter(({ root }) => !root.resolvedAt);
  const resolvedDiscussions = discussions.filter(({ root }) => root.resolvedAt);
  // A server from before node comments refuses the subject itself.
  const needsServerUpdate =
    subjectType === "node" &&
    (commentsQuery.error as { code?: string } | null)?.code === "BAD_REQUEST";

  const mentionQuery = findMentionQuery(body, caret);

  // Only probed once the user actually types `@`. On a phone this also means a
  // read-only browse of a thread never asks the server about agents at all.
  const catalogQuery = useQuery(
    buda && composerOpen && mentionQuery && target.kind !== "edit"
      ? { ...buda.orpc.agents.catalog.queryOptions(), retry: false }
      : { queryKey: ["no-connection", "agents", "catalog"], queryFn: skipToken },
  );

  // Everyone who can open this content. An older server has no such route, and
  // then the people already in the thread are what this app knows.
  const peopleQuery = useQuery(
    buda && composerOpen && mentionQuery
      ? {
          ...buda.orpc.comments.mentionable.queryOptions({ input: { subjectType, subjectId } }),
          retry: (count: number, error: unknown) => !isMissingRouteError(error) && count < 1,
        }
      : {
          queryKey: ["no-connection", "comments", subjectType, subjectId, "mentionable"],
          queryFn: skipToken,
        },
  );

  const candidates = useMemo<MentionCandidate[]>(() => {
    const people = new Map<string, MentionCandidate>();
    const known =
      peopleQuery.data?.map((user) => ({ id: user.id, user })) ??
      comments.map((comment) => ({ id: comment.authorId, user: comment.author }));
    for (const { id, user } of known) {
      if (people.has(id)) continue;
      people.set(id, {
        type: "member",
        id,
        label: user?.name?.trim() || user?.email?.trim() || id,
        hint: user?.email ?? null,
      });
    }
    const agents = normalizeAgentTargets((catalogQuery.data ?? []) as AgentCatalogEntryVO[]).map(
      (target) => ({
        type: "agent" as const,
        id: target.slug,
        label: target.name,
        hint: target.connectorName ?? null,
      }),
    );
    return [...agents, ...people.values()];
  }, [catalogQuery.data, comments, peopleQuery.data]);

  const filteredCandidates = useMemo(() => {
    if (!mentionQuery) return [];
    const needle = mentionQuery.query.trim().toLowerCase();
    const usedAgentIds = mentions.filter((m) => m.type === "agent").map((m) => m.id);
    return candidates
      .filter((candidate) => !(candidate.type === "agent" && usedAgentIds.includes(candidate.id)))
      .filter(
        (candidate) =>
          needle.length === 0 ||
          candidate.label.toLowerCase().includes(needle) ||
          candidate.id.toLowerCase().includes(needle),
      )
      .slice(0, 6);
  }, [candidates, mentionQuery, mentions]);

  const postMutation = useMutation({
    mutationFn: async () => {
      if (!buda) throw new Error("Not connected");
      // Same shared arithmetic the web composer uses, so a mention posted from
      // a phone lands on exactly the offsets a mention posted from the browser
      // would — that parity is the whole point of sharing these helpers.
      const submission = trimmedSubmission(body, mentions);
      if (target.kind === "edit") {
        return buda.client.comments.update({ commentId: target.comment.id, ...submission });
      }
      const replyToCommentId = target.kind === "reply" ? target.rootCommentId : undefined;
      const content = JSON.stringify([replyToCommentId ?? null, submission]);
      if (attempt.current?.content !== content) {
        attempt.current = { content, key: newCommentIdempotencyKey() };
      }
      return buda.client.comments.create({
        subjectType,
        subjectId,
        body: submission.body,
        mentions: submission.mentions,
        replyToCommentId,
        idempotencyKey: attempt.current.key,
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

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: buda?.orpc.comments.list.key({ input: { subjectType, subjectId } }),
    });

  const clearComposer = () => {
    setBody("");
    setMentions([]);
    setCaret(0);
    setComposerOpen(false);
    setDiscardOpen(false);
  };

  const openComposer = (next: ComposerTarget) => {
    postMutation.reset();
    setTarget(next);
    const editing = next.kind === "edit" ? next.comment : null;
    setBody(editing?.body ?? "");
    setCaret(editing?.body.length ?? 0);
    setMentions(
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

  const changeBody = (next: string) => {
    setBody(next);
    setMentions((current) => reanchorMentions(next, current));
  };

  const pickCandidate = (candidate: MentionCandidate) => {
    if (!mentionQuery) return;
    const applied = applyMentionPick(body, mentions, mentionQuery, candidate);
    setBody(applied.body);
    setMentions(applied.mentions);
    setCaret(applied.caret);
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
      disabled={actionMutation.isPending}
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
          title={authorName(comment)}
          meta={[
            comment.via ? fmt(t.recordView.via, { client: comment.via }) : null,
            formatDate(comment.createdAt),
            comment.editedAt ? t.recordView.edited : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <Text style={[typography.body, { color: tokens.foreground }]}>
            {renderMentions(comment.body, comment.mentions, tokens.ai.text, tokens.primary)}
          </Text>
          <AgentMentionStatus mentions={comment.mentions} color={tokens.ai.text} />
          {allowed ? (
            <View style={styles.actions}>
              {renderAction(t.recordView.reply, () =>
                openComposer({ kind: "reply", rootCommentId }),
              )}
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
        <TextInput
          accessibilityLabel={t.recordView.commentLabel}
          value={body}
          multiline
          style={styles.input}
          textAlignVertical="top"
          placeholder={t.recordView.commentPlaceholder}
          onChangeText={changeBody}
          onSelectionChange={(event) => setCaret(event.nativeEvent.selection.end)}
        />
        {mentionQuery ? (
          <View
            style={[styles.picker, { borderColor: tokens.border, backgroundColor: tokens.card }]}
          >
            {filteredCandidates.length === 0 ? (
              <Text
                style={[typography.small, styles.pickerEmpty, { color: tokens.mutedForeground }]}
              >
                {peopleQuery.isLoading || catalogQuery.isLoading
                  ? t.recordView.loadingAgents
                  : t.recordView.noMatchingMentions}
              </Text>
            ) : (
              filteredCandidates.map((candidate) => (
                <Pressable
                  accessibilityRole="button"
                  key={`${candidate.type}:${candidate.id}`}
                  onPress={() => pickCandidate(candidate)}
                  style={styles.pickerRow}
                >
                  {candidate.type === "agent" ? (
                    <Bot size={16} color={tokens.ai.text} />
                  ) : (
                    <UserRound size={16} color={tokens.mutedForeground} />
                  )}
                  <Text style={[typography.body, styles.pickerLabel, { color: tokens.foreground }]}>
                    {candidate.label}
                  </Text>
                  {candidate.hint ? (
                    <Text style={[typography.small, { color: tokens.mutedForeground }]}>
                      {candidate.hint}
                    </Text>
                  ) : null}
                </Pressable>
              ))
            )}
          </View>
        ) : null}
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
        description={deleting?.body}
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
  input: { minHeight: 80, paddingTop: 12 },
  picker: {
    marginTop: spacing[2],
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  pickerEmpty: { paddingHorizontal: spacing[3], paddingVertical: spacing[2] },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
  },
  pickerLabel: { flex: 1 },
  status: { marginTop: spacing[1] },
});

/**
 * Render chips from the persisted spans, never from a regex over the text.
 *
 * Web and mobile must produce the same chips for the same comment; they can only
 * do that by reading the same structured spans instead of each re-deriving
 * targets from prose with their own copy of a pattern (which is exactly what the
 * two `@ai` regexes that used to live in this file were).
 */
function renderMentions(
  body: string,
  mentions: readonly CommentMentionVO[],
  agentColor: string,
  memberColor: string,
) {
  const ordered = [...mentions].sort((a, b) => a.start - b.start);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const mention of ordered) {
    if (mention.start < cursor || mention.end > body.length) continue;
    if (mention.start > cursor) parts.push(body.slice(cursor, mention.start));
    parts.push(
      <Text
        key={mention.id}
        style={{
          color: mention.type === "agent" ? agentColor : memberColor,
          fontWeight: "600",
        }}
      >
        {body.slice(mention.start, mention.end)}
      </Text>,
    );
    cursor = mention.end;
  }
  if (cursor < body.length) parts.push(body.slice(cursor));
  return parts;
}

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
          {mention.dispatchStatus === "failed"
            ? `${mention.label} couldn't start — ${mention.error ?? "no reason reported"}`
            : mention.dispatchStatus === "queued"
              ? `Starting ${mention.label}…`
              : `${mention.label} was asked to help.`}
        </Text>
      ))}
    </View>
  );
}
