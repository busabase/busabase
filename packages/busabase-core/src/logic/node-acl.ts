import "server-only";

import { ORPCError } from "@orpc/server";
import {
  API_KEY_LEVEL_ORDER,
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { AnyColumn } from "drizzle-orm";
import { and, eq, exists, inArray, isNotNull, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import {
  getContextActorId,
  getContextActorTeamIds,
  getContextCredentialPermissionCeiling,
  getContextEmbedTargetNodeId,
  getContextIsSpaceManager,
  getContextPermissionLevel,
  getContextPermissionLevelIsCeiling,
  getContextRestrictedVisibility,
  getContextSpaceId,
  getContextTask,
  getContextUnlockedShareNodeIds,
  isAnonymousVisitor,
  isEmbedVisitor,
  resolveActorId,
  resolveContextTeams,
  resolveUserRefs,
} from "../context";
import { getDb } from "../db";
import { busabaseNodePrincipals, busabaseNodes } from "../db/schema";
import { busabaseBases } from "../domains/base/schema";
import { insertAuditEvent } from "./audit-writer";
import { id, now, rootNodeIdForSpace } from "./kernel";
import { publishNodeAclUpdated } from "./live-events";

/**
 * Node-level access control (see `busabase_node_principals` in db/schema.ts
 * for the model). Everything here is auth-agnostic: "who is a manager" and
 * "is this space restricted" arrive as host-injected context booleans
 * (`isSpaceManager` / `restrictedVisibility`); the open-source single-user
 * host injects neither and every check short-circuits to full access.
 *
 * Visibility semantics (`busabaseNodes.effectiveVisibility`, materialized):
 * - `private`             → only managers + granted principals
 * - `workspace` / `public`→ every space member (public == workspace in v1:
 *                           there is no anonymous surface yet)
 * - NULL (nothing explicit anywhere in the ancestor chain)
 *                         → follows the space default: visible in open mode,
 *                           hidden like private in restricted mode
 */

export type NodeVisibility = "private" | "workspace" | "public";

/** The host changed the visibility default for the entire workspace tree. */
export const publishSpaceVisibilityUpdated = (spaceId: string, actorId: string) =>
  publishNodeAclUpdated({ spaceId, actorId, nodeId: rootNodeIdForSpace(spaceId), baseId: null });

/** Workspace-wide mutation gate shared by CR lifecycle and direct writes. */
/** Why `required` was not met. A request that works on a task has its own reason. */
const missingLevelMessage = (required: ApiKeyPermissionLevel, fallback: string): string =>
  getContextTask()?.heldFor && required !== "read"
    ? "This takes effect at once and cannot wait as a draft of the task. Ask the user. If they say yes, send it again without naming the task."
    : fallback;

export function assertWorkspacePermission(required: ApiKeyPermissionLevel): void {
  const level = getContextPermissionLevel();
  const credentialCeiling = getContextCredentialPermissionCeiling();
  if (
    !hasApiKeyLevel(level, required) ||
    (credentialCeiling !== undefined && !hasApiKeyLevel(credentialCeiling, required))
  ) {
    throw new ORPCError("FORBIDDEN", {
      message: missingLevelMessage(required, `Requires ${required} workspace access`),
      data: { required, level },
    });
  }
}

export function hasWorkspacePermission(required: ApiKeyPermissionLevel): boolean {
  const level = getContextPermissionLevel();
  const ceiling = getContextCredentialPermissionCeiling();
  return (
    hasApiKeyLevel(level, required) && (ceiling === undefined || hasApiKeyLevel(ceiling, required))
  );
}

const STRICTNESS: Record<NodeVisibility, number> = { private: 0, workspace: 1, public: 2 };

/**
 * The materialized public-share capability on one node, or null when it isn't
 * publicly reachable. Single-column read: the ancestor walk happened at write
 * time in `recomputeEffectivePublicScope`.
 */
export async function getPublicScopeOf(nodeId: string): Promise<"read" | "submit" | null> {
  const db = await getDb();
  const [row] = await db
    .select({
      scope: busabaseNodes.effectivePublicScope,
      requiresPassword: busabaseNodes.effectivePublicRequiresPassword,
    })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, getContextSpaceId())))
    .limit(1);
  if (!row?.scope) return null;
  if (row.requiresPassword && !getContextUnlockedShareNodeIds().includes(nodeId)) return null;
  return row.scope;
}

/**
 * SQL half of the share-password gate: a publicly shared node is reachable only
 * when it carries no password, or when this request has already proven it.
 *
 * The stored hash never enters this predicate — `effective_public_requires_
 * password` is the materialized "is a password in the way?" bit, and the proof
 * itself arrives as a host-verified id list on the context. Splitting it that
 * way is what keeps the hot read path a single-column test.
 */
