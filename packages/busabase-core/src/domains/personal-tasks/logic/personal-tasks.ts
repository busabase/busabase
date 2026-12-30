import "server-only";

/**
 * What a person wrote down for themselves. Every query here is by `user_id` and
 * by nothing else: no role in a space reaches one, and the space a request is in
 * does not matter.
 */

import { ORPCError } from "@orpc/server";
import {
  type CreatePersonalTaskInput,
  CreatePersonalTaskInputSchema,
  type ListPersonalTasksInput,
  ListPersonalTasksInputSchema,
  type PersonalTaskPageVO,
  type PersonalTaskVO,
  type UpdatePersonalTaskInput,
  UpdatePersonalTaskInputSchema,
} from "busabase-contract/domains/personal-tasks/types";
import { and, desc, eq, inArray, isNotNull, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { getContextSpaceId, isSpaceBoundCredential } from "../../../context";
import { assertCanWriteAsPerson, currentAuthorship } from "../../../logic/authorship";
import { id, now } from "../../../logic/kernel";
import { commentVia } from "../../../logic/vo";
import { workspaceUrl } from "../../../logic/workspace-url";
import { type Db, loadVisibleTask, myId, ready } from "../../tasks/logic/access";
import { assertDays, dayIn, isDue, isOverdue, onTheseDays } from "../../tasks/logic/due";
import { isClosed } from "../../tasks/logic/turn";
import { toTaskVO } from "../../tasks/logic/view";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { changeDays, tidyDays } from "../../tasks/utils/task-days";
import {
  busabasePersonalTasks,
  type PersonalTaskLinkPO,
  type PersonalTaskPO,
} from "../schema/personal-tasks";
import { describePlace } from "./place";

const DAY_MS = 24 * 60 * 60_000;

/** A site's key acts for its visitors, and these are nobody's but the person's. */
const assertOwnTasksAreReachable = (): void => {
  if (!isSpaceBoundCredential()) return;
  throw new ORPCError("FORBIDDEN", {
    message:
      "A site's key acts for its visitors. What somebody wrote down for themselves is theirs alone.",
  });
};

const mine = (which?: SQL): SQL => and(eq(busabasePersonalTasks.userId, myId()), which) as SQL;

/** Whether the tasks these follow have ended. Says nothing else about them. */
const loadEnded = async (db: Db, tasks: readonly PersonalTaskPO[]): Promise<Set<string>> => {
  const ids = [
    ...new Set(
      tasks.flatMap(({ followsTaskId, link }) => [
        ...(followsTaskId ? [followsTaskId] : []),
        ...(link?.type === "task" ? [link.id] : []),
      ]),
    ),
  ];
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(and(inArray(busabaseTasks.id, ids), isNotNull(busabaseTasks.closedAt)));
  return new Set(rows.map((row) => row.id));
};

const hasComeUp = (task: PersonalTaskPO, ended: ReadonlySet<string>, at: Date): boolean =>
  task.doneAt === null &&
  (isDue(task.dueDate, task.timeZone, at) ||
    (task.followsTaskId !== null && ended.has(task.followsTaskId)));

const toVO = (task: PersonalTaskPO, ended: ReadonlySet<string>, at: Date): PersonalTaskVO => ({
  id: task.id,
  title: task.title,
  note: task.note,
  dueDate: task.dueDate,
  startDate: task.startDate,
  overdue: task.doneAt === null && isOverdue(task.dueDate, task.timeZone, at),
  due: hasComeUp(task, ended, at),
  link: task.link && {
    type: task.link.type,
    id: task.link.id,
    spaceId: task.link.spaceId,
    name: task.link.name,
    href:
      task.link.spaceId === getContextSpaceId()
        ? task.link.path
        : workspaceUrl(task.link.path, task.link.spaceId),
    closed: task.link.type === "task" && ended.has(task.link.id),
  },
  via: commentVia(task),
  doneAt: task.doneAt?.toISOString() ?? null,
  createdAt: task.createdAt.toISOString(),
  updatedAt: task.updatedAt.toISOString(),
});

export const toPersonalTaskVOs = async (
  db: Db,
  tasks: readonly PersonalTaskPO[],
): Promise<PersonalTaskVO[]> => {
  const ended = await loadEnded(db, tasks);
  const at = now();
  return tasks.map((task) => toVO(task, ended, at));
};

const toPersonalTaskVO = async (db: Db, task: PersonalTaskPO): Promise<PersonalTaskVO> =>
  (await toPersonalTaskVOs(db, [task]))[0] as PersonalTaskVO;

/** The caller's, whose day is here or whose task has ended; the oldest day first. */
export const loadDuePersonalTasks = async (db: Db, limit: number): Promise<PersonalTaskPO[]> => {
  const at = now();
  const tasks = await db
    .select()
    .from(busabasePersonalTasks)
    .where(
      mine(
        and(
          isNull(busabasePersonalTasks.doneAt),
          or(
            // Wide enough for every time zone; the exact day is compared below.
            lte(busabasePersonalTasks.dueDate, dayIn(null, new Date(at.getTime() + DAY_MS))),
            isNotNull(busabasePersonalTasks.followsTaskId),
          ),
        ),
      ),
    )
    .orderBy(sql`${busabasePersonalTasks.dueDate} asc nulls last`, busabasePersonalTasks.id)
    .limit(limit);
  const ended = await loadEnded(db, tasks);
  return tasks.filter((task) => hasComeUp(task, ended, at));
};

export const listPersonalTasks = async (
  db: Db,
  input: ListPersonalTasksInput,
): Promise<PersonalTaskPageVO> => {
  assertOwnTasksAreReachable();
  await ready();
  const { page, pageSize, status, ...days } = ListPersonalTasksInputSchema.parse(input);
  const where = mine(
    and(
      status === "all"
        ? undefined
        : status === "open"
          ? isNull(busabasePersonalTasks.doneAt)
          : isNotNull(busabasePersonalTasks.doneAt),
      ...onTheseDays(busabasePersonalTasks, days),
    ),
  );
  const [[total], rows] = await Promise.all([
    db.select({ value: sql<number>`count(*)::int` }).from(busabasePersonalTasks).where(where),
    db
      .select()
      .from(busabasePersonalTasks)
      .where(where)
      .orderBy(
        sql`${busabasePersonalTasks.doneAt} desc nulls first`,
        sql`${busabasePersonalTasks.dueDate} asc nulls last`,
        desc(busabasePersonalTasks.createdAt),
        desc(busabasePersonalTasks.id),
      )
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { items: await toPersonalTaskVOs(db, rows), total: total?.value ?? 0, page, pageSize };
};

/** What it is about, and the task it can wait for: one that is over ends no more. */
const resolveLink = async (
  db: Db,
  link: NonNullable<CreatePersonalTaskInput["link"]>,
): Promise<{ place: PersonalTaskLinkPO; openTaskId: string | null }> => {
  const spaceId = getContextSpaceId();
  if (link.taskId) {
    const task = await loadVisibleTask(db, link.taskId);
    const { href, id: taskId, title } = await toTaskVO(db, task);
    return {
      place: { type: "task", id: taskId, spaceId, name: title, path: href },
      openTaskId: isClosed(task) ? null : taskId,
    };
  }
  return { place: { spaceId, ...(await describePlace(db, link)) }, openTaskId: null };
};

/** The last zone this person used: a day given without one is meant like the others. */
const lastTimeZone = async (db: Db): Promise<string | null> => {
  const [task] = await db
    .select({ timeZone: busabasePersonalTasks.timeZone })
    .from(busabasePersonalTasks)
    .where(mine(isNotNull(busabasePersonalTasks.timeZone)))
    .orderBy(desc(busabasePersonalTasks.createdAt))
    .limit(1);
  return task?.timeZone ?? null;
};

const findRepeated = async (db: Db, key: string): Promise<PersonalTaskPO | undefined> => {
  const [task] = await db
    .select()
    .from(busabasePersonalTasks)
    .where(mine(eq(busabasePersonalTasks.idempotencyKey, key)))
    .limit(1);
  return task;
};

export const createPersonalTask = async (
  db: Db,
  input: CreatePersonalTaskInput,
): Promise<PersonalTaskVO> => {
  assertOwnTasksAreReachable();
  assertCanWriteAsPerson("personal tasks");
  await ready();
  const { dueDate, idempotencyKey, link, note, startDate, timeZone, title } =
    CreatePersonalTaskInputSchema.parse(input);
  assertDays({ dueDate: dueDate ?? null, startDate: startDate ?? null });
  const repeated = idempotencyKey ? await findRepeated(db, idempotencyKey) : undefined;
  if (repeated) return toPersonalTaskVO(db, repeated);
  const at = now();
  const about = link ? await resolveLink(db, link) : null;
  const zone = timeZone ?? (await lastTimeZone(db));
  const followsTaskId = dueDate ? null : (about?.openTaskId ?? null);
  // Without a day nobody would ever look at it again; a person who wants none says so.
  const day = dueDate === undefined && !followsTaskId ? dayIn(zone, at) : (dueDate ?? null);
  const [created] = await db
    .insert(busabasePersonalTasks)
    .values({
      id: id("ptk"),
      userId: myId(),
      title,
      note: note || null,
      ...tidyDays({ dueDate: day, startDate: startDate ?? null }),
      timeZone: zone,
      link: about?.place ?? null,
      followsTaskId,
      sourceMeta: currentAuthorship(),
      idempotencyKey: idempotencyKey ?? null,
      createdAt: at,
      updatedAt: at,
    })
    // Two copies of the same retry racing: the unique index lets one in.
    .onConflictDoNothing()
    .returning();
  const task = created ?? (idempotencyKey ? await findRepeated(db, idempotencyKey) : undefined);
  return toPersonalTaskVO(db, task as PersonalTaskPO);
};

const notFound = (taskId: string) =>
  new ORPCError("NOT_FOUND", { message: `Personal task not found: ${taskId}` });

/** The task this one is about, while that is still going on. */
const openTaskItIsAbout = async (db: Db, personalTaskId: string): Promise<string | null> => {
  const [task] = await db
    .select()
    .from(busabasePersonalTasks)
    .where(mine(eq(busabasePersonalTasks.id, personalTaskId)))
    .limit(1);
  if (task?.link?.type !== "task") return null;
  return (await loadEnded(db, [task])).has(task.link.id) ? null : task.link.id;
};

export const updatePersonalTask = async (
  db: Db,
  input: UpdatePersonalTaskInput,
): Promise<PersonalTaskVO> => {
  assertOwnTasksAreReachable();
  assertCanWriteAsPerson("personal tasks");
  await ready();
  const { done, dueDate, note, personalTaskId, startDate, timeZone, title } =
    UpdatePersonalTaskInputSchema.parse(input);
  if ([done, dueDate, note, startDate, title].every((value) => value === undefined)) {
    throw new ORPCError("BAD_REQUEST", { message: "Say what to change" });
  }
  const at = now();
  const follows = dueDate === null ? await openTaskItIsAbout(db, personalTaskId) : null;
  const task = await db.transaction(async (tx) => {
    // Two edges of the same bar moved in a row: the second has to see the first.
    const [before] = await tx
      .select()
      .from(busabasePersonalTasks)
      .where(mine(eq(busabasePersonalTasks.id, personalTaskId)))
      .for("update");
    if (!before) throw notFound(personalTaskId);
    const days = changeDays(before, { dueDate, startDate });
    assertDays(days);
    const [after] = await tx
      .update(busabasePersonalTasks)
      .set({
        ...days,
        ...(title === undefined ? {} : { title }),
        ...(note === undefined ? {} : { note: note || null }),
        // With a day of its own it no longer waits for the task it is about; without one it does.
        ...(dueDate === undefined ? {} : { followsTaskId: follows }),
        ...(timeZone ? { timeZone } : {}),
        ...(done === undefined ? {} : { doneAt: done ? at : null }),
        updatedAt: at,
      })
      .where(eq(busabasePersonalTasks.id, before.id))
      .returning();
    return after as PersonalTaskPO;
  });
  return toPersonalTaskVO(db, task);
};

export const removePersonalTask = async (
  db: Db,
  { personalTaskId }: { personalTaskId: string },
): Promise<{ deleted: boolean }> => {
  assertOwnTasksAreReachable();
  assertCanWriteAsPerson("personal tasks");
  await ready();
  const removed = await db
    .delete(busabasePersonalTasks)
    .where(mine(eq(busabasePersonalTasks.id, personalTaskId)))
    .returning();
  return { deleted: removed.length > 0 };
};

/**
 * These spaces are gone, and with them the tasks some of these waited for. They
 * would never end now, so whoever waited hears of it today.
 */
export const stopFollowingTasksOf = async (db: Db, spaceIds: readonly string[]): Promise<void> => {
  if (spaceIds.length === 0) return;
  const waiting = await db
    .select({ id: busabasePersonalTasks.id, timeZone: busabasePersonalTasks.timeZone })
    .from(busabasePersonalTasks)
    .innerJoin(busabaseTasks, eq(busabaseTasks.id, busabasePersonalTasks.followsTaskId))
    .where(
      and(
        inArray(busabaseTasks.spaceId, [...spaceIds]),
        isNull(busabasePersonalTasks.doneAt),
        isNull(busabaseTasks.closedAt),
      ),
    );
  const at = now();
  for (const { id: taskId, timeZone } of waiting) {
    await db
      .update(busabasePersonalTasks)
      .set({ followsTaskId: null, dueDate: dayIn(timeZone, at), updatedAt: at })
      .where(eq(busabasePersonalTasks.id, taskId));
  }
};

/** Their account is gone, and nobody else ever had these. For the host's own transaction. */
export const deletePersonalTasksOf = async (db: Db, userId: string): Promise<void> => {
  await db.delete(busabasePersonalTasks).where(eq(busabasePersonalTasks.userId, userId));
};
