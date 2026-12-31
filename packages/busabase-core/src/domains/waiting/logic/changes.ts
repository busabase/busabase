import "server-only";

/**
 * What change requests contribute.
 *
 * - **To review or to merge**: the caller is its reviewer (`change-reviewers.ts`):
 *   asked for it, the default of its content, the one whose task it is for, or
 *   their own agent proposed it.
 *   Several from one agent are one line.
 * - **That nobody has**: only a number, for whoever may approve them. The same goes
 *   for what somebody's agent proposed and they left lying.
 * - **Returned**: they proposed it and a reviewer wants it different.
 *
 * A direct write on its way to being merged waits for nobody, also when it got stuck.
 *
 * A draft held for one person is that person's task and never listed here, nor is
 * a returned change whose task is theirs again.
 *
 * One that nothing happened to for a month is not waited for any more, like a
 * mention nobody answered. It stays open, under its own status in the Inbox. A
 * change for a task goes on waiting as long as whoever asked for that task does.
 */

import {
  and,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  getContextSpaceId,
  hasContextMemberRoster,
  resolveTeamIdsByActor,
  resolveUserRefs,
} from "../../../context";
import {
  busabaseChangeRequests,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
  busabaseReviews,
} from "../../../db/schema";
import {
  isAsked,
  type ReviewedChange,
  type Reviewer,
  resolveReviewers,
  reviewerColumns,
} from "../../../logic/change-reviewers";
import {
  filterApprovableChangeRequests,
  filterVisibleChangeRequestRows,
  isDirectWriteSql,
} from "../../../logic/cr-lifecycle";
import { now, rootNodeIdForSpace } from "../../../logic/kernel";
import { resolveChangeRequestSummaries } from "../../../logic/node-subscriptions";
import { isAgentChannelSql } from "../../../logic/provenance-channel";
import { agentBehind } from "../../../logic/source-attribution";
import { busabaseBases } from "../../base/schema";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { UNASSIGNED_REVIEWS } from "../utils/waiting-view";
import { WAITING_DAYS } from "./discussions";
import { QUIET_DAYS } from "./tasks";
import { DAY_MS, type Db, type WaitingEntry, type WaitingText } from "./types";

interface Change extends ReviewedChange {
  since: Date;
  taskId: string | null;
  /** What it changes, or the folder a new thing would go into. */
  nodeId: string;
  sourceMeta: Record<string, unknown>;
  mine: boolean;
}

/** The task it was made for, while that is not finished. */
const openTaskOfIt = (db: Db) =>
  db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      and(eq(busabaseTasks.id, busabaseChangeRequests.taskId), isNull(busabaseTasks.closedAt)),
    );

/** Touched within the month, or made for a task that is still open. Also used by `elsewhere.ts`. */
export const stillWaits = (db: Db): SQL | undefined =>
  or(
    gte(busabaseChangeRequests.updatedAt, new Date(now().getTime() - WAITING_DAYS * DAY_MS)),
    exists(openTaskOfIt(db)),
  );

/** Many more can be open than wait for one person, and only reading them tells which do. */
const MAX_CANDIDATES = 1000;

/** For a proposal that names neither content nor Base: its first operation says where. */
const placeOfOperations = (db: Db) =>
  db
    .select({
      nodeId: sql`coalesce(${busabaseOperations.nodeId}, ${busabaseCommits.payload} ->> 'parentNodeId')`,
    })
    .from(busabaseOperations)
    .leftJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
    .where(eq(busabaseOperations.changeRequestId, busabaseChangeRequests.id))
    .orderBy(sql`${busabaseOperations.nodeId} is null`, busabaseOperations.position)
    .limit(1);