const buildShareUnlockedCondition = (): SQL => {
  const unlocked = getContextUnlockedShareNodeIds();
  const noPassword = eq(busabaseNodes.effectivePublicRequiresPassword, false);
  if (unlocked.length === 0) return noPassword;
  return or(noPassword, inArray(busabaseNodes.id, [...unlocked])) as SQL;
};

/**
 * The same capability read, for a node REFERENCE that may be an id OR a node
 * slug.
 *
 * Why this exists next to `getPublicScopeOf`: the public surface passes
 * user-visible refs around. A shared link is `/<nodeType>/<node ref>` and that
 * ref may be either the stable id or the human-readable slug. An id-only
 * capability lookup would therefore fail closed for canonical slug links.
 *
 * A typed slug is unambiguous because active nodes are unique by
 * `(spaceId, nodeType, slug)`. Callers that have the route type must pass it;
 * the resolved node-id check inside the handler remains authoritative.
 */
export async function getPublicScopeOfNodeRef(
  nodeIdOrSlug: string,
  nodeType: string,
): Promise<"read" | "submit" | null> {
  const db = await getDb();
  const [row] = await db
    .select({ scope: busabaseNodes.effectivePublicScope })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, getContextSpaceId()),
        eq(busabaseNodes.type, nodeType),
        or(eq(busabaseNodes.id, nodeIdOrSlug), eq(busabaseNodes.slug, nodeIdOrSlug)),
        isNotNull(busabaseNodes.effectivePublicScope),
        // A password-protected candidate contributes nothing until this request
        // has proven it — same rule as exact-id reads, so a slug can never
        // be the cheaper way past a password.
        buildShareUnlockedCondition(),
        // The slug uniqueness index only covers live rows; archived/deleted
        // nodes must not resurrect a link either.
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  return row?.scope ?? null;
}

/** The stricter of two explicit visibilities; null = "no explicit constraint". */
const strictest = (
  a: NodeVisibility | null | undefined,
  b: NodeVisibility | null | undefined,
): NodeVisibility | null => {
  if (!a) return b ?? null;
  if (!b) return a;
  return STRICTNESS[a] <= STRICTNESS[b] ? a : b;
};

const KNOWN_VISIBILITIES = new Set<string>(["private", "workspace", "public"]);

/**
 * A node's OWN declared visibility, read from the `explicit_visibility` column.
 *
 * The single read point for the ACL's only explicit input — everything that
 * needs "what did this node itself declare?" comes through here, which is why
 * moving it off `metadata.visibility` was a one-line change on the read side.
 *
 * Still tolerant of an unrecognised string: the column is plain `text`, not a
 * pg enum, so a bad value degrades to "declares nothing / inherit" rather than
 * throwing inside an ACL recompute. Failing closed on a malformed value would
 * be worse — it would hide nodes nobody asked to hide.
 */
const explicitVisibilityOf = (node: {
  explicitVisibility?: string | null;
}): NodeVisibility | null => {
  const value = node.explicitVisibility;
  return typeof value === "string" && KNOWN_VISIBILITIES.has(value)
    ? (value as NodeVisibility)
    : null;
};

// ── Read-side: SQL fragment + per-node checks ────────────────────────────────

/**
 * Which grant rows count for this actor: their own, everyone's, and those of the
 * groups they are in right now (`actorTeamIds`, resolved by the host per request,
 * so leaving a group takes effect on the next one). With no groups the condition
 * is exactly the two-way test it was before groups could hold grants.
 */
const grantAppliesToActor = (actorId: string): SQL | undefined => {
  const teamIds = getContextActorTeamIds();
  return or(
    and(
      eq(busabaseNodePrincipals.principalType, "user"),
      eq(busabaseNodePrincipals.principalId, actorId),
    ),
    eq(busabaseNodePrincipals.principalType, "space"),
    teamIds.length > 0
      ? and(
          eq(busabaseNodePrincipals.principalType, "team"),
          inArray(busabaseNodePrincipals.principalId, [...teamIds]),
        )
      : undefined,
  );
};

/**
 * Visibility condition for list/search/grep queries, correlated on
 * `busabaseNodes.id` — the outer query must select FROM (or JOIN) the
 * `busabaseNodes` table. Returns `undefined` for managers (no restriction),
 * so callers can spread it into an existing `and(...)` unconditionally.
 *
 * The grant check is one EXISTS over `busabase_node_principals`; inherited
 * (folder-level) grants are already materialized as per-descendant rows by
 * `recomputeSpaceNodeAcl`, so no ancestor walk happens here.
 */
