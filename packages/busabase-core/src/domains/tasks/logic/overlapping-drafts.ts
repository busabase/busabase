import "server-only";

/**
 * Several drafts can wait for one yes, and that yes must never find two answers
 * for the same content. So what a newer draft says is taken out of the earlier
 * ones; whatever else those say still stands. Agents that have to change a draft
 * send the change again rather than rework the one that is there, and this makes
 * that come out right.
 */

import { isDeepStrictEqual } from "node:util";
import type { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getContextSpaceId, getContextTask } from "../../../context";
import type { getDb } from "../../../db";
import {
  busabaseChangeRequests,
  busabaseComments,
  busabaseCommits,
  busabaseOperations,
  type CommitPO,
  type OperationPO,
} from "../../../db/schema";
import { insertCommit } from "../../../logic/commits";
import { projectCommitFields } from "../../../logic/field-values";
import { id, rootNodeIdForSpace, strictlyLater } from "../../../logic/kernel";
import { conflict, type Db, lockTaskRow, myId, type Tx } from "./access";
import { loadUndecidedChanges } from "./finish";
import { isSentBack } from "./view";

/** In `sourceMeta` of a draft that a newer one took something, or everything, from: that one's id. */
export const REPLACED_BY = "replacedBy";

/** Beside it: what the lists of that one named and the newer version of them does not. */
export const DROPPED_LINKS = "droppedLinks";

/**
 * In `sourceMeta` of a change that was written for links set from the other side
 * of a two-way relation. Nobody sent its fields along: each one is there on purpose.
 */
export const LINKS_FROM_OTHER_SIDE = "linksFromOtherSide";

type Payload = Record<string, unknown>;
type Commits = ReadonlyMap<string, Pick<CommitPO, "payload" | "message" | "author">>;
type Step = Pick<
  OperationPO,
  | "id"
  | "changeRequestId"
  | "operation"
  | "baseId"
  | "nodeId"
  | "filePath"
  | "targetRecordId"
  | "headCommitId"
  | "baseCommitId"
>;

/** Kinds that carry all of the content they are about, not a part of it. */
const WHOLE_CONTENT =
  /^((doc|folder|file_version)_update|.+_document_update|.+_file_(create|update|delete))$/;

const payloadOf = (commits: Commits, commitId: string | null): Payload =>
  (commitId && commits.get(commitId)?.payload) || {};

/** Kinds whose own words are needed to tell what they are about. */
const READ_FOR_TARGET = ["record_update", "node_create", "node_move", "base_add_field"];

/** What a step is about. Null for kinds that simply take effect one after the other. */
const targetOf = (step: Step, commits: Commits): string | null => {
  if (step.operation === "record_update" || step.operation === "record_delete") {
    return step.targetRecordId && `record:${step.targetRecordId}`;
  }
  if (step.operation === "node_create") {
    // The space has room for one of that name and kind.
    const { nodeType, slug } = payloadOf(commits, step.headCommitId);
    return slug ? `new:${nodeType}:${slug}` : null;
  }
  if (step.operation === "base_add_field") {
    const { slug } = payloadOf(commits, step.headCommitId);
    return slug ? `column:${step.baseId}:${slug}` : null;
  }
  return step.nodeId && WHOLE_CONTENT.test(step.operation)
    ? `node:${step.nodeId}:${step.filePath ?? ""}`
    : null;
};

/** Values can be sent along as they are, and a field that is not sent stays as it is. */
const changedFields = (step: Pick<Step, "baseCommitId">, payload: Payload, commits: Commits) => {
  const before = payloadOf(commits, step.baseCommitId);
  return Object.keys(payload).filter((field) => !isDeepStrictEqual(before[field], payload[field]));
};

const loadSteps = (tx: Pick<Tx, "select">, changeRequestIds: readonly string[]): Promise<Step[]> =>
  tx
    .select()
    .from(busabaseOperations)
    .where(inArray(busabaseOperations.changeRequestId, [...changeRequestIds]))
    .orderBy(asc(busabaseOperations.position));

