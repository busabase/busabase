import "server-only";

/**
 * What comments contribute to "needs you" and "answered", worked out from the
 * comments themselves on every read.
 *
 * - **Needs you**: somebody `@`-mentions you in an open discussion, and you have
 *   not said anything in it since. Answering or resolving ends it.
 * - **Answered**: somebody answers you, in a discussion you opened or after you
 *   mentioned them, without mentioning you back. Nothing to do, so it leaves by
 *   itself after a few days.
 *
 * What is said in a task moves the task itself, so it counts there and not here,
 * unless it names somebody the task does not wait for. The comment a task came
 * from is dealt with by the task.
 *
 * It never touches `readAt`: an agent having seen a mention must not clear the
 * person's unread badge (see `logic/mention-inbox.ts`).
 */

import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import {
  and,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getContextSpaceId, resolveUserRefs } from "../../../context";
import {
  busabaseAuditEvents,
  busabaseChangeRequests,
  busabaseCommentMentions,
  busabaseComments,
  type CommentPO,
} from "../../../db/schema";
import { buildCommentAclSql } from "../../../logic/acl-list-sql";
import { now } from "../../../logic/kernel";
import { isCommentSubjectReadable, locateComments } from "../../../logic/mention-inbox";
import { commentVia } from "../../../logic/vo";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { turnIs } from "./tasks";
import type { Db, WaitingEntry } from "./types";

/** Older than this, nobody is waiting any more. The Inbox still lists the mention. */
const WAITING_DAYS = 30;
/** Long enough not to miss an answer over a weekend, short enough not to pile up. */
const ANSWERED_DAYS = 3;
/** Comments looked at per call; the count is exact up to this many. */
const MAX_WAITING_COMMENTS = 200;
const DAY_MS = 24 * 60 * 60_000;

const CLOSED_CHANGE_REQUESTS = ["merged", "rejected", "abandoned"] as const;

