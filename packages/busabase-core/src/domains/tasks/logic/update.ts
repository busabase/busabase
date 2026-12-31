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
import { getContextIsSpaceManager, resolveUserRefs } from "../../../context";
import { busabaseChangeRequests, busabaseComments } from "../../../db/schema";
import { type AuditEventInput, insertAuditEvent } from "../../../logic/audit-writer";
import { assertCanWriteAsPerson, currentAuthorship } from "../../../logic/authorship";
import { recordCommentEvent } from "../../../logic/comment-audit";
import { id, now } from "../../../logic/kernel";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import { changeDays, type TaskDays } from "../utils/task-days";
import {
  assertOpen,
  conflict,
  type Db,
  forbidden,
  isPartyOrManager,
  joinedReaders,
  loadVisibleTask,
  lockTask,
  mayHandOver,
  myId,
  ready,
  resolvePerson,
  resolveTeam,
  stillHere,
  type Tx,
  whoCannotOpen,
  whoHears,
  whyNotTeam,
} from "./access";
import { refreshTaskPages, tellAboutTasks } from "./announce";
import { assertPersonAgreed, assertPersonSaidSo } from "./ask-first";
import { tellOffered } from "./create";
import { changesOfTaskOpenTo } from "./drafts";
import { assertDays } from "./due";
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
  isInTask,
  isParty,
  join,
  joinedIds,
  leave,
  markKnown,
  putBack,
  reassign,
  returnToAssignee,
  type TaskPatch,
  takeOn,
  turnOf,
} from "./turn";
import { toTaskVO } from "./view";

type Change = z.output<typeof UpdateTaskInputSchema>;

type Words = Record<string, string | null>;

/** The parts of the request that read differently now, as they were and as they are. */
const whatChanged = (
  task: TaskPO,
  { title, brief }: Pick<Change, "title" | "brief">,
): { from: Words; to: Words } | null => {
  const old: Words = { title: task.title, ...task.brief };
  const from: Words = {};
  const to: Words = {};
  for (const [part, words] of Object.entries({ title, ...brief })) {
    if (words === undefined || (words || null) === (old[part] || null)) continue;
    from[part] = old[part] || null;
    to[part] = words || null;
  }
  return Object.keys(to).length > 0 ? { from, to } : null;
};

const assertMayChange = (task: TaskPO, what: string): void => {
  assertOpen(task);
  if (!isPartyOrManager(task)) {
    throw forbidden(`Only the two people in a task, or an admin, can ${what}`);
  }
};

const assertMayHandOver = (task: TaskPO): void => {
  assertOpen(task);
  if (!mayHandOver(task)) {
    throw forbidden(
      "Only whoever's turn it is, the one who asked, or an admin can hand a task over",
    );
  }
};

const assertNotLimited = (task: TaskPO): void => {
  if (task.visibility !== "involved") return;
  throw conflict(
    "Only two people may read this task, so it cannot go to somebody else. Create a new one for them",
    "involved_only",
  );
};

const draftsWaiting = (held: readonly { id: string }[]) =>
  conflict(
    `${held.length === 1 ? "A draft was" : `${held.length} drafts were`} prepared for this task and never took effect. To use what was prepared, say yes to it instead (tasks approve, with the draftsVersion they were shown). If it is not wanted, send the same request with discardDrafts to throw it away.`,
    "drafts_waiting",
    { changeRequestIds: held.map((change) => change.id) },
  );

/**
 * Somebody else has it. Carries only the id out of the transaction: looking up the
 * name asks the host, which must not wait for a second connection in there.
 */
class TakenBy extends Error {
  constructor(readonly personId: string) {
    super("already taken");
  }
}

const alreadyTaken = async (personId: string) => {
  const person = (await resolveUserRefs([personId])).get(personId);
  const name = person?.name?.trim() || person?.email || "Somebody";
  return conflict(`${name} was faster and has this task now`, "already_taken", { by: name });
};

