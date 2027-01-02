import type { ConsumerApiKeyVO, GrantRouterAgentVO } from "@acprouter/contract";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { generateNanoID } from "openlib/nanoid";
import type { Database } from "../../../db";
import {
  acprouterAgents,
  acprouterConsumerApiKeys,
  acprouterGrantConsumerKeys,
  acprouterMachines,
  acprouterRouterEnrollmentGrants,
} from "../../../db/schema";
import { closeConsumerAcpConnection } from "./consumer-acp-registry";
import { buildConsumerConnectionUrl, toConsumerApiKeyVO } from "./consumer-api-keys-logic";

export type AttachGrantConsumerKeyResult =
  | {
      outcome: "attached";
      key: ConsumerApiKeyVO;
      agentId: string;
      registrySlug: string | null;
      agentLabel: string;
      machineId: string | null;
      machineLabel: string | null;
      connectionUrl: string;
    }
  | { outcome: "no_online_agent" }
  | { outcome: "rejected"; reason: "grant_revoked" | "hash_conflict" };

export interface AttachGrantConsumerKeyParams {
  grantId: string;
  /** Explicit user choice, scoped to the grant and rechecked for availability. */
  agentId?: string;
  /** Lowercase hex SHA-256 of a consumer secret the caller generated and keeps. */
  consumerKeyHash: string;
  /**
   * Ordered allowlist of registry slugs the caller can run, most preferred
   * first (e.g. `["codex-acp", "claude-acp"]`). Omitted or empty = any slug,
   * newest online first.
   */
  preferredSlugs?: string[];
  label?: string;
  serverOrigin: string;
}

/** Lists computers only in the caller's live grant space, including offline choices. */
export async function listGrantRouterAgents(
  db: Database,
  grantId: string,
): Promise<GrantRouterAgentVO[]> {
  const rows = await db
    .select({
      agentId: acprouterAgents.id,
      registrySlug: acprouterAgents.registrySlug,
      agentLabel: acprouterAgents.label,
      machineId: acprouterMachines.id,
      machineLabel: acprouterMachines.label,
      agentStatus: acprouterAgents.status,
      machineStatus: acprouterMachines.status,
    })
    .from(acprouterRouterEnrollmentGrants)
    .innerJoin(
      acprouterAgents,
      eq(acprouterAgents.ownerId, acprouterRouterEnrollmentGrants.acprouterSpaceId),
    )
    .innerJoin(
      acprouterMachines,
      and(
        eq(acprouterMachines.id, acprouterAgents.machineId),
        eq(acprouterMachines.ownerId, acprouterRouterEnrollmentGrants.acprouterSpaceId),
      ),
    )
    .where(
      and(
        eq(acprouterRouterEnrollmentGrants.id, grantId),
        isNull(acprouterRouterEnrollmentGrants.revokedAt),
        eq(acprouterAgents.kind, "bridged"),
        isNull(acprouterAgents.deletedAt),
      ),
    )
    .orderBy(desc(acprouterMachines.lastSeenAt), acprouterAgents.id);
  return rows.map(({ agentStatus, machineStatus, ...agent }) => ({
    ...agent,
    status: agentStatus === "connected" && machineStatus === "online" ? "online" : "offline",
  }));
}

/** Postgres `unique_violation`, direct or drizzle-wrapped. */
function isUniqueViolation(error: unknown): boolean {
  const directCode = (error as { code?: unknown } | null | undefined)?.code;
  if (directCode === "23505") return true;
  return (error as { cause?: { code?: unknown } } | null | undefined)?.cause?.code === "23505";
}

async function attachedView(
  db: Database,
  keyId: string,
  agentId: string,
  serverOrigin: string,
): Promise<AttachGrantConsumerKeyResult> {
  const [row] = await db
    .select({
      key: acprouterConsumerApiKeys,
      agent: acprouterAgents,
      machineLabel: acprouterMachines.label,
    })
    .from(acprouterConsumerApiKeys)
    .innerJoin(acprouterAgents, eq(acprouterAgents.id, acprouterConsumerApiKeys.agentId))
    .leftJoin(acprouterMachines, eq(acprouterMachines.id, acprouterAgents.machineId))
    .where(and(eq(acprouterConsumerApiKeys.id, keyId), eq(acprouterAgents.id, agentId)))
    .limit(1);
  if (!row) throw new Error("Attached a consumer key but could not read it back.");
  return {
    outcome: "attached",
    key: toConsumerApiKeyVO(row.key),
    agentId: row.agent.id,
    registrySlug: row.agent.registrySlug,
    agentLabel: row.agent.label,
    machineId: row.agent.machineId,
    machineLabel: row.machineLabel,
    connectionUrl: buildConsumerConnectionUrl(serverOrigin, row.agent.id),
  };
}

