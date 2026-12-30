import "server-only";

/**
 * Drafts: what an agent prepares for a task is a change request that takes
 * effect only once the person who has the task says yes.
 *
 * The agent names the task in a header (`x-busabase-task`). From there on the
 * request can only propose (see `getContextCredentialPermissionCeiling`), and
 * every change request it creates is stamped with the task and with who has to
 * say yes (the column defaults in `db/schema.ts`), so no write path has to know
 * about tasks.
 */

import { ORPCError } from "@orpc/server";
import { BUSABASE_TASK_HEADER, parseTaskId } from "busabase-contract/domains/tasks/types";
import type { ChangeRequestTaskVO, UserRefVO } from "busabase-contract/types";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getContextSpaceId, resolveUserRefs, runWithContextTask } from "../../../context";
import { getDb } from "../../../db";
import { busabaseChangeRequests, busabaseOperations } from "../../../db/schema";
import { isAgentRequest } from "../../../logic/authorship";
import { writtenMessage } from "../../../logic/commit-message";
import { now } from "../../../logic/kernel";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import {
  type Db,
  givenUp,
  loadVisibleTask,
  lockTaskRow,
  myId,
  nobodyHasIt,
  ready,
  taskNotFound,
  whoCannotOpen,
} from "./access";
import { refreshTaskPages } from "./announce";
import { discardHeldDrafts, LINKED_TO_TASK, loadUndecidedChanges, saveTask } from "./finish";
import {
  DROPPED_LINKS,
  REPLACED_BY,
  type SentAlong,
  sentAlongUnchanged,
  takeOverFromOtherDrafts,
} from "./overlapping-drafts";
import { draftPrepared, isClosed } from "./turn";
import { coveredByYes, type DraftRow, loadDrafts, versionOfDrafts } from "./view";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const readyDb = async () => {
  await ready();
  return getDb();
};

interface TaskRequest {
  method: string;
  headers: Headers;
}

/** Why nothing can be prepared for this task by `personId`'s agent, if so. */
const refusalFor = (task: TaskPO, personId: string) => {
  if (isClosed(task)) {
    return new ORPCError("CONFLICT", {
      message:
        "This task is closed, nothing more is needed for it. Tell the user instead of changing anything",
      data: { reason: "task_closed", status: task.status },
    });
  }
  if (task.assigneeId === null) return nobodyHasIt();
  if (task.assigneeId !== personId) {
    return new ORPCError("FORBIDDEN", {
      message: "Somebody else has this task. Only their own agent prepares changes for it",
      data: { reason: "not_your_task" },
    });
  }
  return null;
};

/**
 * Run an agent's request for the task it names. A task that is closed, or that
 * somebody else has, fails the request: letting the write through without its
 * task would put a change into effect that was meant to wait.
 */
export const withDeclaredTask = async <T>(
  request: TaskRequest,
  fn: () => Promise<T>,
): Promise<T> => {
  const given = request.headers.get(BUSABASE_TASK_HEADER);
  if (given === null || READ_METHODS.has(request.method.toUpperCase())) return fn();
  const taskId = parseTaskId(given);
  if (!taskId) throw taskNotFound(given);
  const task = await loadVisibleTask(await readyDb(), taskId);
  const refusal = refusalFor(task, myId());
  if (refusal) throw refusal;
  return runWithContextTask({ id: task.id, heldFor: task.assigneeId }, fn);
};

/**
 * A change request was created or reworked. If it is held for somebody, their
 * task now has something to look at; nobody else is told. Returns whether it was.
 * Throws when it has no place there: the task was closed or changed hands while it
 * was being written, or another draft was faster.
 */
export const noteDraftPrepared = async (changeRequestId: string): Promise<boolean> => {
  const db = await getDb();
  const read = (from: Pick<Db, "select">) =>
    from
      .select()
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.id, changeRequestId),
          eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
        ),
      )
      .limit(1);
  const [before] = await read(db);
  const taskId = before?.taskId;
  if (!taskId || !(before.heldFor || before.status === "abandoned")) return false;
  const refusal = await db.transaction(async (tx) => {
    const task = await lockTaskRow(tx, taskId);
    const [draft] = await read(tx);
    if (!task || !draft) return null;
    if (draft.status === "abandoned") {
      return refusalFor(task, myId()) ?? givenUp(draft.rejectedReason);
    }
    if (!draft.heldFor) return null;
    const at = now();
    const isRefused = refusalFor(task, draft.heldFor);
    const reason = isRefused ?? (await takeOverFromOtherDrafts(tx, task.id, changeRequestId, at));
    if (reason) {
      await discardHeldDrafts(tx, task.id, at, {
        why: isRefused
          ? "The task was closed or handed over before this was saved"
          : "Another draft for the same task already adds this",
        which: eq(busabaseChangeRequests.id, changeRequestId),
      });
      return reason;
    }
    await saveTask(tx, task.id, draftPrepared(task, at), at);
    return null;
  });
  await refreshTaskPages(myId());
  if (refusal) throw refusal;
  return true;
};

