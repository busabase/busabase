import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_TASK_TITLE_CHARS } from "busabase-contract/domains/tasks/types";
import type {
  CommentMentionVO,
  CommentSubjectType,
  CommentVO,
  UserRefVO,
} from "busabase-contract/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  MoreHorizontal,
  Reply,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { waitingMessages } from "../../../i18n/waiting";
import {
  attemptKey,
  type CommentDiscussion,
  groupCommentDiscussions,
  type SendAttempt,
} from "../../../logic/comment-mentions";
import { AgentLink } from "../../people/components/agent-name";
import { PeopleInText, PersonFace, PersonName } from "../../people/components/person-name";
import { markPeople } from "../../people/utils/people-in-text";
import { toTaskWords } from "../../tasks/utils/task-words";
import { type CommentsClient, commentsOn } from "../helpers/comments-client";
import { formatFullTime, formatMoment, formatUserRefLabel } from "../helpers/format";
import { useDashboardOrpc } from "../orpc-context";
import { CommentComposer, type CommentSubmission } from "./comment-composer";
import { RichText } from "./rich-text";
import { ShimmerSkeleton as Skeleton } from "./shimmer-skeleton";
import { openAgentChatTab } from "./side-panel-sources";

export const getAuthorInitials = (authorId: string) => {
  const clean = authorId.replace(/[^a-zA-Z0-9]+/g, " ").trim();
  if (!clean) {
    return "?";
  }
  const parts = clean.split(/\s+/);
  return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : clean.slice(0, 2)).toUpperCase();
};

export function CommentAvatar({ ai, authorId }: { ai?: boolean; authorId: string }) {
  return (
    <div
      className={`flex size-7 shrink-0 items-center justify-center rounded-full font-medium text-[11px] ${
        ai ? "bg-ai/17 text-ai-strong dark:text-ai-soft" : "bg-muted text-muted-foreground"
      }`}
    >
      {ai ? <Sparkles size={13} /> : getAuthorInitials(authorId)}
    </div>
  );
}

/**
 * Lifecycle of the agent mentions on one comment.
 *
 * A mention that is never reflected anywhere is the failure this whole feature
 * exists to end, so every agent mention shows *some* state: starting, started
 * (with a way into the conversation), or a named reason it could not start.
 * Once linked, running/done/failed belongs to the session itself — this strip
 * only owns the handoff.
 */
