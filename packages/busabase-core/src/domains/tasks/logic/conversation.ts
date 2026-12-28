import "server-only";

/**
 * What a comment does to a task: the words are stored as any other comment
 * (`logic/comments.ts`), and whoever is mentioned gets the turn. Also the other
 * way round, a comment that is handed over as a task.
 */

import { ORPCError } from "@orpc/server";
import type { CommentSubjectType } from "busabase-contract/types";
import type { BusabaseTaskNotice } from "../../../context";
import type { CommentPO } from "../../../db/schema";
import { isAgentRequest } from "../../../logic/authorship";
import type { NormalizedCommentMention } from "../../../logic/comment-mentions";
import { commentVia } from "../../../logic/vo";
import type { TaskPO } from "../schema/tasks";
import { type Db, loadVisibleTask, lockTaskRow, nodeOfRecord, type Tx } from "./access";
import { tellAboutTasks } from "./announce";
import { insertTasks } from "./create";
import { saveTask } from "./finish";
import { type CommentOutcome, questionWithdrawn, turnAfterComment } from "./turn";

export interface TaskComment extends CommentOutcome {
  task: TaskPO;
  mentionedIds: readonly string[];
}

/** Moves the task in the same transaction that saves the words. */
export const applyCommentToTask = async (
  tx: Tx,
  comment: CommentPO,
  mentionedIds: readonly string[],
): Promise<TaskComment> => {
  const task = await lockTaskRow(tx, comment.taskId as string);
  if (!task) throw new ORPCError("NOT_FOUND", { message: "This task was deleted" });
  const at = comment.createdAt;
  const outcome = turnAfterComment(
    task,
    // An agent that did not say its name is one all the same.
    { authorId: comment.authorId, byAgent: isAgentRequest(), mentionedIds },
    at,
  );
  return { ...outcome, task: await saveTask(tx, task.id, outcome.patch, at), mentionedIds };
};

/** One message per person; the one that asks the most of them wins. */
export const tellAboutTaskComment = async (
  comment: CommentPO,
  { task, effect, askedId, mentionedIds }: TaskComment,
): Promise<void> => {
  const notices = new Map<string, BusabaseTaskNotice>();
  const tell = (personId: string | null, what: BusabaseTaskNotice) => {
    if (personId && !notices.has(personId)) notices.set(personId, what);
  };
  if (effect === "asked") tell(askedId, "asked");
  if (effect === "answered") tell(task.assigneeId, "answered");
  for (const personId of mentionedIds) tell(personId, "mentioned");
  tell(task.requesterId, "message");
  tell(task.assigneeId, "message");
  for (const what of new Set(notices.values())) {
    await tellAboutTasks({
      what,
      tasks: [task],
      to: [...notices].filter(([, theirs]) => theirs === what).map(([personId]) => personId),
      actorId: comment.authorId,
      body: comment.body,
      via: commentVia(comment),
    });
  }
};

/** An edit named people the comment had not mentioned before. */
export const tellMentionedInTask = async (
  db: Db,
  comment: CommentPO,
  mentionedIds: readonly string[],
): Promise<void> => {
  await tellAboutTasks({
    what: "mentioned",
    tasks: [await loadVisibleTask(db, comment.taskId as string)],
    to: mentionedIds,
    actorId: comment.authorId,
    body: comment.body,
    via: commentVia(comment),
  });
};

/** The question a task waits on was deleted, so nobody has to answer it any more. */
export const withdrawQuestion = async (tx: Tx, comment: CommentPO, at: Date): Promise<void> => {
  const task = await lockTaskRow(tx, comment.taskId as string);
  if (task) await saveTask(tx, task.id, questionWithdrawn(task, comment, at), at);
};

// ── A comment handed over as a task ───────────────────────────────────────────

const BECOMES_A_TASK_ON: readonly CommentSubjectType[] = ["node", "record"];

/** Checked before anything is written. */
export const assertCanBecomeTask = (
  comment: { subjectType: CommentSubjectType; replyToCommentId?: string },
  mentions: readonly NormalizedCommentMention[],
): void => {
  const refuse = (message: string) => {
    throw new ORPCError("BAD_REQUEST", { message, data: { reason: "cannot_become_task" } });
  };
  if (!BECOMES_A_TASK_ON.includes(comment.subjectType) || comment.replyToCommentId) {
    refuse("Only a new comment on content or on a record can be handed over as a task");
  }
  if (!mentions.some((mention) => mention.type === "member")) {
    refuse("Mention the person who should do it");
  }
  if (mentions.some((mention) => mention.type === "agent")) {
    refuse("Mention people only: a task goes to a person, whose own agent can work on it");
  }
  if (isAgentRequest()) {
    refuse("Agents ask for something with tasks.create, after a yes from the person they work for");
  }
};

const MAX_TITLE_FROM_COMMENT = 120;

/** What is left of the words without the names they were addressed to. */
const withoutMentions = (body: string, mentions: readonly NormalizedCommentMention[]): string =>
  [...mentions]
    .sort((left, right) => right.start - left.start)
    .reduce((text, { start, end }) => `${text.slice(0, start)} ${text.slice(end)}`, body)
    .replace(/[^\S\n]+/g, " ")
    .replace(/^[\s,，、:：]+|[\s,，、:：]+$/g, "");

/** The first line says what to do. When there is more, all of it goes along. */
export const toTaskWords = (
  body: string,
  mentions: readonly NormalizedCommentMention[],
): { title: string; why: string | null } => {
  const text = withoutMentions(body, mentions);
  if (!text) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Say what they should do",
      data: { reason: "cannot_become_task" },
    });
  }
  const firstLine = text.split("\n", 1)[0]?.trim() ?? text;
  const letters = [...firstLine];
  const title =
    letters.length > MAX_TITLE_FROM_COMMENT
      ? `${letters.slice(0, MAX_TITLE_FROM_COMMENT - 1).join("")}…`
      : firstLine;
  return { title, why: title === text ? null : text };
};

/** One task for each person the comment mentions. */
export const createTasksFromComment = async (
  tx: Tx,
  comment: CommentPO,
  mentions: readonly NormalizedCommentMention[],
  { dueDate, timeZone }: { dueDate?: string | null; timeZone?: string },
): Promise<TaskPO[]> => {
  const { title, why } = toTaskWords(comment.body, mentions);
  const nodeId = comment.recordId ? await nodeOfRecord(tx, comment.recordId) : comment.nodeId;
  const people = new Set(
    mentions.filter(({ type }) => type === "member").map(({ targetId }) => targetId),
  );
  return insertTasks(
    tx,
    [...people].map((assigneeId) => ({
      title,
      assigneeId,
      brief: why ? { why } : {},
      dueDate: dueDate ?? null,
      visibility: "public" as const,
      nodeId,
      recordId: comment.recordId,
    })),
    { timeZone, sourceCommentId: comment.id },
  );
};
