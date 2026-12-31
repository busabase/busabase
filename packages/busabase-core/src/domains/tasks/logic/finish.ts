import "server-only";

/** Ending a task, and what a decided change request does to the task it was for. */

import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type BusabaseTaskNotice, getContextSpaceId, resolveActorId } from "../../../context";
import { getDb } from "../../../db";
import { busabaseChangeRequests } from "../../../db/schema";
import { insertAuditEvent } from "../../../logic/audit-writer";
import { CURRENT_USER_ID, now } from "../../../logic/kernel";
import { agentBehind } from "../../../logic/source-attribution";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import {
  assigneeOf,
  conflict,
  type Db,
  joinedReaders,
  lockTaskRow,
  type Tx,
  whoHears,
} from "./access";
import { refreshTaskPages, type TaskNoticeEvent, tellAboutTasks, toTaskNotice } from "./announce";
import {
  awaitReview,
  complete,
  isClosed,
  isInTask,
  isParty,
  leave,
  returnToAssignee,
  type TaskPatch,
  waitsForReview,
} from "./turn";
import { PENDING_CHANGE_REQUESTS, unknownPerson } from "./view";

type Writer = Pick<Db, "update">;

export const saveTask = async (db: Writer, taskId: string, patch: TaskPatch, at: Date) => {
  const [task] = await db
    .update(busabaseTasks)
    .set({ ...patch, updatedAt: at })
    .where(eq(busabaseTasks.id, taskId))
    .returning();
  return task as TaskPO;
};

/**
 * In `sourceMeta` of a change somebody proposed on their own, which only later
 * turned out to belong to a task they have. See `linkChangeToTask`.
 */
export const LINKED_TO_TASK = "linkedToTask";

const pendingFor = (taskId: string, which?: SQL) =>
  and(
    eq(busabaseChangeRequests.taskId, taskId),
    inArray(busabaseChangeRequests.status, [...PENDING_CHANGE_REQUESTS]),
    which,
  );

const TASK_CLOSED = "The task it was made for was closed";
/** Prepared from content its new assignee may not open: nothing they could say yes to. */
export const CANNOT_OPEN_IT = "Whoever has the task now cannot open this content";

/** Prepared changes nobody said yes to are thrown away; they never took effect. */
export const discardHeldDrafts = async (
  db: Writer,
  taskId: string,
  at: Date,
  { why = TASK_CLOSED, which }: { why?: string; which?: SQL } = {},
): Promise<void> => {
  await db
    .update(busabaseChangeRequests)
    .set({ status: "abandoned", heldFor: null, rejectedReason: why, updatedAt: at })
    .where(pendingFor(taskId, and(isNotNull(busabaseChangeRequests.heldFor), which)));
};

/**
 * Called off: nothing prepared for it may take effect any more, not even what
 * only waited for a reviewer. What somebody proposed on their own stays with its
 * reviewer. A yes that was faster has already done its work, and then the task
 * ends with that.
 */
export const discardForCancel = async (tx: Tx, task: TaskPO, at: Date): Promise<void> => {
  const released = await tx
    .update(busabaseChangeRequests)
    .set({ taskId: null, heldFor: null })
    .where(
      pendingFor(task.id, sql`${busabaseChangeRequests.sourceMeta} ->> ${LINKED_TO_TASK} = 'true'`),
    )
    .returning();
  const discarded = await tx
    .update(busabaseChangeRequests)
    .set({ status: "abandoned", heldFor: null, rejectedReason: TASK_CLOSED, updatedAt: at })
    .where(pendingFor(task.id))
    .returning();
  if (released.length + discarded.length > 0 || !waitsForReview(task)) return;
  const [inEffect] = await tx
    .select({ id: busabaseChangeRequests.id })
    .from(busabaseChangeRequests)
    .where(
      and(eq(busabaseChangeRequests.taskId, task.id), eq(busabaseChangeRequests.status, "merged")),
    )
    .limit(1);
  if (inEffect) {
    throw conflict("What was prepared for it has just taken effect, which ends it", "task_closed");
  }
};

/** Changes for this task that somebody still has to decide about, oldest first. */
export const loadUndecidedChanges = (db: Pick<Db, "select">, taskId: string) =>
  db
    .select({
      id: busabaseChangeRequests.id,
      heldFor: busabaseChangeRequests.heldFor,
      status: busabaseChangeRequests.status,
      submittedBy: busabaseChangeRequests.submittedBy,
      sourceMeta: busabaseChangeRequests.sourceMeta,
      updatedAt: busabaseChangeRequests.updatedAt,
    })
    .from(busabaseChangeRequests)
    .where(pendingFor(taskId))
    // They take effect in this order.
    .orderBy(asc(busabaseChangeRequests.createdAt), asc(busabaseChangeRequests.id));

/**
 * Tell the person who asked. Several tasks asked for in one go make one message,
 * when the last of them is finished. Whoever else is in it hears that there is
 * nothing left to do, about each task by itself.
 */
