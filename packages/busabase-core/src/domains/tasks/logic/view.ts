import "server-only";

/** Tasks as people and agents read them. Everything is looked up in batches. */

import { createHash } from "node:crypto";
import type {
  TaskDraftVO,
  TaskEventVO,
  TaskPermissionsVO,
  TaskPlaceVO,
  TaskVO,
  TaskWordsVO,
} from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  like,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  getContextActorTeamIds,
  getContextIsSpaceManager,
  resolveContextTeams,
  resolveUserRefs,
} from "../../../context";
import {
  type AuditEventPO,
  busabaseAuditEvents,
  busabaseBases,
  busabaseChangeRequests,
  busabaseComments,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
  busabaseRecords,
  busabaseReviews,
  type ChangeRequestPO,
  type CommentPO,
} from "../../../db/schema";
import { buildChangeRequestAclSql, buildTaskAclSql } from "../../../logic/acl-list-sql";
import { canWriteAsPerson } from "../../../logic/authorship";
import { writtenMessage } from "../../../logic/commit-message";
import { now } from "../../../logic/kernel";
import { buildNodeVisibilityCondition } from "../../../logic/node-acl";
import { agentBehind } from "../../../logic/source-attribution";
import { commentVia } from "../../../logic/vo";
import { loadRecordTitles, placeOfRecord } from "../../base/logic/record-titles";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import { type Db, mayHandOver, myId } from "./access";
import { isDue, isOverdue } from "./due";
import {
  activeClaim,
  isClosed,
  isInTask,
  isNewsFor,
  isParty,
  isUnassigned,
  joinedIds,
  needsThem,
  turnOf,
} from "./turn";

/** Still undecided: not in effect, and not given up either. */
export const PENDING_CHANGE_REQUESTS = [
  "in_review",
  "changes_requested",
  "approved",
  "conflict",
] as const;

export const taskHref = (taskId: string): string => `/tasks/${taskId}`;

const groupBy = <T>(rows: readonly T[], key: (row: T) => string | null): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (id === null) continue;
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
};

const loadPlaces = async (db: Db, tasks: readonly TaskPO[]): Promise<Map<string, TaskPlaceVO>> => {
  const nodeIds = [...new Set(tasks.flatMap((task) => task.nodeId ?? []))];
  if (nodeIds.length === 0) return new Map();
  const recordIds = [...new Set(tasks.flatMap((task) => task.recordId ?? []))];
  const [nodes, records, titles] = await Promise.all([
    db
      .select({
        id: busabaseNodes.id,
        type: busabaseNodes.type,
        slug: busabaseNodes.slug,
        name: busabaseNodes.name,
      })
      .from(busabaseNodes)
      .where(
        and(
          inArray(busabaseNodes.id, nodeIds),
          isNull(busabaseNodes.archivedAt),
          isNull(busabaseNodes.deletedAt),
          getContextIsSpaceManager() ? undefined : buildNodeVisibilityCondition(db),
        ),
      ),
    recordIds.length > 0
      ? db
          .select({ id: busabaseRecords.id })
          .from(busabaseRecords)
          .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseRecords.baseId))
          .where(and(inArray(busabaseRecords.id, recordIds), eq(busabaseRecords.status, "active")))
      : [],
    loadRecordTitles(db, recordIds),
  ]);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const liveRecords = new Set(records.map(({ id }) => id));
  return new Map(
    tasks.flatMap((task): [string, TaskPlaceVO][] => {
      if (!task.nodeId) return [];
      const node = nodeById.get(task.nodeId);
      const open = node && (!task.recordId || liveRecords.has(task.recordId));
      const page = node ? `/${node.type}/${encodeURIComponent(node.slug)}` : null;
      return [
        [
          task.id,
          {
            nodeId: task.nodeId,
            recordId: task.recordId,
            name: open
              ? placeOfRecord(node.name, task.recordId ? titles.get(task.recordId) : undefined)
              : null,
            href: open && page ? (task.recordId ? `${page}/${task.recordId}` : page) : null,
          },
        ],
      ];
    }),
  );
};

export type DraftRow = Pick<
  ChangeRequestPO,
  "id" | "taskId" | "heldFor" | "status" | "submittedBy" | "createdAt" | "updatedAt"
> & {
  via: string | null;
  message: string | null;
  /** Name of the content it changes. */
  place: string | null;
  /** What was asked for by whoever sent it back last. */
  feedback: string | null;
};