export const buildNodeVisibilityCondition = (
  db: Awaited<ReturnType<typeof getDb>>,
  inputActorId?: string,
): SQL | undefined => {
  // An anonymous visitor is not a space member, so NONE of the member-facing
  // rules below apply to them: `workspace`/`public` visibility means "every
  // member", and `principalType: "space"` grants mean "everyone in the space".
  // Their only way in is an explicit public share, materialized onto
  // `effectivePublicScope` (see logic/node-share.ts).
  if (isAnonymousVisitor()) {
    return and(isNotNull(busabaseNodes.effectivePublicScope), buildShareUnlockedCondition()) as SQL;
  }
  if (getContextIsSpaceManager()) return undefined;
  const actorId = resolveActorId(inputActorId ?? "local-user");

  const grantExists = exists(
    db
      .select({ one: sql`1` })
      .from(busabaseNodePrincipals)
      .where(
        and(eq(busabaseNodePrincipals.nodeId, busabaseNodes.id), grantAppliesToActor(actorId)),
      ),
  );

  // Open mode: anything not explicitly private (incl. NULL) is member-visible.
  // Restricted mode: only explicitly-opened (workspace/public) nodes are.
  const defaultVisible = getContextRestrictedVisibility()
    ? inArray(busabaseNodes.effectiveVisibility, ["workspace", "public"])
    : or(
        isNull(busabaseNodes.effectiveVisibility),
        ne(busabaseNodes.effectiveVisibility, "private"),
      );

  const embedTargetNodeId = isEmbedVisitor() ? getContextEmbedTargetNodeId() : undefined;
  const embedTarget = embedTargetNodeId ? eq(busabaseNodes.id, embedTargetNodeId) : undefined;

  return or(defaultVisible, grantExists, embedTarget);
};

/**
 * Same visibility test, but for outer queries that do NOT select from
 * `busabaseNodes` themselves — correlates a nested EXISTS over the nodes
 * table on the given node-id column (e.g. `busabaseBases.nodeId`).
 */
export const buildNodeVisibilityExists = (
  db: Awaited<ReturnType<typeof getDb>>,
  nodeIdColumn: AnyColumn,
  inputActorId?: string,
): SQL | undefined => {
  const condition = buildNodeVisibilityCondition(db, inputActorId);
  if (!condition) return undefined;
  return exists(
    db
      .select({ one: sql`1` })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.id, nodeIdColumn), condition)),
  );
};

/**
 * Visibility test for record/field-value queries whose outer table only has a
 * `baseId` — nests bases → nodes so callers don't each hand-write the join.
 */
export const buildBaseVisibilityExists = (
  db: Awaited<ReturnType<typeof getDb>>,
  baseIdColumn: AnyColumn,
  inputActorId?: string,
): SQL | undefined => {
  const condition = buildNodeVisibilityCondition(db, inputActorId);
  if (!condition) return undefined;
  return exists(
    db
      .select({ one: sql`1` })
      .from(busabaseBases)
      .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseBases.nodeId))
      .where(and(eq(busabaseBases.id, baseIdColumn), condition)),
  );
};

/**
 * The actor's effective permission level on one node, or null when the node
 * is invisible to them (callers translate null → NOT_FOUND so an
 * unauthorized probe can't distinguish "hidden" from "doesn't exist").
 * Baseline: any default-visible node grants `read`; explicit principal rows
 * (direct or materialized-inherited) can raise it up to `manage`.
 */
export async function getEffectiveNodeLevel(
  nodeId: string,
  inputActorId?: string,
  inputDb?: Awaited<ReturnType<typeof getDb>>,
): Promise<ApiKeyPermissionLevel | null> {
  // See buildNodeVisibilityCondition. An anonymous visitor never picks up the
  // member-facing baseline (that path would hand them `read` on every
  // workspace-visible node); they get exactly what the node's public share
  // grants, and `read` for either share capability — `submit` means "may open a
  // ChangeRequest", which the submit path authorizes separately, not a higher
  // read level.
  if (isAnonymousVisitor()) {
    return (await getPublicScopeOf(nodeId)) ? "read" : null;
  }
  const db = inputDb ?? (await getDb());
  const spaceId = getContextSpaceId();
  const actorId = resolveActorId(inputActorId ?? "local-user");

  const [node] = await db
    .select({ effectiveVisibility: busabaseNodes.effectiveVisibility })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, spaceId)))
    .limit(1);
  if (!node) return null;

  if (isEmbedVisitor() && getContextEmbedTargetNodeId() === nodeId) return "read";

  // Managers bypass node visibility/grant rules, but only after proving the
  // node belongs to this request's space. Otherwise a guessed cross-space id
  // would receive a positive permission level without a tenant check.
  if (getContextIsSpaceManager()) {
    return getContextCredentialPermissionCeiling() ?? "manage";
  }

  const grants = await db
    .select({ role: busabaseNodePrincipals.role })
    .from(busabaseNodePrincipals)
    .where(and(eq(busabaseNodePrincipals.nodeId, nodeId), grantAppliesToActor(actorId)));

  // The workspace root is always visible to a member. It has no explicit
  // visibility of its own, so Restricted mode would otherwise treat it as
  // hidden and every member would get NOT_FOUND for the one node that always
  // exists — silently losing the ability to create anything at workspace level
  // the moment an admin flips a *visibility* switch, and reporting it as
  // "Node not found: nod_root_<space>" (an internal id, for a node the system
  // guarantees). The rest of the system already treats the root as special:
  // `fetchRootNodeRows` fetches it unfiltered and `updateNodeVisibility`
  // refuses to make it private. This brings the permission check in line.
  //
  // Not reachable for anonymous visitors — that branch returns above, so a
  // public link still can't see the root.
  const isSpaceRoot = nodeId === rootNodeIdForSpace(spaceId);
  const defaultVisible =
    isSpaceRoot ||
    (getContextRestrictedVisibility()
      ? node.effectiveVisibility === "workspace" || node.effectiveVisibility === "public"
      : node.effectiveVisibility !== "private");

  let level: ApiKeyPermissionLevel | null = defaultVisible ? getContextPermissionLevel() : null;
  for (const grant of grants) {
    if (!level || API_KEY_LEVEL_ORDER[grant.role] > API_KEY_LEVEL_ORDER[level]) {
      level = grant.role;
    }
  }
  if (level && (getContextPermissionLevelIsCeiling() || getContextCredentialPermissionCeiling())) {
    const ceiling = getContextCredentialPermissionCeiling() ?? getContextPermissionLevel();
    if (API_KEY_LEVEL_ORDER[level] > API_KEY_LEVEL_ORDER[ceiling]) {
      level = ceiling;
    }
  }
  return level;
}

