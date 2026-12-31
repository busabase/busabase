import "server-only";

import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { ORPCError } from "@orpc/server";
import type { NodeFileFormat } from "busabase-contract/contract/schemas";
import {
  SHARE_PASSWORD_MAX_LENGTH,
  SHARE_PASSWORD_MIN_LENGTH,
} from "busabase-contract/contract/schemas";
import type { NodeIcon } from "busabase-contract/types";
import { and, desc, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import {
  getContextSpaceId,
  getContextUnlockedShareNodeIds,
  isAnonymousVisitor,
  resolveActorId,
} from "../context";
import { getDb } from "../db";
import {
  type BusabaseNodeType,
  busabaseNodeShares,
  busabaseNodes,
  type NodeSharePO,
} from "../db/schema";
import { decodeVaultValue, encodeVaultValue } from "../domains/vault/logic/vault-crypto";
import { insertAuditEvent } from "./audit-writer";
import { id, now } from "./kernel";
import {
  assertNodePermission,
  buildNodeVisibilityCondition,
  getEffectiveNodeLevel,
  hasNodePermission,
} from "./node-acl";
import { loadFileNodeFormats } from "./node-file-formats";

/**
 * Public link sharing (see `busabase_node_shares`). The second, orthogonal axis
 * next to node principals: this decides whether an ANONYMOUS visitor may reach
 * a node over its own canonical URL, and what they may do there.
 *
 * Share changes write `busabase_nodes.effective_public_scope`, which the read
 * gates in node-acl.ts consult. Password-unlock validation additionally reads a
 * batched topology snapshot to propagate proven folder access to its current
 * inheriting descendants.
 */

export type NodeShareScope = "none" | "public";
export type NodeShareCapability = "read" | "submit";

const scryptAsync = promisify(scrypt);

const passwordVersionOf = (passwordHash: string): string =>
  createHash("sha256").update(passwordHash).digest("base64url");

/** scrypt with a per-password salt; stored as `salt:hash`. */
export async function hashSharePassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifySharePassword(password: string, stored: string): Promise<boolean> {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  // Length check first: timingSafeEqual throws on a length mismatch.
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/** A share is live only while enabled AND unexpired — expiry is enforced here, server-side. */
export const isShareLive = (share: { scope: NodeShareScope; expiresAt: Date | null }): boolean => {
  if (share.scope !== "public") {
    return false;
  }
  return !share.expiresAt || share.expiresAt.getTime() > Date.now();
};

/**
 * Reject a share password the unlock page could never accept (empty) or that
 * is trivially guessable or untypeable. The `nodes.share.set` contract applies
 * the same bounds, but this logic is also reached without it (MCP tools, other
 * hosts, tests), and a password that slips past here becomes a link that is
 * locked for good.
 */
const assertSharePasswordShape = (password: string): void => {
  if (password.length < SHARE_PASSWORD_MIN_LENGTH || password.length > SHARE_PASSWORD_MAX_LENGTH) {
    throw new ORPCError("BAD_REQUEST", {
      message: `A share password must be ${SHARE_PASSWORD_MIN_LENGTH}–${SHARE_PASSWORD_MAX_LENGTH} characters long.`,
    });
  }
};

/**
 * Recover the stored plaintext share password, or null when it cannot be shown.
 *
 * Never throws. A payload that no longer decrypts (the server's Vault key was
 * rotated, or the workspace was restored onto a server with a different key)
 * is a "can't show it" answer, not a failure of the whole share read — the
 * link itself is still guarded by the hash and keeps working.
 *
 * The recovered value is checked against the hash before it is returned,
 * because the two columns can drift apart without either being corrupt: a
 * server that predates the ciphertext column (an old pod mid-deploy, an older
 * desktop build on the same database) changes `password_hash` and leaves the
 * previous ciphertext behind. Showing that stale password would hand the owner
 * one that no longer opens the link — worse than showing none. The cost is one
 * scrypt per read, paid only by a manager reading a password-protected share.
 */
const revealSharePassword = async (
  row: Pick<NodeSharePO, "passwordHash" | "passwordCiphertext">,
): Promise<string | null> => {
  if (!row.passwordHash || !row.passwordCiphertext) return null;
  let password: string;
  try {
    password = decodeVaultValue(row.passwordCiphertext);
  } catch {
    return null;
  }
  return (await verifySharePassword(password, row.passwordHash)) ? password : null;
};

/** A node's own share row (PO), space-scoped and unchecked — callers gate access. */
const readNodeShareRow = async (nodeId: string): Promise<NodeSharePO | null> => {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(busabaseNodeShares)
    .where(
      and(
        eq(busabaseNodeShares.nodeId, nodeId),
        eq(busabaseNodeShares.spaceId, getContextSpaceId()),
      ),
    )
    .limit(1);
  return row ?? null;
};

/**
 * A node's public-share settings as the caller may see them. Deliberately not
 * the row: the hash and the ciphertext never leave this module, so no caller
 * (the router's VO mapping included) can serialize them by accident.
 */
export interface NodeShareSettings {
  nodeId: string;
  scope: NodeShareScope;
  capability: NodeShareCapability;
  hasPassword: boolean;
  /**
   * Plaintext, only for a caller holding `manage` on the node. Null otherwise,
   * and also when a password is set but cannot be shown — see
   * `revealSharePassword`.
   */
  password: string | null;
  expiresAt: Date | null;
  updatedAt: Date;
}

/**
 * Read a node's share settings (space-scoped), or null when it was never shared.
 *
 * Requires `read` on the node. Without this gate any space member — including
 * one who cannot see the node at all — could probe an arbitrary node id and
 * learn whether it is published, whether it is password-protected, and when it
 * expires.
 *
 * The plaintext password is a second, higher bar: only a caller with `manage`
 * on the node — the level `setNodeShare` demands to set it — gets it back. A
 * reader who may see that the link is locked must not be able to open it on
 * behalf of others, so below `manage` it is `null` while `hasPassword` still
 * tells the truth. Resolved with the non-throwing check: a reader is not an
 * error here, only someone with less to see.
 */
export async function getNodeShare(nodeId: string): Promise<NodeShareSettings | null> {
  await assertNodePermission(nodeId, "read");
  const row = await readNodeShareRow(nodeId);
  if (!row) return null;
  const canSeePassword = row.passwordHash != null && (await hasNodePermission(nodeId, "manage"));
  return {
    nodeId: row.nodeId,
    scope: row.scope,
    capability: row.capability,
    hasPassword: row.passwordHash != null,
    password: canSeePassword ? await revealSharePassword(row) : null,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Every node in the current space that carries its OWN live public share —
 * one query for the whole space, NOT one `getNodeShare` per row, so a sidebar
 * tree of any size costs a single extra round trip.
 *
 * "Own" is the point: this deliberately reads `busabase_node_shares` rather
 * than the materialized `busabase_nodes.effective_public_scope`, which is the
 * INHERITED answer (a doc under a shared folder has a scope but nobody
 * published the doc). See `NodeVO.shared`.
 *
 * No permission assertion here, unlike `getNodeShare`: every caller feeds this
 * into an already ACL-filtered node listing and intersects by id, so a node the
 * actor cannot see never reaches them regardless of what this returns.
 */
export async function listOwnLiveShareNodeIds(): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db
    .select({
      nodeId: busabaseNodeShares.nodeId,
      scope: busabaseNodeShares.scope,
      expiresAt: busabaseNodeShares.expiresAt,
    })
    .from(busabaseNodeShares)
    .where(
      and(
        eq(busabaseNodeShares.spaceId, getContextSpaceId()),
        eq(busabaseNodeShares.scope, "public"),
      ),
    );
  // Expiry is enforced HERE rather than in SQL, through the same `isShareLive`
  // predicate every other read uses — an expired share must not show a marker
  // saying the node is published when the link no longer opens.
  const live = rows.filter(isShareLive);
  // The inherited marker (`NodeVO.sharedViaAncestor`) reads the materialized
  // `effective_public_scope`, which only closes when something sweeps the
  // elapsed share. Anonymous requests sweep; a member's sidebar never did, so
  // a folder whose link expired lost its own globe while every child kept the
  // inherited one. Sweep here too — only when there is something to sweep, so
  // an ordinary sidebar load stays read-only. (The node rows of THIS load were
  // read concurrently and may still carry the old scope; the next load is
  // clean.)
  if (live.length < rows.length) {
    await expireElapsedNodeShares();
  }
  return new Set(live.map((row) => row.nodeId));
}

/**
 * One row of the space-level public-share listing. The share facts plus just
 * enough of the node to render a governance row and open it — nothing that
 * would need a second query per row, and above all neither `passwordHash` nor
 * `passwordCiphertext` (the listing never even selects the latter: one node's
 * password is read from that node's own `getNodeShare`, by its manager).
 */
export interface OwnLiveShareSummary {
  nodeId: string;
  name: string;
  slug: string;
  type: BusabaseNodeType;
  icon: NodeIcon | null;
  /** A File node's current file; picks its icon. */
  file?: NodeFileFormat;
  capability: NodeShareCapability;
  hasPassword: boolean;
  expiresAt: Date | null;
  createdAt: Date;
}

/**
 * Every node in the space carrying its OWN live public share, with the grant
 * facts attached — the read behind `nodes.share.list` (the `/shared` audit
 * table and the sidebar's "Shared" filter).
 *
 * Same "own, not inherited" rule as `listOwnLiveShareNodeIds` above, for the
 * same reason: this is the list of GRANTS SOMEONE MADE, each revocable on its
 * own with `disableNodeShare`. A Doc under a shared folder is reachable but
 * was never published — showing it here would offer a revoke button that can
 * only close the folder, i.e. something other than the row the user pointed at.
 *
 * Two queries, never N+1 (contrast `resolveEmbedTargetMetadata`, which
 * re-resolves an ACL per row and is the shape this deliberately avoids):
 *   1. every `public` share row in the space, expiry filtered in JS through
 *      the shared `isShareLive` predicate, so "live" means the same thing here
 *      as on every other read path;
 *   2. ONE batched node lookup for those ids, carrying the node-visibility ACL
 *      — a share row whose node the caller cannot see must not leak the node's
 *      name, so the intersection happens in SQL rather than after the fact.
 *
 * Unlike `getNodeShare` there is no per-node `assertNodePermission`: the
 * transport already gates this at `workspace("manage")` (see
 * `PROCEDURE_PERMISSION_POLICY`), and step 2's ACL condition is what keeps an
 * individual invisible node out of the result.
 */
export async function listOwnLiveShares(): Promise<OwnLiveShareSummary[]> {
  const db = await getDb();
  const spaceId = getContextSpaceId();

  const shares = await db
    .select({
      nodeId: busabaseNodeShares.nodeId,
      scope: busabaseNodeShares.scope,
      capability: busabaseNodeShares.capability,
      passwordHash: busabaseNodeShares.passwordHash,
      expiresAt: busabaseNodeShares.expiresAt,
      createdAt: busabaseNodeShares.createdAt,
    })
    .from(busabaseNodeShares)
    .where(and(eq(busabaseNodeShares.spaceId, spaceId), eq(busabaseNodeShares.scope, "public")))
    // Newest grant first: the audit screen is read top-down as "what was opened
    // up lately", which is the question a manager arrives with.
    .orderBy(desc(busabaseNodeShares.createdAt));
  const liveShares = shares.filter(isShareLive);
  if (liveShares.length === 0) return [];

  const nodes = await db
    .select({
      id: busabaseNodes.id,
      name: busabaseNodes.name,
      slug: busabaseNodes.slug,
      type: busabaseNodes.type,
      icon: busabaseNodes.icon,
    })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, spaceId),
        inArray(
          busabaseNodes.id,
          liveShares.map((share) => share.nodeId),
        ),
        // A node in the Trash (or purged) keeps its share row — revoking is not
        // part of archiving — but it is not something anyone can open, so it is
        // not something this screen should invite a manager to act on.
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
        buildNodeVisibilityCondition(db),
      ),
    );
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const fileFormats = await loadFileNodeFormats(
    nodes.filter((node) => node.type === "file").map((node) => node.id),
  );

  // Driven by the SHARE order (already newest-first above), filtered by what
  // the node lookup returned — so an ACL-invisible node simply drops out
  // instead of appearing with a blank name.
  return liveShares.flatMap((share) => {
    const node = nodeById.get(share.nodeId);
    if (!node) return [];
    return [
      {
        nodeId: share.nodeId,
        name: node.name,
        slug: node.slug,
        type: node.type,
        icon: node.icon ?? null,
        file: fileFormats.get(node.id),
        capability: share.capability,
        // SECURITY: the hash is read only to answer "is a password in the
        // way?" and never travels any further than this boolean.
        hasPassword: share.passwordHash != null,
        expiresAt: share.expiresAt,
        createdAt: share.createdAt,
      },
    ];
  });
}