/**
 * Resolves a hash that is already stored: the same grant retrying with the
 * same live hash gets its original attachment back (idempotent); any other
 * owner of that hash — another grant, a revoked binding, a dashboard key —
 * is a conflict, never a re-binding.
 */
async function resolveExistingHash(
  db: Database,
  grantId: string,
  consumerKeyHash: string,
  serverOrigin: string,
  agentId?: string,
): Promise<AttachGrantConsumerKeyResult | null> {
  const [existing] = await db
    .select({ key: acprouterConsumerApiKeys, binding: acprouterGrantConsumerKeys })
    .from(acprouterConsumerApiKeys)
    .leftJoin(
      acprouterGrantConsumerKeys,
      eq(acprouterGrantConsumerKeys.consumerKeyId, acprouterConsumerApiKeys.id),
    )
    .where(eq(acprouterConsumerApiKeys.keyHash, consumerKeyHash))
    .limit(1);
  if (!existing) return null;
  if (
    !existing.binding ||
    existing.binding.grantId !== grantId ||
    existing.binding.revokedAt ||
    existing.key.revokedAt ||
    (agentId && existing.binding.agentId !== agentId)
  )
    return { outcome: "rejected", reason: "hash_conflict" };
  return attachedView(db, existing.key.id, existing.binding.agentId, serverOrigin);
}

/**
 * One-click connect: binds a caller-generated consumer key hash to an agent
 * that is ALREADY bridged and connected in the grant's Router space, instead
 * of minting a pairing command for a new machine. Picks the first allowed
 * slug in `preferredSlugs` order, and within a slug the machine seen most
 * recently. An explicit `agentId` restricts the choice to that computer,
 * with no fallback. The key is tied to the grant (`acprouter_grant_consumer_keys`),
 * so revoking the grant revokes it.
 *
 * Trusts `grantId` (the route derives it from the caller's own OAuth token
 * and re-checks live membership first); still re-reads the grant under a
 * row lock so a concurrent revoke cannot slip a key past the cascade, and
 * locks the agent row the same way `mintConsumerApiKey` does against a
 * racing `removeAgent`.
 */
