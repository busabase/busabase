import "server-only";

/**
 * The other direction of a mention: the caller `@`-mentioned somebody, and that
 * person has not said anything in the discussion since. A person saying "OK"
 * ends it, resolving the discussion does too.
 *
 * What was asked in a task of theirs is that task, which already says who it
 * waits for; so is a comment that became a task.
 */

import { and, desc, eq, gte, isNotNull, isNull, lte, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getContextSpaceId, resolveUserRefs } from "../../../context";
import { busabaseCommentMentions, busabaseComments, type CommentPO } from "../../../db/schema";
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
import type { Db, WaitingEntry, WaitingText } from "./types";

export const loadMyOpenQuestions = async (db: Db, actorId: string): Promise<WaitingEntry[]> => {
  const root = alias(busabaseComments, "waiting_root");
  const answer = alias(busabaseComments, "waiting_answer");
  // What everybody said last in each discussion, joined for the reason given in `comments.ts`.
  const spoke = db
    .select({
      discussion: discussionOf(answer).as("spoke_in"),
      personId: answer.authorId,
      at: sql<Date>`max(${answer.createdAt})`.as("spoke_at"),
    })
    .from(answer)
    // An answer from before that cannot be one to anything asked since.
    .where(
      and(
        eq(answer.spaceId, getContextSpaceId()),
        gte(answer.createdAt, waitingSince()),
        isNull(answer.deletedAt),
      ),
    )
    .groupBy(discussionOf(answer), answer.authorId)
    .as("waiting_spoke");
  const isATask = db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      or(
        eq(busabaseTasks.sourceCommentId, busabaseComments.id),
        and(
          eq(busabaseTasks.id, busabaseComments.taskId),
          or(
            isNotNull(busabaseTasks.closedAt),
            eq(busabaseTasks.requesterId, actorId),
            eq(busabaseTasks.assigneeId, actorId),
          ),
        ),
      ),
    );
  const rows = await takeReadable(
    db,
    await db
      .select({
        id: busabaseComments.id,
        personId: busabaseCommentMentions.targetId,
      })
      .from(busabaseCommentMentions)
      .innerJoin(busabaseComments, eq(busabaseComments.id, busabaseCommentMentions.commentId))
      .innerJoin(root, eq(root.id, rootId))
      .leftJoin(
        spoke,
        and(
          eq(spoke.discussion, discussionOf()),
          eq(spoke.personId, busabaseCommentMentions.targetId),
        ),
      )
      .where(
        and(
          eq(busabaseComments.spaceId, getContextSpaceId()),
          eq(busabaseComments.authorId, actorId),
          eq(busabaseCommentMentions.targetType, "member"),
          ne(busabaseCommentMentions.targetId, actorId),
          isNull(busabaseComments.deletedAt),
          gte(busabaseComments.createdAt, waitingSince()),
          isNull(root.resolvedAt),
          or(isNull(spoke.at), lte(spoke.at, busabaseComments.createdAt)),
          notExists(isATask),
          notExists(closedChangeRequest(db)),
          notExists(sentBackTo(db, busabaseCommentMentions.targetId)),
        ),
      )
      .orderBy(
        desc(busabaseComments.createdAt),
        desc(busabaseComments.id),
        busabaseCommentMentions.startOffset,
      ),
  );

  // One entry per discussion: the last thing they asked in it.
  const byDiscussion = new Map<string, { comment: CommentPO; personId: string }>();
  for (const { comment, personId } of rows) {
    const key = discussionKey(comment);
    if (byDiscussion.has(key)) continue;
    byDiscussion.set(key, { comment, personId });
  }
  const questions = [...byDiscussion.values()];
  const describe = describeQuestions(questions);
  return questions.map(({ comment, personId }) => ({
    kind: "comment",
    id: comment.id,
    personId,
    since: comment.createdAt,
    urgent: false,
    describe,
  }));
};

const describeQuestions =
  (questions: readonly { comment: CommentPO; personId: string }[]): WaitingEntry["describe"] =>
  async (db, ids) => {
    const wanted = new Set(ids);
    const shown = questions.filter(({ comment }) => wanted.has(comment.id));
    const [places, users] = await Promise.all([
      locateComments(
        db,
        shown.map(({ comment }) => comment),
      ),
      resolveUserRefs(shown.map(({ personId }) => personId)),
    ]);
    return new Map(
      shown.map(({ comment, personId }): [string, WaitingText] => [
        comment.id,
        {
          what: "They mentioned this person in a comment, who has not answered yet.",
          from: users.get(personId) ?? null,
          via: commentVia(comment),
          text: comment.body,
          place: places.get(comment.id)?.name ?? null,
          dueAt: null,
          href: places.get(comment.id)?.href ?? null,
          agentMay: "Tell them it is still open.",
          askFirst:
            "Ask again (comments.create with replyToCommentId = discussionId), or resolve the discussion.",
          comment: answerTarget(comment),
          task: null,
        },
      ]),
    );
  };