/**
 * Recompute `effective_public_scope` for `rootNodeId` and every descendant.
 *
 * Mirrors `recomputeEffectiveVisibility`'s write-time philosophy: resolve the
 * nearest LIVE share on the ancestor chain (self wins over parent) and
 * materialize the answer onto each node, so read paths stay single-column.
 * Unlike visibility there is no "strictest wins" lattice here — a nearer share
 * simply overrides a farther one, and a revoked/expired share contributes
 * nothing (so revoking a folder closes its subtree unless a child re-opens it).
 */
export async function recomputeEffectivePublicScope(
  rootNodeId: string,
  // Pass the merge transaction when called from inside one (a node move) —
  // re-acquiring `getDb()` there would deadlock the single pglite connection.
  database?: Awaited<ReturnType<typeof getDb>>,
): Promise<void> {
  const db = database ?? (await getDb());
  const spaceId = getContextSpaceId();

  const nodes = await db
    .select({ id: busabaseNodes.id, parentId: busabaseNodes.parentId })
    .from(busabaseNodes)
    .where(eq(busabaseNodes.spaceId, spaceId));
  const shares = await db
    .select({
      nodeId: busabaseNodeShares.nodeId,
      scope: busabaseNodeShares.scope,
      capability: busabaseNodeShares.capability,
      expiresAt: busabaseNodeShares.expiresAt,
      passwordHash: busabaseNodeShares.passwordHash,
    })
    .from(busabaseNodeShares)
    .where(eq(busabaseNodeShares.spaceId, spaceId));

  const parentOf = new Map(nodes.map((n) => [n.id, n.parentId]));
  const liveShareOf = new Map<string, { capability: NodeShareCapability; hasPassword: boolean }>();
  for (const share of shares) {
    if (isShareLive(share)) {
      liveShareOf.set(share.nodeId, {
        capability: share.capability,
        hasPassword: share.passwordHash != null,
      });
    }
  }

  /**
   * Nearest live share walking up from `nodeId`, or null.
   *
   * The password rides along with the capability rather than being resolved
   * separately, because both answers must come from the SAME share row: a
   * password on a farther ancestor must not lock a node that a nearer,
   * password-free share re-opened, which is the same "nearer wins" rule the
   * capability already follows.
   */
  const resolve = (
    nodeId: string,
  ): { capability: NodeShareCapability; hasPassword: boolean } | null => {
    let cursor: string | null = nodeId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const own = liveShareOf.get(cursor);
      if (own) {
        return own;
      }
      cursor = parentOf.get(cursor) ?? null;
    }
    return null;
  };

  // Only the changed subtree needs rewriting.
  const childrenOf = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const siblings = childrenOf.get(node.parentId) ?? [];
    siblings.push(node.id);
    childrenOf.set(node.parentId, siblings);
  }
  const subtree: string[] = [];
  const stack = [rootNodeId];
  while (stack.length > 0) {
    const nodeId = stack.pop();
    if (!nodeId) continue;
    subtree.push(nodeId);
    stack.push(...(childrenOf.get(nodeId) ?? []));
  }

  // Bucketed by the (scope, requiresPassword) PAIR so each distinct outcome is
  // one UPDATE, the same way the scope-only version was.
  const byOutcome = new Map<string, { nodeIds: string[]; resolved: ReturnType<typeof resolve> }>();
  for (const nodeId of subtree) {
    const resolved = resolve(nodeId);
    const key = `${resolved?.capability ?? "none"}:${resolved?.hasPassword ? "pw" : "open"}`;
    const bucket = byOutcome.get(key) ?? { nodeIds: [], resolved };
    bucket.nodeIds.push(nodeId);
    byOutcome.set(key, bucket);
  }
  for (const { nodeIds, resolved } of byOutcome.values()) {
    if (nodeIds.length === 0) continue;
    await db
      .update(busabaseNodes)
      .set({
        effectivePublicScope: resolved?.capability ?? null,
        // A node that isn't public at all can't be password-locked; keeping the
        // flag false there means the ACL predicate never has to special-case it.
        effectivePublicRequiresPassword: resolved ? resolved.hasPassword : false,
      })
      .where(and(eq(busabaseNodes.spaceId, spaceId), inArray(busabaseNodes.id, nodeIds)));
  }
}