const loadCommits = async (tx: Pick<Tx, "select">, steps: readonly Step[]): Promise<Commits> => {
  const ids = steps
    .filter(({ operation }) => READ_FOR_TARGET.includes(operation))
    .flatMap(({ headCommitId, baseCommitId }) =>
      baseCommitId ? [headCommitId, baseCommitId] : [headCommitId],
    );
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(busabaseCommits)
    .where(inArray(busabaseCommits.id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row]));
};

/** Per content: the fields a draft changes, or null when it is about all of it. */
const whatTheySay = (
  steps: readonly Step[],
  commits: Commits,
  sourceMeta: Record<string, unknown> = {},
) => {
  const said = new Map<string, Set<string> | null>();
  const changedBy = (step: Step) =>
    changedFields(step, payloadOf(commits, step.headCommitId), commits);
  // One that changes nothing is there to say so: leave these as they are now.
  const isAllMeant =
    sourceMeta[LINKS_FROM_OTHER_SIDE] === true ||
    steps.every((step) => step.operation === "record_update" && changedBy(step).length === 0);
  for (const step of steps) {
    const target = targetOf(step, commits);
    if (!target) continue;
    const known = said.get(target);
    if (step.operation !== "record_update" || known === null) {
      said.set(target, null);
      continue;
    }
    const fields = isAllMeant
      ? Object.keys(payloadOf(commits, step.headCommitId))
      : changedBy(step);
    said.set(target, new Set([...(known ?? []), ...fields]));
  }
  return said;
};

type Leftover = { step: Step; keep: "all" | "nothing" | Payload };

/** What is left of an earlier step once the newer ones have had their say. */
const leftoverOf = (
  step: Step,
  said: ReturnType<typeof whatTheySay>,
  commits: Commits,
): Leftover => {
  const target = targetOf(step, commits);
  const newer = target ? said.get(target) : undefined;
  if (newer === undefined) return { step, keep: "all" };
  if (newer === null || step.operation !== "record_update") return { step, keep: "nothing" };
  const payload = payloadOf(commits, step.headCommitId);
  const rest = Object.fromEntries(Object.entries(payload).filter(([field]) => !newer.has(field)));
  if (Object.keys(rest).length === Object.keys(payload).length) return { step, keep: "all" };
  return { step, keep: changedFields(step, rest, commits).length > 0 ? rest : "nothing" };
};

const removeSteps = async (tx: Tx, changeRequestId: string, stepIds: readonly string[]) => {
  if (stepIds.length === 0) return;
  // What people said about a step stays with the change.
  await tx
    .update(busabaseComments)
    .set({ subjectType: "change_request", subjectId: changeRequestId, operationId: null })
    .where(inArray(busabaseComments.operationId, [...stepIds]));
  await tx.delete(busabaseOperations).where(inArray(busabaseOperations.id, [...stepIds]));
};

const rewriteStep = async (tx: Tx, step: Step, payload: Payload, commits: Commits, at: Date) => {
  const old = commits.get(step.headCommitId);
  const commitId = id("cmt");
  const db = tx as unknown as Awaited<ReturnType<typeof getDb>>;
  await insertCommit(db, {
    id: commitId,
    baseId: step.baseId,
    operationId: step.id,
    parentCommitId: step.headCommitId,
    payload,
    operation: step.operation,
    message: old?.message ?? "",
    author: old?.author ?? "",
    createdAt: at,
  });
  await tx
    .update(busabaseOperations)
    .set({ headCommitId: commitId, updatedAt: at })
    .where(eq(busabaseOperations.id, step.id));
  if (step.baseId) {
    await projectCommitFields({
      tx: db,
      baseId: step.baseId,
      commitId,
      changeRequestId: step.changeRequestId,
      operationId: step.id,
      fields: payload,
    });
  }
};

