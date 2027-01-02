import { rmSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Database, getDb } from "../../../db";
import {
  acprouterAgents,
  acprouterConsumerApiKeys,
  acprouterEnrollmentCompletions,
  acprouterEnrollmentTokens,
  acprouterGrantConsumerKeys,
  acprouterMachineBridgeCredentials,
  acprouterMachines,
  acprouterRouterEnrollmentGrants,
} from "../../../db/schema";
import { upsertBridgedAgent } from "./agents-logic";
import { registerConsumerAcpConnection } from "./consumer-acp-registry";
import { resolveConsumerApiKeyId, revokeConsumerApiKey } from "./consumer-api-keys-logic";
import {
  attachGrantConsumerKey,
  listGrantRouterAgents,
  revokeGrantConsumerKey,
} from "./grant-consumer-keys-logic";
import { revokeRouterEnrollmentGrantCascadeCore } from "./grant-revocation-cascade-core";
import { hashToken } from "./machines-logic";

const SCRATCH_DIR = ".data/grant-consumer-keys-logic-test";
const ORIGIN = "https://router.test";
const SLUGS = ["codex-acp", "claude-acp"];

describe("attachGrantConsumerKey — one-click connect to an already bridged agent", () => {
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
  });

  afterAll(() => {
    rmSync(SCRATCH_DIR, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.delete(acprouterGrantConsumerKeys);
    await db.delete(acprouterEnrollmentCompletions);
    await db.delete(acprouterConsumerApiKeys);
    await db.delete(acprouterAgents);
    await db.delete(acprouterMachineBridgeCredentials);
    await db.delete(acprouterMachines);
    await db.delete(acprouterEnrollmentTokens);
    await db.delete(acprouterRouterEnrollmentGrants);
  });

  async function seedGrant(id: string, spaceId = "space_1") {
    await db.insert(acprouterRouterEnrollmentGrants).values({
      id,
      issuer: ORIGIN,
      clientId: "buda-cloud-enrollment",
      acprouterUserId: "user_1",
      acprouterSpaceId: spaceId,
    });
    return id;
  }

  async function seedAgent(input: {
    machineId: string;
    slug: string;
    lastSeenAt: Date;
    spaceId?: string;
    online?: boolean;
    status?: "connected" | "disconnected";
  }) {
    const spaceId = input.spaceId ?? "space_1";
    await db.insert(acprouterMachines).values({
      id: input.machineId,
      ownerId: spaceId,
      label: `Machine ${input.machineId}`,
      tunnelId: `tunnel_${input.machineId}`,
      status: input.online === false ? "offline" : "online",
      lastSeenAt: input.lastSeenAt,
    });
    await upsertBridgedAgent(db, {
      ownerId: spaceId,
      machineId: input.machineId,
      registrySlug: input.slug,
      label: input.slug === "codex-acp" ? "Codex" : "Claude Code",
      cwd: "/work",
      detectedVersion: "1.0.0",
      status: input.status ?? "connected",
    });
    const [agent] = await db
      .select()
      .from(acprouterAgents)
      .where(eq(acprouterAgents.machineId, input.machineId));
    if (!agent) throw new Error("agent fixture missing");
    return agent.id;
  }

  const attach = (grantId: string, secret: string, preferredSlugs = SLUGS) =>
    attachGrantConsumerKey(db, {
      grantId,
      consumerKeyHash: hashToken(secret),
      preferredSlugs,
      serverOrigin: ORIGIN,
    });

  it("lists only the live grant space, with offline computers visible and removed agents excluded", async () => {
    const grantId = await seedGrant("grant_list");
    const online = await seedAgent({
      machineId: "m_on",
      slug: "codex-acp",
      lastSeenAt: new Date(3_000),
    });
    const offline = await seedAgent({
      machineId: "m_off",
      slug: "claude-acp",
      lastSeenAt: new Date(2_000),
      online: false,
    });
    const removed = await seedAgent({
      machineId: "m_removed",
      slug: "codex-acp",
      lastSeenAt: new Date(4_000),
    });
    await db
      .update(acprouterAgents)
      .set({ deletedAt: new Date() })
      .where(eq(acprouterAgents.id, removed));
    await seedAgent({
      machineId: "m_other",
      slug: "codex-acp",
      lastSeenAt: new Date(5_000),
      spaceId: "space_other",
    });
    expect(await listGrantRouterAgents(db, grantId)).toEqual([
      {
        agentId: online,
        registrySlug: "codex-acp",
        agentLabel: "Codex",
        machineId: "m_on",
        machineLabel: "Machine m_on",
        status: "online",
      },
      {
        agentId: offline,
        registrySlug: "claude-acp",
        agentLabel: "Claude Code",
        machineId: "m_off",
        machineLabel: "Machine m_off",
        status: "offline",
      },
    ]);
    await db
      .update(acprouterRouterEnrollmentGrants)
      .set({ revokedAt: new Date() })
      .where(eq(acprouterRouterEnrollmentGrants.id, grantId));
    expect(await listGrantRouterAgents(db, grantId)).toEqual([]);
  });

  it("attaches the chosen agent instead of preferring another machine", async () => {
    const grantId = await seedGrant("grant_choice");
    await seedAgent({ machineId: "m_codex", slug: "codex-acp", lastSeenAt: new Date(3_000) });
    const chosen = await seedAgent({
      machineId: "m_claude",
      slug: "claude-acp",
      lastSeenAt: new Date(1_000),
    });
    const result = await attachGrantConsumerKey(db, {
      grantId,
      agentId: chosen,
      consumerKeyHash: hashToken("ack_chosen"),
      serverOrigin: ORIGIN,
    });
    expect(result).toMatchObject({ outcome: "attached", agentId: chosen });
    expect(await resolveConsumerApiKeyId(db, chosen, "ack_chosen")).toBeTruthy();
  });

  it("does not substitute another agent for a selected offline or foreign computer", async () => {
    const grantId = await seedGrant("grant_no_substitute");
    await seedAgent({ machineId: "m_on", slug: "codex-acp", lastSeenAt: new Date() });
    const offline = await seedAgent({
      machineId: "m_off",
      slug: "codex-acp",
      lastSeenAt: new Date(),
      online: false,
    });
    const foreign = await seedAgent({
      machineId: "m_foreign",
      slug: "codex-acp",
      lastSeenAt: new Date(),
      spaceId: "space_other",
    });
    for (const agentId of [offline, foreign, "missing_agent"]) {
      expect(
        await attachGrantConsumerKey(db, {
          grantId,
          agentId,
          consumerKeyHash: hashToken(`ack_${agentId}`),
          serverOrigin: ORIGIN,
        }),
      ).toEqual({ outcome: "no_online_agent" });
    }
    expect(await db.select().from(acprouterConsumerApiKeys)).toHaveLength(0);
  });

  it("prefers Codex over a more recently seen Claude Code, then the newest Codex machine", async () => {
    const grantId = await seedGrant("grant_prefer");
    await seedAgent({ machineId: "m_claude", slug: "claude-acp", lastSeenAt: new Date(3_000) });
    await seedAgent({ machineId: "m_codex_old", slug: "codex-acp", lastSeenAt: new Date(1_000) });
    const newest = await seedAgent({
      machineId: "m_codex_new",
      slug: "codex-acp",
      lastSeenAt: new Date(2_000),
    });

    const result = await attach(grantId, "ack_prefer");
    expect(result).toMatchObject({
      outcome: "attached",
      agentId: newest,
      registrySlug: "codex-acp",
      agentLabel: "Codex",
      machineLabel: "Machine m_codex_new",
      connectionUrl: `wss://router.test/api/acp?agentId=${newest}`,
    });
    // The key really authenticates against the chosen agent.
    expect(await resolveConsumerApiKeyId(db, newest, "ack_prefer")).toBeTruthy();
  });

  it("falls back to Claude Code and ignores offline, disconnected, foreign-space and unlisted agents", async () => {
    const grantId = await seedGrant("grant_fallback");
    await seedAgent({
      machineId: "m_off",
      slug: "codex-acp",
      lastSeenAt: new Date(9_000),
      online: false,
    });
    await seedAgent({
      machineId: "m_disc",
      slug: "codex-acp",
      lastSeenAt: new Date(9_000),
      status: "disconnected",
    });
    await seedAgent({
      machineId: "m_foreign",
      slug: "codex-acp",
      lastSeenAt: new Date(9_000),
      spaceId: "space_2",
    });
    await seedAgent({ machineId: "m_gemini", slug: "gemini", lastSeenAt: new Date(9_000) });
    const claude = await seedAgent({
      machineId: "m_claude",
      slug: "claude-acp",
      lastSeenAt: new Date(1_000),
    });

    const result = await attach(grantId, "ack_fallback");
    expect(result).toMatchObject({ outcome: "attached", agentId: claude });
  });

  it("reports no_online_agent and stores nothing when nothing usable is connected", async () => {
    const grantId = await seedGrant("grant_empty");
    await seedAgent({
      machineId: "m_off",
      slug: "codex-acp",
      lastSeenAt: new Date(),
      online: false,
    });
    expect(await attach(grantId, "ack_empty")).toEqual({ outcome: "no_online_agent" });
    expect(await db.select().from(acprouterConsumerApiKeys)).toHaveLength(0);
  });

  it("rejects a revoked grant", async () => {
    const grantId = await seedGrant("grant_revoked");
    await seedAgent({ machineId: "m1", slug: "codex-acp", lastSeenAt: new Date() });
    await db
      .update(acprouterRouterEnrollmentGrants)
      .set({ revokedAt: new Date() })
      .where(eq(acprouterRouterEnrollmentGrants.id, grantId));
    expect(await attach(grantId, "ack_revoked")).toEqual({
      outcome: "rejected",
      reason: "grant_revoked",
    });
  });

  it("is idempotent for the same grant and hash, and refuses the hash for another grant", async () => {
    const grantId = await seedGrant("grant_retry");
    const other = await seedGrant("grant_other");
    await seedAgent({ machineId: "m1", slug: "codex-acp", lastSeenAt: new Date() });
    const first = await attach(grantId, "ack_retry");
    const second = await attach(grantId, "ack_retry");
    expect(second).toEqual(first);
    expect(await db.select().from(acprouterConsumerApiKeys)).toHaveLength(1);
    expect(await attach(other, "ack_retry")).toEqual({
      outcome: "rejected",
      reason: "hash_conflict",
    });
  });

  it("dies with its grant: the cascade revokes the attached key and closes its sockets", async () => {
    const grantId = await seedGrant("grant_cascade");
    const sibling = await seedGrant("grant_sibling");
    const agentId = await seedAgent({ machineId: "m1", slug: "codex-acp", lastSeenAt: new Date() });
    const attached = await attach(grantId, "ack_cascade");
    const kept = await attach(sibling, "ack_sibling");
    if (attached.outcome !== "attached" || kept.outcome !== "attached") throw new Error("fixture");
    const closes: number[] = [];
    registerConsumerAcpConnection(attached.key.id, agentId, {
      close: (code?: number) => {
        closes.push(code ?? 0);
      },
    });

    await revokeRouterEnrollmentGrantCascadeCore(db, grantId);

    expect(await resolveConsumerApiKeyId(db, agentId, "ack_cascade")).toBeNull();
    const [binding] = await db
      .select()
      .from(acprouterGrantConsumerKeys)
      .where(eq(acprouterGrantConsumerKeys.consumerKeyId, attached.key.id));
    expect(binding?.revokedAt).toBeTruthy();
    expect(closes).toEqual([4001]);
    // Another grant's attachment to the same agent is untouched.
    expect(await resolveConsumerApiKeyId(db, agentId, "ack_sibling")).toBe(kept.key.id);
  });

  it("revokes one attachment by hash, scoped to its own grant", async () => {
    const grantId = await seedGrant("grant_disconnect");
    const other = await seedGrant("grant_disconnect_other");
    const agentId = await seedAgent({ machineId: "m1", slug: "codex-acp", lastSeenAt: new Date() });
    await attach(grantId, "ack_disconnect");
    expect(await revokeGrantConsumerKey(db, other, hashToken("ack_disconnect"))).toEqual({
      outcome: "not_found",
    });
    expect(await resolveConsumerApiKeyId(db, agentId, "ack_disconnect")).toBeTruthy();
    expect(await revokeGrantConsumerKey(db, grantId, hashToken("ack_disconnect"))).toEqual({
      outcome: "revoked",
    });
    expect(await resolveConsumerApiKeyId(db, agentId, "ack_disconnect")).toBeNull();
  });

  it("tombstones the attachment when the key is revoked from the dashboard", async () => {
    const grantId = await seedGrant("grant_dashboard");
    await seedAgent({ machineId: "m1", slug: "codex-acp", lastSeenAt: new Date() });
    const attached = await attach(grantId, "ack_dashboard");
    if (attached.outcome !== "attached") throw new Error("fixture");
    const { runWithMemberContext } = await import("../../../context");
    await runWithMemberContext({ db, ownerId: "space_1" }, () =>
      revokeConsumerApiKey(db, attached.key.id),
    );
    const [binding] = await db
      .select()
      .from(acprouterGrantConsumerKeys)
      .where(eq(acprouterGrantConsumerKeys.consumerKeyId, attached.key.id));
    expect(binding?.revokedAt).toBeTruthy();
  });
});