/**
 * Close public shares whose wall-clock expiry has elapsed, then refresh the
 * materialized scope for each affected subtree.
 *
 * Future expiries cannot update `effective_public_scope` by themselves. Hosts
 * call this before admitting an anonymous request so the first request after
 * the deadline performs the one-time transition and every subsequent ACL read
 * sees the closed state.
 */
export async function expireElapsedNodeShares(at = now()): Promise<number> {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const expiredWhere = and(
    eq(busabaseNodeShares.spaceId, spaceId),
    eq(busabaseNodeShares.scope, "public"),
    isNotNull(busabaseNodeShares.expiresAt),
    lte(busabaseNodeShares.expiresAt, at),
  );
  // Form reads call this helper to keep their public URLs truthful. Avoid
  // issuing a write statement when there is nothing to expire.
  const [expired] = await db
    .select({ id: busabaseNodeShares.id })
    .from(busabaseNodeShares)
    .where(expiredWhere)
    .limit(1);
  if (!expired) return 0;

  const elapsed = await db
    .update(busabaseNodeShares)
    .set({ scope: "none" })
    .where(expiredWhere)
    .returning();

  for (const nodeId of new Set(elapsed.map((share) => share.nodeId))) {
    await recomputeEffectivePublicScope(nodeId);
  }
  return elapsed.length;
}

