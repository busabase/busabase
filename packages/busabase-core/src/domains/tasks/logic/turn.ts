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
  | "turnSince"
  | "turnKnownAt"
  | "closedAt"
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
  /** The assignee asked `askedId`; it is their turn now. */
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
 * Mentioning somebody makes it their turn; their answer gives it back.
 *
 * Only the assignee can pass it on: anybody else who mentions a person just asks
 * that person something, and the task stays where it is.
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
  if (task.status === "waiting" && task.waitingOnId === authorId) {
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
  const askedId = waitsForReview(task)
    ? null
    : (mentionedIds.find((id) => id !== authorId) ?? null);
  if (askedId) {
    return {
      patch: pass(task, { status: "waiting", waitingOnId: askedId }, at, author),
      effect: "asked",
      askedId,
    };
  }
  return {
    patch: {
      ...(task.status === "open" ? { status: "in_progress" as const } : {}),
      ...(author && task.status !== "waiting" ? { turnKnownAt: at } : {}),
    },
    effect: "said",
    askedId: null,
  };
};

/** The assignee deleted the question it waited on: back to them. */
export const questionWithdrawn = (
  task: TaskState,
  comment: { authorId: string; createdAt: Date },
  at: Date,
): TaskPatch =>
  task.status === "waiting" &&
  task.waitingOnId !== null &&
  comment.authorId === task.assigneeId &&
  comment.createdAt.getTime() === task.turnSince.getTime()
    ? pass(task, { status: "in_progress", waitingOnId: null }, at, comment.authorId)
    : {};

export const complete = (at: Date): TaskPatch => ({
  status: "done",
  waitingOnId: null,
  closedAt: at,
  ...NO_CLAIM,
});

export const cancel = (at: Date): TaskPatch => ({ ...complete(at), status: "cancelled" });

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
});

export const reassign = (
  task: TaskState,
  assigneeId: string,
  at: Date,
  knownTo: string | null,
): TaskPatch => pass(task, { status: "open", waitingOnId: null, assigneeId }, at, knownTo);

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
  turnOf(task) === personId && task.turnKnownAt === null ? { turnKnownAt: at } : {};
