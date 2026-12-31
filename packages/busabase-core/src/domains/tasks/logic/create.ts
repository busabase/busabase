import "server-only";

/** Creating tasks: asked for directly, or a comment handed over as one. */

import { ORPCError } from "@orpc/server";
import {
  type CreatedTasksVO,
  type CreateTasksInput,
  CreateTasksInputSchema,
} from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  type BusabaseTeam,
  getContextSpaceId,
  resolveContextTeamList,
  resolveMemberRoster,
} from "../../../context";
import { insertAuditEvent } from "../../../logic/audit-writer";
import { assertCanWriteAsPerson, currentAuthorship } from "../../../logic/authorship";
import { id, now } from "../../../logic/kernel";
import { assertNodePermission } from "../../../logic/node-acl";
import { NOTIFICATION_IMMEDIATE_RECIPIENT_CAP } from "../../../logic/notification-recipients";
import { commentVia } from "../../../logic/vo";
import { busabasePersonalTasks } from "../../personal-tasks/schema/personal-tasks";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import { tidyDays } from "../utils/task-days";
import {
  assertTasksAreReachable,
  conflict,
  type Db,
  listTeamReaders,
  myId,
  nodeOfRecord,
  ready,
  resolvePerson,
  resolveTeam,
  type Tx,
  whoCannotOpen,
  whyNotTeam,
} from "./access";
import { refreshTaskPages, tellAboutTasks } from "./announce";
import { assertPersonAgreed } from "./ask-first";
import { assertDays } from "./due";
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
  "title" | "assigneeId" | "brief" | "dueDate" | "startDate" | "visibility" | "nodeId" | "recordId"
> &
  Partial<Pick<TaskPO, "assigneeTeamId">>;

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
    await insertAuditEvent(tx, {
      action: "task.created",
      actorId: requesterId,
      taskId: task.id,
      metadata: {
        assigneeId: task.assigneeId,
        dueDate: task.dueDate,
        ...(task.startDate ? { startDate: task.startDate } : {}),
        ...(task.assigneeTeamId ? { teamId: task.assigneeTeamId } : {}),
      },
    });
  }
  return tasks;
};

/** Tasks for a group: everybody in it who could do them hears of it. Returns who that was. */
export const tellOffered = async (
  tasks: readonly TaskPO[],
  note: { body?: string | null; via?: string | null } = {},
): Promise<Set<string>> => {
  const told = new Set<string>();
  const actorId = myId();
  const wanted = new Set(
    tasks.flatMap((task) => (task.assigneeId ? [] : (task.assigneeTeamId ?? []))),
  );
  if (wanted.size === 0) return told;
  const teams = (await resolveContextTeamList()).filter(({ id }) => wanted.has(id));
  for (const team of teams) {
    const theirs = tasks.filter((task) => task.assigneeTeamId === team.id && !task.assigneeId);
    // What they could not open would only be a riddle to them.
    // A large group is not all emailed; the rest find it first among what nobody has.
    const readers = await Promise.all(
      theirs.map(async ({ nodeId }) =>
        (await listTeamReaders(team, nodeId))
          .filter(({ id: personId }) => personId !== actorId)
          .slice(0, NOTIFICATION_IMMEDIATE_RECIPIENT_CAP),
      ),
    );
    const all = new Map<string, TaskPO[]>();
    theirs.forEach((task, index) => {
      for (const { id: personId } of readers[index] ?? []) {
        all.set(personId, [...(all.get(personId) ?? []), task]);
        told.add(personId);
      }
    });
    // People who were asked for the same tasks get the same message.
    const alike = new Map<string, { tasks: TaskPO[]; to: string[] }>();
    for (const [personId, asked] of all) {
      const key = asked.map(({ id: taskId }) => taskId).join();
      const same = alike.get(key);
      if (same) same.to.push(personId);
      else alike.set(key, { tasks: asked, to: [personId] });
    }
    for (const { tasks: asked, to } of alike.values()) {
      await tellAboutTasks({
        what: "offered",
        tasks: asked,
        to,
        actorId,
        team: team.name,
        ...note,
      });
    }
  }
  return told;
};