/** The little a public landing page needs to know about the node it renders. */
export interface PubliclySharedNode {
  id: string;
  slug: string;
  type: string;
  name: string;
  /**
   * The link is password-protected. Resolution deliberately still SUCCEEDS in
   * this case — a challenge page has to know the node exists in order to ask
   * for the password. Nothing is readable until `unlockPublicShare` succeeds
   * and the host puts the id on the request context: every actual data read
   * goes through `getPublicScopeOf` / `buildNodeVisibilityCondition`, both of
   * which treat a locked node as absent.
   */
  requiresPassword: boolean;
}

export async function resolvePublicNavigation(nodeId: string, shareRoot?: string | null) {
  if (!isAnonymousVisitor()) return null;
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const path: { id: string; slug: string; type: string; name: string }[] = [];
  const visited = new Set<string>();
  let cursor: string | null = nodeId;
  while (cursor && visited.size < 128 && !visited.has(cursor)) {
    visited.add(cursor);
    const [node] = await db
      .select({
        id: busabaseNodes.id,
        slug: busabaseNodes.slug,
        type: busabaseNodes.type,
        name: busabaseNodes.name,
        parentId: busabaseNodes.parentId,
      })
      .from(busabaseNodes)
      .where(
        and(
          eq(busabaseNodes.spaceId, spaceId),
          eq(busabaseNodes.id, cursor),
          isNull(busabaseNodes.archivedAt),
          isNull(busabaseNodes.deletedAt),
        ),
      )
      .limit(1);
    if (!node || !(await getEffectiveNodeLevel(node.id))) return null;
    if (node.id !== nodeId && node.type !== "folder") return null;
    const [share] = await db
      .select()
      .from(busabaseNodeShares)
      .where(and(eq(busabaseNodeShares.spaceId, spaceId), eq(busabaseNodeShares.nodeId, node.id)))
      .limit(1);
    const liveShare = share && isShareLive(share) ? share : null;
    if (liveShare?.passwordHash && !getContextUnlockedShareNodeIds().includes(node.id)) return null;
    path.unshift({ id: node.id, slug: node.slug, type: node.type, name: node.name ?? node.slug });
    if (shareRoot ? node.id === shareRoot : liveShare != null) {
      if (!liveShare || node.type !== "folder") return null;
      return { root: path[0]!, path };
    }
    cursor = node.parentId;
  }
  return null;
}

