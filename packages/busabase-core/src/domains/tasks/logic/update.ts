import "server-only";

/**
 * Changing a task: its state, day, person, words. Every function acts for the
 * person behind the request, also when an agent sends it. What an agent has to
 * ask its person first is a rule for the agent (the skill); what the PERSON may
 * do is decided here.
 */

import { ORPCError } from "@orpc/server";
import {
  type TaskVO,
  type UpdateTaskInput,
  UpdateTaskInputSchema,
} from "busabase-contract/domains/tasks/types";
import { and, eq, isNotNull, notInArray } from "drizzle-orm";
import type { z } from "zod";
import { getContextIsSpaceManager } from "../../../context";
import { busabaseChangeRequests, busabaseComments } from "../../../db/schema";
import { insertAuditEvent } from "../../../logic/audit";
import { assertCanWriteAsPerson, currentAuthorship } from "../../../logic/authorship";
import { id, now } from "../../../logic/kernel";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import {
  assertOpen,
  conflict,
  type Db,
  forbidden,
  isPartyOrManager,
  loadVisibleTask,
  lockTask,
  myId,
  ready,
  resolvePerson,
  stillHere,
  type Tx,
  whoCannotOpen,
} from "./access";
import { refreshTaskPages, tellAboutTasks } from "./announce";
import { assertPersonSaidSo } from "./ask-first";
import { changesOfTaskOpenTo } from "./drafts";
import {
  CANNOT_OPEN_IT,
  discardForCancel,
  discardHeldDrafts,
  letGoOfSentBack,
  loadUndecidedChanges,
  tellFinished,
} from "./finish";
import {
  awaitReview,
  cancel,
  complete,
  isClosed,
  isParty,
  markKnown,
  reassign,
  returnToAssignee,
  type TaskPatch,
} from "./turn";
import { toTaskVO } from "./view";

const audit = (tx: Tx, input: Parameters<typeof insertAuditEvent>[1], at?: Date) =>
  insertAuditEvent(tx as unknown as Db, input, at);

type Change = z.output<typeof UpdateTaskInputSchema>;

const assertMayChange = (task: TaskPO, what: string): void => {
  assertOpen(task);
  if (!isPartyOrManager(task)) {
    throw forbidden(`Only the two people in a task, or an admin, can ${what}`);
  }
};

const finishStatus = async (
  tx: Tx,
  task: TaskPO,
  input: Change,
  at: Date,
): Promise<{ patch: TaskPatch; action: "task.completed" | null }> => {
  assertOpen(task);
  if (!isParty(task, myId())) {
    throw forbidden("Only the two people in a task can say it is done");
  }
  const undecided = await loadUndecidedChanges(tx, task.id);
  const held = undecided.filter((change) => change.heldFor);
  if (held.length > 0) {
    if (!input.discardDrafts) {
      throw conflict(
        `${held.length === 1 ? "A draft was" : `${held.length} drafts were`} prepared for this task and never took effect. To use what was prepared, say yes to it instead (tasks approve, with the draftsVersion they were shown). If the user did it another way, finish with discardDrafts to throw it away.`,
        "drafts_waiting",
        { changeRequestIds: held.map((change) => change.id) },
      );
    }
    await discardHeldDrafts(tx, task.id, at);
  }
  // Their own changes still with a reviewer: the task ends when those are approved.
  return undecided.length > held.length
    ? { patch: awaitReview(task, at), action: null }
    : { patch: complete(at), action: "task.completed" };
};

/** The note that goes with a change: said in the task, but asking nobody. */
const insertNote = async (tx: Tx, task: TaskPO, body: string, at: Date) => {
  await tx.insert(busabaseComments).values({
    id: id("com"),
    subjectType: "task",
    subjectId: task.id,
    taskId: task.id,
    authorId: myId(),
    body,
    sourceMeta: currentAuthorship(),
    createdAt: at,
    updatedAt: at,
  });
};

interface Outcome {
  before: TaskPO;
  task: TaskPO;
  finished: boolean;
}

