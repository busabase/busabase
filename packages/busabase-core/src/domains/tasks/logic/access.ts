import "server-only";

/** Reaching a task: the one place that loads one for a caller. */

import { ORPCError } from "@orpc/server";
import type { UserRefVO } from "busabase-contract/types";
import { and, eq } from "drizzle-orm";
import {
  getContextIsSpaceManager,
  getContextRestrictedVisibility,
  getContextSpaceId,
  hasContextMemberRoster,
  isSpaceBoundCredential,
  resolveActorId,
  resolveMemberRoster,
  resolveTeamIdsByActor,
} from "../../../context";
import type { getDb } from "../../../db";
import { buildTaskAclSql } from "../../../logic/acl-list-sql";
import { findPerson } from "../../../logic/authorship";
import { CURRENT_USER_ID } from "../../../logic/kernel";
import { filterActorsWithNodeReadAccess } from "../../../logic/node-subscriptions";
import { busabaseBases, busabaseRecords } from "../../base/schema";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import { isClosed, isParty } from "./turn";

export type Db = Awaited<ReturnType<typeof getDb>>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const ready = async (): Promise<void> => {
  const { ensureReady } = await import("../../../logic/seed");
  await ensureReady();
};

export const myId = (): string => resolveActorId(CURRENT_USER_ID);

export const isPartyOrManager = (task: Pick<TaskPO, "requesterId" | "assigneeId">): boolean =>
  getContextIsSpaceManager() || isParty(task, myId());

export const taskNotFound = (taskId: string) =>
  new ORPCError("NOT_FOUND", { message: `Task not found: ${taskId}` });

export const conflict = (message: string, reason: string, data: Record<string, unknown> = {}) =>
  new ORPCError("CONFLICT", { message, data: { reason, ...data } });

/** The answer for a draft that was given up before its request was answered, or is asked for again. */
export const givenUp = (reason: string | null) =>
  conflict(
    `Nothing is prepared: this draft was given up${reason ? ` (${reason})` : ""}. Look at the task again, and send what is still wanted as a new request`,
    "draft_given_up",
  );

export const forbidden = (message: string) => new ORPCError("FORBIDDEN", { message });

export const assertOpen = (task: Pick<TaskPO, "status">): void => {
  if (isClosed(task)) throw conflict("This task is closed. Reopen it first", "task_closed");
};

/** A published site's key works for the site's visitors, not for the people here. */
export const assertTasksAreReachable = (): void => {
  if (!isSpaceBoundCredential()) return;
  throw new ORPCError("FORBIDDEN", {
    message: "A site's key acts for its visitors. Tasks are between the members of this space.",
  });
};

/** The task if the caller may see it, otherwise the same answer as for one that does not exist. */
export const loadVisibleTask = async (db: Db, taskId: string): Promise<TaskPO> => {
  assertTasksAreReachable();
  const [task] = await db
    .select()
    .from(busabaseTasks)
    .where(and(eq(busabaseTasks.id, taskId), buildTaskAclSql(db)))
    .limit(1);
  if (!task) throw taskNotFound(taskId);
  return task;
};

/** Who has the task right now, whatever the caller may see. */
export const assigneeOf = async (
  db: Pick<Db, "select">,
  taskId: string,
): Promise<string | null> => {
  const [task] = await db
    .select({ assigneeId: busabaseTasks.assigneeId })
    .from(busabaseTasks)
    .where(eq(busabaseTasks.id, taskId))
    .limit(1);
  return task?.assigneeId ?? null;
};

/**
 * Nobody else can move the task until this transaction ends. Not `for update`:
 * a comment holds a key lock on its task from the moment it is inserted, so two
 * people who write at once would each wait for the other.
 */
export const lockTaskRow = async (tx: Tx, taskId: string): Promise<TaskPO | undefined> => {
  const [task] = await tx
    .select()
    .from(busabaseTasks)
    .where(eq(busabaseTasks.id, taskId))
    .for("no key update");
  return task;
};