/**
 * Find a publicly shared node by its `{type}/{id-or-slug}` URL pair.
 *
 * Why this exists instead of walking `listNodes()`: the node tree is assembled
 * top-down and `buildNodeTree` only keeps rows whose WHOLE ancestor chain came
 * back — a deliberate property, since a hidden folder should hide its subtree.
 * But public sharing is per-node and explicitly does NOT require sharing the
 * ancestors: you share one base, not the workspace root that contains it. Those
 * two rules collide, and the tree wins: a shared child of an unshared parent is
 * dropped, so an anonymous visitor resolving a link through the tree would find
 * nothing unless the space root itself were public — which would expose
 * everything. Resolving the target node directly is what makes a per-node share
 * actually reachable at its own URL.
 *
 * This is NOT a weaker check. `effective_public_scope` is the very column the
 * anonymous branch of `buildNodeVisibilityCondition` tests; the authority is
 * identical, only the ancestor coupling is gone.
 */
export async function findPubliclySharedNode(
  type: string,
  nodeRef: string,
): Promise<PubliclySharedNode | null> {
  const db = await getDb();
  const columns = {
    id: busabaseNodes.id,
    slug: busabaseNodes.slug,
    type: busabaseNodes.type,
    name: busabaseNodes.name,
    requiresPassword: busabaseNodes.effectivePublicRequiresPassword,
  };
  const activePublicConditions = [
    eq(busabaseNodes.spaceId, getContextSpaceId()),
    eq(busabaseNodes.type, type),
    isNull(busabaseNodes.archivedAt),
    isNotNull(busabaseNodes.effectivePublicScope),
  ] as const;
  // A node id is itself a legal slug (both match `^[a-z0-9-]+$`), so one node's
  // slug can equal another SAME-TYPE node's id. Resolving that with a single
  // `or(id, slug)` + `limit(1)` picks a row non-deterministically, which would
  // let the page a visitor sees and the share whose password gates it be two
  // different nodes. Resolve by id first, then fall back to slug only when that
  // slug is unambiguous — identical to `unlockPublicShare` below, so both ends
  // of the public-share path always land on the same node.
  const [byId] = await db
    .select(columns)
    .from(busabaseNodes)
    .where(and(...activePublicConditions, eq(busabaseNodes.id, nodeRef)))
    .limit(1);
  const slugMatches = byId
    ? []
    : await db
        .select(columns)
        .from(busabaseNodes)
        .where(and(...activePublicConditions, eq(busabaseNodes.slug, nodeRef)))
        .limit(2);
  const row = byId ?? (slugMatches.length === 1 ? slugMatches[0] : null);
  return row
    ? {
        id: row.id,
        slug: row.slug,
        type: row.type,
        name: row.name ?? row.slug,
        requiresPassword: row.requiresPassword,
      }
    : null;
}