/** Undecided changes made for these tasks, oldest first. */
export const loadDrafts = async (
  db: Db,
  taskIds: readonly string[],
): Promise<Map<string, DraftRow[]>> => {
  const rows = await db
    .select({
      id: busabaseChangeRequests.id,
      taskId: busabaseChangeRequests.taskId,
      heldFor: busabaseChangeRequests.heldFor,
      status: busabaseChangeRequests.status,
      submittedBy: busabaseChangeRequests.submittedBy,
      createdAt: busabaseChangeRequests.createdAt,
      updatedAt: busabaseChangeRequests.updatedAt,
      sourceMeta: busabaseChangeRequests.sourceMeta,
      place: busabaseNodes.name,
    })
    .from(busabaseChangeRequests)
    .leftJoin(busabaseBases, eq(busabaseBases.id, busabaseChangeRequests.baseId))
    .leftJoin(
      busabaseNodes,
      eq(
        busabaseNodes.id,
        sql`coalesce(${busabaseChangeRequests.nodeId}, ${busabaseBases.nodeId})`,
      ),
    )
    .where(
      and(
        inArray(busabaseChangeRequests.taskId, [...taskIds]),
        inArray(busabaseChangeRequests.status, [...PENDING_CHANGE_REQUESTS]),
      ),
    )
    .orderBy(asc(busabaseChangeRequests.createdAt), asc(busabaseChangeRequests.id));
  if (rows.length === 0) return new Map();
  const ids = rows.map(({ id }) => id);
  const sentBack = rows.filter(({ status }) => status === "changes_requested").map(({ id }) => id);
  const [openings, reviews] = await Promise.all([
    // What a change says about itself is the message of its first operation.
    db
      .selectDistinctOn([busabaseOperations.changeRequestId], {
        changeRequestId: busabaseOperations.changeRequestId,
        message: busabaseCommits.message,
        recordId: busabaseOperations.targetRecordId,
        changes: sql<number>`count(*) over (partition by ${busabaseOperations.changeRequestId})::int`,
      })
      .from(busabaseOperations)
      .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
      .where(inArray(busabaseOperations.changeRequestId, ids))
      .orderBy(busabaseOperations.changeRequestId, busabaseOperations.position),
    sentBack.length > 0
      ? db
          .selectDistinctOn([busabaseReviews.changeRequestId], {
            changeRequestId: busabaseReviews.changeRequestId,
            reason: busabaseReviews.reason,
          })
          .from(busabaseReviews)
          .where(
            and(
              inArray(busabaseReviews.changeRequestId, sentBack),
              ne(busabaseReviews.verdict, "approved"),
            ),
          )
          .orderBy(busabaseReviews.changeRequestId, desc(busabaseReviews.createdAt))
      : [],
  ]);
  const openingOf = new Map(openings.map((row) => [row.changeRequestId, row]));
  // Several records at once go by the name of their Base.
  const recordOf = new Map(
    openings.flatMap(({ changeRequestId, changes, recordId }) =>
      changes === 1 && recordId ? [[changeRequestId, recordId] as const] : [],
    ),
  );
  const titles = await loadRecordTitles(db, [...recordOf.values()]);
  const feedbackOn = new Map(reviews.map((row) => [row.changeRequestId, row.reason]));
  return groupBy(
    rows.map(({ sourceMeta, ...row }) => ({
      ...row,
      message: openingOf.get(row.id)?.message ?? null,
      place: row.place && placeOfRecord(row.place, titles.get(recordOf.get(row.id) ?? "")),
      feedback: feedbackOn.get(row.id)?.trim() || null,
      via: agentBehind(sourceMeta),
    })),
    (row) => row.taskId,
  );
};

/** Somebody wanted it different, or it no longer fits: the next version counts, not this one. */
export const isSentBack = (status: string): boolean =>
  status === "changes_requested" || status === "conflict";

/** What one yes covers: all that is ready, or what was sent back when there is nothing else. */
export const coveredByYes = <T extends Pick<DraftRow, "heldFor" | "status">>(
  drafts: readonly T[],
): T[] => {
  const held = drafts.filter((draft) => draft.heldFor !== null);
  const ready = held.filter(({ status }) => !isSentBack(status));
  return ready.length > 0 ? ready : held;
};