export function AgentMentionStatus({ mentions }: { mentions: readonly CommentMentionVO[] }) {
  const messages = useCoreI18n();
  const agentMentions = mentions.filter((mention) => mention.type === "agent");
  if (agentMentions.length === 0) return null;

  return (
    <div className="mt-1.5 flex flex-col gap-1">
      {agentMentions.map((mention) => {
        if (mention.dispatchStatus === "failed") {
          return (
            <span
              className="inline-flex items-center gap-1 text-[11px] text-rejected-strong"
              key={mention.id}
            >
              <AlertTriangle className="shrink-0" size={11} />
              <AgentSentence
                mention={mention}
                reason={mention.error ?? messages.comments.mentionFailedUnknown}
                words={messages.comments.mentionFailed}
              />
            </span>
          );
        }
        return (
          <span
            className="inline-flex items-center gap-1 text-[11px] text-ai-strong dark:text-ai-soft"
            key={mention.id}
          >
            <Bot size={11} />
            <AgentSentence
              mention={mention}
              words={
                mention.dispatchStatus === "queued"
                  ? messages.comments.mentionQueued
                  : messages.comments.mentionLinked
              }
            />
            {mention.sessionId ? (
              <button
                className="underline underline-offset-2 hover:no-underline"
                onClick={() =>
                  openAgentChatTab(mention.targetId, mention.label, {
                    sessionId: mention.sessionId ?? undefined,
                  })
                }
                type="button"
              >
                {messages.comments.mentionOpenSession}
              </button>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

/** What happened to an agent that was asked, with its card behind its name. */
function AgentSentence({
  mention: { label, targetId },
  reason = "",
  words,
}: {
  mention: CommentMentionVO;
  reason?: string;
  words: string;
}) {
  const [before, after = ""] = words.split("{agent}");
  return (
    <span>
      {fmt(before, { reason })}
      <AgentLink
        agent={{ name: label, slug: targetId }}
        className="underline-offset-2 [a&]:hover:underline"
      />
      {fmt(after, { reason })}
    </span>
  );
}

export type ThreadAction = "resolve" | "reopen" | "delete";

/** What can be done with a comment that waits for the reader, other than writing an answer. */
export type WaitingAnswer = "got-it" | "take";

const TEXT_ACTION_CLASS_NAME =
  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-40";

export function CommentItem({
  actions,
  children,
  comment,
  highlighted,
  isBusy,
  onAction,
  onAnswer,
  onEdit,
  onReply,
}: {
  /** Beside "Reply": resolve or reopen, on the comment that opened the discussion. */
  actions?: React.ReactNode;
  /** The edit box, in place of the text while this comment is being edited. */
  children?: React.ReactNode;
  comment: CommentVO;
  highlighted: boolean;
  isBusy: boolean;
  onAction?: (action: ThreadAction, comment: CommentVO) => void;
  /** Only when this comment waits for the reader. */
  onAnswer?: Partial<Record<WaitingAnswer, () => void>>;
  onEdit?: (comment: CommentVO) => void;
  onReply?: (comment: CommentVO) => void;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const itemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) itemRef.current?.scrollIntoView({ block: "center" });
  }, [highlighted]);

  if (comment.deletedAt) {
    return (
      <div className="py-3 text-muted-foreground text-sm italic" ref={itemRef}>
        {messages.comments.deleted}
        {onReply ? <div className="-ml-1.5 mt-1 not-italic">{actions}</div> : null}
      </div>
    );
  }

  const canEdit = Boolean(onEdit && comment.permissions?.edit);
  const canDelete = Boolean(onAction && comment.permissions?.delete);
  const waiting = waitingMessages[locale];
  return (
    <div
      className={`flex gap-2.5 rounded-md py-3 ${highlighted ? "bg-muted/60 px-2" : ""}`}
      data-comment-id={comment.id}
      ref={itemRef}
    >
      <PersonFace fallbackId={comment.authorId} user={comment.author} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <PersonName
            className="font-medium text-sm"
            fallbackId={comment.authorId}
            user={comment.author}
          />
          {comment.via ? (
            <span className="text-muted-foreground text-xs">
              {fmt(messages.comments.via, { client: comment.via })}
            </span>
          ) : null}
          <span
            className="text-muted-foreground text-xs"
            title={formatFullTime(comment.createdAt, locale)}
          >
            {formatMoment(comment.createdAt, locale)}
            {comment.editedAt ? ` · ${messages.comments.edited}` : null}
          </span>
          {canEdit || canDelete || onAnswer?.take ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  aria-label={messages.comments.moreActions}
                  className="ml-auto rounded p-1 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                  type="button"
                >
                  <MoreHorizontal size={14} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onAnswer?.take ? (
                  <DropdownMenuItem disabled={isBusy} onSelect={onAnswer.take}>
                    {waiting.take}
                  </DropdownMenuItem>
                ) : null}
                {canEdit ? (
                  <DropdownMenuItem onSelect={() => onEdit?.(comment)}>
                    {messages.common.edit}
                  </DropdownMenuItem>
                ) : null}
                {canDelete ? (
                  <DropdownMenuItem
                    onSelect={() => setConfirmingDelete(true)}
                    variant="destructive"
                  >
                    {messages.comments.delete}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        {children ?? (
          <>
            <RichText className="mt-1 text-sm leading-6" mentions={comment.mentions}>
              {comment.body}
            </RichText>
            <AgentMentionStatus mentions={comment.mentions} />
          </>
        )}
        {confirmingDelete ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
            <span>{messages.comments.deleteConfirm}</span>
            <button
              className={`${TEXT_ACTION_CLASS_NAME} text-rejected-strong`}
              disabled={isBusy}
              onClick={() => onAction?.("delete", comment)}
              type="button"
            >
              {messages.comments.delete}
            </button>
            <button
              className={TEXT_ACTION_CLASS_NAME}
              onClick={() => setConfirmingDelete(false)}
              type="button"
            >
              {messages.common.cancel}
            </button>
          </div>
        ) : onReply && !children ? (
          <div className="-ml-1.5 mt-1 flex flex-wrap items-center gap-1">
            <button
              className={TEXT_ACTION_CLASS_NAME}
              onClick={() => onReply(comment)}
              type="button"
            >
              <Reply size={12} />
              {messages.comments.reply}
            </button>
            {onAnswer?.["got-it"] ? (
              <button
                className={TEXT_ACTION_CLASS_NAME}
                disabled={isBusy}
                onClick={onAnswer["got-it"]}
                title={waiting.gotItHint}
                type="button"
              >
                <Check size={12} />
                {waiting.gotIt}
              </button>
            ) : null}
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function SubjectCommentThread({
  client,
  emptyLabel,
  extraMentionCandidates,
  highlightCommentId,
  placeholder,
  readOnly = false,
  subjectId,
  subjectType,
}: {
  client: CommentsClient;
  emptyLabel?: string;
  /**
   * People this surface knows about beyond the thread's own authors, such as a
   * Change Request's submitter and reviewers. Offered while the list of people
   * who can open this content has not loaded.
   */
  extraMentionCandidates?: readonly { id: string; user?: UserRefVO | null }[];
  /** Scroll to this comment, opening its discussion if it is resolved. */
  highlightCommentId?: string;
  placeholder?: string;
  readOnly?: boolean;
  subjectId: string;
  subjectType: CommentSubjectType;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const queryClient = useQueryClient();
  const orpc = useDashboardOrpc();
  const commentsRead = commentsOn(client, subjectType, subjectId);
  const commentsQuery = useQuery(commentsRead);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // Collapsed unless a mention leads into it; the person's own choice wins.
  const [showResolvedChoice, setShowResolved] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One key per text and place: the same text sent again is a retry, changed
  // text is a new comment.
  const attempt = useRef<SendAttempt["current"]>(null);

  const mutationOptions = {
    onError: (mutationError: Error) =>
      setError(presentCoreError(messages, locale, mutationError, messages.comments.failed)),
    onSuccess: () => {
      setError(null);
      // The page with all the discussions may be open beside this one.
      if (orpc) void queryClient.invalidateQueries({ queryKey: orpc.comments.key() });
      return queryClient.invalidateQueries({ queryKey: commentsRead.queryKey });
    },
  };
  const createMutation = useMutation({
    ...mutationOptions,
    mutationFn: async (input: CommentSubmission & { replyToCommentId?: string }) => {
      const created = await client.createComment({
        authorId: "local-admin",
        ...input,
        idempotencyKey: attemptKey(attempt, input),
        subjectId,
        subjectType,
      });
      attempt.current = null;
      return created;
    },
  });
  const updateMutation = useMutation({
    ...mutationOptions,
    mutationFn: (input: CommentSubmission & { commentId: string }) => client.updateComment(input),
  });
  const actionMutation = useMutation({
    ...mutationOptions,
    mutationFn: async ({ action, commentId }: { action: ThreadAction; commentId: string }) => {
      if (action === "resolve") await client.resolveComment(commentId);
      else if (action === "reopen") await client.reopenComment(commentId);
      else await client.deleteComment(commentId);
    },
  });

  const takeMutation = useMutation({
    ...mutationOptions,
    mutationFn: ({ body, id, mentions }: CommentVO) => {
      const words = toTaskWords(body, mentions);
      return client.createTasks({
        tasks: [
          {
            title: words?.title ?? body.trim().slice(0, MAX_TASK_TITLE_CHARS),
            assignee: "me",
            brief: words?.why ? { why: words.why } : {},
          },
        ],
        sourceCommentId: id,
        // Pressed twice, it is still one task.
        idempotencyKey: `take-${id}`,
      });
    },
  });

  const comments = useMemo(() => commentsQuery.data ?? [], [commentsQuery.data]);
  const discussions = useMemo(() => groupCommentDiscussions(comments), [comments]);
  const knownPeople = useMemo(
    () => [
      ...comments.map((comment) => ({ id: comment.authorId, user: comment.author })),
      ...(extraMentionCandidates ?? []),
    ],
    [comments, extraMentionCandidates],
  );
  const open = discussions.filter(({ root }) => !root.resolvedAt);
  const resolved = discussions.filter(({ root }) => root.resolvedAt);
  const highlightIsResolved = resolved.some(({ replies, root }) =>
    [root, ...replies].some((comment) => comment.id === highlightCommentId),
  );
  const showResolved = showResolvedChoice ?? highlightIsResolved;
  const composerProps = { client, knownPeople, subjectId, subjectType };
  const act = (action: ThreadAction, comment: CommentVO) =>
    actionMutation.mutate({ action, commentId: comment.id });

  const renderResolveAction = (root: CommentVO) => {
    const action: ThreadAction = root.resolvedAt ? "reopen" : "resolve";
    const people = markPeople((user) => formatUserRefLabel(user, root.resolvedBy ?? "", messages));
    return (
      <>
        {root.permissions?.[action] ? (
          <button
            className={TEXT_ACTION_CLASS_NAME}
            disabled={actionMutation.isPending}
            onClick={() => act(action, root)}
            type="button"
          >
            <CheckCircle2 size={12} />
            {root.resolvedAt ? messages.comments.reopen : messages.comments.resolve}
          </button>
        ) : null}
        {root.resolvedAt ? (
          <span className="ml-1 text-[11px] text-muted-foreground">
            <PeopleInText
              parts={people.split(
                fmt(messages.comments.resolvedBy, {
                  name: people.nameOf(root.resolvedByUser ?? null),
                }),
              )}
            />
          </span>
        ) : null}
      </>
    );
  };

  const canHandOver = subjectType === "node" || subjectType === "record";
  const renderComment = (comment: CommentVO, rootId: string) => (
    <CommentItem
      actions={comment.id === rootId ? renderResolveAction(comment) : undefined}
      comment={comment}
      highlighted={comment.id === highlightCommentId}
      isBusy={actionMutation.isPending || takeMutation.isPending || createMutation.isPending}
      key={comment.id}
      onAction={readOnly ? undefined : act}
      onAnswer={
        comment.waitsForYou && !readOnly
          ? {
              "got-it": () =>
                createMutation.mutate({
                  body: waitingMessages[locale].gotIt,
                  mentions: [],
                  replyToCommentId: rootId,
                }),
              ...(canHandOver ? { take: () => takeMutation.mutate(comment) } : {}),
            }
          : undefined
      }
      onEdit={readOnly ? undefined : (target) => setEditing(target.id)}
      onReply={readOnly ? undefined : () => setReplyingTo(rootId)}
    >
      {editing === comment.id ? (
        <CommentComposer
          label={messages.common.edit}
          {...composerProps}
          autoFocus
          initial={{ body: comment.body, mentions: comment.mentions }}
          isPending={updateMutation.isPending}
          onCancel={() => setEditing(null)}
          onSubmit={async (submission) => {
            await updateMutation.mutateAsync({ ...submission, commentId: comment.id });
            setEditing(null);
          }}
          submitLabel={messages.comments.save}
        />
      ) : undefined}
    </CommentItem>
  );

  const renderDiscussion = ({ replies, root }: CommentDiscussion<CommentVO>) => {
    return (
      <div
        className="border-border/40 border-b last:border-b-0"
        data-comment-discussion={root.id}
        key={root.id}
      >
        {renderComment(root, root.id)}
        {replies.length > 0 ? (
          <div className="ml-3.5 border-border/60 border-l pl-3.5">
            {replies.map((reply) => renderComment(reply, root.id))}
          </div>
        ) : null}
        {replyingTo === root.id ? (
          <div className="mb-3 ml-3.5 pl-3.5">
            <CommentComposer
              {...composerProps}
              autoFocus
              isPending={createMutation.isPending}
              onCancel={() => setReplyingTo(null)}
              onSubmit={async (submission) => {
                await createMutation.mutateAsync({ ...submission, replyToCommentId: root.id });
                setReplyingTo(null);
              }}
              label={messages.comments.reply}
              placeholder={messages.comments.replyPlaceholder}
              submitLabel={messages.comments.reply}
            />
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      {commentsQuery.isLoading ? (
        <div className="space-y-2 rounded-md bg-muted/25 px-3 py-3" aria-hidden>
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : commentsQuery.isError && comments.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/25 px-3 py-3 text-muted-foreground text-sm">
          {messages.comments.loadFailed}
          <button
            className="underline underline-offset-2 hover:no-underline"
            onClick={() => void commentsQuery.refetch()}
            type="button"
          >
            {messages.common.retry}
          </button>
        </div>
      ) : discussions.length === 0 ? (
        <div className="rounded-md bg-muted/25 px-3 py-3 text-muted-foreground text-sm">
          {emptyLabel ?? messages.comments.noComments}
        </div>
      ) : (
        <>
          {open.map(renderDiscussion)}
          {resolved.length > 0 ? (
            <div className="border-border/40 border-t py-2">
              <button
                aria-expanded={showResolved}
                className={TEXT_ACTION_CLASS_NAME}
                onClick={() => setShowResolved(!showResolved)}
                type="button"
              >
                <CheckCircle2 size={12} />
                {fmt(messages.comments.resolvedCount, { count: String(resolved.length) })}
              </button>
              {showResolved ? resolved.map(renderDiscussion) : null}
            </div>
          ) : null}
        </>
      )}

      {!readOnly && error ? (
        <div
          className="mt-2 rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2 text-rejected-strong text-sm"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      {readOnly ? null : (
        <CommentComposer
          {...composerProps}
          canHandOver={canHandOver}
          isPending={createMutation.isPending && !createMutation.variables?.replyToCommentId}
          onSubmit={(submission) => createMutation.mutateAsync(submission)}
          placeholder={placeholder}
          submitLabel={messages.comments.comment}
        />
      )}
    </div>
  );
}