export async function attachGrantConsumerKey(
  db: Database,
  input: AttachGrantConsumerKeyParams,
): Promise<AttachGrantConsumerKeyResult> {
  const existing = await resolveExistingHash(
    db,
    input.grantId,
    input.consumerKeyHash,
    input.serverOrigin,
    input.agentId,
  );
  if (existing) return existing;

  const [grant] = await db
    .select()
    .from(acprouterRouterEnrollmentGrants)
    .where(eq(acprouterRouterEnrollmentGrants.id, input.grantId))
    .limit(1);
  if (!grant || grant.revokedAt) return { outcome: "rejected", reason: "grant_revoked" };

  const slugs = input.preferredSlugs?.filter(Boolean) ?? [];
  const candidates = await db
    .select({
      agentId: acprouterAgents.id,
      registrySlug: acprouterAgents.registrySlug,
      lastSeenAt: acprouterMachines.lastSeenAt,
    })
    .from(acprouterAgents)
    .innerJoin(acprouterMachines, eq(acprouterMachines.id, acprouterAgents.machineId))
    .where(
      and(
        eq(acprouterAgents.ownerId, grant.acprouterSpaceId),
        eq(acprouterMachines.ownerId, grant.acprouterSpaceId),
        eq(acprouterAgents.kind, "bridged"),
        eq(acprouterAgents.status, "connected"),
        eq(acprouterMachines.status, "online"),
        isNull(acprouterAgents.deletedAt),
        ...(input.agentId ? [eq(acprouterAgents.id, input.agentId)] : []),
        ...(slugs.length ? [inArray(acprouterAgents.registrySlug, slugs)] : []),
      ),
    );
  const rank = (slug: string | null) => {
    const index = slug ? slugs.indexOf(slug) : -1;
    return index < 0 ? slugs.length : index;
  };
  const [chosen] = candidates.sort(
    (a, b) =>
      rank(a.registrySlug) - rank(b.registrySlug) ||
      (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0),
  );
  if (!chosen) return { outcome: "no_online_agent" };

  const keyId = generateNanoID("cak_");
  try {
    const outcome = await db.transaction(async (tx) => {
      const [lockedGrant] = await tx
        .select({ revokedAt: acprouterRouterEnrollmentGrants.revokedAt })
        .from(acprouterRouterEnrollmentGrants)
        .where(eq(acprouterRouterEnrollmentGrants.id, input.grantId))
        .for("update");
      if (!lockedGrant || lockedGrant.revokedAt) return "grant_revoked" as const;
      const [agent] = await tx
        .select({ id: acprouterAgents.id })
        .from(acprouterAgents)
        .innerJoin(acprouterMachines, eq(acprouterMachines.id, acprouterAgents.machineId))
        .where(
          and(
            eq(acprouterAgents.id, chosen.agentId),
            eq(acprouterAgents.ownerId, grant.acprouterSpaceId),
            eq(acprouterMachines.ownerId, grant.acprouterSpaceId),
            eq(acprouterAgents.status, "connected"),
            eq(acprouterMachines.status, "online"),
            isNull(acprouterAgents.deletedAt),
          ),
        )
        .for("update");
      if (!agent) return "agent_removed" as const;
      await tx.insert(acprouterConsumerApiKeys).values({
        id: keyId,
        agentId: chosen.agentId,
        label: input.label ?? null,
        keyHash: input.consumerKeyHash,
      });
      await tx.insert(acprouterGrantConsumerKeys).values({
        id: generateNanoID("gck_"),
        grantId: input.grantId,
        agentId: chosen.agentId,
        consumerKeyId: keyId,
      });
      return "attached" as const;
    });
    if (outcome === "grant_revoked") return { outcome: "rejected", reason: "grant_revoked" };
    // Removed between the candidate read and the lock: treat like "nothing online".
    if (outcome === "agent_removed") return { outcome: "no_online_agent" };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Lost a same-hash race; the winner's row decides (idempotent or conflict).
    const resolved = await resolveExistingHash(
      db,
      input.grantId,
      input.consumerKeyHash,
      input.serverOrigin,
      input.agentId,
    );
    if (!resolved) throw new Error("attachGrantConsumerKey lost an insert race to nothing.");
    return resolved;
  }
  return attachedView(db, keyId, chosen.agentId, input.serverOrigin);
}

/**
 * Revokes exactly one grant-attached key (the consumer's "disconnect this
 * agent"), identified by its hash and scoped to the caller's own grant, and
 * closes this process's sockets for it. The grant and its other keys stay.
 */
export async function revokeGrantConsumerKey(
  db: Database,
  grantId: string,
  consumerKeyHash: string,
): Promise<{ outcome: "revoked" | "not_found" }> {
  const [binding] = await db
    .select({ id: acprouterGrantConsumerKeys.id, keyId: acprouterConsumerApiKeys.id })
    .from(acprouterGrantConsumerKeys)
    .innerJoin(
      acprouterConsumerApiKeys,
      eq(acprouterConsumerApiKeys.id, acprouterGrantConsumerKeys.consumerKeyId),
    )
    .where(
      and(
        eq(acprouterGrantConsumerKeys.grantId, grantId),
        eq(acprouterConsumerApiKeys.keyHash, consumerKeyHash),
      ),
    )
    .limit(1);
  if (!binding) return { outcome: "not_found" };
  const now = new Date();
  await db
    .update(acprouterGrantConsumerKeys)
    .set({ revokedAt: now })
    .where(
      and(
        eq(acprouterGrantConsumerKeys.id, binding.id),
        isNull(acprouterGrantConsumerKeys.revokedAt),
      ),
    );
  await db
    .update(acprouterConsumerApiKeys)
    .set({ revokedAt: now })
    .where(
      and(
        eq(acprouterConsumerApiKeys.id, binding.keyId),
        isNull(acprouterConsumerApiKeys.revokedAt),
      ),
    );
  closeConsumerAcpConnection(binding.keyId, "Consumer API key revoked");
  return { outcome: "revoked" };
}
