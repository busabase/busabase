import "server-only";

import { ORPCError } from "@orpc/server";
import type { PersonVO } from "busabase-contract/domains/people/types";
import type { UserRefVO } from "busabase-contract/types";
import { and, eq, or, sql } from "drizzle-orm";
import {
  getContextIsSpaceManager,
  getContextSpaceId,
  resolveActorId,
  resolveContextTeamList,
  resolveMemberRoster,
  resolveUserRefs,
} from "../../../context";
import { getDb } from "../../../db";
import {
  busabaseAuditEvents,
  busabaseBaseFields,
  busabaseComments,
  busabaseFieldValues,
  busabaseTasks,
} from "../../../db/schema";
import { CURRENT_USER_ID } from "../../../logic/kernel";

/**
 * Whether this space holds anything of theirs, the quickest question first:
 * something they said, something they did, a task, or a cell that names them.
 */
const wasHere = async (id: string): Promise<boolean> => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [said] = await db
    .select({ id: busabaseComments.id })
    .from(busabaseComments)
    .where(and(eq(busabaseComments.spaceId, spaceId), eq(busabaseComments.authorId, id)))
    .limit(1);
  if (said) return true;
  const [did] = await db
    .select({ id: busabaseAuditEvents.id })
    .from(busabaseAuditEvents)
    .where(and(eq(busabaseAuditEvents.spaceId, spaceId), eq(busabaseAuditEvents.actorId, id)))
    .limit(1);
  if (did) return true;
  const [asked] = await db
    .select({ id: busabaseTasks.id })
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, spaceId),
        or(eq(busabaseTasks.assigneeId, id), eq(busabaseTasks.requesterId, id)),
      ),
    )
    .limit(1);
  if (asked) return true;
  // By way of the columns that hold people: values are indexed per column only.
  const [named] = await db
    .select({ id: busabaseFieldValues.id })
    .from(busabaseBaseFields)
    .innerJoin(
      busabaseFieldValues,
      and(
        eq(busabaseFieldValues.baseId, busabaseBaseFields.baseId),
        eq(busabaseFieldValues.fieldSlug, busabaseBaseFields.slug),
      ),
    )
    .where(
      and(
        eq(busabaseBaseFields.spaceId, spaceId),
        eq(busabaseBaseFields.type, "member"),
        // One person is stored as their id, several as a list: this finds both.
        sql`${busabaseFieldValues.valueJson} @> ${JSON.stringify(id)}::jsonb`,
      ),
    )
    .limit(1);
  return named !== undefined;
};

/**
 * Somebody who is no longer a member. A host knows every account, those of other
 * spaces too, so an id is only looked up when it has left something here.
 */
const findFormerMember = async (id: string): Promise<UserRefVO | null> => {
  if (!(await wasHere(id))) return null;
  const person = (await resolveUserRefs([id])).get(id);
  return person?.name || person?.email ? person : null;
};

export const findMember = async (id: string): Promise<UserRefVO | null> =>
  (await resolveMemberRoster()).find((member) => member.id === id) ?? null;

/** What the caller may know about somebody; not found when there is nobody. */
export const describePerson = async (id: string, person: UserRefVO | null): Promise<PersonVO> => {
  if (!person) throw new ORPCError("NOT_FOUND", { message: `Nobody here has the id ${id}` });
  const groups = await resolveContextTeamList();
  const maySeeEmail = getContextIsSpaceManager() || resolveActorId(CURRENT_USER_ID) === id;
  return {
    id,
    name: person.name,
    image: person.image,
    role: person.role ?? null,
    email: maySeeEmail ? person.email : null,
    formerMember: person.formerMember === true,
    groups: groups
      .filter(({ memberIds }) => memberIds.includes(id))
      .map(({ id: groupId, name }) => ({ id: groupId, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
};

export const getPerson = async (id: string): Promise<PersonVO> =>
  describePerson(id, (await findMember(id)) ?? (await findFormerMember(id)));