/** Marking it as seen tells nobody anything; everything else does. */
const isOnlySeen = (input: Change): boolean => {
  const { taskId: _id, timeZone: _zone, seen: _seen, confirmedByUser: _yes, ...rest } = input;
  return Object.values(rest).every((value) => value === undefined);
};

const applyUpdate = async (db: Db, input: Change): Promise<Outcome> => {
  const me = myId();
  const seen = await loadVisibleTask(db, input.taskId);
  const assignee = input.assignee ? await resolvePerson(input.assignee) : null;
  if (!isOnlySeen(input)) assertPersonSaidSo(seen, assignee?.id ?? null, input.confirmedByUser);
  // Looked up before the transaction; a task never moves to other content.
  const cannotOpen =
    assignee && assignee.id !== seen.assigneeId
      ? await whoCannotOpen(seen.nodeId, [assignee])
      : null;
  const openToThem =
    assignee && assignee.id !== seen.assigneeId
      ? await changesOfTaskOpenTo(db, seen.id, assignee)
      : [];
  // Whoever finished it may have left since: then it is for the one who asked.
  const reopenFor =
    input.status === "open" && isClosed(seen)
      ? await stillHere([seen.assigneeId, seen.requesterId, me])
      : null;
  return db.transaction(async (tx) => {
    const before = await lockTask(tx, input.taskId);
    const at = now();
    let task = before;
    let finished = false;
    const change = async (patch: TaskPatch & Partial<TaskPO>) => {
      const [row] = await tx
        .update(busabaseTasks)
        .set({ ...patch, updatedAt: at })
        .where(eq(busabaseTasks.id, before.id))
        .returning();
      task = row as TaskPO;
    };
    const record = (
      action: Parameters<typeof insertAuditEvent>[1]["action"],
      metadata: Record<string, unknown> = {},
    ) => audit(tx, { action, actorId: me, taskId: before.id, metadata }, at);

    if (input.title !== undefined || input.brief !== undefined) {
      assertOpen(task);
      if (task.requesterId !== me && !getContextIsSpaceManager()) {
        throw forbidden("Only the person who asked can change what the task is");
      }
      await change({
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.brief === undefined ? {} : { brief: { ...task.brief, ...input.brief } }),
        turnKnownAt: task.assigneeId === me ? at : null,
      });
      await record("task.edited", input.title ? { title: input.title } : {});
    }

    if (input.dueDate !== undefined && input.dueDate !== task.dueDate) {
      assertMayChange(task, "change its day");
      const from = task.dueDate;
      await change({
        dueDate: input.dueDate,
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      });
      await record("task.due_changed", { from, to: input.dueDate });
    }

    if (input.visibility === "involved" && task.visibility !== "involved") {
      assertMayChange(task, "limit it");
      if (!task.assigneeId) {
        throw conflict("Somebody has to have the task before it can be limited", "no_assignee");
      }
      // Whoever was asked in it cannot read it any more, so it cannot wait for them.
      const stranded = task.waitingOnId !== null && !isParty(task, task.waitingOnId);
      await change({
        visibility: "involved",
        ...(stranded ? returnToAssignee(task, at, me) : {}),
      });
      await record("task.limited");
    }

    if (assignee && assignee.id !== task.assigneeId) {
      assertMayChange(task, "hand it over");
      if (task.visibility === "involved") {
        throw conflict(
          "Only two people may read this task, so it cannot go to somebody else. Create a new one for them",
          "involved_only",
        );
      }
      if (cannotOpen) throw cannotOpen;
      const from = task.assigneeId;
      await change(reassign(task, assignee.id, at, me));
      const notOpenToThem =
        openToThem.length > 0 ? notInArray(busabaseChangeRequests.id, openToThem) : undefined;
      await discardHeldDrafts(tx, task.id, at, { why: CANNOT_OPEN_IT, which: notOpenToThem });
      await letGoOfSentBack(tx, task.id, notOpenToThem);
      await tx
        .update(busabaseChangeRequests)
        .set({ heldFor: assignee.id })
        .where(
          and(
            eq(busabaseChangeRequests.taskId, task.id),
            isNotNull(busabaseChangeRequests.heldFor),
          ),
        );
      await record("task.reassigned", { from, to: assignee.id });
    }

    if (input.status === "done" && task.status !== "done") {
      const { patch, action } = await finishStatus(tx, task, input, at);
      await change(patch);
      finished = action !== null;
      if (action) await record(action);
    } else if (input.status === "cancelled" && task.status !== "cancelled") {
      assertOpen(task);
      if (task.requesterId !== me && !getContextIsSpaceManager()) {
        throw forbidden(
          "Only the person who asked, or an admin, can call a task off. If it cannot be done, tell them in the task: mention them and say why",
        );
      }
      await discardForCancel(tx, task, at);
      await change(cancel(at));
      await record("task.cancelled");
    } else if (input.status === "open" && isClosed(task)) {
      const mine = task.requesterId === me || getContextIsSpaceManager();
      if (task.status === "done" ? !isParty(task, me) : !mine) {
        throw forbidden("You cannot reopen this task");
      }
      const from = task.assigneeId;
      const assigneeId = reopenFor ?? from;
      await change({ ...returnToAssignee({ ...task, assigneeId }, at, me), assigneeId });
      await record("task.reopened");
      if (assigneeId !== from) await record("task.reassigned", { from, to: assigneeId });
    }

    if (input.note) await insertNote(tx, task, input.note, at);
    if (input.seen) {
      const known = markKnown(task, me, at);
      if (Object.keys(known).length > 0) {
        const [row] = await tx
          .update(busabaseTasks)
          .set(known)
          .where(eq(busabaseTasks.id, before.id))
          .returning();
        task = row as TaskPO;
      }
    }
    return { before, task, finished };
  });
};