/**
 * Whether this URL target, or one of its ancestors, has ever carried a public
 * share grant. This deliberately returns only a boolean: hosts use it to show
 * an expired/revoked-link state without exposing private node metadata.
 *
 * Unlike `findPubliclySharedNode`, this lookup includes archived/deleted nodes
 * and revoked rows. A link should explain that it is no longer available after
 * any of those transitions, while a path that was never shared remains
 * indistinguishable from an unknown private path.
 */
export async function hasNodeShareHistory(type: string, nodeRef: string): Promise<boolean> {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const columns = { id: busabaseNodes.id, parentId: busabaseNodes.parentId };
  const targetConditions = [
    eq(busabaseNodes.spaceId, spaceId),
    eq(busabaseNodes.type, type),
  ] as const;

  const [byId] = await db
    .select(columns)
    .from(busabaseNodes)
    .where(and(...targetConditions, eq(busabaseNodes.id, nodeRef)))
    .limit(1);
  const slugMatches = byId
    ? []
    : await db
        .select(columns)
        .from(busabaseNodes)
        .where(and(...targetConditions, eq(busabaseNodes.slug, nodeRef)))
        .limit(2);
  const target = byId ?? (slugMatches.length === 1 ? slugMatches[0] : null);
  if (!target) return false;

  let cursor: { id: string; parentId: string | null } | null = target;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    const [share] = await db
      .select({ id: busabaseNodeShares.id })
      .from(busabaseNodeShares)
      .where(and(eq(busabaseNodeShares.spaceId, spaceId), eq(busabaseNodeShares.nodeId, cursor.id)))
      .limit(1);
    if (share) return true;
    if (!cursor.parentId) return false;
    const [parent]: Array<{ id: string; parentId: string | null }> = await db
      .select(columns)
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.spaceId, spaceId), eq(busabaseNodes.id, cursor.parentId)))
      .limit(1);
    cursor = parent ?? null;
  }
  return false;
}

/**
 * The live share row that actually gates `nodeId` — its own, or the nearest one
 * up the ancestor chain. Mirrors `recomputeEffectivePublicScope`'s `resolve`,
 * but for a single node at request time, so the password check consults the very
 * same share that opened the node.
 *
 * Deliberately does NOT go through `getNodeShare`: that one asserts `read` on
 * the node, which an anonymous visitor standing in front of the password prompt
 * does not have — that is the whole point of the prompt.
 */
const resolveGatingShare = async (nodeId: string) => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  let cursor: string | null = nodeId;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    const [share] = await db
      .select()
      .from(busabaseNodeShares)
      .where(and(eq(busabaseNodeShares.nodeId, cursor), eq(busabaseNodeShares.spaceId, spaceId)))
      .limit(1);
    if (share && isShareLive(share)) return share;
    const [node]: { parentId: string | null }[] = await db
      .select({ parentId: busabaseNodes.parentId })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.id, cursor), eq(busabaseNodes.spaceId, spaceId)))
      .limit(1);
    cursor = node?.parentId ?? null;
  }
  return null;
};

/**
 * Resolve the `{id-or-slug}` an unlock request names to the live public node it
 * means, or null. Exactly the resolution `unlockPublicShare` performs (id
 * first, then an unambiguous slug), exported so a host can key per-node state
 * — the unlock route's failed-attempt throttle — on the node itself rather than
 * on whichever spelling of it the request used; otherwise alternating a node's
 * id and slug would double an attacker's guess budget.
 *
 * Two indexed lookups at most, no password work, nothing about the node beyond
 * its id: a null answer reveals no more than a failed unlock already does.
 */
