import { rmSync } from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Database, getDb } from "../../../db";
import {
  acprouterAgentCredentials,
  acprouterAgentSessionEvents,
  acprouterAgentSessions,
  acprouterAgents,
  acprouterConsumerApiKeys,
  acprouterEnrollmentCompletions,
  acprouterEnrollmentTokens,
  acprouterGrantConsumerKeys,
  acprouterMachineBridgeCredentials,
  acprouterMachines,
  acprouterRouterEnrollmentGrants,
  acprouterUsageRecords,
} from "../../../db/schema";
import { purgeAcprouterConsumerKeyData, purgeAcprouterOwnerData } from "./owner-data-purge";

const SCRATCH_DIR = ".data/owner-data-purge-test";

const TABLES = {
  agents: acprouterAgents,
  machines: acprouterMachines,
  machineBridgeCredentials: acprouterMachineBridgeCredentials,
  agentCredentials: acprouterAgentCredentials,
  consumerApiKeys: acprouterConsumerApiKeys,
  grantConsumerKeys: acprouterGrantConsumerKeys,
  enrollmentCompletions: acprouterEnrollmentCompletions,
  enrollmentTokens: acprouterEnrollmentTokens,
  routerEnrollmentGrants: acprouterRouterEnrollmentGrants,
  sessions: acprouterAgentSessions,
  sessionEvents: acprouterAgentSessionEvents,
  usageRecords: acprouterUsageRecords,
} as const;

/** Every core table populated for one tenant, the way the core itself links them. */
async function seedTenant(db: Database, owner: string) {
  const grant = `grant_${owner}`;
  const machine = `mach_${owner}`;
  const agent = `agt_${owner}`;
  const keys = [`key_${owner}_alice`, `key_${owner}_bob`];
  await db.insert(acprouterRouterEnrollmentGrants).values({
    id: grant,
    issuer: "https://router.test",
    clientId: "buda",
    acprouterUserId: `user_${owner}`,
    acprouterSpaceId: owner,
  });
  await db.insert(acprouterMachines).values({
    id: machine,
    ownerId: owner,
    label: "Laptop",
    tunnelId: machine,
    grantId: grant,
    enrolledVia: "oauth-enrollment",
  });
  await db
    .insert(acprouterMachineBridgeCredentials)
    .values({ id: `mbc_${owner}`, machineId: machine, credentialHash: `h_${owner}` });
  await db.insert(acprouterAgents).values({
    id: agent,
    ownerId: owner,
    machineId: machine,
    kind: "bridged",
    registrySlug: "codex-acp",
    label: "Codex",
  });
  await db
    .insert(acprouterAgentCredentials)
    .values({ id: `cred_${owner}`, agentId: agent, kind: "oauth", encryptedPayload: "x" });
  for (const key of keys)
    await db.insert(acprouterConsumerApiKeys).values({ id: key, agentId: agent, keyHash: key });
  await db.insert(acprouterGrantConsumerKeys).values({
    id: `gck_${owner}`,
    grantId: grant,
    agentId: agent,
    consumerKeyId: keys[0] as string,
  });
  await db.insert(acprouterEnrollmentCompletions).values({
    id: `comp_${owner}`,
    grantId: grant,
    enrollmentId: machine,
    agentId: agent,
    consumerKeyId: keys[1] as string,
  });
  await db.insert(acprouterEnrollmentTokens).values({
    id: `tok_${owner}`,
    ownerId: owner,
    tokenHash: `tok_${owner}`,
    grantId: grant,
    expiresAt: new Date(Date.now() + 60_000),
  });
  for (const [n, key] of keys.entries()) {
    const session = `sess_${owner}_${n}`;
    await db
      .insert(acprouterAgentSessions)
      .values({ id: session, agentId: agent, consumerId: key });
    await db.insert(acprouterAgentSessionEvents).values(
      Array.from({ length: 5 }, (_, i) => ({
        id: `sev_${owner}_${n}_${i}`,
        sessionId: session,
        seq: i + 1,
        eventType: "agent_message_chunk",
        payload: { type: "agent_message_chunk", text: "private output" },
      })),
    );
    await db
      .insert(acprouterUsageRecords)
      .values({ id: `use_${owner}_${n}`, agentId: agent, sessionId: session, outcome: "success" });
  }
  await db
    .insert(acprouterUsageRecords)
    .values({ id: `use_${owner}_nosession`, agentId: agent, outcome: "error" });
}

async function countAll(db: Database) {
  const out: Record<string, number> = {};
  for (const [name, table] of Object.entries(TABLES))
    out[name] = (await db.select().from(table)).length;
  return out;
}

describe("owner-data-purge", () => {
  let db: Database;

  beforeAll(async () => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
    process.env.PG_DATABASE_URL = `pglite://${SCRATCH_DIR}`;
    db = await getDb({
      migrationsFolder: path.resolve(
        __dirname,
        "../../../../../../apps/acprouter/src/db/migrations",
      ),
    });
    await seedTenant(db, "space_gone");
    await seedTenant(db, "space_kept");
  });

  afterAll(() => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
  });

  it("removes every core row a deleted tenant owns, in FK order, and nothing of another tenant", async () => {
    const before = await countAll(db);
    const result = await purgeAcprouterOwnerData(db, ["space_gone"]);
    const after = await countAll(db);

    // Each table loses exactly the gone tenant's half.
    for (const name of Object.keys(TABLES)) expect(after[name]).toBe((before[name] ?? 0) / 2);
    expect(result.counts).toEqual({
      agents: 1,
      machines: 1,
      machineBridgeCredentials: 1,
      agentCredentials: 1,
      consumerApiKeys: 2,
      grantConsumerKeys: 1,
      enrollmentCompletions: 1,
      enrollmentTokens: 1,
      routerEnrollmentGrants: 1,
      sessions: 2,
      sessionEvents: 10,
      usageRecords: 3,
    });
    expect(result.consumerKeyIds.sort()).toEqual(["key_space_gone_alice", "key_space_gone_bob"]);
    expect(result.machineIds).toEqual(["mach_space_gone"]);
    const leftover = await db
      .select()
      .from(acprouterAgentSessionEvents)
      .where(
        inArray(acprouterAgentSessionEvents.sessionId, ["sess_space_gone_0", "sess_space_gone_1"]),
      );
    expect(leftover).toEqual([]);
    // Idempotent: a retried deletion finds nothing left.
    expect(Object.values((await purgeAcprouterOwnerData(db, ["space_gone"])).counts)).toEqual(
      Array(12).fill(0),
    );
  });

  it("removes one person's keys, the sessions opened with them and their events, and leaves the shared agent", async () => {
    const result = await purgeAcprouterConsumerKeyData(db, ["key_space_kept_alice"]);
    expect(result.counts).toMatchObject({
      consumerApiKeys: 1,
      grantConsumerKeys: 1,
      sessions: 1,
      sessionEvents: 5,
      usageRecords: 1,
      agents: 0,
    });
    const sessions = await db
      .select({ id: acprouterAgentSessions.id })
      .from(acprouterAgentSessions)
      .where(eq(acprouterAgentSessions.agentId, "agt_space_kept"));
    expect(sessions.map((row) => row.id)).toEqual(["sess_space_kept_1"]);
    expect(await db.select().from(acprouterAgents)).toHaveLength(1);
  });
});