export const loadWaitingComments = async (
  db: Db,
  actorId: string,
): Promise<{ needsYou: WaitingEntry[]; answered: WaitingEntry[] }> => {
  const acl = buildCommentAclSql(db);
  const root = alias(busabaseComments, "waiting_root");
  const answer = alias(busabaseComments, "waiting_answer");
  const question = alias(busabaseComments, "waiting_question");
  const rootId = sql<string>`coalesce(${busabaseComments.rootCommentId}, ${busabaseComments.id})`;
  // A task is one conversation without a comment that opens it.
  const sameDiscussion = (other: typeof answer | typeof question) =>
    or(
      eq(other.id, rootId),
      eq(other.rootCommentId, rootId),
      eq(other.taskId, busabaseComments.taskId),
    );

  const mentionsMe = inArray(
    busabaseComments.id,
    db
      .select({ id: busabaseCommentMentions.commentId })
      .from(busabaseCommentMentions)
      .where(
        and(
          eq(busabaseCommentMentions.targetType, "member"),
          eq(busabaseCommentMentions.targetId, actorId),
        ),
      ),
  );
  const iAskedTheAuthor = db
    .select({ id: question.id })
    .from(question)
    .innerJoin(busabaseCommentMentions, eq(busabaseCommentMentions.commentId, question.id))
    .where(
      and(
        eq(question.authorId, actorId),
        isNull(question.deletedAt),
        sameDiscussion(question),
        lt(question.createdAt, busabaseComments.createdAt),
        eq(busabaseCommentMentions.targetType, "member"),
        eq(busabaseCommentMentions.targetId, busabaseComments.authorId),
      ),
    );
  const answersMe = and(
    ne(root.id, busabaseComments.id),
    ne(busabaseComments.authorId, actorId),
    or(eq(root.authorId, actorId), exists(iAskedTheAuthor)),
  ) as SQL;
  const iSpokeSince = db
    .select({ id: answer.id })
    .from(answer)
    .where(
      and(
        eq(answer.authorId, actorId),
        isNull(answer.deletedAt),
        sameDiscussion(answer),
        gt(answer.createdAt, busabaseComments.createdAt),
      ),
    );
  const changeRequestIsClosed = inArray(
    busabaseComments.changeRequestId,
    db
      .select({ id: busabaseChangeRequests.id })
      .from(busabaseChangeRequests)
      .where(inArray(busabaseChangeRequests.status, [...CLOSED_CHANGE_REQUESTS])),
  );

  const iHandedItOver = db
    .select({ id: busabaseAuditEvents.id })
    .from(busabaseAuditEvents)
    .where(
      and(
        eq(busabaseAuditEvents.taskId, busabaseTasks.id),
        eq(busabaseAuditEvents.action, "task.reassigned"),
        sql`${busabaseAuditEvents.metadata} ->> 'from' = ${actorId}`,
      ),
    );
  const handledByTask = db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      or(
        // It replaces the mention of whoever it was given to, not that of others.
        and(
          eq(busabaseTasks.sourceCommentId, busabaseComments.id),
          or(eq(busabaseTasks.assigneeId, actorId), exists(iHandedItOver)),
        ),
        and(
          eq(busabaseTasks.id, busabaseComments.taskId),
          or(isNotNull(busabaseTasks.closedAt), turnIs(actorId)),
        ),
      ),
    );

  const rows = await db
    .select({
      comment: busabaseComments,
      mentioned: sql<boolean>`${mentionsMe}`,
      needsScopeCheck: sql<boolean>`${acl.needsScopeCheck}`,
    })
    .from(busabaseComments)
    .innerJoin(root, eq(root.id, rootId))
    .where(
      and(
        eq(busabaseComments.spaceId, getContextSpaceId()),
        isNull(busabaseComments.deletedAt),
        gte(busabaseComments.createdAt, new Date(now().getTime() - WAITING_DAYS * DAY_MS)),
        isNull(root.resolvedAt),
        or(mentionsMe, answersMe),
        notExists(iSpokeSince),
        notExists(handledByTask),
        or(isNull(busabaseComments.changeRequestId), not(changeRequestIsClosed)),
        acl.visible,
      ),
    )
    .orderBy(desc(busabaseComments.createdAt), desc(busabaseComments.id))
    .limit(MAX_WAITING_COMMENTS);

  // One entry per discussion: its newest comment, waiting if any of them names me.
  const byDiscussion = new Map<string, { comment: CommentPO; mentioned: boolean }>();
  for (const { comment, mentioned, needsScopeCheck } of rows) {
    if (needsScopeCheck && !(await isCommentSubjectReadable(comment))) continue;
    const key = comment.taskId ?? comment.rootCommentId ?? comment.id;
    const seen = byDiscussion.get(key);
    if (!seen) byDiscussion.set(key, { comment, mentioned });
    else if (mentioned) seen.mentioned = true;
  }

  const discussions = [...byDiscussion.values()];
  const answeredSince = new Date(now().getTime() - ANSWERED_DAYS * DAY_MS);
  const toEntries = (needsYou: boolean, comments: readonly CommentPO[]): WaitingEntry[] => {
    const describe = describeComments(needsYou, comments);
    return comments.map(({ id, authorId, createdAt }) => ({
      kind: "comment",
      id,
      authorId,
      since: createdAt,
      urgent: false,
      describe,
    }));
  };
  return {
    needsYou: toEntries(
      true,
      discussions.filter(({ mentioned }) => mentioned).map(({ comment }) => comment),
    ),
    answered: toEntries(
      false,
      discussions
        .filter(({ comment, mentioned }) => !mentioned && comment.createdAt >= answeredSince)
        .map(({ comment }) => comment),
    ),
  };
};

const describeComments =
  (needsYou: boolean, comments: readonly CommentPO[]): WaitingEntry["describe"] =>
  async (db, ids) => {
    const wanted = new Set(ids);
    const shown = comments.filter(({ id }) => wanted.has(id));
    const [places, users] = await Promise.all([
      locateComments(db, shown),
      resolveUserRefs(shown.map(({ authorId }) => authorId)),
    ]);
    return new Map(
      shown.map((comment): [string, WaitingItemVO] => [
        comment.id,
        {
          kind: "comment",
          id: comment.id,
          what: needsYou
            ? "Mentioned you in a comment. No answer yet."
            : "Answered you in a comment.",
          from: users.get(comment.authorId) ?? null,
          via: commentVia(comment),
          text: comment.body,
          place: places.get(comment.id)?.name ?? null,
          since: comment.createdAt.toISOString(),
          dueAt: null,
          href: places.get(comment.id)?.href ?? null,
          agentMay: needsYou
            ? "Read the discussion and the content it is on, and draft an answer."
            : "Tell them.",
          askFirst: needsYou
            ? "Send the answer (comments.create with replyToCommentId = discussionId), or resolve the discussion."
            : "Reply again.",
          comment: {
            commentId: comment.id,
            discussionId: comment.rootCommentId ?? comment.id,
            subjectType: comment.subjectType,
            subjectId: comment.subjectId,
          },
          task: null,
        },
      ]),
    );
  };