/** The same for the same drafts in the same words, so that a yes counts only for what was shown. */
export const versionOfDrafts = (
  drafts: readonly Pick<DraftRow, "id" | "heldFor" | "status" | "updatedAt">[],
): string | null => {
  const covered = coveredByYes(drafts);
  if (covered.length === 0) return null;
  const stamps = covered.map(({ id, updatedAt }) => `${id}@${updatedAt.toISOString()}`).sort();
  return createHash("sha256").update(stamps.join("\n")).digest("base64url").slice(0, 16);
};

/**
 * Which of these changes the caller may open. A task can be open to everybody
 * while a change made for it is to something only a few can read.
 */
const loadOpenableChanges = async (
  db: Db,
  changes: readonly Pick<DraftRow, "id" | "submittedBy">[],
): Promise<Set<string>> => {
  const me = myId();
  // Not what is only held for them: that may have come with a task somebody handed over.
  const mine = ({ submittedBy }: (typeof changes)[number]) => submittedBy === me;
  const others = changes.filter((change) => !mine(change)).map(({ id }) => id);
  if (others.length === 0 || getContextIsSpaceManager())
    return new Set(changes.map(({ id }) => id));
  const acl = buildChangeRequestAclSql(db, busabaseChangeRequests.id, "permission");
  const rows = await db
    .select({
      id: busabaseChangeRequests.id,
      needsScopeCheck: acl ? sql<boolean>`${acl.needsScopeCheck}` : sql<boolean>`false`,
    })
    .from(busabaseChangeRequests)
    .where(and(inArray(busabaseChangeRequests.id, others), acl?.visible));
  const { assertChangeRequestPermission } = await import("../../../logic/cr-lifecycle");
  const checked = await Promise.all(
    rows.map(async ({ id, needsScopeCheck }) =>
      // The few whose place only shows in what they contain.
      !needsScopeCheck ||
      (await assertChangeRequestPermission(id, "read").then(
        () => true,
        () => false,
      ))
        ? [id]
        : [],
    ),
  );
  return new Set([...changes.filter(mine).map(({ id }) => id), ...checked.flat()]);
};

const draftState = ({ heldFor, status }: Pick<DraftRow, "heldFor" | "status">): string => {
  if (heldFor) return isSentBack(status) ? "redoing" : "needs_yes";
  return isSentBack(status) ? "returned" : "in_review";
};

const toDraftVO = (draft: DraftRow, canOpen: boolean): TaskDraftVO => ({
  changeRequestId: draft.id,
  href: canOpen ? `/inbox/${draft.id}` : null,
  message: canOpen ? writtenMessage(draft.message) : null,
  place: canOpen ? draft.place : null,
  via: draft.via,
  state: draftState(draft),
  feedback: canOpen ? draft.feedback : null,
  createdAt: draft.createdAt.toISOString(),
});

interface Conversation {
  count: number;
  last: CommentPO | null;
  /** The newest comment that is not the assignee's, and their own newest. */
  lastFromOthers: CommentPO | null;
  lastFromAssignee: CommentPO | null;
}

const loadConversations = async (
  db: Db,
  tasks: readonly TaskPO[],
): Promise<Map<string, Conversation>> => {
  const assigneeByTask = new Map(tasks.map((task) => [task.id, task.assigneeId]));
  const ids = [...assigneeByTask.keys()];
  const live = and(inArray(busabaseComments.taskId, ids), isNull(busabaseComments.deletedAt));
  // The newest comment per task and side, instead of whole conversations.
  const newest = db
    .select({
      ...getTableColumns(busabaseComments),
      rank: sql<number>`row_number() over (
        partition by ${busabaseComments.taskId}, ${busabaseComments.authorId}
        order by ${busabaseComments.createdAt} desc, ${busabaseComments.id} desc
      )`.as("rank"),
    })
    .from(busabaseComments)
    .where(live)
    .as("newest_words");
  const [counts, rows] = await Promise.all([
    db
      .select({ taskId: busabaseComments.taskId, count: sql<number>`count(*)::int` })
      .from(busabaseComments)
      .where(live)
      .groupBy(busabaseComments.taskId),
    db.select().from(newest).where(eq(newest.rank, 1)),
  ]);
  const countByTask = new Map(counts.map((row) => [row.taskId, row.count]));
  const byTask = groupBy(rows as (CommentPO & { rank: number })[], (row) => row.taskId);
  const latest = (comments: CommentPO[]) =>
    comments.reduce<CommentPO | null>(
      (best, comment) => (best && best.createdAt >= comment.createdAt ? best : comment),
      null,
    );
  return new Map(
    ids.map((taskId) => {
      const comments = byTask.get(taskId) ?? [];
      const assigneeId = assigneeByTask.get(taskId);
      return [
        taskId,
        {
          count: countByTask.get(taskId) ?? 0,
          last: latest(comments),
          lastFromOthers: latest(comments.filter(({ authorId }) => authorId !== assigneeId)),
          lastFromAssignee: latest(comments.filter(({ authorId }) => authorId === assigneeId)),
        },
      ];
    }),
  );
};