/** Read gate: NOT_FOUND (never FORBIDDEN) when the actor can't see the node. */
export async function assertNodeVisible(
  nodeId: string,
  inputActorId?: string,
  inputDb?: Awaited<ReturnType<typeof getDb>>,
): Promise<void> {
  const level = await getEffectiveNodeLevel(nodeId, inputActorId, inputDb);
  if (level === null) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${nodeId}` });
  }
}

/**
 * Operation gate. Invisible → NOT_FOUND (same as assertNodeVisible); visible
 * but below the required level → FORBIDDEN (no point hiding a node the actor
 * can already see).
 */
export async function assertNodePermission(
  nodeId: string,
  required: ApiKeyPermissionLevel,
  inputActorId?: string,
  inputDb?: Awaited<ReturnType<typeof getDb>>,
): Promise<void> {
  const level = await getEffectiveNodeLevel(nodeId, inputActorId, inputDb);
  if (level === null) {
    throw new ORPCError("NOT_FOUND", { message: `Node not found: ${nodeId}` });
  }
  if (!hasApiKeyLevel(level, required)) {
    throw new ORPCError("FORBIDDEN", {
      message: missingLevelMessage(required, `Requires ${required} access on this node`),
      data: { nodeId, required, level },
    });
  }
}

/**
 * Non-throwing sibling of `assertNodePermission`, for callers that need to
 * make a decision (not just gate an action) based on whether an actor has a
 * level — e.g. resolving a permission-aware `autoMerge` default. An
 * invisible node (null level) always resolves to `false`, same as it would
 * fail `assertNodePermission`.
 */
export async function hasNodePermission(
  nodeId: string,
  required: ApiKeyPermissionLevel,
  inputActorId?: string,
  inputDb?: Awaited<ReturnType<typeof getDb>>,
): Promise<boolean> {
  const level = await getEffectiveNodeLevel(nodeId, inputActorId, inputDb);
  return level !== null && hasApiKeyLevel(level, required);
}

/**
 * Resolves whether a create-CR call should merge immediately vs. create a
 * pending CR, given the caller's `autoMerge` request and whether they hold
 * `write` on the target node(s):
 *  - `autoMerge: false` (explicit) always forces a CR, even for an actor who
 *    could write directly — the deliberate "review me anyway" override.
 *  - `autoMerge: true` or omitted (`undefined`) merges immediately IF the
 *    actor has `write`; otherwise gracefully falls back to a CR (no
 *    FORBIDDEN — the caller just gets a pending CR instead of what they may
 *    have asked for).
 */
export function shouldAutoMerge(
  requestedAutoMerge: boolean | undefined,
  hasWritePermission: boolean,
): boolean {
  return requestedAutoMerge !== false && hasWritePermission;
}

/**
 * ChangeRequest-submission gate for record/base-targeted proposals: resolves
 * the base's node and requires `changeRequest` level on it. Accepts a base id
 * or slug (mirroring getBase's lookup order). The lookup is always space-scoped,
 * including for managers, and assertNodePermission applies any credential ceiling.
 */
export async function assertBaseChangeRequestPermission(
  baseIdOrSlug: string,
  inputActorId?: string,
): Promise<void> {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [base] = await db
    .select({ nodeId: busabaseBases.nodeId })
    .from(busabaseBases)
    .where(and(eq(busabaseBases.id, baseIdOrSlug), eq(busabaseBases.spaceId, spaceId)))
    .limit(1);
  const [resolved] = base
    ? [base]
    : await db
        .select({ nodeId: busabaseBases.nodeId })
        .from(busabaseBases)
        .where(and(eq(busabaseBases.slug, baseIdOrSlug), eq(busabaseBases.spaceId, spaceId)))
        .limit(1);
  if (!resolved) {
    throw new ORPCError("NOT_FOUND", { message: `Base not found: ${baseIdOrSlug}` });
  }
  await assertNodePermission(resolved.nodeId, "changeRequest", inputActorId);
}

// ── Write-side: materialization ──────────────────────────────────────────────

/**
 * Rebuild BOTH materialized ACL artifacts for a whole space in one pass:
 *  - `busabaseNodes.effectiveVisibility` (strictest explicit visibility along
 *    each node's ancestor chain, NULL when nothing explicit anywhere), and
 *  - inherited principal rows (each direct grant, `sourceNodeId === nodeId`,
 *    is copied to every descendant with the same `sourceNodeId`).
 *
 * Called after any write that changes the tree shape or the ACL inputs:
 * node create, node move, visibility change, grant add/remove, CR merge that
 * materializes nodes. Whole-space (not subtree-scoped) on purpose — spaces
 * are small, `buildNodeTree` already loads them wholesale, and one code path
 * with no scoping edge cases beats a faster one that misses a move corner.
 */
export async function recomputeSpaceNodeAcl(
  db?: Awaited<ReturnType<typeof getDb>>,
  spaceIdInput?: string,
): Promise<void> {
  const database = db ?? (await getDb());
  const spaceId = spaceIdInput ?? getContextSpaceId();

  const nodes = await database
    .select({
      id: busabaseNodes.id,
      parentId: busabaseNodes.parentId,
      explicitVisibility: busabaseNodes.explicitVisibility,
      effectiveVisibility: busabaseNodes.effectiveVisibility,
    })
    .from(busabaseNodes)
    .where(eq(busabaseNodes.spaceId, spaceId));
  if (nodes.length === 0) return;

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const childrenOf = new Map<string | null, string[]>();
  for (const node of nodes) {
    // Treat a parent outside this space's node set as a root.
    const parentKey = node.parentId && byId.has(node.parentId) ? node.parentId : null;
    const siblings = childrenOf.get(parentKey) ?? [];
    siblings.push(node.id);
    childrenOf.set(parentKey, siblings);
  }

  // 1. effectiveVisibility: BFS from the roots, folding the chain's strictest
  //    explicit visibility downward.
  const computedVisibility = new Map<string, NodeVisibility | null>();
  const queue = (childrenOf.get(null) ?? []).map((nodeId) => ({
    nodeId,
    parentEffective: null as NodeVisibility | null,
  }));
  while (queue.length > 0) {
    const { nodeId, parentEffective } = queue.shift()!;
    const node = byId.get(nodeId)!;
    const effective = strictest(parentEffective, explicitVisibilityOf(node));
    computedVisibility.set(nodeId, effective);
    for (const childId of childrenOf.get(nodeId) ?? []) {
      queue.push({ nodeId: childId, parentEffective: effective });
    }
  }
  for (const node of nodes) {
    const computed = computedVisibility.get(node.id) ?? null;
    if ((node.effectiveVisibility ?? null) !== computed) {
      await database
        .update(busabaseNodes)
        .set({ effectiveVisibility: computed })
        .where(eq(busabaseNodes.id, node.id));
    }
  }

  // 2. Inherited principal rows: direct grants (sourceNodeId === nodeId) are
  //    the source of truth; the correct inherited set for each node is the
  //    union of its ancestors' direct grants. Diff against what's stored.
  const principalRows = await database
    .select()
    .from(busabaseNodePrincipals)
    .where(eq(busabaseNodePrincipals.spaceId, spaceId));

  const directBySource = new Map<string, typeof principalRows>();
  for (const row of principalRows) {
    if (row.sourceNodeId === row.nodeId) {
      const rows = directBySource.get(row.sourceNodeId) ?? [];
      rows.push(row);
      directBySource.set(row.sourceNodeId, rows);
    }
  }

  const wantKey = (
    nodeId: string,
    row: { principalType: string; principalId: string; sourceNodeId: string },
    // `\0` (escaped, not a raw NUL byte in this file): a separator that cannot
    // appear inside any id, so the composite key is collision-free. Written as an
    // escape because a literal NUL makes every byte-oriented tool - grep, git
    // grep, file(1), review diffs - classify this whole source file as binary and
    // silently skip it.
  ) => `${nodeId}\0${row.principalType}\0${row.principalId}\0${row.sourceNodeId}`;

  // Desired inherited rows: walk each direct grant's source subtree.
  const desired = new Map<string, { nodeId: string; source: (typeof principalRows)[number] }>();
  for (const [sourceNodeId, rows] of directBySource) {
    const stack = [...(childrenOf.get(sourceNodeId) ?? [])];
    while (stack.length > 0) {
      const nodeId = stack.pop()!;
      for (const row of rows) {
        desired.set(wantKey(nodeId, row), { nodeId, source: row });
      }
      stack.push(...(childrenOf.get(nodeId) ?? []));
    }
  }

  const existingInherited = new Map<string, (typeof principalRows)[number]>();
  for (const row of principalRows) {
    if (row.sourceNodeId !== row.nodeId) {
      existingInherited.set(wantKey(row.nodeId, row), row);
    }
  }

  const staleIds = [...existingInherited.entries()]
    .filter(([key, row]) => {
      const want = desired.get(key);
      return !want || want.source.role !== row.role;
    })
    .map(([, row]) => row.id);
  if (staleIds.length > 0) {
    await database
      .delete(busabaseNodePrincipals)
      .where(inArray(busabaseNodePrincipals.id, staleIds));
  }

  const timestamp = now();
  const inserts = [...desired.entries()]
    .filter(([key]) => {
      const existing = existingInherited.get(key);
      return !existing || existing.role !== desired.get(key)!.source.role;
    })
    .map(([, { nodeId, source }]) => ({
      id: id("nap"),
      spaceId,
      nodeId,
      sourceNodeId: source.sourceNodeId,
      principalType: source.principalType,
      principalId: source.principalId,
      role: source.role,
      grantedBy: source.grantedBy,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
  if (inserts.length > 0) {
    await database.insert(busabaseNodePrincipals).values(inserts);
  }
}

// ── Grant / visibility management (called from the router) ───────────────────

export interface NodePrincipalInput {
  principalType: "user" | "team" | "space";
  principalId: string;
  role: ApiKeyPermissionLevel;
}

/** Upsert one direct grant (same principal twice = role update), then re-materialize. */
export async function grantNodePrincipal(
  nodeId: string,
  input: NodePrincipalInput,
  grantedBy: string,
): Promise<void> {
  await assertNodePermission(nodeId, "manage", grantedBy);
  if (
    input.principalType === "team" &&
    !(await resolveContextTeams([input.principalId])).has(input.principalId)
  ) {
    throw new ORPCError("BAD_REQUEST", {
      message: `No group with id ${input.principalId} in this space`,
    });
  }
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const timestamp = now();

  const [existing] = await db
    .select({ id: busabaseNodePrincipals.id, role: busabaseNodePrincipals.role })
    .from(busabaseNodePrincipals)
    .where(
      and(
        eq(busabaseNodePrincipals.nodeId, nodeId),
        eq(busabaseNodePrincipals.sourceNodeId, nodeId),
        eq(busabaseNodePrincipals.principalType, input.principalType),
        eq(busabaseNodePrincipals.principalId, input.principalId),
      ),
    )
    .limit(1);

  await db.transaction(async (tx) => {
    if (existing) {
      await tx
        .update(busabaseNodePrincipals)
        .set({ role: input.role, grantedBy, updatedAt: timestamp })
        .where(eq(busabaseNodePrincipals.id, existing.id));
    } else {
      await tx.insert(busabaseNodePrincipals).values({
        id: id("nap"),
        spaceId,
        nodeId,
        sourceNodeId: nodeId,
        principalType: input.principalType,
        principalId: input.principalId,
        role: input.role,
        grantedBy,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
    if (existing?.role === input.role) return;
    await insertAuditEvent(tx, {
      action: "node.access_granted",
      actorId: grantedBy,
      nodeId,
      metadata: {
        principalType: input.principalType,
        principalId: input.principalId,
        role: input.role,
        previousRole: existing?.role ?? null,
      },
    });
  });
  await recomputeSpaceNodeAcl(db, spaceId);
  await publishNodeAclUpdated({ spaceId, nodeId, actorId: grantedBy, baseId: null });
}

/**
 * Remove one direct grant (and its materialized descendants via recompute).
 *
 * `user` also matches a group's grant with the same id: app versions from before
 * groups could hold grants send a group row as `user`, and a revoke that reports
 * success while the access stays is the one outcome to avoid. Group ids and user
 * ids are both random, so this never removes a second person's grant.
 */
export async function revokeNodePrincipal(
  nodeId: string,
  principalType: "user" | "team" | "space",
  principalId: string,
  actorId: string,
): Promise<void> {
  await assertNodePermission(nodeId, "manage", actorId);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(busabaseNodePrincipals)
      .where(
        and(
          eq(busabaseNodePrincipals.nodeId, nodeId),
          eq(busabaseNodePrincipals.sourceNodeId, nodeId),
          principalType === "user"
            ? inArray(busabaseNodePrincipals.principalType, ["user", "team"])
            : eq(busabaseNodePrincipals.principalType, principalType),
          eq(busabaseNodePrincipals.principalId, principalId),
        ),
      )
      .returning();
    for (const grant of removed) {
      await insertAuditEvent(tx, {
        action: "node.access_revoked",
        actorId,
        nodeId,
        metadata: {
          principalType: grant.principalType,
          principalId: grant.principalId,
          role: grant.role,
        },
      });
    }
  });
  await recomputeSpaceNodeAcl(db, getContextSpaceId());
  await publishNodeAclUpdated({
    spaceId: getContextSpaceId(),
    nodeId,
    actorId,
    baseId: null,
  });
}

/**
 * Direct grants defined on this node (inherited copies are not listed), with the
 * person's or group's name. The name is null for "everyone" and for a person or
 * group that no longer exists.
 */
export async function listNodePrincipals(nodeId: string, actorId: string) {
  await assertNodeVisible(nodeId, actorId);
  const db = await getDb();
  const rows = await db
    .select()
    .from(busabaseNodePrincipals)
    .where(
      and(
        eq(busabaseNodePrincipals.nodeId, nodeId),
        eq(busabaseNodePrincipals.sourceNodeId, nodeId),
      ),
    );
  const idsOf = (type: "user" | "team") =>
    rows.filter((row) => row.principalType === type).map((row) => row.principalId);
  const [userRefs, teamNames] = await Promise.all([
    resolveUserRefs(idsOf("user")),
    resolveContextTeams(idsOf("team")),
  ]);
  return rows.map((row) => ({
    ...row,
    principalName:
      row.principalType === "team"
        ? (teamNames.get(row.principalId) ?? null)
        : row.principalType === "user"
          ? (userRefs.get(row.principalId)?.name ?? null)
          : null,
  }));
}

/**
 * Set a node's own explicit visibility (the `explicit_visibility` column), then
 * re-materialize the space. The space root cannot be made private — that
 * would blank the whole workspace for every non-manager.
 */
export async function updateNodeVisibility(
  nodeId: string,
  visibility: NodeVisibility | null,
  actorId: string,
): Promise<void> {
  await assertNodePermission(nodeId, "manage", actorId);
  const db = await getDb();
  const spaceId = getContextSpaceId();

  if (visibility === "private" && nodeId === rootNodeIdForSpace(spaceId)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "The workspace root cannot be made private",
    });
  }

  // A plain column write, where this used to read the whole metadata jsonb back,
  // spread it, delete-or-set one key, and write it all again — a read-modify-write
  // over unrelated data just to change one access-control value. `null` clears
  // the declaration (inherit from ancestors) rather than storing a sentinel.
  await db.transaction(async (tx) => {
    const thisNode = and(eq(busabaseNodes.id, nodeId), eq(busabaseNodes.spaceId, spaceId));
    const [before] = await tx
      .select({ visibility: busabaseNodes.explicitVisibility })
      .from(busabaseNodes)
      .where(thisNode)
      .for("update");
    if (!before) throw new ORPCError("NOT_FOUND", { message: `Node not found: ${nodeId}` });
    await tx
      .update(busabaseNodes)
      .set({ explicitVisibility: visibility, updatedAt: now() })
      .where(thisNode);
    if (before.visibility === visibility) return;
    await insertAuditEvent(tx, {
      action: "node.visibility_updated",
      actorId,
      nodeId,
      metadata: { from: before.visibility, to: visibility },
    });
  });

  await recomputeSpaceNodeAcl(db, spaceId);
  await publishNodeAclUpdated({ spaceId, nodeId, actorId, baseId: null });
}

/**
 * Auto-grant `manage` to a node's creator (called from node-materialization
 * write paths). Without this, a member in a restricted-mode space couldn't
 * even see the node they just created. No-op when the creator is a local
 * sentinel actor (open-source mode has no enforcement anyway).
 */
export async function grantCreatorManage(
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  nodeId: string,
  creatorId: string,
): Promise<void> {
  const timestamp = now();
  await db
    .insert(busabaseNodePrincipals)
    .values({
      id: id("nap"),
      spaceId,
      nodeId,
      sourceNodeId: nodeId,
      principalType: "user",
      principalId: creatorId,
      role: "manage",
      grantedBy: creatorId,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .onConflictDoNothing();
}

/**
 * The node metadata that carries a caller's create-time `visibility` to
 * `initializeNodeAcl` below — `{}` when none was asked for.
 *
 * Every create endpoint with a review-first path needs it TWICE: on the row it
 * inserts directly, and in the pending change request's `metadata`, which the
 * per-type materializer copies onto the row at merge time before
 * `mergeNodeCreate` calls `initializeNodeAcl`. Missing either one is silent:
 * the call succeeds and the node the caller asked to be private comes out
 * visible to the whole space.
 */
export const createTimeVisibilityMetadata = (
  visibility: NodeVisibility | undefined,
): { visibility?: NodeVisibility } => (visibility ? { visibility } : {});

/**
 * One-shot ACL init for a freshly-inserted node — the O(parent-grants)
 * create-path fast lane (a full `recomputeSpaceNodeAcl` is only needed for
 * shape changes like move/visibility edits):
 *  1. effectiveVisibility := strictest(parent's materialized value, own
 *     explicit metadata.visibility) — associative, so the parent's column is
 *     all the ancestor knowledge needed.
 *  2. Copy the parent's principal rows (direct AND inherited, keeping each
 *     row's sourceNodeId) so folder grants keep flowing down.
 *  3. Creator auto-grant (`manage`) — only when a host-authenticated actor
 *     exists (cloud); open-source local mode skips it (no enforcement there,
 *     and seeding grant rows for sentinel actors would be noise).
 */
export async function initializeNodeAcl(
  db: Awaited<ReturnType<typeof getDb>>,
  spaceId: string,
  nodeId: string,
  parentId: string | null,
  creatorId: string,
): Promise<void> {
  const [self] = await db
    .select({
      explicitVisibility: busabaseNodes.explicitVisibility,
      metadata: busabaseNodes.metadata,
    })
    .from(busabaseNodes)
    .where(eq(busabaseNodes.id, nodeId))
    .limit(1);
  if (!self) return;

  // Promote a create-time `metadata.visibility` into the column, in ONE place.
  //
  // Every create path — five of them, across doc/file/filetree/base/the generic
  // node_create materializer — inserts its node row and then calls this
  // function. Making each insert set the column instead would work right up
  // until someone adds a sixth path and forgets, and the failure mode there is
  // silent and security-relevant: a node the caller asked to be private comes
  // out visible to the whole space. Promoting here cannot be missed.
  //
  // The key is stripped from `metadata` as it moves, so the bag never keeps a
  // stale second copy of an access-control value that nothing reads. (The
  // generic PATCH endpoint already refuses the key outright — see
  // `updateNodeMetadata` — so this is the only door it still comes through.)
  const declared = explicitVisibilityOf({
    explicitVisibility: (self.metadata as { visibility?: unknown } | null)?.visibility as
      | string
      | undefined,
  });
  let explicitVisibility = self.explicitVisibility;
  if (declared !== null && self.explicitVisibility == null) {
    const { visibility: _promoted, ...rest } = (self.metadata ?? {}) as Record<string, unknown>;
    await db
      .update(busabaseNodes)
      .set({
        explicitVisibility: declared,
        metadata: rest as typeof busabaseNodes.$inferSelect.metadata,
      })
      .where(eq(busabaseNodes.id, nodeId));
    explicitVisibility = declared;
  }

  let parentEffective: NodeVisibility | null = null;
  let parentPublic: { scope: "read" | "submit" | null; requiresPassword: boolean } = {
    scope: null,
    requiresPassword: false,
  };
  if (parentId) {
    const [parent] = await db
      .select({
        effectiveVisibility: busabaseNodes.effectiveVisibility,
        effectivePublicScope: busabaseNodes.effectivePublicScope,
        effectivePublicRequiresPassword: busabaseNodes.effectivePublicRequiresPassword,
      })
      .from(busabaseNodes)
      .where(eq(busabaseNodes.id, parentId))
      .limit(1);
    parentEffective = parent?.effectiveVisibility ?? null;
    parentPublic = {
      scope: parent?.effectivePublicScope ?? null,
      requiresPassword: parent?.effectivePublicRequiresPassword ?? false,
    };
  }
  const effective = strictest(parentEffective, explicitVisibilityOf({ explicitVisibility }));
  if (effective !== null) {
    await db
      .update(busabaseNodes)
      .set({ effectiveVisibility: effective })
      .where(eq(busabaseNodes.id, nodeId));
  }

  // Inherit the parent's public-link state. `effective_public_scope` is only
  // ever written by `recomputeEffectivePublicScope` when a SHARE changes, so a
  // node born under an already-shared folder used to stay private until the
  // folder's share was toggled off and on again. A fresh node has no share row
  // of its own, so the nearest live share is exactly whatever gates its
  // parent — the parent's materialized pair is the whole answer.
  if (parentPublic.scope !== null) {
    await db
      .update(busabaseNodes)
      .set({
        effectivePublicScope: parentPublic.scope,
        effectivePublicRequiresPassword: parentPublic.requiresPassword,
      })
      .where(eq(busabaseNodes.id, nodeId));
  }

  if (parentId) {
    const parentRows = await db
      .select()
      .from(busabaseNodePrincipals)
      .where(eq(busabaseNodePrincipals.nodeId, parentId));
    if (parentRows.length > 0) {
      const timestamp = now();
      await db
        .insert(busabaseNodePrincipals)
        .values(
          parentRows.map((row) => ({
            id: id("nap"),
            spaceId,
            nodeId,
            sourceNodeId: row.sourceNodeId,
            principalType: row.principalType,
            principalId: row.principalId,
            role: row.role,
            grantedBy: row.grantedBy,
            createdAt: timestamp,
            updatedAt: timestamp,
          })),
        )
        .onConflictDoNothing();
    }
  }

  if (getContextActorId()) {
    await grantCreatorManage(db, spaceId, nodeId, creatorId);
  }
}