/**
 * Somebody who has a task on this content proposed a change to it, and a reviewer
 * has to look at that. The change belongs to the task, so that "done" waits for
 * the review. Only when it is clear which task: with two on the same content, a
 * wrong guess would hold up the other one.
 */
export const linkChangeToTask = async (args: {
  changeRequestId: string;
  nodeId: string;
  submittedBy: string;
}): Promise<void> => {
  const db = await getDb();
  const change = and(
    eq(busabaseChangeRequests.id, args.changeRequestId),
    eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
    isNull(busabaseChangeRequests.taskId),
  );
  const records = await db
    .select({ id: busabaseOperations.targetRecordId })
    .from(busabaseOperations)
    .where(
      and(
        eq(busabaseOperations.changeRequestId, args.changeRequestId),
        isNotNull(busabaseOperations.targetRecordId),
      ),
    );
  const recordIds = records.flatMap(({ id }) => id ?? []);
  const theirs = await db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, getContextSpaceId()),
        eq(busabaseTasks.assigneeId, args.submittedBy),
        eq(busabaseTasks.nodeId, args.nodeId),
        isNull(busabaseTasks.closedAt),
        // One about another record of the same Base is not this one.
        or(
          isNull(busabaseTasks.recordId),
          recordIds.length > 0 ? inArray(busabaseTasks.recordId, recordIds) : undefined,
        ),
      ),
    )
    .limit(2);
  const [task, another] = theirs;
  if (!task || another) return;
  await db
    .update(busabaseChangeRequests)
    .set({
      taskId: task.id,
      sourceMeta: sql`${busabaseChangeRequests.sourceMeta} || ${JSON.stringify({ [LINKED_TO_TASK]: true })}::jsonb`,
    })
    .where(change);
  await refreshTaskPages(args.submittedBy);
};

/** Which of these changes `person` could open. Not in a transaction: it asks the host. */
export const changesOpenTo = async (
  changeRequestIds: readonly string[],
  person: UserRefVO,
): Promise<string[]> => {
  const { resolveChangeRequestScopeNodeIds } = await import("../../../logic/cr-lifecycle");
  const open: string[] = [];
  for (const id of changeRequestIds) {
    const nodeIds = await resolveChangeRequestScopeNodeIds(id);
    const refusals = await Promise.all(
      (nodeIds ?? []).map((nodeId) => whoCannotOpen(nodeId, [person])),
    );
    if (nodeIds && refusals.every((refusal) => refusal === null)) open.push(id);
  }
  return open;
};

/** What was made for the task that `person` could open, for when it goes to them. */
export const changesOfTaskOpenTo = async (
  db: Db,
  taskId: string,
  person: UserRefVO,
): Promise<string[]> =>
  changesOpenTo(
    (await loadUndecidedChanges(db, taskId)).map(({ id }) => id),
    person,
  );

/** Drafts named one by one in an answer; the count of the others follows. */
const NAMED_DRAFTS = 10;

const nameDrafts = (drafts: readonly { id: string; message: string | null }[]): string => {
  const names = drafts.slice(0, NAMED_DRAFTS).map(({ id, message }) => {
    const words = writtenMessage(message);
    return words ? `"${words}" (/inbox/${id})` : `/inbox/${id}`;
  });
  const more = drafts.length - names.length;
  return [...names, ...(more > 0 ? [`${more} more, see tasks get`] : [])].join(", ");
};

/** A value short enough to stand in a sentence. */
const inShort = (value: unknown): string => {
  const words = JSON.stringify(value) ?? "nothing";
  return words.length > 60 ? `${words.slice(0, 60)}…` : words;
};

const describeSentAlong = (fields: readonly SentAlong[]): string => {
  const names = fields
    .slice(0, NAMED_DRAFTS)
    .map(
      ({ field, now: live, to, changeRequestId }) =>
        `"${field}" (now ${inShort(live)}, and ${changeRequestId} changes it to ${inShort(to)})`,
    );
  return `You sent these as they are now, which does not take back an earlier draft: ${names.join(", ")}. If they are to stay as they are now, send only them, once more.`;
};

