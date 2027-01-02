import "server-only";

/**
 * The discussions of a space, wherever in it they are: the ones the caller took
 * part in, and the ones nobody has resolved. What names the caller and waits for
 * an answer is worked out in `domains/waiting`; this is for finding one again.
 */

import type { DiscussionPageVO, DiscussionVO, ListDiscussionsInput } from "busabase-contract/types";
import { and, desc, eq, inArray, isNull, notExists, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getContextSpaceId, resolveActorId, resolveUserRefs } from "../context";
import type { getDb } from "../db";
import { busabaseChangeRequests, busabaseComments, type CommentPO } from "../db/schema";
import { busabaseTasks } from "../domains/tasks/schema/tasks";
import {
  CLOSED_CHANGE_REQUESTS,
  closedChangeRequest,
  discussionOf,
  rootId,
} from "../domains/waiting/logic/discussions";
import { CURRENT_USER_ID } from "./kernel";
import { findReadableComments, locateComments } from "./mention-inbox";
import { commentVia } from "./vo";

type Db = Awaited<ReturnType<typeof getDb>>;

interface Found {
  discussion: string;
  firstId: string;
  latestId: string;
  comments: number;
}

/** Adding them up is what costs, so it is done once, for the ones with the newest words. */
const MAX_FOUND = 2000;
/** Permissions are checked afterwards, only until the page is full: see `findReadableComments`. */
const CHECKED_AT_ONCE = 100;

const findDiscussions = (
  db: Db,
  { authorId, view }: Pick<ListDiscussionsInput, "authorId" | "view">,
): PromiseLike<Found[]> => {
  const spaceId = getContextSpaceId();
  const root = alias(busabaseComments, "discussion_root");
  const said = alias(busabaseComments, "discussion_said");
  const discussion = discussionOf();
  const atEnd = (order: SQL) =>
    sql<string>`(array_agg(${busabaseComments.id} order by ${busabaseComments.createdAt} ${order}, ${busabaseComments.id} ${order}))[1]`;
  const joinedBy = (personId: string) =>
    inArray(
      discussion,
      db
        .select({ discussion: discussionOf(said) })
        .from(said)
        .where(and(eq(said.spaceId, spaceId), eq(said.authorId, personId), isNull(said.deletedAt))),
    );
  const isWanted =
    view === "joined"
      ? joinedBy(resolveActorId(CURRENT_USER_ID))
      : // What is said in a task ends with the task, and the task page lists those.
        and(
          isNull(busabaseComments.taskId),
          isNull(root.resolvedAt),
          notExists(closedChangeRequest(db)),
        );
  return db
    .select({
      discussion,
      firstId: atEnd(sql`asc`),
      latestId: atEnd(sql`desc`),
      comments: sql<number>`count(*)::int`,
    })
    .from(busabaseComments)
    .innerJoin(root, eq(root.id, rootId))
    .where(
      and(
        eq(busabaseComments.spaceId, spaceId),
        isNull(busabaseComments.deletedAt),
        isWanted,
        authorId ? joinedBy(authorId) : undefined,
      ),
    )
    .groupBy(discussion)
    .orderBy(desc(sql`max(${busabaseComments.createdAt})`), desc(discussion))
    .limit(MAX_FOUND);
};

const loadComments = async (db: Db, ids: readonly string[]): Promise<Map<string, CommentPO>> => {
  const rows =
    ids.length > 0
      ? await db
          .select()
          .from(busabaseComments)
          .where(inArray(busabaseComments.id, [...new Set(ids)]))
      : [];
  return new Map(rows.map((comment) => [comment.id, comment]));
};

/** Which of them have ended: resolved, or on a change or a task that has. */
const findEnded = async (db: Db, comments: readonly CommentPO[]): Promise<Set<string>> => {
  const rootIds = comments.map((comment) => comment.rootCommentId ?? comment.id);
  const changeIds = comments.flatMap(({ changeRequestId }) => changeRequestId ?? []);
  const taskIds = comments.flatMap(({ taskId }) => taskId ?? []);
  const [roots, changes, tasks] = await Promise.all([
    loadComments(db, rootIds),
    changeIds.length > 0
      ? db
          .select({ id: busabaseChangeRequests.id })
          .from(busabaseChangeRequests)
          .where(
            and(
              inArray(busabaseChangeRequests.id, changeIds),
              inArray(busabaseChangeRequests.status, [...CLOSED_CHANGE_REQUESTS]),
            ),
          )
      : [],
    taskIds.length > 0
      ? db
          .select({ id: busabaseTasks.id, closedAt: busabaseTasks.closedAt })
          .from(busabaseTasks)
          .where(inArray(busabaseTasks.id, taskIds))
      : [],
  ]);
  const closed = new Set([
    ...changes.map(({ id }) => id),
    ...tasks.flatMap(({ closedAt, id }) => (closedAt ? id : [])),
  ]);
  return new Set(
    comments.flatMap((comment) =>
      roots.get(comment.rootCommentId ?? comment.id)?.resolvedAt ||
      (comment.changeRequestId && closed.has(comment.changeRequestId)) ||
      (comment.taskId && closed.has(comment.taskId))
        ? comment.id
        : [],
    ),
  );
};

const describe = async (db: Db, found: readonly Found[]): Promise<DiscussionVO[]> => {
  const comments = await loadComments(
    db,
    found.flatMap(({ firstId, latestId }) => [firstId, latestId]),
  );
  const latest = found.flatMap(({ latestId }) => comments.get(latestId) ?? []);
  const [places, ended, users] = await Promise.all([
    locateComments(db, latest),
    findEnded(db, latest),
    resolveUserRefs([...comments.values()].map(({ authorId }) => authorId)),
  ]);
  const say = (comment: CommentPO): DiscussionVO["first"] => ({
    commentId: comment.id,
    authorId: comment.authorId,
    author: users.get(comment.authorId) ?? null,
    via: commentVia(comment),
    body: comment.body,
    createdAt: comment.createdAt.toISOString(),
  });
  return found.flatMap(({ comments: total, discussion, firstId, latestId }) => {
    const first = comments.get(firstId);
    const last = comments.get(latestId);
    if (!first || !last) return [];
    return [
      {
        id: discussion,
        subjectType: last.subjectType,
        subjectId: last.subjectId,
        place: places.get(last.id)?.name ?? null,
        href: places.get(last.id)?.href ?? null,
        open: !ended.has(last.id),
        replies: total - 1,
        first: say(first),
        last: last.id === first.id ? null : say(last),
      },
    ];
  });
};

/**
 * One page of them, the one with the newest comment first. Without a total: how
 * many the caller may read would mean checking every discussion of the space.
 */
export const listDiscussions = async (
  db: Db,
  { authorId, page, pageSize, view }: ListDiscussionsInput,
): Promise<DiscussionPageVO> => {
  const start = (page - 1) * pageSize;
  const wanted = start + pageSize + 1;
  const readable: Found[] = [];
  const found = await findDiscussions(db, { authorId, view });
  for (let from = 0; from < found.length && readable.length < wanted; from += CHECKED_AT_ONCE) {
    const some = found.slice(from, from + CHECKED_AT_ONCE);
    const comments = await loadComments(
      db,
      some.map(({ latestId }) => latestId),
    );
    const mayRead = await findReadableComments(db, [...comments.values()]);
    readable.push(...some.filter(({ latestId }) => mayRead.has(latestId)));
  }
  return {
    items: await describe(db, readable.slice(start, start + pageSize)),
    hasMore: readable.length >= wanted,
  };
};