const load = async (db: Db, where: SQL | undefined): Promise<Omit<Change, "mine">[]> =>
  db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      submittedBy: busabaseChangeRequests.submittedBy,
      since: busabaseChangeRequests.updatedAt,
      taskId: busabaseChangeRequests.taskId,
      ...reviewerColumns(db),
      sourceMeta: busabaseChangeRequests.sourceMeta,
      // Without a named place a new thing lands at the top of the space.
      nodeId: sql<string>`coalesce(${busabaseChangeRequests.nodeId}, ${busabaseBases.nodeId}, (${placeOfOperations(db)}), ${rootNodeIdForSpace(getContextSpaceId())})`,
    })
    .from(busabaseChangeRequests)
    .leftJoin(busabaseBases, eq(busabaseBases.id, busabaseChangeRequests.baseId))
    .where(
      and(
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        isNull(busabaseChangeRequests.heldFor),
        stillWaits(db),
        where,
      ),
    )
    .orderBy(desc(busabaseChangeRequests.updatedAt), desc(busabaseChangeRequests.id))
    .limit(MAX_CANDIDATES);

/** Their own hand submitted it and somebody else is there to look: it does not wait for them. */
const waitsForOthers = (actorId: string): SQL | undefined =>
  hasContextMemberRoster()
    ? and(eq(busabaseChangeRequests.submittedBy, actorId), sql`not (${isAgentChannelSql})`)
    : undefined;

interface ToReview {
  mine: Change[];
  /** What agents proposed and nobody asked them about one by one. */
  ofAgents: Change[];
  /** What nobody has, or left lying. */
  open: string[];
}

const loadToReview = async (db: Db, actorId: string): Promise<ToReview> => {
  const found: ToReview = { mine: [], ofAgents: [], open: [] };
  const byMyself = waitsForOthers(actorId);
  const rows = await load(
    db,
    or(
      and(eq(busabaseChangeRequests.status, "approved"), sql`not ${isDirectWriteSql}`),
      and(eq(busabaseChangeRequests.status, "in_review"), byMyself && sql`not (${byMyself})`),
    ),
  );
  if (rows.length === 0) return found;
  const [reviewers, teamIdsByActor, approvable] = await Promise.all([
    resolveReviewers(db, rows),
    resolveTeamIdsByActor([actorId]),
    filterApprovableChangeRequests(rows.map(({ id }) => id)),
  ]);
  const myTeams = new Set(teamIdsByActor.get(actorId));
  // On a host without members everything is theirs.
  const isAlone = !hasContextMemberRoster();
  const leftSince = now().getTime() - QUIET_DAYS * DAY_MS;
  const isForMe = (reviewer: Reviewer | undefined) =>
    isAlone ||
    reviewer?.personId === actorId ||
    Boolean(reviewer?.teamId && !reviewer.personId && myTeams.has(reviewer.teamId));
  // Being asked gives no access. What they may approve they may see; the rest is looked up.
  const onlyAsked = rows.filter(({ id }) => {
    const reviewer = reviewers.get(id);
    return !approvable.has(id) && reviewer && isAsked(reviewer) && isForMe(reviewer);
  });
  const visible = new Set((await filterVisibleChangeRequestRows(onlyAsked)).map(({ id }) => id));
  for (const row of rows) {
    const change = { ...row, mine: row.submittedBy === actorId };
    const reviewer = reviewers.get(row.id);
    const isMine = isForMe(reviewer);
    // Approved, whoever proposed it can merge it, and need not wait for the reviewer to.
    const isTheirsToMerge = row.status === "approved" && change.mine && approvable.has(row.id);
    if (isTheirsToMerge) {
      (row.byAgent ? found.ofAgents : found.mine).push(change);
    } else if (reviewer && isAsked(reviewer)) {
      // Asked is asked, also when they can only read it and say what they think.
      // One by one is one by one; what falls to them by a default comes in piles.
      if (isMine && (approvable.has(row.id) || visible.has(row.id)))
        (row.byAgent && reviewer.by === "default" ? found.ofAgents : found.mine).push(change);
    } else if (!approvable.has(row.id)) {
    } else if (isMine) {
      (row.byAgent && change.mine ? found.ofAgents : found.mine).push(change);
    } else if (!reviewer || row.since.getTime() < leftSince) {
      found.open.push(row.id);
    }
  }
  return found;
};

