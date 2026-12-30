/**
 * Whose turn a task is, and what each thing people do changes about it.
 *
 * Pure on purpose: every rule about turns is here and nowhere else, so that a
 * comment, a button and an agent all move a task the same way.
 */

import type { TaskPO } from "../schema/tasks";

export type TaskState = Pick<
  TaskPO,
  | "status"
  | "requesterId"
  | "assigneeId"
  | "waitingOnId"
  | "participantIds"
  | "turnSince"
  | "turnKnownAt"
  | "closedAt"
  | "closedById"
  | "claimedBy"
  | "claimId"
  | "claimExpiresAt"
>;

export type TaskPatch = Partial<Omit<TaskState, "requesterId">>;

const NO_CLAIM = { claimedBy: null, claimId: null, claimExpiresAt: null } as const;

export const isClosed = (task: Pick<TaskState, "status">): boolean =>
  task.status === "done" || task.status === "cancelled";

/** They said yes or finished, and somebody else still has to approve the change. */
export const waitsForReview = (task: Pick<TaskState, "status" | "waitingOnId">): boolean =>
  task.status === "waiting" && task.waitingOnId === null;

/** The one person who has to do something now; null when closed or with a reviewer. */
export const turnOf = (
  task: Pick<TaskState, "status" | "assigneeId" | "waitingOnId">,
): string | null => {
  if (isClosed(task)) return null;
  return task.status === "waiting" ? task.waitingOnId : task.assigneeId;
};

export const isParty = (
  task: Pick<TaskState, "requesterId" | "assigneeId">,
  personId: string,
): boolean => task.requesterId === personId || task.assigneeId === personId;

type People = Pick<TaskState, "requesterId" | "assigneeId" | "waitingOnId" | "participantIds">;

/** Whoever has a part in it besides the two people, in the order they joined. */
export const joinedIds = (task: People): string[] =>
  [...new Set([...task.participantIds, ...(task.waitingOnId ? [task.waitingOnId] : [])])].filter(
    (personId) => !isParty(task, personId),
  );

/** The two people, or somebody who joined: they may finish it. */
export const isInTask = (task: People, personId: string): boolean =>
  isParty(task, personId) || joinedIds(task).includes(personId);

/** They stay in it, whoever has it next. Whoever asked for it always is. */
const keepIn = (
  task: Pick<TaskState, "requesterId" | "participantIds">,
  personId: string | null,
): Pick<TaskPatch, "participantIds"> =>
  personId === null || personId === task.requesterId || task.participantIds.includes(personId)
    ? {}
    : { participantIds: [...task.participantIds, personId] };

export const join = keepIn;

export const leave = (
  task: Pick<TaskState, "participantIds">,
  personId: string,
): Pick<TaskPatch, "participantIds"> => ({
  participantIds: task.participantIds.filter((id) => id !== personId),
});

/** A claim counts only while it has not run out and the agent is not waiting for somebody. */
export const activeClaim = (
  task: Pick<TaskState, "status" | "claimedBy" | "claimId" | "claimExpiresAt">,
  at: Date,
): { by: string; id: string; expiresAt: Date } | null =>
  task.claimId &&
  task.claimExpiresAt &&
  task.claimExpiresAt > at &&
  task.status !== "waiting" &&
  !isClosed(task)
    ? { by: task.claimedBy ?? "agent", id: task.claimId, expiresAt: task.claimExpiresAt }
    : null;

/**
 * Give the turn to somebody. The clock starts again even when it stays with the
 * same person, because something new happened; `knownTo` is whoever caused it.
 */
const pass = (
  task: TaskState,
  next: Pick<TaskPatch, "status" | "assigneeId" | "waitingOnId">,
  at: Date,
  knownTo: string | null,
): TaskPatch => {
  const after = { ...task, ...next };
  const turn = turnOf(after);
  return {
    ...next,
    ...(after.status === "in_progress" ? {} : NO_CLAIM),
    turnSince: at,
    turnKnownAt: turn !== null && turn === knownTo ? at : null,
  };
};

export type CommentEffect =
  /** Whoever's turn it was asked `askedId`; it is theirs now. */
  | "asked"
  /** Whoever it waited for answered; back to the assignee. */
  | "answered"
  /** Words only: nobody's turn changed. */
  | "said";

export interface CommentOutcome {
  patch: TaskPatch;
  effect: CommentEffect;
  askedId: string | null;
}

/**
 * Mentioning somebody makes it their turn; their answer gives it back, unless
 * they mention the next person. So several people can pass a task on in it.
 *
 * Only the assignee and whoever's turn it is can do that: anybody else who
 * mentions a person just asks that person something, and the task stays where it is.
 */
