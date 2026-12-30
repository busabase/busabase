import "server-only";

/**
 * What tasks contribute.
 *
 * - **Needs you**: the ones that cannot go on without the caller. Not the ones
 *   they are already working on; those come back when the day comes. And the ones
 *   nobody took, for whoever has to find somebody.
 * - **You wait for**: what the caller asked for, or asks about, while it is
 *   somebody else's turn.
 * - **Answered**: what they asked for is finished and they do not know it yet.
 */

import { and, eq, exists, gte, inArray, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { getContextIsSpaceManager, getContextSpaceId } from "../../../context";
import { busabaseChangeRequests } from "../../../db/schema";
import { buildTaskAclSql } from "../../../logic/acl-list-sql";
import { now } from "../../../logic/kernel";
import { dayIn, isDue } from "../../tasks/logic/due";
import { isClosed, isNewsFor, isUnassigned, needsThem, turnOf } from "../../tasks/logic/turn";
import { PENDING_CHANGE_REQUESTS, toTaskVOs } from "../../tasks/logic/view";
import { busabaseTasks, type TaskPO } from "../../tasks/schema/tasks";
import { taskStanding } from "../../tasks/utils/task-view";
import {
  DAY_MS,
  type Db,
  MAX_PER_KIND,
  type WaitingEntry,
  type WaitingLists,
  type WaitingText,
} from "./types";

/** Nothing happened for this long: worth asking again, and worth a manager's look when nobody has it. */
export const QUIET_DAYS = 3;
/** Whoever was away for a week has other ways to look things up. */
const NEWS_DAYS = 7;

/** SQL form of `turnOf(task)`. */
const turnSql = sql`case ${busabaseTasks.status}
    when 'open' then ${busabaseTasks.assigneeId}
    when 'in_progress' then ${busabaseTasks.assigneeId}
    when 'waiting' then ${busabaseTasks.waitingOnId}
  end`;

/** SQL form of `turnOf(task) === actorId`. */
export const turnIs = (actorId: string): SQL => sql`${turnSql} = ${actorId}`;

const loadMyTurn = async (db: Db, actorId: string): Promise<WaitingEntry[]> => {
  const heldDraft = exists(
    db
      .select({ one: sql`1` })
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.taskId, busabaseTasks.id),
          eq(busabaseChangeRequests.heldFor, actorId),
          inArray(busabaseChangeRequests.status, [...PENDING_CHANGE_REQUESTS]),
        ),
      ),
  );
  const at = now();
  // SQL form of `needsThem`, wide enough for every time zone: the exact day is compared below.
  // Without it a long list of things they are working on would push out what needs them.
  const mayNeedThem = or(
    ne(busabaseTasks.status, "in_progress"),
    isNull(busabaseTasks.turnKnownAt),
    lte(busabaseTasks.dueDate, dayIn(null, new Date(at.getTime() + DAY_MS))),
    heldDraft,
  );
  const rows = await db
    .select({ task: busabaseTasks, hasDraft: sql<boolean>`${heldDraft}` })
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, getContextSpaceId()),
        turnIs(actorId),
        mayNeedThem,
        buildTaskAclSql(db),
      ),
    )
    .orderBy(busabaseTasks.turnSince, busabaseTasks.id)
    .limit(MAX_PER_KIND);
  const describe = describeTasks(rows.map(({ task }) => task));
  return rows.flatMap(({ task, hasDraft }): WaitingEntry[] => {
    const urgent = isDue(task.dueDate, task.timeZone, at);
    // A draft they sent back counts too: their agent has to hear that it is wanted different.
    if (!needsThem(task, { draftReady: hasDraft, due: urgent })) return [];
    const asked = task.status === "waiting";
    return [
      {
        kind: asked ? "task_question" : "task",
        id: task.id,
        personId: (asked ? task.assigneeId : null) ?? task.requesterId,
        since: task.turnSince,
        urgent,
        describe,
      },
    ];
  });
};

/** What the caller has a stake in while it is not their turn, and what nobody has. */
const loadOthersTurn = async (db: Db, actorId: string): Promise<WaitingLists> => {
  const at = now();
  const mine = or(eq(busabaseTasks.requesterId, actorId), eq(busabaseTasks.assigneeId, actorId));
  const rows = await db
    .select()
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, getContextSpaceId()),
        or(
          and(
            isNull(busabaseTasks.closedAt),
            sql`${turnSql} is distinct from ${actorId}`,
            or(mine, getContextIsSpaceManager() ? isNull(busabaseTasks.assigneeId) : undefined),
          ),
          and(
            eq(busabaseTasks.requesterId, actorId),
            eq(busabaseTasks.status, "done"),
            isNull(busabaseTasks.turnKnownAt),
            gte(busabaseTasks.closedAt, new Date(at.getTime() - NEWS_DAYS * DAY_MS)),
          ),
        ),
        buildTaskAclSql(db),
      ),
    )
    .orderBy(busabaseTasks.turnSince, busabaseTasks.id)
    .limit(MAX_PER_KIND);
  const describe = describeOthers(rows);
  const lists: WaitingLists = { needsYou: [], youWaitFor: [], answered: [] };
  for (const task of rows) {
    const due = isDue(task.dueDate, task.timeZone, at);
    const entry = {
      kind: "task",
      id: task.id,
      personId: turnOf(task) ?? task.closedById ?? task.assigneeId,
      since: task.closedAt ?? task.turnSince,
      urgent: due && !isClosed(task),
      describe,
    };
    if (isClosed(task)) {
      if (isNewsFor(task) === actorId) lists.answered.push(entry);
      continue;
    }
    const forDays = (at.getTime() - task.turnSince.getTime()) / DAY_MS;
    if (isUnassigned(task) && (forDays >= QUIET_DAYS || (due && task.requesterId === actorId))) {
      lists.needsYou.push({ ...entry, kind: "unassigned_task", personId: task.requesterId });
    } else if (task.requesterId === actorId || task.assigneeId === actorId) {
      lists.youWaitFor.push({ ...entry, lastEventAt: task.updatedAt });
    }
  }
  return lists;
};