const loadReturned = async (db: Db, actorId: string): Promise<Change[]> => {
  const isMyTaskAgain = db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.id, busabaseChangeRequests.taskId),
        eq(busabaseTasks.assigneeId, actorId),
        isNull(busabaseTasks.closedAt),
      ),
    );
  const rows = await load(
    db,
    and(
      eq(busabaseChangeRequests.status, "changes_requested"),
      eq(busabaseChangeRequests.submittedBy, actorId),
      notExists(isMyTaskAgain),
    ),
  );
  // They may have lost access since; then its name and the review are not theirs to read any more.
  return (await filterVisibleChangeRequestRows(rows)).map((row) => ({ ...row, mine: true }));
};

/** From this many on, what one agent proposed is one line. */
const MANY = 3;

/** Whose agent it was, and which: the `id` of their line. */
const pileOf = ({ sourceMeta, submittedBy }: Change): string =>
  `agent:${submittedBy}:${agentBehind(sourceMeta) ?? ""}`;

/** Several from one agent are one thing to look through, not a page full of rows. */
const toAgentEntries = (
  changes: readonly Change[],
  toEntry: (change: Change) => WaitingEntry,
): WaitingEntry[] => {
  const piles = new Map<string, Change[]>();
  for (const change of changes) {
    const id = pileOf(change);
    piles.set(id, [...(piles.get(id) ?? []), change]);
  }
  return [...piles].flatMap(([id, theirs]): WaitingEntry[] => {
    const [newest] = theirs;
    if (!newest || theirs.length < MANY) return theirs.map(toEntry);
    const { mine, submittedBy } = newest;
    return [
      {
        kind: "agent_changes",
        id,
        personId: submittedBy,
        since: newest.since,
        urgent: false,
        describe: async () => {
          const people = mine ? null : await resolveUserRefs([submittedBy]);
          const text: WaitingText = {
            what: `${mine ? "Their" : "Somebody's"} agent proposed ${theirs.length} changes, which wait for their review.`,
            ...REVIEW_RULES,
            from: people?.get(submittedBy) ?? null,
            via: agentBehind(newest.sourceMeta),
            text: null,
            place: null,
            dueAt: null,
            amount: theirs.length,
            href: `/inbox?view=review&inboxPage=1&pile=${encodeURIComponent(id)}`,
            comment: null,
            task: null,
          };
          return new Map([[id, text]]);
        },
      },
    ];
  });
};

/** The changes behind one line, also once fewer are left than make a line. */
export const listWaitingChangeIds = async (
  db: Db,
  actorId: string,
  waitingId: string,
): Promise<string[]> => {
  const { ofAgents, open } = await loadToReview(db, actorId);
  return waitingId === UNASSIGNED_REVIEWS
    ? open
    : ofAgents.filter((change) => pileOf(change) === waitingId).map(({ id }) => id);
};

export interface WaitingChanges {
  entries: WaitingEntry[];
  openReviews: number;
}

export const loadWaitingChanges = async (db: Db, actorId: string): Promise<WaitingChanges> => {
  const [{ mine, ofAgents, open }, returned] = await Promise.all([
    loadToReview(db, actorId),
    loadReturned(db, actorId),
  ]);
  const describe = describeChanges([...mine, ...ofAgents, ...returned]);
  const toEntry = (change: Change): WaitingEntry => ({
    kind: KINDS[change.status] ?? "change_request",
    id: change.id,
    personId: change.submittedBy,
    since: change.since,
    urgent: false,
    taskId: change.taskId,
    describe,
  });
  return {
    entries: [...[...mine, ...returned].map(toEntry), ...toAgentEntries(ofAgents, toEntry)],
    openReviews: open.length,
  };
};

const loadNames = async (db: Db, nodeIds: readonly string[]): Promise<Map<string, string>> => {
  if (nodeIds.length === 0) return new Map();
  const rows = await db
    .select({ id: busabaseNodes.id, name: busabaseNodes.name })
    .from(busabaseNodes)
    .where(inArray(busabaseNodes.id, [...nodeIds]));
  return new Map(rows.map(({ id, name }) => [id, name]));
};