export const tellFinished = async (
  db: Db,
  task: TaskPO,
  by: { actorId: string; body: string | null; via: string | null },
): Promise<void> => {
  const joined = await joinedReaders(task);
  // Somebody else in it said it is done: whoever had it can stop. They know already
  // when it only waited for a reviewer.
  const others = isInTask(task, by.actorId) ? [task.assigneeId, ...joined] : joined;
  if (by.actorId === task.requesterId || !task.groupId) {
    await tellAboutTasks({ what: "done", tasks: [task], to: [task.requesterId, ...others], ...by });
    return;
  }
  await tellAboutTasks({
    what: "done",
    tasks: [task],
    to: others.filter((personId) => personId !== task.requesterId),
    ...by,
  });
  const group = await db
    .select()
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, task.spaceId),
        eq(busabaseTasks.groupId, task.groupId),
        ne(busabaseTasks.status, "cancelled"),
      ),
    );
  if (group.some((other) => !isClosed(other))) return;
  await tellAboutTasks({ what: "done", tasks: group, to: [task.requesterId], ...by });
};

/**
 * The assignee said yes on the review page of a draft. Once that was the last
 * one, the task only waits for the changes to go through.
 */
export const letTaskAwaitReview = async (taskId: string): Promise<void> => {
  const db = await getDb();
  const at = now();
  await db.transaction(async (tx) => {
    const task = await lockTaskRow(tx, taskId);
    if (!task || isClosed(task)) return;
    const undecided = await loadUndecidedChanges(tx, task.id);
    if (undecided.some((change) => change.heldFor)) return;
    await saveTask(tx, task.id, awaitReview(task, at), at);
  });
};

/** Who has the task, and whether they could open this change: it may be from before they had it. */
const whoWouldRedo = async (db: Db, taskId: string, changeRequestId: string) => {
  const assigneeId = await assigneeOf(db, taskId);
  if (!assigneeId) return null;
  const { changesOpenTo } = await import("./drafts");
  const open = await changesOpenTo([changeRequestId], unknownPerson(assigneeId));
  return { assigneeId, canOpen: open.length > 0 };
};

const SENT_BACK = ["changes_requested", "conflict"] as const;

/**
 * Sent back, and whoever has the task now cannot open it: they could never finish
 * a task that waits for this. It stays with whoever proposed it and the reviewer.
 */
export const letGoOfSentBack = async (db: Writer, taskId: string, which?: SQL): Promise<void> => {
  await db
    .update(busabaseChangeRequests)
    .set({ taskId: null })
    .where(
      and(
        eq(busabaseChangeRequests.taskId, taskId),
        inArray(busabaseChangeRequests.status, [...SENT_BACK]),
        isNull(busabaseChangeRequests.heldFor),
        which,
      ),
    );
};

/** Decided against, or no longer possible: somebody has to do something about it. */
const NOT_GOING_THROUGH = [...SENT_BACK, "rejected", "abandoned"] as const;

/**
 * The review ended without a yes, so whoever has the task is not done after all.
 * Whoever submitted the change hears its outcome anyway, except that it could not
 * be merged. Somebody who took their own change back is still on it: no news.
 */
const tellSentBack = async (
  task: TaskPO,
  change: { status: string; submittedBy: string },
  actorId: string,
): Promise<void> => {
  const { assigneeId } = task;
  if (actorId === assigneeId) return;
  const knows = change.submittedBy === assigneeId && change.status !== "conflict";
  await tellAboutTasks({
    what: "sent_back",
    tasks: [task],
    to: (await whoHears(task)).filter((personId) => !(knows && personId === assigneeId)),
    actorId,
  });
};

/**
 * A change request was merged, closed or sent back. When it was made for a task
 * that only waited for this, the task ends with it, or comes back to its
 * assignee. Called for every change request, so it leaves at once when there is
 * no task; never throws, because the decision itself is already saved.
 */
