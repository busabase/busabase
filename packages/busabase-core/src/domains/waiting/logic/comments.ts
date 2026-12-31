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

import {
  and,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getContextSpaceId, resolveUserRefs } from "../../../context";
import {
  busabaseAuditEvents,
  busabaseCommentMentions,
  busabaseComments,
  type CommentPO,
} from "../../../db/schema";
import { now } from "../../../logic/kernel";
import { locateComments } from "../../../logic/mention-inbox";
import { commentVia } from "../../../logic/vo";
import { busabaseTasks } from "../../tasks/schema/tasks";
import {
  answerTarget,
  closedChangeRequest,
  discussionKey,
  discussionOf,
  rootId,
  sentBackTo,
  takeReadable,
  waitingSince,
} from "./discussions";
import { turnIs } from "./tasks";
import { DAY_MS, type Db, type WaitingEntry, type WaitingLists, type WaitingText } from "./types";

/** Long enough not to miss an answer over a weekend, short enough not to pile up. */
const ANSWERED_DAYS = 3;

/**
 * What the caller said, once per discussion. Joined rather than looked up for each
 * comment: a busy space has thousands of those, and this is read all the time.
 */
const whatISaid = (db: Db, actorId: string) => {
  const mine = alias(busabaseComments, "waiting_mine");
  const isMine = and(
    eq(mine.spaceId, getContextSpaceId()),
    eq(mine.authorId, actorId),
    isNull(mine.deletedAt),
  );
  const discussion = discussionOf(mine);
  const spoke = db
    .select({
      discussion: discussion.as("spoke_in"),
      at: sql<Date>`max(${mine.createdAt})`.as("spoke_at"),
    })
    .from(mine)
    // Whatever they said before that came before every comment looked at.
    .where(and(isMine, gte(mine.createdAt, waitingSince())))
    .groupBy(discussion)
    .as("waiting_spoke");
  /** Whom they asked something, and when first. */
  const asked = db
    .select({
      discussion: discussion.as("asked_in"),
      personId: busabaseCommentMentions.targetId,
      at: sql<Date>`min(${mine.createdAt})`.as("asked_at"),
    })
    .from(mine)
    .innerJoin(busabaseCommentMentions, eq(busabaseCommentMentions.commentId, mine.id))
    .where(and(isMine, eq(busabaseCommentMentions.targetType, "member")))
    .groupBy(discussion, busabaseCommentMentions.targetId)
    .as("waiting_asked");
  return { asked, spoke };
};

