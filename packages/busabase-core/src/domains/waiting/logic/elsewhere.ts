import "server-only";

/**
 * The number beside each of the caller's other spaces in the space menu.
 *
 * Only a count, and only of the three kinds most of the list is made of: a task
 * that is their turn, a comment that mentions them and has no answer from them
 * yet, a change they are the reviewer of. One grouped query per kind covers every
 * space at once, so the cost does not grow with the number of spaces. The list
 * inside a space still reads every kind with its permission checks; this number
 * can be lower than that list, never a substitute for it.
 *
 * Reading every space's full list here instead (`loadSpace` once per space,
 * describe and per-row permission checks included) held the connection pool
 * long enough to time out sign-in reads in production (2026-12-29).
 */

import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  busabaseChangeRequests,
  busabaseCommentMentions,
  busabaseComments,
  busabaseNodes,
  busabaseOperations,
} from "../../../db/schema";
import { isDirectWriteSql } from "../../../logic/cr-lifecycle";
import { now } from "../../../logic/kernel";
import { isAgentChannelSql } from "../../../logic/provenance-channel";
import { busabaseBases } from "../../base/schema";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { stillWaits } from "./changes";
import { rootId, sentBackTo, WAITING_DAYS } from "./discussions";
import { DAY_MS, type Db, MAX_PER_KIND } from "./types";

/** Counted by space; spaces with nothing are absent. */
export type CountsBySpace = Map<string, number>;

const add = (into: CountsBySpace, rows: readonly { spaceId: string; count: number }[]) => {
  for (const { count, spaceId } of rows) {
    into.set(spaceId, (into.get(spaceId) ?? 0) + Math.min(Number(count), MAX_PER_KIND));
  }
};

const countBy = sql<number>`count(*)::int`;

/** Open and their turn: what `needsThem` says, without the time zone of the due day. */
const tasksOnTheirTurn = (db: Db, actorId: string, spaceIds: string[]) =>
  db
    .select({ spaceId: busabaseTasks.spaceId, count: countBy })
    .from(busabaseTasks)
    .where(
      and(
        inArray(busabaseTasks.spaceId, spaceIds),
        or(
          and(
            inArray(busabaseTasks.status, ["open", "in_progress"]),
            eq(busabaseTasks.assigneeId, actorId),
          ),
          and(eq(busabaseTasks.status, "waiting"), eq(busabaseTasks.waitingOnId, actorId)),
        ),
        // Working on it already, and nothing new: it comes back when the day does.
        or(ne(busabaseTasks.status, "in_progress"), isNull(busabaseTasks.turnKnownAt)),
      ),
    )
    .groupBy(busabaseTasks.spaceId);

/** Mentioned in an open discussion, lately, and not a word from them in it since. */
const unansweredMentions = (db: Db, actorId: string, spaceIds: string[]) => {
  const root = alias(busabaseComments, "elsewhere_root");
  const mine = alias(busabaseComments, "elsewhere_mine");
  const saidIn = sql<string>`coalesce(${mine.rootCommentId}, ${mine.id})`;
  // Joined, not looked up for each mention: that compares every mention with every
  // word they ever said.
  const said = db
    .select({
      discussion: saidIn.as("said_in"),
      at: sql<Date>`max(${mine.createdAt})`.as("said_at"),
    })
    .from(mine)
    .where(and(inArray(mine.spaceId, spaceIds), eq(mine.authorId, actorId), isNull(mine.deletedAt)))
    .groupBy(saidIn)
    .as("elsewhere_said");
  const since = new Date(now().getTime() - WAITING_DAYS * DAY_MS);
  return db
    .select({
      spaceId: busabaseComments.spaceId,
      count: sql<number>`count(distinct ${rootId})::int`,
    })
    .from(busabaseCommentMentions)
    .innerJoin(busabaseComments, eq(busabaseComments.id, busabaseCommentMentions.commentId))
    .innerJoin(root, eq(root.id, rootId))
    .leftJoin(said, eq(said.discussion, rootId))
    .where(
      and(
        eq(busabaseCommentMentions.targetType, "member"),
        eq(busabaseCommentMentions.targetId, actorId),
        inArray(busabaseComments.spaceId, spaceIds),
        ne(busabaseComments.authorId, actorId),
        isNull(busabaseComments.deletedAt),
        gte(busabaseComments.createdAt, since),
        isNull(root.resolvedAt),
        or(isNull(said.at), lte(said.at, busabaseComments.createdAt)),
        notExists(sentBackTo(db, actorId)),
      ),
    )
    .groupBy(busabaseComments.spaceId);
};