/** What else an agent has to know about the task's drafts to show its person the right thing. */
const describeOtherDrafts = async (
  db: Db,
  changeRequestId: string,
  { id: taskId, drafts }: { id: string; drafts: readonly DraftRow[] },
): Promise<string> => {
  const takenFrom = await db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      dropped: sql<Record<
        string,
        string[]
      > | null>`${busabaseChangeRequests.sourceMeta} -> ${DROPPED_LINKS}`,
    })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.taskId, taskId),
        sql`${busabaseChangeRequests.sourceMeta} ->> ${REPLACED_BY} = ${changeRequestId}`,
      ),
    )
    .orderBy(asc(busabaseChangeRequests.createdAt));
  const idsOf = (rows: readonly { id: string }[]) => rows.map(({ id }) => id).join(", ");
  const dropped = takenFrom.flatMap(({ dropped: lists }) =>
    Object.entries(lists ?? {}).map(
      ([field, entries]) => `"${field}" had also ${inShort(entries)}`,
    ),
  );
  const over = takenFrom.filter(({ status }) => status === "abandoned");
  const shorter = takenFrom.filter(({ status }) => status !== "abandoned");
  const others = drafts.filter(({ heldFor, id }) => heldFor && id !== changeRequestId);
  const covered = new Set(coveredByYes(drafts).map(({ id }) => id));
  const together = others.filter(({ id }) => covered.has(id));
  const apart = others.filter(({ id }) => !covered.has(id));
  const sentAlong = await sentAlongUnchanged(
    db,
    changeRequestId,
    together.map(({ id }) => id),
  );
  const isOwn = ({ submittedBy }: DraftRow) => submittedBy === myId();
  const notOwn = others.filter((draft) => !isOwn(draft));
  const takeBack = "take that one back first (change-requests close --change-request-id <id>)";
  return [
    over.length > 0 &&
      `It took the place of your earlier draft for the same content (${idsOf(over)}). Only what is in this one takes effect, so check that nothing you still want is missing.`,
    shorter.length > 0 &&
      `What it says was taken out of your earlier draft (${idsOf(shorter)}); the rest of that one still stands.`,
    dropped.length > 0 &&
      `Not in the new version of a list: ${dropped.join(", ")}. If they should stay, send the whole list.`,
    together.length > 0 &&
      `The same yes also puts into effect what was prepared before: ${nameDrafts(together)}. Tell them about that too.${together.some(isOwn) ? ` If this is the new version of one, or one is not wanted any more, ${takeBack}.` : ""}`,
    sentAlong.length > 0 && describeSentAlong(sentAlong),
    apart.length > 0 &&
      `Sent back, and not part of this yes: ${nameDrafts(apart)}.${apart.some(isOwn) ? ` If this is the new version of one, ${takeBack}.` : ""}`,
    notOwn.length > 0 &&
      `You cannot take back what came with the task from somebody else (${idsOf(notOwn)}). If that is not wanted, the user can send it back on its page.`,
  ]
    .filter(Boolean)
    .map((sentence) => ` ${sentence}`)
    .join("");
};

/** Who asked for the task a change belongs to, or null when it belongs to none. */
export const whoAskedForChange = async (
  db: Pick<Db, "select">,
  changeRequestId: string,
): Promise<string | null> => {
  const [task] = await db
    .select({ requesterId: busabaseTasks.requesterId })
    .from(busabaseChangeRequests)
    .innerJoin(busabaseTasks, eq(busabaseTasks.id, busabaseChangeRequests.taskId))
    .where(eq(busabaseChangeRequests.id, changeRequestId));
  return task?.requesterId ?? null;
};

/**
 * Which task a change was prepared for, and whose yes it waits for. For the review
 * page, and for the agent that has just sent it. Read this BEFORE the change
 * itself: `draftsVersion` then never belongs to newer words than the ones shown.
 */
export const describeTaskOfChange = async (
  changeRequestId: string,
): Promise<ChangeRequestTaskVO | null> => {
  const db = await getDb();
  const [change] = await db
    .select({ taskId: busabaseChangeRequests.taskId, heldFor: busabaseChangeRequests.heldFor })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  if (!change?.taskId) return null;
  const [task, people] = await Promise.all([
    loadVisibleTask(db, change.taskId).catch(() => null),
    resolveUserRefs([change.heldFor]),
  ]);
  const heldForYou = change.heldFor === myId();
  const drafts = heldForYou && task ? ((await loadDrafts(db, [task.id])).get(task.id) ?? []) : [];
  const draftsVersion = versionOfDrafts(drafts);
  const name = (change.heldFor && people.get(change.heldFor)?.name?.trim()) || "your user";
  return {
    id: task?.id ?? null,
    title: task?.title ?? null,
    heldFor: change.heldFor
      ? (people.get(change.heldFor) ?? { id: change.heldFor, name: null, email: null, image: null })
      : null,
    heldForYou,
    draftsVersion,
    // Agents took it for a change that a reviewer, or whoever asked, approves.
    ...(heldForYou && task && isAgentRequest()
      ? {
          next: `Not in effect yet. It waits for the yes of ${name}, the person you work for, and for nobody else's: not for whoever asked for the task, and not for a reviewer. Tell them what it changes, with the link, ask them, and end your turn here: being told to do this task came before the draft, so it is not that yes. When they answer yes, tasks approve with confirmedByUser and draftsVersion ${draftsVersion} (CLI: tasks approve --task-id ${task.id} --drafts-version ${draftsVersion} --confirmed-by-user).${await describeOtherDrafts(db, changeRequestId, { id: task.id, drafts })}`,
        }
      : {}),
  };
};