export async function resolvePublicShareNodeId(
  nodeIdOrSlug: string,
  nodeType?: string,
): Promise<string | null> {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const activePublicConditions = [
    eq(busabaseNodes.spaceId, spaceId),
    isNull(busabaseNodes.archivedAt),
    isNull(busabaseNodes.deletedAt),
    isNotNull(busabaseNodes.effectivePublicScope),
  ] as const;
  const [byId] = await db
    .select({ id: busabaseNodes.id })
    .from(busabaseNodes)
    .where(
      and(
        ...activePublicConditions,
        eq(busabaseNodes.id, nodeIdOrSlug),
        ...(nodeType ? [eq(busabaseNodes.type, nodeType)] : []),
      ),
    )
    .limit(1);
  const slugMatches = byId
    ? []
    : await db
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(
          and(
            ...activePublicConditions,
            eq(busabaseNodes.slug, nodeIdOrSlug),
            ...(nodeType ? [eq(busabaseNodes.type, nodeType)] : []),
          ),
        )
        .limit(2);
  const node = byId ?? (slugMatches.length === 1 ? slugMatches[0] : null);
  return node?.id ?? null;
}

/**
 * Check a plaintext share password against the share gating a public node.
 *
 * Returns the node id and a non-reversible password version on success. The
 * host stores both in a signed cookie and revalidates that version on later
 * requests, so changing the password invalidates old browser unlocks. Returns
 * null for a wrong password, an unknown node, and a node that isn't publicly
 * shared at all, so a failed attempt can't enumerate which of those it was.
 *
 * A node with no password on its gating share unlocks trivially: callers may
 * treat "unlock succeeded" as the single condition to proceed, without
 * branching on whether a password was required.
 *
 * Only ever checks the scrypt hash. The encrypted copy of the password
 * (`password_ciphertext`) exists for a manager to read it back and takes no
 * part here, so a ciphertext that fails to decrypt can never lock a visitor
 * out, and one that decrypts can never let a visitor in.
 *
 * NOT rate-limited here: this function has no notion of a caller identity to
 * key on. The host throttles failed attempts at its HTTP edge, where the
 * client IP lives — Busabase Cloud's unlock route does, keyed on the node id
 * from `resolvePublicShareNodeId`.
 */
export async function unlockPublicShare(
  nodeIdOrSlug: string,
  password: string,
  nodeType?: string,
): Promise<{ nodeId: string; passwordVersion: string | null } | null> {
  const nodeId = await resolvePublicShareNodeId(nodeIdOrSlug, nodeType);
  if (!nodeId) return null;

  const share = await resolveGatingShare(nodeId);
  if (!share) return null;
  if (!share.passwordHash) return { nodeId, passwordVersion: null };
  return (await verifySharePassword(password, share.passwordHash))
    ? { nodeId, passwordVersion: passwordVersionOf(share.passwordHash) }
    : null;
}

/**
 * Expand valid proofs to the public subtree each proven node opens. A folder
 * password unlocks its inheriting children too, but a child proof never opens
 * siblings or an ancestor. A nearer live share starts a different boundary.
 *
 * Read the current space's topology and shares in two queries, not one ancestor
 * walk per child. Rechecking the current gating share and password version on
 * every request makes moves, overrides, revocation and password changes take
 * effect immediately without changing the signed cookie.
 */
export async function validatePublicShareUnlockProofs(
  proofs: readonly { nodeId: string; passwordVersion: string }[],
): Promise<string[]> {
  if (proofs.length === 0) return [];
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const [nodes, shares] = await Promise.all([
    db
      .select({
        id: busabaseNodes.id,
        parentId: busabaseNodes.parentId,
        archivedAt: busabaseNodes.archivedAt,
        deletedAt: busabaseNodes.deletedAt,
        publicScope: busabaseNodes.effectivePublicScope,
      })
      .from(busabaseNodes)
      .where(eq(busabaseNodes.spaceId, spaceId)),
    db
      .select()
      .from(busabaseNodeShares)
      .where(and(eq(busabaseNodeShares.spaceId, spaceId), eq(busabaseNodeShares.scope, "public"))),
  ]);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const shareByNodeId = new Map(shares.filter(isShareLive).map((share) => [share.nodeId, share]));
  const childrenByParent = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const children = childrenByParent.get(node.parentId) ?? [];
    children.push(node.id);
    childrenByParent.set(node.parentId, children);
  }

  const valid = new Set<string>();
  for (const proof of proofs) {
    const node = nodeById.get(proof.nodeId);
    if (!node || node.archivedAt || node.deletedAt || !node.publicScope) continue;
    let cursor: string | null = proof.nodeId;
    const ancestors = new Set<string>();
    let gatingShare: (typeof shares)[number] | undefined;
    while (cursor && !ancestors.has(cursor)) {
      ancestors.add(cursor);
      const ancestor = nodeById.get(cursor);
      if (!ancestor || ancestor.archivedAt || ancestor.deletedAt) break;
      const share = shareByNodeId.get(cursor);
      if (share) {
        gatingShare = share;
        break;
      }
      cursor = ancestor.parentId;
    }
    if (
      !gatingShare?.passwordHash ||
      passwordVersionOf(gatingShare.passwordHash) !== proof.passwordVersion
    ) {
      continue;
    }

    const pending = [proof.nodeId];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const nodeId = pending.pop();
      if (!nodeId || visited.has(nodeId)) continue;
      visited.add(nodeId);
      const descendant = nodeById.get(nodeId);
      if (!descendant || descendant.archivedAt || descendant.deletedAt || !descendant.publicScope)
        continue;
      const ownShare = shareByNodeId.get(nodeId);
      if (ownShare && ownShare.id !== gatingShare.id) continue;
      valid.add(nodeId);
      for (const childId of childrenByParent.get(nodeId) ?? []) pending.push(childId);
    }
  }
  return [...valid];
}