/** Load for a change. The caller has already seen it. */
export const lockTask = async (tx: Tx, taskId: string): Promise<TaskPO> => {
  const task = await lockTaskRow(tx, taskId);
  if (!task) throw taskNotFound(taskId);
  return task;
};

/** Members of the space who can open `nodeId`; all of them when there is none. */
export const listContentReaders = async (nodeId: string | null): Promise<UserRefVO[]> => {
  const roster = await resolveMemberRoster();
  if (!nodeId || !hasContextMemberRoster()) return roster;
  const { getDb } = await import("../../../db");
  const actorIds = roster.map((member) => member.id);
  const readable = await filterActorsWithNodeReadAccess(await getDb(), {
    spaceId: getContextSpaceId(),
    nodeId,
    actorIds,
    managerIds: new Set(
      roster
        .filter((member) => member.role === "owner" || member.role === "admin")
        .map((member) => member.id),
    ),
    restrictedVisibility: getContextRestrictedVisibility(),
    teamIdsByActor: await resolveTeamIdsByActor(actorIds),
  });
  return roster.filter((member) => readable.has(member.id));
};

/**
 * Who can read what is written in a task. In one limited to two people that is
 * those two: the managers who could look are not part of the conversation, so
 * they cannot be drawn into it by a mention either.
 */
export const listTaskReaders = async (task: TaskPO): Promise<UserRefVO[]> => {
  const roster = await resolveMemberRoster();
  const parties = roster.filter((member) => isParty(task, member.id));
  if (task.visibility === "involved") return parties;
  const readers = await listContentReaders(task.nodeId);
  const seen = new Set(readers.map((member) => member.id));
  return [...readers, ...parties.filter((member) => !seen.has(member.id))];
};

/** The first of these who is still in the space; the first of them where a host has no members. */
export const stillHere = async (personIds: readonly (string | null)[]): Promise<string | null> => {
  const given = personIds.flatMap((personId) => personId ?? []);
  if (!hasContextMemberRoster()) return given[0] ?? null;
  const members = new Set((await resolveMemberRoster()).map((member) => member.id));
  return given.find((personId) => members.has(personId)) ?? null;
};

/** The error for people who could not even open the content, or null when all can. */
export const whoCannotOpen = async (
  nodeId: string | null,
  people: readonly UserRefVO[],
): Promise<ORPCError<"BAD_REQUEST", unknown> | null> => {
  if (!nodeId || !hasContextMemberRoster()) return null;
  const readers = new Set((await listContentReaders(nodeId)).map((reader) => reader.id));
  const names = new Set(
    people
      .filter((person) => !readers.has(person.id))
      .map((person) => person.name?.trim() || person.email || person.id),
  );
  if (names.size === 0) return null;
  return new ORPCError("BAD_REQUEST", {
    message: `Cannot open this content: ${[...names].join(", ")}. They could not do the task. Ask the user whether to give them access or to ask somebody else; do not change access on your own.`,
    data: { reason: "assignee_without_access", names: [...names] },
  });
};

/** The node a record lives in: its Base. */
export const nodeOfRecord = async (
  db: Pick<Db, "select">,
  recordId: string,
): Promise<string | null> => {
  const [record] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseRecords)
    .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseRecords.baseId))
    .where(and(eq(busabaseRecords.id, recordId), eq(busabaseRecords.spaceId, getContextSpaceId())))
    .limit(1);
  return record?.nodeId ?? null;
};

/** `me`, an id, an email or a name, among the members of this space. */
export const resolvePerson = async (
  given: string,
  people?: readonly UserRefVO[],
): Promise<UserRefVO> => {
  const roster = people ?? (await resolveMemberRoster());
  if (given.toLowerCase() === "me") {
    const id = myId();
    return (
      roster.find((member) => member.id === id) ?? { id, name: null, email: null, image: null }
    );
  }
  const person = findPerson(roster, given);
  if (person) return person;
  throw new ORPCError("BAD_REQUEST", {
    message: `${given} is not in this space. Check the name against their full name, use their email, or ask the user whether to invite them.`,
    data: { reason: "not_a_member", given },
  });
};