/** One message per person about one update, however much it changed. */
const tellUpdated = async (db: Db, input: Change, { before, task, finished }: Outcome) => {
  const actorId = myId();
  const authorship = currentAuthorship();
  const note = {
    actorId,
    body: input.note ?? null,
    via: authorship?.agent?.name ?? authorship?.apiKeyName ?? null,
  };
  const tasks = [task];
  if (finished) return tellFinished(db, task, note);
  if (task.status === "cancelled" && before.status !== "cancelled") {
    return tellAboutTasks({
      what: "cancelled",
      tasks,
      to: [before.assigneeId, before.waitingOnId, task.requesterId],
      ...note,
    });
  }
  const others = [task.requesterId, task.assigneeId];
  if (isClosed(before) && !isClosed(task)) {
    return tellAboutTasks({ what: "reopened", tasks, to: others, ...note });
  }
  if (task.assigneeId !== before.assigneeId) {
    await tellAboutTasks({ what: "assigned", tasks, to: [task.assigneeId], ...note });
    return tellAboutTasks({
      what: "handed_over",
      tasks,
      to: [before.assigneeId, task.requesterId].filter((person) => person !== task.assigneeId),
      ...note,
    });
  }
  if (task.dueDate !== before.dueDate) {
    return tellAboutTasks({ what: "due_changed", tasks, to: others, ...note });
  }
  if (input.title !== undefined || input.brief !== undefined) {
    return tellAboutTasks({ what: "edited", tasks, to: others, ...note });
  }
  if (input.note) return tellAboutTasks({ what: "message", tasks, to: others, ...note });
};

export const updateTask = async (db: Db, input: UpdateTaskInput): Promise<TaskVO> => {
  assertCanWriteAsPerson("tasks");
  await ready();
  const parsed = UpdateTaskInputSchema.parse(input);
  const { discardDrafts: _discard, ...asked } = parsed;
  if (!parsed.seen && isOnlySeen(asked)) {
    throw new ORPCError("BAD_REQUEST", { message: "Say what to change" });
  }
  if (parsed.status && (parsed.assignee || parsed.dueDate !== undefined)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Finish or reopen a task in one step, hand it over or move its day in another",
    });
  }
  const outcome = await applyUpdate(db, parsed);
  if (!isOnlySeen(asked)) await tellUpdated(db, parsed, outcome);
  await refreshTaskPages(myId());
  return toTaskVO(db, outcome.task);
};