/** What the reviewer said when they sent each one back. */
const loadReasons = async (db: Db, ids: readonly string[]) => {
  if (ids.length === 0) return new Map<string, { reviewerId: string; reason: string | null }>();
  const rows = await db
    .select({
      changeRequestId: busabaseReviews.changeRequestId,
      reviewerId: busabaseReviews.reviewerId,
      reason: busabaseReviews.reason,
    })
    .from(busabaseReviews)
    .where(
      and(
        inArray(busabaseReviews.changeRequestId, [...ids]),
        ne(busabaseReviews.verdict, "approved"),
      ),
    )
    .orderBy(busabaseReviews.createdAt);
  return new Map(rows.map((row) => [row.changeRequestId, row]));
};

const loadSources = async (db: Db, ids: readonly string[]) => {
  const rows = await db
    .select({ id: busabaseChangeRequests.id, sourceMeta: busabaseChangeRequests.sourceMeta })
    .from(busabaseChangeRequests)
    .where(inArray(busabaseChangeRequests.id, [...ids]));
  return new Map(rows.map(({ id, sourceMeta }) => [id, sourceMeta]));
};

export const WAITS_FOR_REVIEW = "Waits for their review.";

export const REVIEW_RULES = {
  agentMay: "Read it and tell them what would change, and what looks wrong.",
  askFirst: "Approve it, send it back or merge it.",
};

const KINDS: Partial<Record<Change["status"], string>> = {
  changes_requested: "returned_change",
  approved: "approved_change",
};

/** Every kind of this file, for whoever puts them in order. */
export const CHANGE_KINDS: ReadonlySet<string> = new Set([
  "change_request",
  "approved_change",
  "returned_change",
  "agent_changes",
]);

const describeChanges =
  (changes: readonly Change[]): WaitingEntry["describe"] =>
  async (db, ids) => {
    const wanted = new Set(ids);
    const shown = changes.filter(({ id }) => wanted.has(id));
    const isReturned = ({ status }: Change) => status === "changes_requested";
    const [names, sources, reasons, summaries] = await Promise.all([
      loadNames(
        db,
        shown.map(({ nodeId }) => nodeId),
      ),
      loadSources(db, ids),
      loadReasons(
        db,
        shown.filter(isReturned).map(({ id }) => id),
      ),
      resolveChangeRequestSummaries(
        db,
        getContextSpaceId(),
        shown.map(({ id }) => id),
      ),
    ]);
    const users = await resolveUserRefs([
      ...shown.map(({ submittedBy }) => submittedBy),
      ...[...reasons.values()].map(({ reviewerId }) => reviewerId),
    ]);
    return new Map(
      shown.map((change): [string, WaitingText] => {
        const summary = summaries.get(change.id);
        const title =
          summary && `${summary.message}${summary.moreCount > 0 ? ` (+${summary.moreCount})` : ""}`;
        const returned = isReturned(change) ? reasons.get(change.id) : undefined;
        const words = isReturned(change)
          ? {
              what: "A reviewer wants their change different.",
              agentMay:
                "Rework it the way the reviewer asks (changeRequests.get says what), and show them.",
              askFirst: "Send the new version, or withdraw it.",
            }
          : {
              what:
                change.status === "approved"
                  ? "Approved, and waits to be merged. Nothing has changed until then."
                  : change.mine
                    ? "Their own agent proposed this change. It waits for their review."
                    : WAITS_FOR_REVIEW,
              ...REVIEW_RULES,
            };
        const person = returned?.reviewerId ?? change.submittedBy;
        return [
          change.id,
          {
            ...words,
            from: users.get(person) ?? null,
            via: returned ? null : agentBehind(sources.get(change.id)),
            text: [title, returned?.reason].filter(Boolean).join("\n\n") || null,
            place: names.get(change.nodeId) ?? null,
            dueAt: null,
            href: `/inbox/${change.id}`,
            comment: null,
            task: null,
          },
        ];
      }),
    );
  };