/** What a change is about: its content, its Base's, or that of its first operation. */
const placeOf = (db: Db): SQL =>
  sql`coalesce(${busabaseChangeRequests.nodeId}, ${busabaseBases.nodeId}, (${db
    .select({ nodeId: busabaseOperations.nodeId })
    .from(busabaseOperations)
    .where(
      and(
        eq(busabaseOperations.changeRequestId, busabaseChangeRequests.id),
        isNotNull(busabaseOperations.nodeId),
      ),
    )
    .orderBy(busabaseOperations.position)
    .limit(1)}))`;

/**
 * To review or to merge, and theirs (`change-reviewers.ts`): they were asked by name,
 * or nobody was and they are the default of the content itself. The list also knows
 * groups, defaults of folders above and what their own agent proposed, and checks
 * that they may approve; a count does none of it.
 */
const changesToReview = (db: Db, actorId: string, spaceIds: string[]) => {
  const isAsked = eq(busabaseChangeRequests.reviewerId, actorId);
  const isDefault = and(
    isNull(busabaseChangeRequests.reviewerId),
    isNull(busabaseChangeRequests.reviewerTeamId),
    // Not looked up for each change: nearly nobody is the default of much.
    inArray(
      placeOf(db),
      db
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(
          and(
            eq(busabaseNodes.defaultReviewerId, actorId),
            inArray(busabaseNodes.spaceId, spaceIds),
          ),
        ),
    ),
  );
  return db
    .select({
      spaceId: busabaseChangeRequests.spaceId,
      // What agents propose falls to a default in piles, and a pile is one thing to do.
      count: sql<number>`count(distinct case when ${isAsked} or not (${isAgentChannelSql}) then ${busabaseChangeRequests.id} else ${busabaseChangeRequests.submittedBy} end)::int`,
    })
    .from(busabaseChangeRequests)
    .leftJoin(busabaseBases, eq(busabaseBases.id, busabaseChangeRequests.baseId))
    .where(
      and(
        inArray(busabaseChangeRequests.spaceId, spaceIds),
        or(
          eq(busabaseChangeRequests.status, "in_review"),
          and(eq(busabaseChangeRequests.status, "approved"), sql`not ${isDirectWriteSql}`),
        ),
        isNull(busabaseChangeRequests.heldFor),
        // Nobody reviews what they wrote by hand themselves.
        or(ne(busabaseChangeRequests.submittedBy, actorId), isAgentChannelSql),
        // Left for a month and not for an open task: the list leaves it out too.
        stillWaits(db),
        or(isAsked, isDefault),
      ),
    )
    .groupBy(busabaseChangeRequests.spaceId);
};

/** How many things wait for `actorId` in each of `spaceIds`. Three queries, however many spaces. */
export const countWaitingBySpace = async (
  db: Db,
  actorId: string,
  spaceIds: readonly string[],
): Promise<CountsBySpace> => {
  const counts: CountsBySpace = new Map();
  if (spaceIds.length === 0) return counts;
  const ids = [...spaceIds];
  const [tasks, mentions, changes] = await Promise.all([
    tasksOnTheirTurn(db, actorId, ids),
    unansweredMentions(db, actorId, ids),
    changesToReview(db, actorId, ids),
  ]);
  add(counts, tasks);
  add(counts, mentions);
  add(counts, changes);
  return counts;
};
