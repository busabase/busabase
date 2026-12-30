import "server-only";

/**
 * Writing under a person's own name: comments and tasks. Both need no more than
 * being able to read, so the permission table cannot tell who must still not
 * write, and both note which agent the person wrote through.
 */

import { ORPCError } from "@orpc/server";
import type { UserRefVO } from "busabase-contract/types";
import {
  getContextAgentCaller,
  getContextCredentialPermissionCeiling,
  getContextSourceProvenance,
  isPublicVisitor,
} from "../context";
import type { CommentSourceMeta } from "../db/schema";

/**
 * Reading the content is enough to write about it, for a PERSON. Two callers
 * can read and still must not write:
 *
 * - a link holder (public share or embed), whose authority is not a seat;
 * - a read-only API key, whose promise is that it changes nothing. Its owner
 *   may well be allowed to; the key is not.
 */
export const canWriteAsPerson = (): boolean =>
  !isPublicVisitor() && getContextCredentialPermissionCeiling() !== "read";

export const assertCanWriteAsPerson = (what: "comments" | "tasks" | "personal tasks"): void => {
  if (canWriteAsPerson()) return;
  const label = what === "comments" ? "Comments" : "Tasks";
  throw new ORPCError("FORBIDDEN", {
    message: isPublicVisitor()
      ? `${label} are only available to members of this space`
      : `A read-only Agent key cannot write ${what}`,
  });
};

/** Which agent client this was written through, for the byline. */
export const currentAuthorship = (): CommentSourceMeta | null => {
  const provenance = getContextSourceProvenance();
  const agent = provenance?.agent ?? null;
  const apiKeyName = provenance?.apiKey?.id ? (provenance.apiKey.name ?? null) : null;
  return agent || apiKeyName ? { agent, apiKeyName } : null;
};

/**
 * An agent sent this, not a person in the app. Rules that need a person's word go
 * by this and not by the byline above: one that nobody can name is still an agent.
 */
export const isAgentRequest = (): boolean => getContextAgentCaller() !== null;

const same = (left: string | null | undefined, right: string) =>
  left?.trim().toLowerCase() === right.toLowerCase();

/**
 * Who `given` means: an id, else an email, else a full name, else one word of a
 * name ("Ben" when the account says "Ben Lee"). Two people who fit are refused
 * rather than guessed: a message must not reach the wrong one.
 */
export const findPerson = (people: readonly UserRefVO[], given: string): UserRefVO | undefined => {
  const byId = people.find((person) => person.id === given);
  if (byId) return byId;
  const matches = [
    people.filter((person) => same(person.email, given)),
    people.filter((person) => same(person.name, given)),
    people.filter((person) => person.name?.split(/\s+/).some((part) => same(part, given))),
  ].find((found) => found.length > 0);
  if (matches && matches.length > 1) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Several people here are called ${given}. Use an email instead: ${matches
        .map((person) => person.email ?? person.id)
        .join(", ")}`,
      data: { reason: "ambiguous_mention" },
    });
  }
  return matches?.[0];
};