/** Where a new page goes. The names steps give each other only count within their own draft. */
const placeOf = (step: Step, draft: readonly Step[], commits: Commits): string => {
  const { parentNodeId, parentNodeRef } = payloadOf(commits, step.headCommitId);
  if (!parentNodeRef) return `node:${parentNodeId ?? rootNodeIdForSpace(getContextSpaceId())}`;
  const parent = draft.find(
    (other) => payloadOf(commits, other.headCommitId).ref === parentNodeRef,
  );
  return (parent && targetOf(parent, commits)) ?? `ref:${parentNodeRef}`;
};

/** Whether what stays of a draft cannot do without a step that would be taken out of it. */
const isBuiltOn = (step: Step, stays: readonly Step[], commits: Commits): boolean => {
  if (step.operation === "base_add_field") return stays.length > 0;
  if (step.operation !== "node_create") return false;
  const { ref } = payloadOf(commits, step.headCommitId);
  return (
    ref !== undefined &&
    stays.some((other) => payloadOf(commits, other.headCommitId).parentNodeRef === ref)
  );
};

/** Why this draft cannot simply take the place of what an earlier one adds, if so. */
const cannotTakeOver = (
  mine: readonly Step[],
  theirs: readonly Step[],
  left: readonly Leftover[],
  commits: Commits,
): string | null => {
  const stays = left.flatMap(({ step, keep }) => (keep === "nothing" ? [] : [step]));
  for (const { step, keep } of left) {
    if (keep !== "nothing") continue;
    const name = `"${payloadOf(commits, step.headCommitId).slug}"`;
    const target = targetOf(step, commits);
    const same = mine.find((other) => targetOf(other, commits) === target);
    if (
      step.operation === "node_create" &&
      same?.operation === "node_create" &&
      placeOf(step, theirs, commits) !== placeOf(same, mine, commits)
    ) {
      return `already creates ${name} in another place, and a space has room for one of that name. If this is a different page, give it another slug. If it is the same one`;
    }
    if (isBuiltOn(step, stays, commits)) {
      return `already creates ${name}, and other parts of that draft build on it. Send all of that draft again as one, with this change in it. Or`;
    }
  }
  return null;
};

/** What a list that is taken over named, and the newer one does not. */
const droppedLinks = (
  mine: readonly Step[],
  theirs: readonly Step[],
  commits: Commits,
): Record<string, unknown[]> => {
  const dropped: Record<string, unknown[]> = {};
  for (const step of theirs) {
    if (step.operation !== "record_update") continue;
    const payload = payloadOf(commits, step.headCommitId);
    for (const field of changedFields(step, payload, commits)) {
      const before = payload[field];
      const same = mine.find(
        (other) =>
          other.operation === "record_update" && other.targetRecordId === step.targetRecordId,
      );
      const now = same && payloadOf(commits, same.headCommitId)[field];
      if (!Array.isArray(before) || !Array.isArray(now)) continue;
      const gone = before.filter((entry) => !now.some((other) => isDeepStrictEqual(other, entry)));
      if (gone.length > 0) dropped[field] = [...(dropped[field] ?? []), ...gone];
    }
  }
  return dropped;
};

/**
 * Take out of the task's other drafts what this one says: it is the last word.
 * One whose steps are not there yet is still being saved, and does the same when
 * it gets here. The caller has locked the task. Returns why this one cannot stay,
 * and has changed nothing then.
 */