/** What was said to the assignee after the drafts were made and is not answered yet. */
const wordsAfterDrafts = (
  drafts: readonly DraftRow[],
  { lastFromOthers, lastFromAssignee }: Conversation,
): CommentPO | null => {
  const held = drafts.filter((draft) => draft.heldFor);
  const newest = held.at(-1);
  if (!newest || !lastFromOthers || lastFromOthers.createdAt <= newest.createdAt) return null;
  if (lastFromAssignee && lastFromAssignee.createdAt > lastFromOthers.createdAt) return null;
  return lastFromOthers;
};

/** How far each group is, counting only what the caller may see. */
const loadGroups = async (db: Db, tasks: readonly TaskPO[]) => {
  const ids = [...new Set(tasks.flatMap((task) => task.groupId ?? []))];
  if (ids.length === 0) return new Map<string, { done: number; total: number }>();
  const rows = await db
    .select({
      id: busabaseTasks.groupId,
      done: sql<number>`count(*) filter (where ${busabaseTasks.status} = 'done')::int`,
      total: sql<number>`count(*) filter (where ${busabaseTasks.status} <> 'cancelled')::int`,
    })
    .from(busabaseTasks)
    .where(and(inArray(busabaseTasks.groupId, ids), buildTaskAclSql(db)))
    .groupBy(busabaseTasks.groupId);
  return new Map(rows.map(({ id, done, total }) => [id as string, { done, total }]));
};

const permissionsFor = (task: TaskPO, drafts: readonly DraftRow[]): TaskPermissionsVO => {
  const me = myId();
  const writable = canWriteAsPerson();
  const party = isParty(task, me);
  const inTask = isInTask(task, me);
  const manager = getContextIsSpaceManager();
  const open = !isClosed(task);
  const isPublic = task.visibility === "public";
  const mayChange = writable && open && (party || manager);
  const hasHeldDrafts = drafts.some((draft) => draft.heldFor !== null);
  return {
    comment: writable,
    // What was prepared for whoever has it is not for the others to throw away.
    complete: writable && open && (party || (inTask && !hasHeldDrafts)),
    reopen:
      writable && !open && (task.status === "done" ? inTask : task.requesterId === me || manager),
    cancel: writable && open && (task.requesterId === me || manager),
    edit: mayChange,
    reassign: writable && open && isPublic && mayHandOver(task),
    take: writable && isUnassigned(task),
    join: writable && open && isPublic && !isUnassigned(task) && !inTask,
    leave: writable && open && inTask && !party && turnOf(task) !== me,
    approve: writable && open && drafts.some((draft) => draft.heldFor === me),
  };
};

export const unknownPerson = (id: string): UserRefVO => ({
  id,
  name: null,
  email: null,
  image: null,
});

