import { inArray, or, type SQL } from "drizzle-orm";
import type { Database } from "../../../db";
import { acprouterAgentCredentials } from "../schema/agent-credentials";
import { acprouterAgentSessionEvents } from "../schema/agent-session-events";
import { acprouterAgentSessions } from "../schema/agent-sessions";
import { acprouterAgents } from "../schema/agents";
import { acprouterConsumerApiKeys } from "../schema/consumer-api-keys";
import { acprouterEnrollmentCompletions } from "../schema/enrollment-completions";
import { acprouterEnrollmentTokens } from "../schema/enrollment-tokens";
import { acprouterGrantConsumerKeys } from "../schema/grant-consumer-keys";
import { acprouterMachineBridgeCredentials, acprouterMachines } from "../schema/machines";
import { acprouterRouterEnrollmentGrants } from "../schema/router-enrollment-grants";
import { acprouterUsageRecords } from "../schema/usage-records";
import { closeConsumerAcpConnection } from "./consumer-acp-registry";

/**
 * Hard deletion for data-subject / tenant deletion. Everywhere else the core
 * tombstones (`deletedAt` on agents, `revokedAt` on keys and grants) so a live
 * tenant keeps an audit trail and a dead credential can never be reopened.
 * Once the tenant itself is deleted there is nobody left to audit for, and
 * session content (agent output, tool calls) has to actually go, so these
 * functions delete rows outright, children before parents, in one pass that
 * respects every FK in `../schema`.
 *
 * Callers run them inside their own transaction when they need atomicity.
 * Live consumer sockets for the deleted keys on THIS process are closed here
 * (same 4001 close as a revoke); other processes and machine bridges are the
 * host's job — both id lists are returned for that.
 */

export interface AcprouterPurgeCounts {
  agents: number;
  machines: number;
  machineBridgeCredentials: number;
  agentCredentials: number;
  consumerApiKeys: number;
  grantConsumerKeys: number;
  enrollmentCompletions: number;
  enrollmentTokens: number;
  routerEnrollmentGrants: number;
  sessions: number;
  sessionEvents: number;
  usageRecords: number;
}

export interface AcprouterPurgeResult {
  counts: AcprouterPurgeCounts;
  /** Consumer keys that no longer exist: close their sockets on every process. */
  consumerKeyIds: string[];
  /** Machines that no longer exist: drop their bridges. */
  machineIds: string[];
}

export const emptyAcprouterPurgeCounts = (): AcprouterPurgeCounts => ({
  agents: 0,
  machines: 0,
  machineBridgeCredentials: 0,
  agentCredentials: 0,
  consumerApiKeys: 0,
  grantConsumerKeys: 0,
  enrollmentCompletions: 0,
  enrollmentTokens: 0,
  routerEnrollmentGrants: 0,
  sessions: 0,
  sessionEvents: 0,
  usageRecords: 0,
});

/** postgres.js reports `count`, PGlite `affectedRows`. */
const affectedRows = (result: unknown): number => {
  const r = result as { count?: number; affectedRows?: number };
  return Number(r.count ?? r.affectedRows ?? 0);
};

/**
 * Session content first: usage rows and events point at sessions. Selected
 * through a subquery, never an id list, so a tenant with any number of
 * sessions stays one statement per table.
 */
async function deleteSessions(
  db: Database,
  scope: SQL | undefined,
  counts: AcprouterPurgeCounts,
): Promise<void> {
  const sessionIds = db
    .select({ id: acprouterAgentSessions.id })
    .from(acprouterAgentSessions)
    .where(scope);
  counts.usageRecords += affectedRows(
    await db
      .delete(acprouterUsageRecords)
      .where(inArray(acprouterUsageRecords.sessionId, sessionIds)),
  );
  // Events can run to hundreds of thousands of rows: count them, never return them.
  counts.sessionEvents += affectedRows(
    await db
      .delete(acprouterAgentSessionEvents)
      .where(inArray(acprouterAgentSessionEvents.sessionId, sessionIds)),
  );
  counts.sessions += affectedRows(await db.delete(acprouterAgentSessions).where(scope));
}

/** Keys plus the two binding tables that reference them. */
async function deleteConsumerKeys(
  db: Database,
  keyIds: string[],
  counts: AcprouterPurgeCounts,
): Promise<void> {
  if (!keyIds.length) return;
  counts.enrollmentCompletions += affectedRows(
    await db
      .delete(acprouterEnrollmentCompletions)
      .where(inArray(acprouterEnrollmentCompletions.consumerKeyId, keyIds)),
  );
  counts.grantConsumerKeys += affectedRows(
    await db
      .delete(acprouterGrantConsumerKeys)
      .where(inArray(acprouterGrantConsumerKeys.consumerKeyId, keyIds)),
  );
  counts.consumerApiKeys += affectedRows(
    await db.delete(acprouterConsumerApiKeys).where(inArray(acprouterConsumerApiKeys.id, keyIds)),
  );
}

/**
 * Everything a tenant (`ownerId`; a Buda space id in Buda, a Router space id
 * in ACP Router Cloud) owns: machines and their agents, every session and its
 * events, keys, credentials, enrollment tokens and grants issued for it.
 */