export const takeOverFromOtherDrafts = async (
  tx: Tx,
  taskId: string,
  changeRequestId: string,
  at: Date,
): Promise<ORPCError<string, unknown> | null> => {
  const held = (await loadUndecidedChanges(tx, taskId)).filter((change) => change.heldFor);
  const others = held.filter((change) => change.id !== changeRequestId);
  if (others.length === 0) return null;
  const steps = await loadSteps(tx, [changeRequestId, ...others.map((change) => change.id)]);
  const commits = await loadCommits(tx, steps);
  const stepsOf = (id: string) => steps.filter((step) => step.changeRequestId === id);
  const mine = stepsOf(changeRequestId);
  const said = whatTheySay(
    mine,
    commits,
    held.find((change) => change.id === changeRequestId)?.sourceMeta,
  );
  if (said.size === 0) return null;
  const plans = others.flatMap((draft) => {
    const theirs = stepsOf(draft.id);
    const left = theirs.map((step) => leftoverOf(step, said, commits));
    if (left.every(({ keep }) => keep === "all")) return [];
    return [
      {
        draft,
        left,
        dropped: droppedLinks(mine, theirs, commits),
        refusal: cannotTakeOver(mine, theirs, left, commits),
      },
    ];
  });
  const refused = plans.find(({ refusal }) => refusal !== null);
  if (refused) {
    // Only whoever submitted a draft, or its person on its page, can close it.
    const instead =
      refused.draft.submittedBy === myId()
        ? `take that draft back first (change-requests close --change-request-id ${refused.draft.id}), then send again what is still wanted`
        : "rework that draft (operations revise), or ask the user to close it on its page and send again what is still wanted";
    return conflict(
      `Nothing was prepared. A draft for this task (${refused.draft.id}) ${refused.refusal} ${instead}`,
      "already_in_draft",
      { changeRequestId: refused.draft.id },
    );
  }
  for (const { draft, left, dropped } of plans) {
    const isOver = left.every(({ keep }) => keep === "nothing");
    if (!isOver) {
      await removeSteps(
        tx,
        draft.id,
        left.flatMap(({ step, keep }) => (keep === "nothing" ? [step.id] : [])),
      );
      for (const { step, keep } of left) {
        if (typeof keep === "object") await rewriteStep(tx, step, keep, commits, at);
      }
    }
    await tx
      .update(busabaseChangeRequests)
      .set({
        ...(isOver
          ? {
              status: "abandoned" as const,
              heldFor: null,
              rejectedReason: "A newer draft for the same task took its place",
            }
          : {}),
        sourceMeta: sql`${busabaseChangeRequests.sourceMeta} || ${JSON.stringify({ [REPLACED_BY]: changeRequestId, [DROPPED_LINKS]: dropped })}::jsonb`,
        updatedAt: strictlyLater(busabaseChangeRequests.updatedAt, at),
      })
      .where(
        and(eq(busabaseChangeRequests.id, draft.id), eq(busabaseChangeRequests.taskId, taskId)),
      );
  }
  return null;
};

export interface SentAlong {
  field: string;
  now: unknown;
  /** The other draft, and what it still changes the field to. */
  changeRequestId: string;
  to: unknown;
}

/**
 * Fields this draft sends as they are now while another one still changes them.
 * Usually they only came along with the rest, but it can also be what was wanted.
 */
export const sentAlongUnchanged = async (
  db: Pick<Tx, "select">,
  changeRequestId: string,
  otherIds: readonly string[],
): Promise<SentAlong[]> => {
  if (otherIds.length === 0) return [];
  const updates = (await loadSteps(db, [changeRequestId, ...otherIds])).filter(
    ({ operation }) => operation === "record_update",
  );
  const commits = await loadCommits(db, updates);
  const isMine = (step: Step) => step.changeRequestId === changeRequestId;
  return updates.filter(isMine).flatMap((step) => {
    const payload = payloadOf(commits, step.headCommitId);
    const changed = changedFields(step, payload, commits);
    return updates
      .filter((other) => !isMine(other) && other.targetRecordId === step.targetRecordId)
      .flatMap((other) => {
        const theirs = payloadOf(commits, other.headCommitId);
        return changedFields(other, theirs, commits)
          .filter((field) => Object.hasOwn(payload, field) && !changed.includes(field))
          .map((field) => ({
            field,
            now: payload[field],
            changeRequestId: other.changeRequestId,
            to: theirs[field],
          }));
      });
  });
};

/** The drafts of the task this request is for, oldest first. Empty outside a task. */
const loadDraftsHere = async (db: Pick<Db, "select">) => {
  const task = getContextTask();
  if (!task?.heldFor) return [];
  return (await loadUndecidedChanges(db, task.id)).filter((change) => change.heldFor);
};