export const turnAfterComment = (
  task: TaskState,
  comment: { authorId: string; byAgent: boolean; mentionedIds: readonly string[] },
  at: Date,
): CommentOutcome => {
  const { authorId, byAgent, mentionedIds } = comment;
  // What an agent wrote does not mean that its person knows.
  const author = byAgent ? null : authorId;
  if (isClosed(task)) return { patch: {}, effect: "said", askedId: null };
  const [firstNamed = null] = mentionedIds.filter((id) => id !== authorId);
  const askNext = (askedId: string): CommentOutcome => ({
    patch: {
      ...pass(task, { status: "waiting", waitingOnId: askedId }, at, author),
      ...keepIn(task, askedId),
    },
    effect: "asked",
    askedId,
  });
  if (task.status === "waiting" && task.waitingOnId === authorId) {
    if (firstNamed && firstNamed !== task.assigneeId) return askNext(firstNamed);
    return {
      patch: pass(task, { status: "in_progress", waitingOnId: null }, at, author),
      effect: "answered",
      askedId: null,
    };
  }
  if (task.assigneeId !== authorId) {
    // New words for whoever has it: show them again, also when they had seen it.
    return { patch: { turnKnownAt: null }, effect: "said", askedId: null };
  }
  // With a reviewer, a question is only a question: the review goes on meanwhile.
  if (firstNamed && !waitsForReview(task)) return askNext(firstNamed);
  return {
    patch: {
      ...(task.status === "open" ? { status: "in_progress" as const } : {}),
      ...(author && task.status !== "waiting" ? { turnKnownAt: at } : {}),
    },
    effect: "said",
    askedId: null,
  };
};

/** The question it waited on was deleted: back to whoever asked it. */
export const questionWithdrawn = (
  task: TaskState,
  comment: { authorId: string; createdAt: Date; mentionedIds: readonly string[] },
  at: Date,
): TaskPatch => {
  const { authorId, createdAt, mentionedIds } = comment;
  if (
    task.status !== "waiting" ||
    task.waitingOnId === null ||
    !mentionedIds.includes(task.waitingOnId) ||
    createdAt.getTime() !== task.turnSince.getTime()
  ) {
    return {};
  }
  const before =
    authorId === task.assigneeId
      ? { status: "in_progress" as const, waitingOnId: null }
      : { status: "waiting" as const, waitingOnId: authorId };
  return pass(task, before, at, authorId);
};

/** Finished, by `actorId`. It is news to whoever asked for it, unless they said so themselves. */
export const complete = (
  task: Pick<TaskState, "requesterId">,
  at: Date,
  actorId: string,
): TaskPatch => ({
  status: "done",
  waitingOnId: null,
  closedAt: at,
  closedById: actorId,
  turnKnownAt: task.requesterId === actorId ? at : null,
  ...NO_CLAIM,
});

export const cancel = (at: Date, actorId: string): TaskPatch => ({
  status: "cancelled",
  waitingOnId: null,
  closedAt: at,
  closedById: actorId,
  ...NO_CLAIM,
});

/** Who does not know yet that what they asked for is finished; null when there is no such news. */
export const isNewsFor = (
  task: Pick<TaskState, "status" | "requesterId" | "assigneeId" | "turnKnownAt" | "closedById">,
): string | null =>
  task.status === "done" &&
  task.turnKnownAt === null &&
  (task.closedById ?? task.assigneeId) !== task.requesterId
    ? task.requesterId
    : null;

/** Nobody has it, and somebody has to be found or to take it. */
export const isUnassigned = (task: Pick<TaskState, "status" | "assigneeId">): boolean =>
  !isClosed(task) && task.assigneeId === null;

/** It is open again who does it. */
export const putBack = (task: TaskState, at: Date): TaskPatch =>
  pass(task, { status: "open", waitingOnId: null, assigneeId: null }, at, null);

/** Finished as far as the two are concerned; a reviewer has the last word. */
export const awaitReview = (task: TaskState, at: Date): TaskPatch =>
  pass(task, { status: "waiting", waitingOnId: null }, at, null);

/**
 * An agent prepared something. Its person has to look at it, so what they knew
 * before does not count any more. Not while the task waits for somebody's answer.
 */
export const draftPrepared = (task: TaskState, at: Date): TaskPatch =>
  waitsForReview(task) || (task.assigneeId !== null && turnOf(task) === task.assigneeId)
    ? pass(task, { status: "in_progress", waitingOnId: null }, at, null)
    : {};

/** Back to the assignee, whoever had it: not finished after all, or sent back. */
export const returnToAssignee = (task: TaskState, at: Date, knownTo: string | null): TaskPatch => ({
  ...pass(task, { status: "open", waitingOnId: null }, at, knownTo),
  closedAt: null,
  closedById: null,
});

/** Whoever had it stays in it: they did a part of it. */
export const reassign = (
  task: TaskState,
  assigneeId: string,
  at: Date,
  knownTo: string | null,
): TaskPatch => ({
  ...pass(task, { status: "open", waitingOnId: null, assigneeId }, at, knownTo),
  ...keepIn(task, task.assigneeId),
});

/** They said that they do it, so they know, and nobody has to remind them before its day. */
export const takeOn = (task: TaskState, personId: string, at: Date): TaskPatch =>
  pass(task, { status: "in_progress", waitingOnId: null, assigneeId: personId }, at, personId);

/**
 * Whether the task stops without the person whose turn it is. Once they know it
 * and are working on it, it leaves them alone until its day; a draft that waits
 * for their yes always needs them.
 */
export const needsThem = (
  task: Pick<TaskState, "status" | "assigneeId" | "waitingOnId" | "turnKnownAt">,
  { draftReady, due }: { draftReady: boolean; due: boolean },
): boolean =>
  turnOf(task) !== null &&
  (task.status !== "in_progress" || draftReady || due || task.turnKnownAt === null);

/** The person has it in front of them, or was told about it. */
export const markKnown = (task: TaskState, personId: string, at: Date): TaskPatch =>
  (turnOf(task) ?? isNewsFor(task)) === personId && task.turnKnownAt === null
    ? { turnKnownAt: at }
    : {};
