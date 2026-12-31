import "server-only";

/** What both directions of "is there an answer yet" need to know about a discussion. */

import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import { type AnyColumn, and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { busabaseChangeRequests, busabaseComments, type CommentPO } from "../../../db/schema";
import { findReadableComments } from "../../../logic/mention-inbox";
import { type Db, MAX_PER_KIND } from "./types";

/** Older than this, nobody is waiting any more. The Inbox still lists the mention. */
export const WAITING_DAYS = 30;

export const CLOSED_CHANGE_REQUESTS = ["merged", "rejected", "abandoned"] as const;

/** The comment that opened the discussion a comment is in. */
export const rootId: SQL<string> = sql<string>`coalesce(${busabaseComments.rootCommentId}, ${busabaseComments.id})`;

/** SQL form of `discussionKey`. A task is one conversation without a comment that opens it. */
export const discussionOf = (
  comment: Record<"id" | "rootCommentId" | "taskId", AnyColumn> = busabaseComments,
): SQL<string> => sql<string>`coalesce(${comment.taskId}, ${comment.rootCommentId}, ${comment.id})`;

/** The change it is about, once that has ended: the talk about it has ended with it. */
export const closedChangeRequest = (db: Db) =>
  db
    .select({ id: busabaseChangeRequests.id })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, busabaseComments.changeRequestId),
        inArray(busabaseChangeRequests.status, [...CLOSED_CHANGE_REQUESTS]),
      ),
    );

/**
 * The words a change was sent back with, for whoever sent it in. What waits for them is
 * the change itself (`changes.ts`), and reworking it answers these words.
 */
export const sentBackTo = (db: Db, personId: AnyColumn | string) =>
  db
    .select({ id: busabaseChangeRequests.id })
    .from(busabaseChangeRequests)
    .where(
      and(
        sql`${busabaseComments.sourceMeta} ->> 'review' = 'rejected'`,
        eq(busabaseChangeRequests.id, busabaseComments.changeRequestId),
        eq(busabaseChangeRequests.submittedBy, personId),
      ),
    );

/**
 * The first comments of a search that the caller may read. The search itself
 * knows nothing of permissions; `findReadableComments` says why.
 */
export const takeReadable = async <Row extends { comment: CommentPO }>(
  db: Db,
  search: (limit: number, offset: number) => PromiseLike<Row[]>,
): Promise<Row[]> => {
  const taken: Row[] = [];
  for (let offset = 0; taken.length < MAX_PER_KIND; offset += MAX_PER_KIND) {
    const page = await search(MAX_PER_KIND, offset);
    const readable = await findReadableComments(
      db,
      page.map(({ comment }) => comment),
    );
    taken.push(...page.filter(({ comment }) => readable.has(comment.id)));
    if (page.length < MAX_PER_KIND) break;
  }
  return taken.slice(0, MAX_PER_KIND);
};

/** Comments of one task, or under one comment, belong together. */
export const discussionKey = (comment: CommentPO): string =>
  comment.taskId ?? comment.rootCommentId ?? comment.id;

/** Where an answer goes. */
export const answerTarget = (
  comment: CommentPO,
  inReplyTo: string | null = null,
): NonNullable<WaitingItemVO["comment"]> => ({
  commentId: comment.id,
  discussionId: comment.rootCommentId ?? comment.id,
  subjectType: comment.subjectType,
  subjectId: comment.subjectId,
  inReplyTo,
});
