import "server-only";

/** Reading tasks: the lists, and one with everything said and done in it. */

import {
  type ListTasksInput,
  ListTasksInputSchema,
  type TaskDetailVOSchema,
  type TaskPageVO,
} from "busabase-contract/domains/tasks/types";
import {
  and,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { z } from "zod";
import { resolveMemberRoster } from "../../../context";
import { buildTaskAclSql } from "../../../logic/acl-list-sql";
import { busabaseTasks } from "../schema/tasks";
import {
  assertTasksAreReachable,
  type Db,
  loadVisibleTask,
  myId,
  ready,
  resolvePerson,
} from "./access";
import { loadTaskHistory, toTaskVO, toTaskVOs } from "./view";

/** Words in the title, or somebody's name or email: one box finds both. */
const matching = async (query: string): Promise<SQL | undefined> => {
  const wanted = query.toLowerCase();
  const people = (await resolveMemberRoster())
    .filter(({ name, email }) => [name, email].some((text) => text?.toLowerCase().includes(wanted)))
    .map(({ id }) => id);
  return or(
    ilike(busabaseTasks.title, `%${query.replace(/[\\%_]/g, "\\$&")}%`),
    ...(people.length > 0
      ? [inArray(busabaseTasks.assigneeId, people), inArray(busabaseTasks.requesterId, people)]
      : []),
  );
};

export const listTasks = async (db: Db, input: ListTasksInput): Promise<TaskPageVO> => {
  assertTasksAreReachable();
  await ready();
  const { view, person, status, nodeId, recordId, groupId, query, page, pageSize } =
    ListTasksInputSchema.parse(input);
  const who = person ? (await resolvePerson(person)).id : view === "all" ? null : myId();
  const assigned = who
    ? or(
        eq(busabaseTasks.assigneeId, who),
        and(eq(busabaseTasks.status, "waiting"), eq(busabaseTasks.waitingOnId, who)),
      )
    : undefined;
  const requested = who ? eq(busabaseTasks.requesterId, who) : undefined;
  const others = who
    ? and(
        ne(busabaseTasks.requesterId, who),
        or(isNull(busabaseTasks.assigneeId), ne(busabaseTasks.assigneeId, who)),
        or(
          ne(busabaseTasks.status, "waiting"),
          isNull(busabaseTasks.waitingOnId),
          ne(busabaseTasks.waitingOnId, who),
        ),
      )
    : undefined;
  const part = { all: or(assigned, requested), assigned, requested, others }[view];
  const where = and(
    buildTaskAclSql(db),
    part,
    status === "all"
      ? undefined
      : status === "open"
        ? isNull(busabaseTasks.closedAt)
        : isNotNull(busabaseTasks.closedAt),
    nodeId ? eq(busabaseTasks.nodeId, nodeId) : undefined,
    recordId ? eq(busabaseTasks.recordId, recordId) : undefined,
    groupId ? eq(busabaseTasks.groupId, groupId) : undefined,
    query ? await matching(query) : undefined,
  );
  const [[total], rows] = await Promise.all([
    db.select({ value: sql<number>`count(*)::int` }).from(busabaseTasks).where(where),
    db
      .select()
      .from(busabaseTasks)
      .where(where)
      .orderBy(
        // What is still open comes first, by its day; the rest by when it ended.
        sql`${busabaseTasks.closedAt} desc nulls first`,
        sql`${busabaseTasks.dueDate} asc nulls last`,
        desc(busabaseTasks.createdAt),
        desc(busabaseTasks.id),
      )
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { items: await toTaskVOs(db, rows), total: total?.value ?? 0, page, pageSize };
};

export const getTask = async (
  db: Db,
  input: { taskId: string },
): Promise<z.input<typeof TaskDetailVOSchema>> => {
  await ready();
  const task = await loadVisibleTask(db, input.taskId);
  const { listComments } = await import("../../../logic/comments");
  const [view, messages, history] = await Promise.all([
    toTaskVO(db, task),
    listComments({ subjectType: "task", subjectId: task.id }),
    loadTaskHistory(db, task.id),
  ]);
  return { ...view, messages, history };
};
