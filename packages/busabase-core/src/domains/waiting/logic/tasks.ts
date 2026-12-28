import "server-only";

/**
 * What tasks contribute to "needs you": the ones that cannot go on without the
 * caller. Not the ones they are already working on, nor those that wait for
 * somebody else; those come back when their turn or the day comes.
 */

import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import { and, eq, exists, inArray, type SQL, sql } from "drizzle-orm";
import { getContextSpaceId } from "../../../context";
import { busabaseChangeRequests } from "../../../db/schema";
import { buildTaskAclSql } from "../../../logic/acl-list-sql";
import { now } from "../../../logic/kernel";
import { isDue } from "../../tasks/logic/due";
import { needsThem } from "../../tasks/logic/turn";
import { PENDING_CHANGE_REQUESTS, toTaskVOs } from "../../tasks/logic/view";
import { busabaseTasks, type TaskPO } from "../../tasks/schema/tasks";
import type { Db, WaitingEntry } from "./types";

/** Tasks looked at per call; the count is exact up to this many. */
const MAX_WAITING_TASKS = 200;

/** SQL form of `turnOf(task) === actorId`. */
export const turnIs = (actorId: string): SQL =>
  sql`case ${busabaseTasks.status}
    when 'open' then ${busabaseTasks.assigneeId}
    when 'in_progress' then ${busabaseTasks.assigneeId}
    when 'waiting' then ${busabaseTasks.waitingOnId}
  end = ${actorId}`;

export const loadWaitingTasks = async (db: Db, actorId: string): Promise<WaitingEntry[]> => {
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
  const rows = await db
    .select({ task: busabaseTasks, hasDraft: sql<boolean>`${heldDraft}` })
    .from(busabaseTasks)
    .where(
      and(eq(busabaseTasks.spaceId, getContextSpaceId()), turnIs(actorId), buildTaskAclSql(db)),
    )
    .orderBy(busabaseTasks.turnSince, busabaseTasks.id)
    .limit(MAX_WAITING_TASKS);
  const at = now();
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
        authorId: (asked ? task.assigneeId : null) ?? task.requesterId,
        since: task.turnSince,
        urgent,
        describe,
      },
    ];
  });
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
      views.map((task): [string, WaitingItemVO] => {
        const asked = task.status === "waiting";
        const drafts = task.drafts.filter(({ state }) => state === "needs_yes");
        const sentBack = task.drafts.filter(({ state }) => state === "redoing");
        const said = asked ? task.lastWords : null;
        return [
          task.id,
          {
            kind: asked ? "task_question" : "task",
            id: task.id,
            what: asked
              ? "Asks them something in a task."
              : drafts.length > 0
                ? "Their task. A draft is ready and waits for their yes."
                : sentBack.length > 0
                  ? "Their task. They sent the draft back, it has to be redone."
                  : "Asked them to do this.",
            from: asked ? (said?.author ?? task.assignee) : task.requester,
            via: asked ? (said?.via ?? null) : task.via,
            text: said ? `${task.title}\n\n${said.text}` : task.title,
            place: task.place?.name ?? null,
            since: task.turnSince ?? task.createdAt,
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
                }
              : null,
            task: {
              taskId: task.id,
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
