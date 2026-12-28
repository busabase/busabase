import "server-only";

/** Creating tasks: asked for directly, or a comment handed over as one. */

import { ORPCError } from "@orpc/server";
import {
  type CreatedTasksVO,
  type CreateTasksInput,
  CreateTasksInputSchema,
} from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { getContextSpaceId, resolveMemberRoster } from "../../../context";
import { insertAuditEvent } from "../../../logic/audit";
import { assertCanWriteAsPerson, currentAuthorship } from "../../../logic/authorship";
import { id, now } from "../../../logic/kernel";
import { assertNodePermission } from "../../../logic/node-acl";
import { commentVia } from "../../../logic/vo";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import {
  assertTasksAreReachable,
  conflict,
  type Db,
  myId,
  nodeOfRecord,
  ready,
  resolvePerson,
  type Tx,
  whoCannotOpen,
} from "./access";
import { refreshTaskPages, tellAboutTasks } from "./announce";
import { assertPersonAgreed } from "./ask-first";
import { toTaskVOs } from "./view";

/** The content a task is on. Whoever asks must be able to open it. */
const resolvePlace = async (
  db: Db,
  nodeId: string | null,
  recordId: string | null,
): Promise<Pick<TaskPO, "nodeId" | "recordId">> => {
  const place = recordId ? await nodeOfRecord(db, recordId) : nodeId;
  if (recordId && !place) {
    throw new ORPCError("NOT_FOUND", { message: `Record not found: ${recordId}` });
  }
  if (place) await assertNodePermission(place, "read");
  return { nodeId: place, recordId };
};

/** Most teams work in one time zone, so the last one this person used is a fair guess. */
const lastTimeZone = async (db: Pick<Db, "select">): Promise<string | null> => {
  const [task] = await db
    .select({ timeZone: busabaseTasks.timeZone })
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, getContextSpaceId()),
        eq(busabaseTasks.requesterId, myId()),
        isNotNull(busabaseTasks.timeZone),
      ),
    )
    .orderBy(desc(busabaseTasks.createdAt))
    .limit(1);
  return task?.timeZone ?? null;
};

type NewTask = Pick<
  TaskPO,
  "title" | "assigneeId" | "brief" | "dueDate" | "visibility" | "nodeId" | "recordId"
>;

/** Writes the rows and their history. All of them or, when one fails, none. */
export const insertTasks = async (
  tx: Tx,
  items: readonly NewTask[],
  shared: {
    groupTitle?: string | null;
    timeZone?: string | null;
    sourceCommentId?: string | null;
    idempotencyKeys?: readonly string[];
  },
): Promise<TaskPO[]> => {
  const requesterId = myId();
  const at = now();
  const groupId = items.length > 1 || shared.groupTitle ? id("tgr") : null;
  const dated = items.some((item) => item.dueDate !== null);
  const timeZone = shared.timeZone ?? (dated ? await lastTimeZone(tx) : null);
  const tasks = await tx
    .insert(busabaseTasks)
    .values(
      items.map((item, index) => ({
        ...item,
        id: id("tsk"),
        requesterId,
        groupId,
        groupTitle: shared.groupTitle ?? null,
        timeZone,
        sourceCommentId: shared.sourceCommentId ?? null,
        sourceMeta: currentAuthorship(),
        idempotencyKey: shared.idempotencyKeys?.[index] ?? null,
        turnSince: at,
        turnKnownAt: item.assigneeId === requesterId ? at : null,
        createdAt: at,
        updatedAt: at,
      })),
    )
    // Two copies of the same retry racing: the unique index lets one in.
    .onConflictDoNothing()
    .returning();
  if (tasks.length !== items.length) {
    throw conflict(
      "The same request is already creating these tasks. List them before asking again",
      "repeated_request",
    );
  }
  for (const task of tasks) {
    await insertAuditEvent(tx as unknown as Db, {
      action: "task.created",
      actorId: requesterId,
      taskId: task.id,
      metadata: { assigneeId: task.assigneeId, dueDate: task.dueDate },
    });
  }
  return tasks;
};

/** One message per person, however many tasks they got. */
export const tellAssigned = async (tasks: readonly TaskPO[]): Promise<void> => {
  const actorId = myId();
  for (const assigneeId of new Set(tasks.map((task) => task.assigneeId))) {
    const theirs = tasks.filter((task) => task.assigneeId === assigneeId);
    const via = theirs[0] ? commentVia(theirs[0]) : null;
    await tellAboutTasks({ what: "assigned", tasks: theirs, to: [assigneeId], actorId, via });
  }
};

/** What an earlier copy of this request created, in the order it was asked for. */
const findRepeated = async (db: Db, keys: readonly string[]): Promise<TaskPO[]> => {
  if (keys.length === 0) return [];
  const rows = await db
    .select()
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, getContextSpaceId()),
        eq(busabaseTasks.requesterId, myId()),
        inArray(busabaseTasks.idempotencyKey, [...keys]),
      ),
    );
  const byKey = new Map(rows.map((row) => [row.idempotencyKey, row]));
  return keys.flatMap((key) => byKey.get(key) ?? []);
};

const loadSourceComment = async (db: Db, commentId: string) => {
  const { loadReadableComment } = await import("../../../logic/comments");
  return (await loadReadableComment(db, commentId)).comment;
};

export const createTasks = async (db: Db, input: CreateTasksInput): Promise<CreatedTasksVO> => {
  assertCanWriteAsPerson("tasks");
  assertTasksAreReachable();
  await ready();
  const { tasks, groupTitle, timeZone, sourceCommentId, idempotencyKey, confirmation } =
    CreateTasksInputSchema.parse(input);
  const idempotencyKeys = idempotencyKey
    ? tasks.map((_, index) => `${idempotencyKey}#${index}`)
    : [];
  const repeated = await findRepeated(db, idempotencyKeys);
  if (repeated.length > 0) {
    return { groupId: repeated[0]?.groupId ?? null, tasks: await toTaskVOs(db, repeated) };
  }

  const source = sourceCommentId ? await loadSourceComment(db, sourceCommentId) : null;
  const roster = await resolveMemberRoster();
  const items: NewTask[] = [];
  const people: UserRefVO[] = [];
  for (const task of tasks) {
    const assignee = await resolvePerson(task.assignee, roster);
    const elsewhere = task.nodeId || task.recordId;
    const place = await resolvePlace(
      db,
      (elsewhere ? task.nodeId : source?.nodeId) ?? null,
      (elsewhere ? task.recordId : source?.recordId) ?? null,
    );
    const refused = await whoCannotOpen(place.nodeId, [assignee]);
    if (refused) throw refused;
    people.push(assignee);
    items.push({
      ...place,
      title: task.title,
      assigneeId: assignee.id,
      brief: task.brief ?? {},
      dueDate: task.dueDate ?? null,
      visibility: task.visibility,
    });
  }
  assertPersonAgreed(
    items.map((item, index) => ({ ...item, assignee: people[index] as UserRefVO })),
    confirmation,
  );
  const created = await db.transaction((tx) =>
    insertTasks(tx, items, { groupTitle, timeZone, sourceCommentId, idempotencyKeys }),
  );
  await tellAssigned(created);
  await refreshTaskPages(myId());
  return { groupId: created[0]?.groupId ?? null, tasks: await toTaskVOs(db, created) };
};