export const toTaskVOs = async (db: Db, tasks: readonly TaskPO[]): Promise<TaskVO[]> => {
  if (tasks.length === 0) return [];
  const ids = tasks.map(({ id }) => id);
  const teamIds = [...new Set(tasks.flatMap(({ assigneeTeamId }) => assigneeTeamId ?? []))];
  const [places, drafts, conversations, groups, teamNames] = await Promise.all([
    loadPlaces(db, tasks),
    loadDrafts(db, ids),
    loadConversations(db, tasks),
    loadGroups(db, tasks),
    resolveContextTeams(teamIds),
  ]);
  const myTeams = new Set(getContextActorTeamIds());
  const openable = await loadOpenableChanges(db, [...drafts.values()].flat());
  const users = await resolveUserRefs([
    ...tasks.flatMap((task) => [
      task.requesterId,
      task.assigneeId,
      task.closedById,
      ...joinedIds(task),
    ]),
    ...[...conversations.values()].flatMap(({ last, lastFromOthers }) => [
      last?.authorId,
      lastFromOthers?.authorId,
    ]),
  ]);
  const person = (id: string | null) => (id ? (users.get(id) ?? unknownPerson(id)) : null);
  const toWords = (comment: CommentPO | null): TaskWordsVO | null =>
    comment && {
      commentId: comment.id,
      author: person(comment.authorId),
      via: commentVia(comment),
      text: comment.body,
      createdAt: comment.createdAt.toISOString(),
    };
  const at = now();
  const me = myId();
  return tasks.map((task) => {
    const taskDrafts = drafts.get(task.id) ?? [];
    const conversation = conversations.get(task.id) as Conversation;
    const claim = activeClaim(task, at);
    const turn = turnOf(task);
    const joined = joinedIds(task);
    const progress = task.groupId ? groups.get(task.groupId) : undefined;
    return {
      id: task.id,
      title: task.title,
      brief: {
        why: task.brief.why ?? null,
        materials: task.brief.materials ?? null,
        doneWhen: task.brief.doneWhen ?? null,
      },
      requester: person(task.requesterId) as UserRefVO,
      assignee: person(task.assigneeId),
      team: task.assigneeTeamId
        ? {
            id: task.assigneeTeamId,
            name: teamNames.get(task.assigneeTeamId) ?? null,
            yours: myTeams.has(task.assigneeTeamId),
          }
        : null,
      participants: joined.map((personId) => person(personId) as UserRefVO),
      visibility: task.visibility,
      status: task.status,
      turn: person(turn),
      turnSince: isClosed(task) ? null : task.turnSince.toISOString(),
      you: {
        assignee: task.assigneeId === me,
        requester: task.requesterId === me,
        joined: joined.includes(me),
        turn: turn === me,
        needed:
          turn === me &&
          needsThem(task, {
            draftReady: taskDrafts.some((draft) => draftState(draft) === "needs_yes"),
            due: isDue(task.dueDate, task.timeZone, at),
          }),
      },
      seen:
        (turn ?? isNewsFor({ ...task, turnKnownAt: null })) === me
          ? task.turnKnownAt !== null
          : null,
      dueDate: task.dueDate,
      startDate: task.startDate,
      overdue: !isClosed(task) && isOverdue(task.dueDate, task.timeZone, at),
      place: places.get(task.id) ?? null,
      group: task.groupId
        ? {
            id: task.groupId,
            title: task.groupTitle,
            done: progress?.done ?? 0,
            total: progress?.total ?? 0,
          }
        : null,
      drafts: taskDrafts.map((draft) => toDraftVO(draft, openable.has(draft.id))),
      draftsVersion: versionOfDrafts(taskDrafts),
      newWords: toWords(wordsAfterDrafts(taskDrafts, conversation)),
      lastWords: toWords(conversation.last),
      messageCount: conversation.count,
      claim: claim && { by: claim.by, expiresAt: claim.expiresAt.toISOString() },
      via: commentVia(task),
      href: taskHref(task.id),
      permissions: permissionsFor(task, taskDrafts),
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
      closedAt: task.closedAt?.toISOString() ?? null,
      closedBy: person(task.closedById),
    };
  });
};

export const toTaskVO = async (db: Db, task: TaskPO): Promise<TaskVO> =>
  (await toTaskVOs(db, [task]))[0] as TaskVO;

/** What is recorded about a change, in the audit log's words. */
const CHANGE_ACTIONS = [
  "change_request.created",
  "change_request.updated",
  "change_request.deleted",
  "change_request.reviewed",
] as const;

/**
 * A step of a change that was made for a task, told as part of the task. Null
 * for what says nothing new: a yes has the task's own event, and opening one
 * change can leave several entries.
 */
const describeChangeStep = (
  { action, changeRequestId, metadata }: AuditEventPO,
  prepared: Set<string>,
): string | null => {
  if (action === "change_request.reviewed") {
    return metadata.verdict === "approved" ? null : "task.draft_sent_back";
  }
  if (metadata.revision === true) return "task.draft_reworked";
  if (!changeRequestId || prepared.has(changeRequestId)) return null;
  prepared.add(changeRequestId);
  return "task.draft_prepared";
};