/** One message per person, however many tasks they got. */
export const tellAssigned = async (tasks: readonly TaskPO[]): Promise<void> => {
  const actorId = myId();
  const via = tasks[0] ? commentVia(tasks[0]) : null;
  for (const assigneeId of new Set(tasks.flatMap((task) => task.assigneeId ?? []))) {
    const theirs = tasks.filter((task) => task.assigneeId === assigneeId);
    await tellAboutTasks({ what: "assigned", tasks: theirs, to: [assigneeId], actorId, via });
  }
  await tellOffered(tasks, { via });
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

/** What somebody wrote down for themselves turned out to be for others: it ends as they are asked. */
const endHandedOver = async (tx: Tx, personalTaskId: string): Promise<void> => {
  const at = now();
  const [ended] = await tx
    .update(busabasePersonalTasks)
    .set({ doneAt: at, updatedAt: at })
    .where(
      and(
        eq(busabasePersonalTasks.id, personalTaskId),
        eq(busabasePersonalTasks.userId, myId()),
        isNull(busabasePersonalTasks.doneAt),
      ),
    )
    .returning();
  if (ended) return;
  throw conflict(
    "This reminder is already finished or handed over, so nobody was asked again. Look at the tasks you asked for",
    "already_handed_over",
  );
};

const loadSourceComment = async (db: Db, commentId: string) => {
  const { loadReadableComment } = await import("../../../logic/comments");
  return (await loadReadableComment(db, commentId)).comment;
};

export const createTasks = async (db: Db, input: CreateTasksInput): Promise<CreatedTasksVO> => {
  assertCanWriteAsPerson("tasks");
  assertTasksAreReachable();
  await ready();
  const {
    tasks,
    groupTitle,
    timeZone,
    sourceCommentId,
    personalTaskId,
    idempotencyKey,
    confirmation,
  } = CreateTasksInputSchema.parse(input);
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
  const asked: { assignee: UserRefVO | null; team: BusabaseTeam | null }[] = [];
  for (const task of tasks) {
    const assignee = task.assignee ? await resolvePerson(task.assignee, roster) : null;
    const team = task.team ? await resolveTeam(task.team) : null;
    const elsewhere = task.nodeId || task.recordId;
    const place = await resolvePlace(
      db,
      (elsewhere ? task.nodeId : source?.nodeId) ?? null,
      (elsewhere ? task.recordId : source?.recordId) ?? null,
    );
    const refused = assignee
      ? await whoCannotOpen(place.nodeId, [assignee])
      : team && (await whyNotTeam(team, place.nodeId));
    if (refused) throw refused;
    const days = tidyDays({ dueDate: task.dueDate ?? null, startDate: task.startDate ?? null });
    assertDays(days);
    asked.push({ assignee, team });
    items.push({
      ...place,
      title: task.title,
      assigneeId: assignee?.id ?? null,
      assigneeTeamId: team?.id ?? null,
      brief: task.brief ?? {},
      ...days,
      visibility: task.visibility,
    });
  }
  assertPersonAgreed(
    items.map((item, index) => ({ ...item, ...(asked[index] as (typeof asked)[number]) })),
    confirmation,
  );
  const created = await db.transaction(async (tx) => {
    // First, so that a second copy of this waits here and then finds it handed over.
    if (personalTaskId) await endHandedOver(tx, personalTaskId);
    return insertTasks(tx, items, { groupTitle, timeZone, sourceCommentId, idempotencyKeys });
  });
  await tellAssigned(created);
  await refreshTaskPages(myId());
  return { groupId: created[0]?.groupId ?? null, tasks: await toTaskVOs(db, created) };
};