/**
 * Turn public sharing on (or update its settings). Requires `manage` on the
 * node — deciding who may expose a node to the internet is itself a
 * privileged act (Feishu gates link sharing behind its "can manage" role).
 */
export async function setNodeShare(
  nodeId: string,
  input: {
    scope: NodeShareScope;
    capability?: NodeShareCapability;
    /**
     * Plaintext, 4–64 characters; stored as a hash (the verifier) plus a
     * Vault-encrypted copy (so a manager can read it back). `null` clears
     * both, `undefined` keeps both. Only allowed while scope="public".
     */
    password?: string | null;
    expiresAt?: Date | null;
  },
): Promise<NodeShareSettings | null> {
  await assertNodePermission(nodeId, "manage");
  const db = await getDb();
  const spaceId = getContextSpaceId();
  const actorId = resolveActorId("local-user");
  const timestamp = now();

  if (typeof input.password === "string") {
    assertSharePasswordShape(input.password);
  }
  if (input.password && input.scope !== "public") {
    // A password only means anything on the public tier (Feishu offers it only
    // for the internet scope) — accepting one otherwise would imply protection
    // that nothing enforces.
    throw new ORPCError("BAD_REQUEST", {
      message: "A share password can only be set while the node is publicly shared.",
    });
  }

  const existing = await readNodeShareRow(nodeId);
  // The hash and its encrypted twin always move together: a new password
  // rewrites both, `null` clears both, and an omitted password leaves both as
  // they are (including a legacy row's hash-only state).
  const password =
    input.password === undefined
      ? {
          passwordHash: existing?.passwordHash ?? null,
          passwordCiphertext: existing?.passwordCiphertext ?? null,
        }
      : input.password === null
        ? { passwordHash: null, passwordCiphertext: null }
        : {
            passwordHash: await hashSharePassword(input.password),
            passwordCiphertext: encodeVaultValue(input.password),
          };

  const next = {
    scope: input.scope,
    capability: input.capability ?? existing?.capability ?? ("read" as const),
    ...password,
    expiresAt: input.expiresAt === undefined ? (existing?.expiresAt ?? null) : input.expiresAt,
    updatedBy: actorId,
    updatedAt: timestamp,
  };
  // What a visitor of the link would notice; the password itself never.
  const isPublic = next.scope === "public";
  const wasPublic = existing?.scope === "public";
  const changed =
    isPublic !== wasPublic ||
    (isPublic &&
      (typeof input.password === "string" ||
        next.capability !== existing?.capability ||
        Boolean(next.passwordHash) !== Boolean(existing?.passwordHash) ||
        next.expiresAt?.getTime() !== existing?.expiresAt?.getTime()));

  await db.transaction(async (tx) => {
    if (existing) {
      await tx.update(busabaseNodeShares).set(next).where(eq(busabaseNodeShares.id, existing.id));
    } else {
      await tx.insert(busabaseNodeShares).values({
        id: id("shr"),
        spaceId,
        nodeId,
        ...next,
        createdBy: actorId,
        createdAt: timestamp,
      });
    }
    if (!changed) return;
    await insertAuditEvent(tx, {
      action: isPublic ? "node.share_updated" : "node.share_stopped",
      actorId,
      nodeId,
      metadata: isPublic
        ? {
            capability: next.capability,
            hasPassword: Boolean(next.passwordHash),
            expiresAt: next.expiresAt?.toISOString() ?? null,
          }
        : {},
    });
  });

  await recomputeEffectivePublicScope(nodeId);
  return getNodeShare(nodeId);
}

/**
 * Revoke public access. Flips `scope` to "none" IN PLACE — the row and its id
 * are kept so re-enabling later produces the very same link (the URL never
 * contained a secret, so there is nothing to rotate).
 */
export async function disableNodeShare(nodeId: string): Promise<NodeShareSettings | null> {
  return setNodeShare(nodeId, { scope: "none" });
}