export const loadWaitingTasks = async (db: Db, actorId: string): Promise<WaitingLists> => {
  const [myTurn, others] = await Promise.all([
    loadMyTurn(db, actorId),
    loadOthersTurn(db, actorId),
  ]);
  return { ...others, needsYou: [...myTurn, ...others.needsYou] };
};

const describeTasks =
  (tasks: readonly TaskPO[]): WaitingEntry["describe"] =>
  async (db, ids) => {
    const shown = new Set(ids);
    const views = await toTaskVOs(
      db,
      tasks.filter((task) => shown.has(task.id)),
    );
    return new Map(
      views.map((task): [string, WaitingText] => {
        const asked = task.status === "waiting";
        const drafts = task.drafts.filter(({ state }) => state === "needs_yes");
        const sentBack = task.drafts.filter(({ state }) => state === "redoing");
        const said = asked ? task.lastWords : null;
        return [
          task.id,
          {
            what: asked
              ? "Asks them something in a task."
              : drafts.length > 0
                ? "Their task. A draft is ready and waits for their yes."
                : sentBack.length > 0
                  ? "Their task. They sent the draft back, it has to be redone."
                  : task.you.requester
                    ? "Their own task."
                    : "Asked them to do this.",
            from: asked
              ? (said?.author ?? task.assignee)
              : task.you.requester
                ? null
                : task.requester,
            via: asked ? (said?.via ?? null) : task.via,
            text: said ? `${task.title}\n\n${said.text}` : task.title,
            place: task.place?.name ?? null,
            dueAt: task.dueDate,
            href: task.href,
            agentMay: asked
              ? "Read the task and what it is on, and draft an answer."
              : drafts.length > 0
                ? "Read the draft and tell them what would change."
                : sentBack.length > 0
                  ? "Revise that draft: the task says what they want different (`drafts[].feedback`). Then show it again."
                  : "Claim it, read what it is on and prepare a draft (send changes with the task's id, they wait for a yes), or ask back in the task.",
            askFirst: asked
              ? "Send the answer (comments.create on the task). That gives the task back."
              : drafts.length > 0
                ? "Say yes to the draft (tasks.approve with its draftsVersion), which also finishes the task."
                : "Finish it, hand it over or change its day (tasks.update).",
            comment: said
              ? {
                  commentId: said.commentId,
                  discussionId: said.commentId,
                  subjectType: "task",
                  subjectId: task.id,
                  inReplyTo: null,
                }
              : null,
            task: {
              taskId: task.id,
              state: taskStanding(task),
              overdue: task.overdue,
              drafts: drafts.map(({ changeRequestId, message, place }) => ({
                changeRequestId,
                place,
                message,
              })),
              newWords: task.newWords?.text ?? null,
            },
          },
        ];
      }),
    );
  };

const describeOthers =
  (tasks: readonly TaskPO[]): WaitingEntry["describe"] =>
  async (db, ids) => {
    const shown = new Set(ids);
    const views = await toTaskVOs(
      db,
      tasks.filter((task) => shown.has(task.id)),
    );
    return new Map(
      views.map((task): [string, WaitingText] => {
        const finished = task.status === "done";
        const nobody = !finished && task.assignee === null;
        const finisher = task.closedBy ?? task.assignee;
        const said =
          finished && task.lastWords?.author?.id === finisher?.id ? task.lastWords : null;
        const words = finished
          ? {
              what: "What they asked for is finished.",
              agentMay: "Tell them, and open the result for them.",
              askFirst: "Say that it is not finished after all (tasks.update).",
            }
          : nobody
            ? {
                what: task.you.requester
                  ? "They asked for this and nobody has taken it."
                  : "Nobody has taken this task for three days.",
                agentMay: "Say how long it has been open, and suggest who could do it.",
                askFirst: "Give it to somebody, take it for them, or call it off (tasks.update).",
              }
            : {
                what:
                  task.turn === null
                    ? "Finished as far as they are concerned. A reviewer has to approve the change."
                    : task.you.requester
                      ? "They asked for this and it is not finished."
                      : "They asked something in this task and have no answer.",
                agentMay: "Look at how it stands (tasks.get) and tell them.",
                askFirst: "Write to them in the task, change its day, hand it over or call it off.",
              };
        return [
          task.id,
          {
            ...words,
            from: nobody
              ? task.you.requester
                ? null
                : task.requester
              : finished
                ? finisher
                : (task.turn ?? task.assignee),
            via: said?.via ?? task.via,
            text: said ? `${task.title}\n\n${said.text}` : task.title,
            place: task.place?.name ?? null,
            dueAt: task.dueDate,
            href: task.href,
            comment: null,
            task: {
              taskId: task.id,
              state: taskStanding(task),
              overdue: task.overdue,
              drafts: [],
              newWords: null,
            },
          },
        ];
      }),
    );
  };