/**
 * What those that wait for a yes already say about records. Lists that are written by adding to
 * them start from here: from what is live now, the second addition would drop the
 * first.
 */
export const loadDraftedFields = async (
  db: Db,
): Promise<Map<string, { baseId: string | null; fields: Payload }>> => {
  const drafted = new Map<string, { baseId: string | null; fields: Payload }>();
  const inOrder = (await loadDraftsHere(db))
    .filter(({ status }) => !isSentBack(status))
    .map(({ id }) => id);
  if (inOrder.length === 0) return drafted;
  const steps = (await loadSteps(db, inOrder)).filter(
    ({ operation }) => operation === "record_update",
  );
  const commits = await loadCommits(db, steps);
  for (const changeRequestId of inOrder) {
    for (const step of steps.filter((item) => item.changeRequestId === changeRequestId)) {
      const recordId = step.targetRecordId as string;
      const payload = payloadOf(commits, step.headCommitId);
      const changed = Object.fromEntries(
        changedFields(step, payload, commits).map((field) => [field, payload[field]]),
      );
      const fields = { ...drafted.get(recordId)?.fields, ...changed };
      drafted.set(recordId, { baseId: step.baseId, fields });
    }
  }
  return drafted;
};

/** The columns those drafts add. */
export const loadDraftedColumns = async (
  db: Pick<Db, "select">,
): Promise<{ changeRequestId: string; baseId: string | null; slug: unknown }[]> => {
  const inOrder = (await loadDraftsHere(db)).map(({ id }) => id);
  if (inOrder.length === 0) return [];
  const steps = (await loadSteps(db, inOrder)).filter(
    ({ operation }) => operation === "base_add_field",
  );
  const commits = await loadCommits(db, steps);
  return steps.map(({ changeRequestId, baseId, headCommitId }) => ({
    changeRequestId,
    baseId,
    slug: payloadOf(commits, headCommitId).slug,
  }));
};

/**
 * An earlier draft is reworked. It must not take back what a later one says: that
 * was the last word, and the values sent along here may be older than it. Nor can
 * it add a page or a column that another draft adds already. Locks the task, so call this
 * before anything of the change request is written.
 */
export const assertNoOtherDraftSaysIt = async (
  tx: Tx,
  { taskId, changeRequestId }: { taskId: string; changeRequestId: string },
  step: Step,
  payload: Payload,
): Promise<void> => {
  await lockTaskRow(tx, taskId);
  const held = (await loadUndecidedChanges(tx, taskId)).filter((change) => change.heldFor);
  const position = held.findIndex((change) => change.id === changeRequestId);
  const others = held.filter(({ id }, index) =>
    ["node_create", "base_add_field"].includes(step.operation)
      ? id !== changeRequestId
      : position >= 0 && index > position,
  );
  if (others.length === 0) return;
  const steps = await loadSteps(
    tx,
    others.map((change) => change.id),
  );
  const loaded = await loadCommits(tx, [step, ...steps]);
  // As it would be once reworked.
  const commits: Commits = new Map(loaded).set(step.headCommitId, {
    message: "",
    author: "",
    ...loaded.get(step.headCommitId),
    payload,
  });
  const target = targetOf(step, commits);
  const mine = target ? whatTheySay([step], commits).get(target) : undefined;
  for (const draft of others) {
    const said = whatTheySay(
      steps.filter((other) => other.changeRequestId === draft.id),
      commits,
      draft.sourceMeta,
    );
    const theirs = target ? said.get(target) : undefined;
    if (theirs === undefined) continue;
    const both = theirs && mine ? [...mine].filter((field) => theirs.has(field)) : null;
    if (both?.length === 0) continue;
    const what = both ? `${both.map((field) => `"${field}"`).join(", ")} of this record` : "this";
    throw conflict(
      `Another draft for the same task (${draft.id}) already changes ${what}. Nothing was changed here. Leave that out, or send the whole change as a new draft for the task: that one then counts instead of both`,
      "said_by_other_draft",
      { changeRequestId: draft.id, ...(both ? { fields: both } : {}) },
    );
  }
};
