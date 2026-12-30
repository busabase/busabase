import "server-only";

/** Reaching a task: the one place that loads one for a caller. */

import { ORPCError } from "@orpc/server";
import type { ListTeamChoicesInput, TeamChoiceVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { and, eq } from "drizzle-orm";
import {
  type BusabaseTeam,
  getContextIsSpaceManager,
  getContextRestrictedVisibility,
  getContextSpaceId,
  hasContextMemberRoster,
  isSpaceBoundCredential,
  resolveActorId,
  resolveContextTeamList,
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
import { isClosed, isParty, joinedIds, turnOf } from "./turn";

export type Db = Awaited<ReturnType<typeof getDb>>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const ready = async (): Promise<void> => {
  const { ensureReady } = await import("../../../logic/seed");
  await ensureReady();
};

export const myId = (): string => resolveActorId(CURRENT_USER_ID);

export const isPartyOrManager = (task: Pick<TaskPO, "requesterId" | "assigneeId">): boolean =>
  getContextIsSpaceManager() || isParty(task, myId());

/** Whoever's turn it is passes it on, also when they were only asked something in it. */
export const mayHandOver = (task: TaskPO): boolean =>
  isPartyOrManager(task) || turnOf(task) === myId();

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

/** For an agent that wants to start on what is not its person's. */
export const nobodyHasIt = () =>
  conflict(
    "Nobody has this task yet. Ask the person you work for whether they take it, and after their yes send tasks update with take and confirmedByUser (CLI: tasks update --take --confirmed-by-user)",
    "nobody_has_it",
  );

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

/** Whoever joined and can still open it: only they are told how it ends. */
export const joinedReaders = async (task: TaskPO): Promise<string[]> => {
  const joined = joinedIds(task);
  if (joined.length === 0 || !hasContextMemberRoster()) return joined;
  const readers = new Set((await listTaskReaders(task)).map(({ id }) => id));
  return joined.filter((personId) => readers.has(personId));
};

/**
 * The two people, and whoever was named and has it now: what is said about it, or changed in it,
 * reaches them all.
 */
export const whoHears = async (task: TaskPO): Promise<(string | null)[]> => {
  const named = task.waitingOnId ? await joinedReaders(task) : [];
  return [
    task.requesterId,
    task.assigneeId,
    ...named.filter((personId) => personId === task.waitingOnId),
  ];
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

/** A group of this space, by id or name. */
export const resolveTeam = async (given: string): Promise<BusabaseTeam> => {
  const teams = await resolveContextTeamList();
  const byId = teams.find((team) => team.id === given);
  if (byId) return byId;
  const wanted = given.trim().toLowerCase();
  const [match, ...more] = teams.filter((team) => team.name.trim().toLowerCase() === wanted);
  if (match && more.length === 0) return match;
  throw new ORPCError("BAD_REQUEST", {
    message: match
      ? `Several groups here are called ${given}. Use the id instead: ${[match, ...more].map(({ id }) => id).join(", ")}`
      : teams.length === 0
        ? "This space has no groups. Ask a person, or leave it open who does it."
        : `There is no group called ${given}. Groups here: ${teams.map(({ name }) => name).join(", ")}`,
    data: { reason: match ? "ambiguous_team" : "not_a_team", given },
  });
};

/** Who of a group can be asked about this content. */
export const listTeamReaders = async (
  team: Pick<BusabaseTeam, "memberIds">,
  nodeId: string | null,
): Promise<UserRefVO[]> => {
  const inTeam = new Set(team.memberIds);
  return (await listContentReaders(nodeId)).filter((member) => inTeam.has(member.id));
};

/** The error for a group nobody of which could do the task, or null. */
export const whyNotTeam = async (
  team: BusabaseTeam,
  nodeId: string | null,
): Promise<ORPCError<"BAD_REQUEST", unknown> | null> => {
  if ((await listTeamReaders(team, nodeId)).length > 0) return null;
  return new ORPCError("BAD_REQUEST", {
    message:
      team.memberIds.length === 0
        ? `Nobody is in the group ${team.name}. Ask the user whom to ask instead.`
        : `Nobody in the group ${team.name} can open this content. They could not do the task. Ask the user whether to give the group access or to ask somebody else; do not change access on your own.`,
    data: { reason: "assignee_without_access", names: [team.name] },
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

/** The groups that can be asked about something, the ones nobody of which could do it included. */
export const listTeamChoices = async (
  db: Pick<Db, "select">,
  { nodeId, recordId }: ListTeamChoicesInput,
): Promise<TeamChoiceVO[]> => {
  const teams = await resolveContextTeamList();
  if (teams.length === 0) return [];
  const on = recordId ? await nodeOfRecord(db, recordId) : (nodeId ?? null);
  const readers = new Set((await listContentReaders(on)).map(({ id }) => id));
  // Who can open something is not told to somebody who cannot.
  if (on && !readers.has(myId())) return [];
  return teams
    .map(({ id, memberIds, name }) => ({
      id,
      name,
      count: memberIds.filter((memberId) => readers.has(memberId)).length,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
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
