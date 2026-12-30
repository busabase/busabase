/**
 * A node's agent address: the node's own page address with `.skill` on the end.
 *
 *   https://busabase.com/dashboard/<space>/base/<nodeId>.skill
 *   …/base/<nodeId>/<recordId>.skill          one record
 *   …?field=<slug>                            one field (with a record: one value)
 *   …/folder/<nodeId>.skill?new=1             create inside this folder
 *   …/home.skill?new=1                        create at the root of the space
 *   …/tasks/<taskId>.skill                    any other page listed in `agent-addresses.ts`
 *
 * An agent that opens it gets plain-text instructions for working on that one target
 * (`workspace-guide.ts`); a person who opens it lands on the page. That is what keeps copied
 * prompts short: the ids, the connection check and the merge rule live behind the address.
 *
 * It reuses the page grammar on purpose. An agent that already has the busabase skill knows
 * how to read a Busabase page address (`url-locator-rule.ts`), so the target survives even
 * where the address cannot be fetched.
 *
 * Pure and isomorphic: the dashboard builds it, both hosts' proxies parse it.
 */

import { type AgentTargetIds, matchAgentAddress, WORKSPACE_ADDRESSES } from "./agent-addresses";

export const NODE_SKILL_SUFFIX = ".skill";
/** Desktop and self-run open source have exactly one space, and this is its page segment. */
export const LOCAL_SPACE_SEGMENT = "local";

export interface NodeSkillTarget {
  /** Absent only when creating at the root of the space. */
  nodeType?: string;
  /** Node id, or a slug when a person added `.skill` to a page address by hand. */
  nodeId?: string;
  recordId?: string;
  fieldSlug?: string;
  /** Create something new here instead of working on what is here. */
  create?: boolean;
  /** A page that is not a node, by its path inside the space (`/tasks`, `/inbox/<id>`). */
  path?: string;
}

/** A workspace address, taken apart. */
export interface WorkspaceTarget extends AgentTargetIds {
  /** Space id, or its slug when the address came from a browser's address bar. */
  space: string;
  /** Which row of `WORKSPACE_ADDRESSES` it is. */
  address: string;
  /** The page's path inside the space. */
  path: string;
  /** Create something new here instead of working on what is here. */
  create?: boolean;
}

const pagePath = (space: string, target: NodeSkillTarget): string => {
  const node =
    target.nodeType && target.nodeId
      ? [target.nodeType, target.nodeId, ...(target.recordId ? [target.recordId] : [])]
      : (target.path ?? "/home").split("/").filter(Boolean);
  return `/dashboard/${[space, ...node].map(encodeURIComponent).join("/")}`;
};

/** The page a person sees for this target. */
export const workspacePagePath = ({ space, path }: WorkspaceTarget): string =>
  `/dashboard/${space}${path}`;

export const buildNodeSkillUrl = (
  origin: string,
  space: string,
  target: NodeSkillTarget,
): string => {
  const url = new URL(`${pagePath(space, target)}${NODE_SKILL_SUFFIX}`, origin);
  if (target.fieldSlug) url.searchParams.set("field", target.fieldSlug);
  if (target.create) url.searchParams.set("new", "1");
  return url.toString();
};

// Everything parsed here is printed into commands an agent runs, so only an id's own
// characters pass. Field slugs may be in any script.
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const FIELD_SLUG = /^[\p{L}\p{N}_-]{1,128}$/u;

/** Take a `/dashboard/<space>/…` page path apart, or `null` when it is not a listed page. */
export const parseWorkspacePath = (
  pathname: string,
  searchParams: URLSearchParams,
): WorkspaceTarget | null => {
  const [root, space, ...rest] = pathname.split("/").filter(Boolean);
  if (root !== "dashboard" || !space || !ID.test(space)) return null;
  const path = `/${rest.join("/") || "home"}`;
  const match = matchAgentAddress(WORKSPACE_ADDRESSES, path);
  if (!match || !Object.values(match.params).every((value) => ID.test(value))) return null;

  const { id } = match.address;
  const field = searchParams.get("field");
  return {
    space,
    address: id,
    path,
    ...(match.params.nodeId ? { nodeType: rest[0] } : {}),
    ...match.params,
    ...(match.params.nodeId && field && FIELD_SLUG.test(field) ? { fieldSlug: field } : {}),
    ...((id === "home" || id === "node") && searchParams.get("new") === "1"
      ? { create: true }
      : {}),
  };
};

/** The same for a page path with `.skill` on the end; `null` for every other address. */
export const parseNodeSkillUrl = (
  pathname: string,
  searchParams: URLSearchParams,
): WorkspaceTarget | null =>
  pathname.endsWith(NODE_SKILL_SUFFIX)
    ? parseWorkspacePath(pathname.slice(0, -NODE_SKILL_SUFFIX.length), searchParams)
    : null;