/** The message each version of a change was made with, oldest first. */
const loadChangeMessages = async (db: Db, changeRequestIds: readonly string[]) =>
  changeRequestIds.length === 0
    ? []
    : db
        .select({
          commitId: busabaseCommits.id,
          changeRequestId: busabaseOperations.changeRequestId,
          message: busabaseCommits.message,
        })
        .from(busabaseCommits)
        .innerJoin(busabaseOperations, eq(busabaseOperations.id, busabaseCommits.operationId))
        .where(inArray(busabaseOperations.changeRequestId, [...changeRequestIds]))
        .orderBy(asc(busabaseCommits.createdAt), asc(busabaseOperations.position));

/** Where an event names somebody by their id. */
const PEOPLE_IN: Record<string, readonly string[]> = {
  "task.reassigned": ["from", "to"],
  "task.left": ["person"],
};

/**
 * What happened to one task. The caller has already been allowed to see it. What
 * was said in it is not here: the comments themselves are next to it.
 */
export const loadTaskHistory = async (db: Db, taskId: string): Promise<TaskEventVO[]> => {
  // First, and by id below: looked up inside the search for the events, PostgreSQL
  // reads what was ever recorded about any change of any space.
  const changes = await db
    .select({
      id: busabaseChangeRequests.id,
      heldFor: busabaseChangeRequests.heldFor,
      submittedBy: busabaseChangeRequests.submittedBy,
    })
    .from(busabaseChangeRequests)
    .where(eq(busabaseChangeRequests.taskId, taskId));
  const all = await db
    .select()
    .from(busabaseAuditEvents)
    .where(
      or(
        and(eq(busabaseAuditEvents.taskId, taskId), like(busabaseAuditEvents.action, "task.%")),
        changes.length > 0
          ? and(
              inArray(busabaseAuditEvents.action, [...CHANGE_ACTIONS]),
              inArray(
                busabaseAuditEvents.changeRequestId,
                changes.map(({ id }) => id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(busabaseAuditEvents.createdAt), asc(busabaseAuditEvents.id));
  const prepared = new Set<string>();
  const events = all.flatMap((event) => {
    const action = event.changeRequestId ? describeChangeStep(event, prepared) : event.action;
    return action ? [{ ...event, action }] : [];
  });
  const openable = await loadOpenableChanges(db, changes);
  const messages = await loadChangeMessages(
    db,
    [...prepared].filter((changeRequestId) => openable.has(changeRequestId)),
  );
  const wordsOf = ({ action, changeRequestId, commitId, metadata }: AuditEventPO) => {
    if (!changeRequestId || !openable.has(changeRequestId)) return null;
    if (action === "task.draft_sent_back") return metadata.reason;
    return writtenMessage(
      messages.find((row) =>
        commitId ? row.commitId === commitId : row.changeRequestId === changeRequestId,
      )?.message,
    );
  };
  const handedOver = events.filter(({ action }) => action === "task.reassigned");
  const teamOf = ({ metadata }: AuditEventPO) => (metadata as Record<string, unknown>).teamId;
  const [users, teamNames] = await Promise.all([
    resolveUserRefs([
      ...events.map(({ actorId }) => actorId),
      ...events.flatMap(({ action, metadata }) =>
        (PEOPLE_IN[action] ?? []).map((side) => (metadata as Record<string, string | null>)[side]),
      ),
    ]),
    resolveContextTeams(
      handedOver.flatMap((event) => {
        const teamId = teamOf(event);
        return typeof teamId === "string" ? [teamId] : [];
      }),
    ),
  ]);
  return events.map((event) => {
    const { id, action, actorId, metadata, createdAt, changeRequestId } = event;
    const { sourceMeta, ...told } = metadata as Record<string, unknown>;
    const detail = changeRequestId ? { changeRequestId, words: wordsOf(event) ?? null } : told;
    for (const side of PEOPLE_IN[action] ?? []) {
      const personId = detail[side];
      if (typeof personId === "string") {
        detail[side] = users.get(personId) ?? unknownPerson(personId);
      }
    }
    if (action === "task.reassigned") {
      const teamName = teamNames.get(String(teamOf(event)));
      if (teamName) detail.team = teamName;
    }
    return {
      id,
      action,
      actor: users.get(actorId) ?? null,
      via: agentBehind(sourceMeta as Record<string, unknown> | undefined),
      detail,
      createdAt: createdAt.toISOString(),
    };
  });
};