export async function purgeAcprouterOwnerData(
  db: Database,
  ownerIds: string[],
): Promise<AcprouterPurgeResult> {
  const counts = emptyAcprouterPurgeCounts();
  if (!ownerIds.length) return { counts, consumerKeyIds: [], machineIds: [] };

  const machineIds = (
    await db
      .select({ id: acprouterMachines.id })
      .from(acprouterMachines)
      .where(inArray(acprouterMachines.ownerId, ownerIds))
  ).map((row) => row.id);
  const agentIds = (
    await db
      .select({ id: acprouterAgents.id })
      .from(acprouterAgents)
      .where(
        machineIds.length
          ? or(
              inArray(acprouterAgents.ownerId, ownerIds),
              inArray(acprouterAgents.machineId, machineIds),
            )
          : inArray(acprouterAgents.ownerId, ownerIds),
      )
  ).map((row) => row.id);
  const grantIds = (
    await db
      .select({ id: acprouterRouterEnrollmentGrants.id })
      .from(acprouterRouterEnrollmentGrants)
      .where(inArray(acprouterRouterEnrollmentGrants.acprouterSpaceId, ownerIds))
  ).map((row) => row.id);

  const consumerKeyIds = agentIds.length
    ? (
        await db
          .select({ id: acprouterConsumerApiKeys.id })
          .from(acprouterConsumerApiKeys)
          .where(inArray(acprouterConsumerApiKeys.agentId, agentIds))
      ).map((row) => row.id)
    : [];

  if (agentIds.length) {
    await deleteSessions(db, inArray(acprouterAgentSessions.agentId, agentIds), counts);
    // Usage rows without a session still point at the agent.
    counts.usageRecords += affectedRows(
      await db
        .delete(acprouterUsageRecords)
        .where(inArray(acprouterUsageRecords.agentId, agentIds)),
    );
    // Bindings that reference the agent through a key of another agent.
    counts.enrollmentCompletions += affectedRows(
      await db
        .delete(acprouterEnrollmentCompletions)
        .where(inArray(acprouterEnrollmentCompletions.agentId, agentIds)),
    );
    counts.grantConsumerKeys += affectedRows(
      await db
        .delete(acprouterGrantConsumerKeys)
        .where(inArray(acprouterGrantConsumerKeys.agentId, agentIds)),
    );
  }
  await deleteConsumerKeys(db, consumerKeyIds, counts);
  if (agentIds.length) {
    counts.agentCredentials += affectedRows(
      await db
        .delete(acprouterAgentCredentials)
        .where(inArray(acprouterAgentCredentials.agentId, agentIds)),
    );
    counts.agents += affectedRows(
      await db.delete(acprouterAgents).where(inArray(acprouterAgents.id, agentIds)),
    );
  }

  if (machineIds.length || grantIds.length) {
    const completionScope = [
      ...(machineIds.length
        ? [inArray(acprouterEnrollmentCompletions.enrollmentId, machineIds)]
        : []),
      ...(grantIds.length ? [inArray(acprouterEnrollmentCompletions.grantId, grantIds)] : []),
    ];
    counts.enrollmentCompletions += affectedRows(
      await db.delete(acprouterEnrollmentCompletions).where(or(...completionScope)),
    );
  }
  if (grantIds.length)
    counts.grantConsumerKeys += affectedRows(
      await db
        .delete(acprouterGrantConsumerKeys)
        .where(inArray(acprouterGrantConsumerKeys.grantId, grantIds)),
    );
  if (machineIds.length) {
    counts.machineBridgeCredentials += affectedRows(
      await db
        .delete(acprouterMachineBridgeCredentials)
        .where(inArray(acprouterMachineBridgeCredentials.machineId, machineIds)),
    );
    counts.machines += affectedRows(
      await db.delete(acprouterMachines).where(inArray(acprouterMachines.id, machineIds)),
    );
  }
  counts.enrollmentTokens += affectedRows(
    await db
      .delete(acprouterEnrollmentTokens)
      .where(
        grantIds.length
          ? or(
              inArray(acprouterEnrollmentTokens.ownerId, ownerIds),
              inArray(acprouterEnrollmentTokens.grantId, grantIds),
            )
          : inArray(acprouterEnrollmentTokens.ownerId, ownerIds),
      ),
  );
  if (grantIds.length)
    counts.routerEnrollmentGrants += affectedRows(
      await db
        .delete(acprouterRouterEnrollmentGrants)
        .where(inArray(acprouterRouterEnrollmentGrants.id, grantIds)),
    );

  for (const keyId of consumerKeyIds) closeConsumerAcpConnection(keyId, "Consumer API key deleted");
  return { counts, consumerKeyIds, machineIds };
}

/**
 * One person's footprint inside a tenant that stays: the consumer keys minted
 * for them, every session opened with those keys and those sessions' events.
 * The shared agents and machines are the tenant's and stay.
 */
export async function purgeAcprouterConsumerKeyData(
  db: Database,
  consumerKeyIds: string[],
): Promise<AcprouterPurgeResult> {
  const counts = emptyAcprouterPurgeCounts();
  if (!consumerKeyIds.length) return { counts, consumerKeyIds: [], machineIds: [] };
  const keyIds = (
    await db
      .select({ id: acprouterConsumerApiKeys.id })
      .from(acprouterConsumerApiKeys)
      .where(inArray(acprouterConsumerApiKeys.id, consumerKeyIds))
  ).map((row) => row.id);
  await deleteSessions(db, inArray(acprouterAgentSessions.consumerId, consumerKeyIds), counts);
  await deleteConsumerKeys(db, keyIds, counts);
  for (const keyId of keyIds) closeConsumerAcpConnection(keyId, "Consumer API key deleted");
  return { counts, consumerKeyIds: keyIds, machineIds: [] };
}