const finishStatus = async (
  tx: Tx,
  task: TaskPO,
  input: Change,
  at: Date,
): Promise<{ patch: TaskPatch; action: "task.completed" | "task.handed_in" }> => {
  assertOpen(task);
  if (!isInTask(task, myId())) {
    throw forbidden("Only the people in a task can say it is done. Join it first");
  }
  const undecided = await loadUndecidedChanges(tx, task.id);
  const held = undecided.filter((change) => change.heldFor);
  if (held.length > 0) {
    // Not theirs to throw away.
    if (!isParty(task, myId())) {
      throw conflict(
        "A draft was prepared for this task and waits for the yes of whoever has it. Until then only they, or the one who asked, can finish it",
        "drafts_waiting",
      );
    }
    if (!input.discardDrafts) throw draftsWaiting(held);
    await discardHeldDrafts(tx, task.id, at);
  }
  // Their own changes still with a reviewer: the task ends when those are approved.
  return undecided.length > held.length
    ? { patch: awaitReview(task, at), action: "task.handed_in" }
    : { patch: complete(task, at, myId()), action: "task.completed" };
};

/** The note that goes with a change: said in the task, but asking nobody. */
const insertNote = async (tx: Tx, task: TaskPO, body: string, at: Date) => {
  const [note] = await tx
    .insert(busabaseComments)
    .values({
      id: id("com"),
      subjectType: "task",
      subjectId: task.id,
      taskId: task.id,
      authorId: myId(),
      body,
      sourceMeta: currentAuthorship(),
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  if (note) await recordCommentEvent(tx, "comment.created", note, at);
};

interface Outcome {
  before: TaskPO;
  task: TaskPO;
  finished: boolean;
}

/** Marking it as seen tells nobody anything; everything else does. */
const isOnlySeen = (input: Change): boolean => {
  const {
    taskId: _id,
    timeZone: _zone,
    seen: _seen,
    confirmedByUser: _yes,
    confirmation: _code,
    ...rest
  } = input;
  return Object.values(rest).every((value) => value === undefined);
};

const newDays = (task: TaskDays, input: Pick<Change, "dueDate" | "startDate">): TaskDays => {
  const days = changeDays(task, input);
  assertDays(days);
  return days;
};

const movesDays = (from: TaskDays, to: TaskDays): boolean =>
  from.dueDate !== to.dueDate || from.startDate !== to.startDate;

const applyUpdate = async (db: Db, input: Change): Promise<Outcome> => {
  const me = myId();
  const seen = await loadVisibleTask(db, input.taskId);
  const assignee = input.assignee ? await resolvePerson(input.assignee) : null;
  const team = input.team ? await resolveTeam(input.team) : null;
  if (team || (assignee && assignee.id !== me)) {
    // Whoever gets it is asked, by email, like for a new task.
    const { title = seen.title } = input;
    assertPersonAgreed(
      [{ assignee, ...newDays(seen, input), nodeId: seen.nodeId, team, title }],
      input.confirmation,
    );
  } else if (!isOnlySeen(input)) {
    assertPersonSaidSo(seen, input.confirmedByUser);
  }
  const teamCannotOpen = team && (await whyNotTeam(team, seen.nodeId));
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
  // When nobody had it, nobody has it again.
  const reopenFor =
    input.status === "open" && isClosed(seen) && seen.assigneeId
      ? await stillHere([seen.assigneeId, seen.requesterId, me])
      : null;
  const save = async (tx: Tx): Promise<Outcome> => {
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
    const record = (action: AuditEventInput["action"], metadata: Record<string, unknown> = {}) =>
      insertAuditEvent(tx, { action, actorId: me, taskId: before.id, metadata }, at);

    if (input.join && !isInTask(task, me)) {
      assertOpen(task);
      if (task.visibility === "involved") {
        throw conflict(
          "Only two people may read this task, so nobody can join it",
          "involved_only",
        );
      }
      await change(join(task, me));
      await record("task.joined");
    }

    if (input.leave && isInTask(task, me)) {
      assertOpen(task);
      if (isParty(task, me)) {
        throw conflict(
          "They asked for this task or have it, so they cannot leave it. Hand it to somebody else instead",
          "cannot_leave",
        );
      }
      if (turnOf(task) === me) {
        throw conflict(
          "It is their turn. Answer or hand it to somebody else first",
          "cannot_leave",
        );
      }
      await change(leave(task, me));
      await record("task.left");
    }

    if (input.title !== undefined || input.brief !== undefined) {
      assertOpen(task);
      if (task.requesterId !== me && !getContextIsSpaceManager()) {
        throw forbidden("Only the person who asked can change what the task is");
      }
      const edit = whatChanged(task, input);
      await change({
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.brief === undefined ? {} : { brief: { ...task.brief, ...input.brief } }),
        turnKnownAt: task.assigneeId === me ? at : null,
      });
      if (edit) await record("task.edited", edit);
    }

    const days = newDays(task, input);
    if (movesDays(task, days)) {
      assertMayChange(task, "change its day");
      const { dueDate: from, startDate: fromStart } = task;
      await change({ ...days, ...(input.timeZone ? { timeZone: input.timeZone } : {}) });
      await record("task.due_changed", {
        from,
        to: days.dueDate,
        ...(fromStart || days.startDate ? { fromStart, toStart: days.startDate } : {}),
      });
    }

    if (input.visibility === "involved" && task.visibility !== "involved") {
      assertMayChange(task, "limit it");
      if (!task.assigneeId) {
        throw conflict("Somebody has to have the task before it can be limited", "no_assignee");
      }
      // Whoever was asked in it cannot read it any more, so it cannot wait for them.
      const stranded = task.waitingOnId !== null && !isParty(task, task.waitingOnId);
      const removed = joinedIds(task);
      await change({
        visibility: "involved",
        ...(stranded ? returnToAssignee(task, at, me) : {}),
        participantIds: [],
      });
      await record("task.limited", removed.length > 0 ? { removed } : {});
    }

    if (input.take && task.assigneeId !== me) {
      assertOpen(task);
      // Whoever was faster keeps it, also when this person could hand it over.
      if (task.assigneeId) throw new TakenBy(task.assigneeId);
      await change(takeOn(task, me, at));
      await record("task.reassigned", { from: null, to: me });
    }

    if (input.assignee === null || team) {
      assertMayHandOver(task);
      assertNotLimited(task);
      if (teamCannotOpen) throw teamCannotOpen;
      const from = task.assigneeId;
      // Already offered to them, by an earlier copy of this request for one.
      const isOffered = !from && (team === null || task.assigneeTeamId === team.id);
      if (!isOffered) {
        const held = (await loadUndecidedChanges(tx, task.id)).filter((draft) => draft.heldFor);
        // Nobody would be there to say yes to them.
        if (held.length > 0 && !input.discardDrafts) throw draftsWaiting(held);
        await discardHeldDrafts(tx, task.id, at, { why: "Nobody has the task any more" });
        await letGoOfSentBack(tx, task.id);
        await change({ ...putBack(task, at), assigneeTeamId: team?.id ?? null });
        await record("task.reassigned", { from, to: null, ...(team ? { teamId: team.id } : {}) });
      }
    }

    if (assignee && assignee.id !== task.assigneeId) {
      assertMayHandOver(task);
      assertNotLimited(task);
      if (cannotOpen) throw cannotOpen;
      const from = task.assigneeId;
      await change({ ...reassign(task, assignee.id, at, me), assigneeTeamId: null });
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
      finished = action === "task.completed";
      await record(action);
    } else if (input.status === "cancelled" && task.status !== "cancelled") {
      assertOpen(task);
      if (task.requesterId !== me && !getContextIsSpaceManager()) {
        throw forbidden(
          "Only the person who asked, or an admin, can call a task off. If it cannot be done, tell them in the task: mention them and say why",
        );
      }
      await discardForCancel(tx, task, at);
      await change(cancel(at, me));
      await record("task.cancelled");
    } else if (input.status === "open" && isClosed(task)) {
      const mine = task.requesterId === me || getContextIsSpaceManager();
      if (task.status === "done" ? !isInTask(task, me) : !mine) {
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
  };
  try {
    return await db.transaction(save);
  } catch (error) {
    if (error instanceof TakenBy) throw await alreadyTaken(error.personId);
    throw error;
  }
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
  const shutOut = new Set(task.visibility === before.visibility ? [] : await joinedReaders(before));
  // Only what they could still read: neither the note nor what else changed.
  await tellAboutTasks({ what: "limited", tasks: [before], to: [...shutOut], actorId });
  if (finished) return tellFinished(db, task, note);
  if (task.status === "cancelled" && before.status !== "cancelled") {
    const waitedFor = shutOut.has(before.waitingOnId ?? "") ? null : before.waitingOnId;
    return tellAboutTasks({
      what: "cancelled",
      tasks,
      to: [waitedFor, ...(await whoHears(task))],
      ...note,
    });
  }
  if (isClosed(before) && !isClosed(task)) {
    return tellAboutTasks({ what: "reopened", tasks, to: await whoHears(task), ...note });
  }
  if (input.take && task.assigneeId !== before.assigneeId) {
    return tellAboutTasks({ what: "taken", tasks, to: await whoHears(task), ...note });
  }
  const isOffered = !task.assigneeId && task.assigneeTeamId !== before.assigneeTeamId;
  if (task.assigneeId !== before.assigneeId || (isOffered && task.assigneeTeamId)) {
    await tellAboutTasks({ what: "assigned", tasks, to: [task.assigneeId], ...note });
    const told = (await tellOffered(tasks, note)).add(task.assigneeId ?? "");
    return tellAboutTasks({
      what: "handed_over",
      tasks,
      to: [before.assigneeId, ...(await whoHears(task))].filter(
        (personId) => personId !== null && !told.has(personId),
      ),
      hadItId: before.assigneeId,
      ...note,
    });
  }
  if (movesDays(before, task)) {
    return tellAboutTasks({ what: "due_changed", tasks, to: await whoHears(task), ...note });
  }
  if (input.title !== undefined || input.brief !== undefined) {
    return tellAboutTasks({ what: "edited", tasks, to: await whoHears(task), ...note });
  }
  if (input.note) {
    return tellAboutTasks({ what: "message", tasks, to: await whoHears(task), ...note });
  }
  const isIn = isInTask(task, actorId);
  if (isIn !== isInTask(before, actorId)) {
    return tellAboutTasks({
      what: isIn ? "joined" : "left",
      tasks,
      to: [task.requesterId, task.assigneeId],
      ...note,
    });
  }
};

export const updateTask = async (db: Db, input: UpdateTaskInput): Promise<TaskVO> => {
  assertCanWriteAsPerson("tasks");
  await ready();
  const parsed = UpdateTaskInputSchema.parse(input);
  const { discardDrafts: _discard, ...asked } = parsed;
  if (!parsed.seen && isOnlySeen(asked)) {
    throw new ORPCError("BAD_REQUEST", { message: "Say what to change" });
  }
  const handsOver = [parsed.assignee !== undefined, parsed.team, parsed.take].filter(Boolean);
  if (handsOver.length > 1) {
    throw new ORPCError("BAD_REQUEST", { message: "Give one of assignee, team or take" });
  }
  if (parsed.leave && (parsed.join || parsed.take || parsed.status)) {
    throw new ORPCError("BAD_REQUEST", { message: "Leave a task in a step of its own" });
  }
  if (
    parsed.status &&
    (handsOver.length > 0 || parsed.dueDate !== undefined || parsed.startDate !== undefined)
  ) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Finish or reopen a task in one step, hand it over or move its day in another",
    });
  }
  const outcome = await applyUpdate(db, parsed);
  if (!isOnlySeen(asked)) await tellUpdated(db, parsed, outcome);
  await refreshTaskPages(myId());
  return toTaskVO(db, outcome.task);
};