export const settleTaskOf = async (changeRequestId: string): Promise<void> => {
  try {
    const db = await getDb();
    const [change] = await db
      .select({
        taskId: busabaseChangeRequests.taskId,
        status: busabaseChangeRequests.status,
        submittedBy: busabaseChangeRequests.submittedBy,
        sourceMeta: busabaseChangeRequests.sourceMeta,
      })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.id, changeRequestId),
          eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        ),
      )
      .limit(1);
    if (!change?.taskId) return;
    const merged = change.status === "merged";
    if (!merged && !(NOT_GOING_THROUGH as readonly string[]).includes(change.status)) return;
    const actorId = resolveActorId(CURRENT_USER_ID);
    const at = now();
    const redo = merged ? null : await whoWouldRedo(db, change.taskId, changeRequestId);
    const settled = await db.transaction(async (tx) => {
      const task = await lockTaskRow(tx, change.taskId as string);
      if (!task || isClosed(task)) return null;
      const which = eq(busabaseChangeRequests.id, changeRequestId);
      const redoneByAssignee = redo?.canOpen && redo.assigneeId === task.assigneeId;
      if (redo && !redo.canOpen && redo.assigneeId === task.assigneeId) {
        await letGoOfSentBack(tx, task.id, which);
      }
      if (!waitsForReview(task)) return null;
      if (!merged) {
        // An agent redoes it, and the person looks at the new version first.
        if (redoneByAssignee && agentBehind(change.sourceMeta)) {
          await tx
            .update(busabaseChangeRequests)
            .set({ heldFor: task.assigneeId })
            .where(and(which, inArray(busabaseChangeRequests.status, [...SENT_BACK])));
        }
        return {
          task: await saveTask(tx, task.id, returnToAssignee(task, at, actorId), at),
          done: false,
        };
      }
      if ((await loadUndecidedChanges(tx, task.id)).length > 0) return null;
      // Whoever had it said so earlier; this was only the reviewer's yes.
      const ended = { ...complete(task, at, actorId), closedById: null };
      const finished = await saveTask(tx, task.id, ended, at);
      await insertAuditEvent(tx, {
        action: "task.completed",
        actorId,
        taskId: task.id,
      });
      return { task: finished, done: true };
    });
    if (!settled) return;
    if (settled.done) await tellFinished(db, settled.task, { actorId, body: null, via: null });
    else await tellSentBack(settled.task, change, actorId);
    await refreshTaskPages(actorId);
  } catch (error) {
    console.error("[busabase] could not update the task of a change request", error);
  }
};

/**
 * Somebody left the space. What they were asked to do goes back to whoever
 * asked, what they asked for is taken over by `takenOverBy`, and a task that
 * waited for their answer returns to its assignee. They are no longer in what they
 * joined. What was prepared for them goes
 * with them: whoever takes over may not even be able to open it. For the host's own
 * transaction that ends the membership; it sends the notices this returns once that
 * is committed. Each person hears once about each task.
 */
export const handOverTasksOf = async (
  db: Db,
  /** `endedBy` is whoever ended the membership: an admin, or the person themselves. */
  input: { spaceId: string; userId: string; takenOverBy: string; endedBy: string },
): Promise<TaskNoticeEvent[]> => {
  const { spaceId, userId, takenOverBy, endedBy } = input;
  const at = now();
  type Told = Extract<BusabaseTaskNotice, "returned" | "taken_over" | "requester_left">;
  const notices = new Map<string, { what: Told; to: string; tasks: [TaskPO, ...TaskPO[]] }>();
  const tell = (what: Told, to: string, task: TaskPO) => {
    const same = notices.get(`${what} ${to}`);
    if (same) same.tasks.push(task);
    else notices.set(`${what} ${to}`, { what, to, tasks: [task] });
  };
  const tasks = await db
    .select()
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, spaceId),
        isNull(busabaseTasks.closedAt),
        notInArray(busabaseTasks.status, ["done", "cancelled"]),
        or(
          eq(busabaseTasks.requesterId, userId),
          eq(busabaseTasks.assigneeId, userId),
          eq(busabaseTasks.waitingOnId, userId),
          sql`${busabaseTasks.participantIds} @> ${JSON.stringify([userId])}::jsonb`,
        ),
      ),
    );
  for (const task of tasks) {
    const requesterId = task.requesterId === userId ? takenOverBy : task.requesterId;
    const assigneeId = task.assigneeId === userId ? requesterId : task.assigneeId;
    const moved = assigneeId !== task.assigneeId || task.waitingOnId === userId;
    const [updated] = await db
      .update(busabaseTasks)
      .set({
        ...(moved ? returnToAssignee({ ...task, assigneeId }, at, null) : {}),
        ...leave(task, userId),
        requesterId,
        assigneeId,
        updatedAt: at,
      })
      .where(eq(busabaseTasks.id, task.id))
      .returning();
    if (updated) {
      if (moved && assigneeId) tell("returned", assigneeId, updated);
      if (requesterId !== task.requesterId) {
        if (!(moved && assigneeId === requesterId)) tell("taken_over", requesterId, updated);
        if (!moved && assigneeId && assigneeId !== requesterId) {
          tell("requester_left", assigneeId, updated);
        }
      }
    }
    const left = assigneeId !== task.assigneeId ? "assignee" : "requester";
    const to = left === "assignee" ? assigneeId : requesterId;
    if (!isParty(task, userId)) {
      await insertAuditEvent(
        db,
        { action: "task.left", actorId: endedBy, taskId: task.id, metadata: { person: userId } },
        at,
        spaceId,
      );
    } else if (left === "assignee" || requesterId !== task.requesterId) {
      await insertAuditEvent(
        db,
        {
          action: "task.reassigned",
          actorId: endedBy,
          taskId: task.id,
          metadata: { from: userId, to, left },
        },
        at,
        spaceId,
      );
    }
    if (assigneeId !== task.assigneeId) {
      await discardHeldDrafts(db, task.id, at, { why: "The person it was prepared for has left" });
      await letGoOfSentBack(db, task.id);
    }
  }
  return [...notices.values()].map(({ what, to, tasks: theirs }) =>
    toTaskNotice({ spaceId, what, tasks: theirs, recipientIds: [to], actorId: userId }),
  );
};
