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
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { waitingMessages } from "../../../i18n/waiting";
import {
  type CommentDiscussion,
  groupCommentDiscussions,
  newCommentIdempotencyKey,
} from "../../../logic/comment-mentions";
import { toTaskWords } from "../../tasks/utils/task-words";
import type { CommentsClient } from "../helpers/comments-client";
import { formatFullTime, formatMoment, formatUserRefLabel } from "../helpers/format";
import { CommentComposer, type CommentSubmission } from "./comment-composer";
import { UserAvatar, UserRefButton } from "./identity";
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
 * One mention chip, rendered from the persisted span — never from a regex over
 * the stored text. That is the whole reason mentions are structured: an agent
 * catalog name like "Claude Code" contains a space and collides with prose, so
 * "ask claude code about this" must render as ordinary words.
 */
function MentionChip({ mention, text }: { mention: CommentMentionVO; text: string }) {
  return (
    <span
      className={`rounded px-0.5 font-medium ${
        mention.type === "agent"
          ? "bg-ai/17 text-ai-strong dark:text-ai-soft"
          : "bg-primary/10 text-primary"
      }`}
      title={mention.label}
    >
      {text}
    </span>
  );
}

/**
 * Render one run of body text, highlighting any mention whose span falls
 * entirely inside it.
 *
 * `absoluteStart` is where `text` begins in the whole comment body, because the
 * persisted spans are absolute and the renderer works line by line (blockquote
 * prefixes are stripped for display, which shifts everything after them).
 * Slicing is done with `String.prototype.slice` on validated spans, so a
 * surrogate pair is never cut in half.
 */
export function renderMentionedText(
  text: string,
  absoluteStart: number,
  mentions: readonly CommentMentionVO[],
) {
  const end = absoluteStart + text.length;
  const inside = mentions
    .filter((mention) => mention.start >= absoluteStart && mention.end <= end)
    .sort((a, b) => a.start - b.start);
  if (inside.length === 0) return text;

  const parts: React.ReactNode[] = [];
  let cursor = absoluteStart;
  for (const mention of inside) {
    if (mention.start < cursor) continue; // defensive: overlapping spans are rejected server-side
    if (mention.start > cursor) {
      parts.push(
        <Fragment key={`t${cursor}`}>
          {text.slice(cursor - absoluteStart, mention.start - absoluteStart)}
        </Fragment>,
      );
    }
    parts.push(
      <MentionChip
        key={mention.id}
        mention={mention}
        text={text.slice(mention.start - absoluteStart, mention.end - absoluteStart)}
      />,
    );
    cursor = mention.end;
  }
  if (cursor < end) {
    parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor - absoluteStart)}</Fragment>);
  }
  return parts;
}

interface BodyLine {
  quote: boolean;
  text: string;
  /** Absolute offset of `text` in the untouched body, after any `>` prefix. */
  start: number;
}

/**
 * Split a body into lines that remember where they came from.
 *
 * The `>` prefix of a quoted line is dropped for display, which shortens the
 * line — so the only way a mention span still lines up is to carry each line's
 * post-prefix absolute offset rather than recomputing from the rendered text.
 */
export const splitBodyLines = (body: string): BodyLine[] => {
  const lines: BodyLine[] = [];
  let offset = 0;
  for (const raw of body.split("\n")) {
    const quote = raw.startsWith(">");
    const prefix = quote ? (raw.match(/^>\s?/)?.[0].length ?? 1) : 0;
    lines.push({ quote, text: raw.slice(prefix), start: offset + prefix });
    offset += raw.length + 1; // + the "\n" that `split` consumed
  }
  return lines;
};

export function CommentBody({
  body,
  mentions = [],
}: {
  body: string;
  mentions?: readonly CommentMentionVO[];
}) {
  // Group consecutive `>` lines into styled blockquotes (flat quote-reply).
  const blocks: { quote: boolean; lines: BodyLine[] }[] = [];
  for (const line of splitBodyLines(body)) {
    const last = blocks.at(-1);
    if (last && last.quote === line.quote) {
      last.lines.push(line);
    } else {
      blocks.push({ quote: line.quote, lines: [line] });
    }
  }
  return (
    <div className="mt-1 text-sm leading-6">
      {blocks.map((block) => (
        <div
          className={
            block.quote
              ? "my-1 break-words whitespace-pre-wrap border-muted-foreground/30 border-l-2 pl-2.5 text-muted-foreground"
              : "break-words whitespace-pre-wrap"
          }
          key={`b${block.lines[0]?.start ?? 0}`}
        >
          {block.lines.map((line, index) => (
            <Fragment key={line.start}>
              {index > 0 ? "\n" : null}
              {renderMentionedText(line.text, line.start, mentions)}
            </Fragment>
          ))}
        </div>
      ))}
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
              <AlertTriangle size={11} />
              {fmt(messages.comments.mentionFailed, {
                agent: mention.label,
                reason: mention.error ?? messages.comments.mentionFailedUnknown,
              })}
            </span>
          );
        }
        return (
          <span
            className="inline-flex items-center gap-1 text-[11px] text-ai-strong dark:text-ai-soft"
            key={mention.id}
          >
            <Bot size={11} />
            {mention.dispatchStatus === "queued"
              ? fmt(messages.comments.mentionQueued, { agent: mention.label })
              : fmt(messages.comments.mentionLinked, { agent: mention.label })}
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
      <UserAvatar fallbackId={comment.authorId} user={comment.author} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <UserRefButton
            fallbackId={comment.authorId}
            labelClassName="font-medium text-sm"
            title={messages.identity.commentAuthor}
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
            <CommentBody body={comment.body} mentions={comment.mentions} />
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
  const queryKey = ["busabase", "comments", subjectType, subjectId];
  const commentsQuery = useQuery({
    queryFn: () => client.listComments({ subjectId, subjectType }),
    queryKey,
  });
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // Collapsed unless a mention leads into it; the person's own choice wins.
  const [showResolvedChoice, setShowResolved] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One key per text and place: the same text sent again is a retry, changed
  // text is a new comment.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  const mutationOptions = {
    onError: (mutationError: Error) =>
      setError(presentCoreError(messages, locale, mutationError, messages.comments.failed)),
    onSuccess: () => {
      setError(null);
      return queryClient.invalidateQueries({ queryKey });
    },
  };
  const createMutation = useMutation({
    ...mutationOptions,
    mutationFn: async (input: CommentSubmission & { replyToCommentId?: string }) => {
      const content = JSON.stringify([
        input.replyToCommentId ?? null,
        input.body,
        input.mentions,
        input.asTask ?? null,
      ]);
      if (attempt.current?.content !== content) {
        attempt.current = { content, key: newCommentIdempotencyKey() };
      }
      const created = await client.createComment({
        authorId: "local-admin",
        ...input,
        idempotencyKey: attempt.current.key,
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
            {fmt(messages.comments.resolvedBy, {
              name: formatUserRefLabel(root.resolvedByUser, root.resolvedBy ?? "", messages),
            })}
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