/** The newest comment of each discussion that names or answers the caller, and that they have not dealt with. */
const findOpenDiscussions = async (
  db: Db,
  actorId: string,
  within?: SQL,
): Promise<{ comment: CommentPO; mentioned: boolean }[]> => {
  const root = alias(busabaseComments, "waiting_root");
  const { asked, spoke } = whatISaid(db, actorId);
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
  const answersMe = and(
    ne(root.id, busabaseComments.id),
    ne(busabaseComments.authorId, actorId),
    or(eq(root.authorId, actorId), lt(asked.at, busabaseComments.createdAt)),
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

  const rows = await takeReadable(
    db,
    await db
      .select({ id: busabaseComments.id, mentioned: sql<boolean>`${mentionsMe}` })
      .from(busabaseComments)
      .innerJoin(root, eq(root.id, rootId))
      .leftJoin(spoke, eq(spoke.discussion, discussionOf()))
      .leftJoin(
        asked,
        and(eq(asked.discussion, discussionOf()), eq(asked.personId, busabaseComments.authorId)),
      )
      .where(
        and(
          eq(busabaseComments.spaceId, getContextSpaceId()),
          within,
          isNull(busabaseComments.deletedAt),
          gte(busabaseComments.createdAt, waitingSince()),
          isNull(root.resolvedAt),
          or(mentionsMe, answersMe),
          or(isNull(spoke.at), lte(spoke.at, busabaseComments.createdAt)),
          notExists(handledByTask),
          notExists(closedChangeRequest(db)),
          notExists(sentBackTo(db, actorId)),
        ),
      )
      .orderBy(desc(busabaseComments.createdAt), desc(busabaseComments.id)),
  );

  // One entry per discussion: its newest comment, waiting if any of them names me.
  const byDiscussion = new Map<string, { comment: CommentPO; mentioned: boolean }>();
  for (const { comment, mentioned } of rows) {
    const key = discussionKey(comment);
    const seen = byDiscussion.get(key);
    if (!seen) byDiscussion.set(key, { comment, mentioned });
    else if (mentioned) seen.mentioned = true;
  }

  return [...byDiscussion.values()];
};

/** Of the comments on one thing, the ones that wait for the caller's answer. */
export const findCommentsWaitingFor = async (
  db: Db,
  actorId: string,
  subject: SQL,
): Promise<Set<string>> =>
  new Set(
    (await findOpenDiscussions(db, actorId, subject))
      .filter(({ mentioned }) => mentioned)
      .map(({ comment }) => comment.id),
  );

export const loadWaitingComments = async (
  db: Db,
  actorId: string,
): Promise<Pick<WaitingLists, "needsYou" | "answered">> => {
  const discussions = await findOpenDiscussions(db, actorId);
  const answeredSince = new Date(now().getTime() - ANSWERED_DAYS * DAY_MS);
  const toEntries = (needsYou: boolean, comments: readonly CommentPO[]): WaitingEntry[] => {
    const describe = describeComments(actorId, needsYou, comments);
    return comments.map(({ id, authorId, createdAt }) => ({
      kind: "comment",
      id,
      personId: authorId,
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

/**
 * What the caller had said last before each of these answers, by the answer's id.
 * "OK" alone does not tell anybody what was agreed to.
 */
const findAnswered = async (
  db: Db,
  actorId: string,
  answers: readonly CommentPO[],
): Promise<Map<string, string>> => {
  if (answers.length === 0) return new Map();
  const taskIds = answers.flatMap(({ taskId }) => taskId ?? []);
  const mine = await db
    .select()
    .from(busabaseComments)
    .where(
      and(
        eq(busabaseComments.spaceId, getContextSpaceId()),
        eq(busabaseComments.authorId, actorId),
        isNull(busabaseComments.deletedAt),
        or(
          inArray(
            rootId,
            answers.map((answer) => answer.rootCommentId ?? answer.id),
          ),
          taskIds.length > 0 ? inArray(busabaseComments.taskId, taskIds) : undefined,
        ),
      ),
    )
    .orderBy(desc(busabaseComments.createdAt), desc(busabaseComments.id));
  return new Map(
    answers.flatMap((answer): [string, string][] => {
      const said = mine.find(
        (comment) =>
          discussionKey(comment) === discussionKey(answer) && comment.createdAt <= answer.createdAt,
      );
      return said ? [[answer.id, said.body]] : [];
    }),
  );
};

const describeComments =
  (actorId: string, needsYou: boolean, comments: readonly CommentPO[]): WaitingEntry["describe"] =>
  async (db, ids) => {
    const wanted = new Set(ids);
    const shown = comments.filter(({ id }) => wanted.has(id));
    const [places, users, answered] = await Promise.all([
      locateComments(db, shown),
      resolveUserRefs(shown.map(({ authorId }) => authorId)),
      findAnswered(db, actorId, needsYou ? [] : shown),
    ]);
    return new Map(
      shown.map((comment): [string, WaitingText] => [
        comment.id,
        {
          what: needsYou
            ? "Mentioned you in a comment. No answer yet."
            : "Answered you in a comment.",
          from: users.get(comment.authorId) ?? null,
          via: commentVia(comment),
          text: comment.body,
          place: places.get(comment.id)?.name ?? null,
          dueAt: null,
          href: places.get(comment.id)?.href ?? null,
          agentMay: needsYou
            ? "Read the discussion and the content it is on, and draft an answer."
            : "Tell them.",
          askFirst: needsYou
            ? "Send the answer (comments.create with replyToCommentId = discussionId), or resolve the discussion."
            : "Reply again.",
          comment: answerTarget(comment, answered.get(comment.id)),
          task: null,
        },
      ]),
    );
  };
