/**
 * Schedules against the real router, PGLite and local object storage: what the
 * list reads from the trigger projection, and that create / update / pause /
 * resume write through the same node and graph paths as the app, so the
 * scheduler's rows follow. The Agents catalog is stubbed: what it reports
 * depends on the machine (npx, Buda credentials), not on this code.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient, ORPCError } from "@orpc/server";
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import { WORKFLOW_DATA_FRESHNESS } from "busabase-contract/domains/workflow/run";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LOCAL_SPACE_ID, runWithBusabaseContext } from "../../../context";
import { getDb } from "../../../db";
import { busabaseChangeRequests } from "../../../db/schema";
import { busabaseRouter } from "../../../router";
import { busabaseWorkflowTriggers } from "../schema/workflow-triggers";
import { createDbWorkflowRunStore } from "./run-store-db";

const catalogEntry = (entry: Partial<AgentCatalogEntryVO> & { slug: string; name: string }) =>
  ({
    description: "",
    transport: "local-subprocess",
    version: null,
    available: true,
    comingSoon: false,
    unavailableReason: null,
    connectionRequired: false,
    connectedAgentName: null,
    connectedAgents: [],
    ...entry,
  }) as AgentCatalogEntryVO;

vi.mock("../../agents/logic/agent-catalog", () => ({
  listCatalog: async () => [
    catalogEntry({ slug: "claude-acp", name: "Claude Code" }),
    catalogEntry({
      slug: "codex-acp",
      name: "Codex CLI",
      available: false,
      unavailableReason: "`npx` was not found on this machine. Install Node.js to use Codex CLI.",
    }),
    catalogEntry({
      slug: "buda",
      name: "Buda AI Agent",
      transport: "remote-websocket",
      connectedAgents: [{ slug: "buda-crm", name: "Busabase CRM" }],
    }),
  ],
}));

type RawClient = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Level = "read" | "changeRequest" | "write" | "manage";

const as = <T>(actorId: string, level: Level | "manager", fn: () => Promise<T>) =>
  runWithBusabaseContext(
    level === "manager"
      ? { spaceId: LOCAL_SPACE_ID, actorId, isSpaceManager: true }
      : { spaceId: LOCAL_SPACE_ID, actorId, isSpaceManager: false, permissionLevel: level },
    fn,
  );

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ORPCError) return error;
    throw error;
  }
  throw new Error("expected the call to be refused");
};

const daily = { unit: "days" as const, at: "08:30", timezone: "Asia/Shanghai" };
const brief = {
  kind: "agent" as const,
  agentSlug: "claude-acp",
  prompt: "Write the morning brief.",
};

describe("schedules (real router + PGLite + storage)", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let raw: RawClient;
  let baseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-schedules-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-schedules-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    raw = createRouterClient(busabaseRouter);
    baseId = await as("alice", "manager", async () => {
      await raw.nodes.createChangeRequest({
        operations: [
          {
            kind: "create",
            nodeType: "base",
            slug: "briefs",
            name: "Briefs",
            fields: [
              { slug: "title", name: "Title", type: "text" },
              { slug: "summary", name: "Summary", type: "longtext" },
            ],
          },
          { kind: "create", nodeType: "folder", slug: "ops", name: "Ops" },
        ],
      });
      return (await raw.bases.get({ baseId: "briefs" })).id;
    });
  }, 120_000);

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  const scheduleRows = async (workflowNodeId: string) =>
    (await getDb())
      .select()
      .from(busabaseWorkflowTriggers)
      .where(
        and(
          eq(busabaseWorkflowTriggers.workflowNodeId, workflowNodeId),
          eq(busabaseWorkflowTriggers.eventType, "schedule"),
        ),
      );

  it("creates a running schedule whose graph, trigger row and list entry agree", async () => {
    const created = await as("alice", "manager", () =>
      raw.schedules.create({
        name: "Morning brief",
        schedule: daily,
        action: brief,
        saveResult: { baseId: "briefs", titleField: "title", replyField: "summary" },
      }),
    );
    expect(created).toMatchObject({
      name: "Morning brief",
      parentNodeId: null,
      parentName: null,
      triggerNodeId: "schedule",
      schedule: { unit: "days", at: "08:30", timezone: "Asia/Shanghai" },
      paused: false,
      simple: true,
      action: { kind: "agent", agentSlug: "claude-acp", prompt: "Write the morning brief." },
      // The slug the caller gave is stored as the Base's id.
      saveResult: { baseId, titleField: "title", replyField: "summary" },
      stepCount: 2,
      runsAs: { id: "alice" },
      lastRun: null,
      canEdit: true,
    });
    expect(Date.parse(created.nextRunAt ?? "")).toBeGreaterThan(Date.now());

    const rows = await scheduleRows(created.workflowNodeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ armedBy: "alice", triggerNodeId: "schedule" });

    const detail = await as("alice", "manager", () =>
      raw.nodes.get({ nodeId: created.workflowNodeId, type: "workflow" }),
    );
    if (detail.type !== "workflow") throw new Error("expected a workflow");
    expect(detail.node.name).toBe("Morning brief");
    expect(detail.document.settings.executionMode).toBe("event");
    expect(detail.document.nodes.map((node) => node.id)).toEqual(["schedule", "do", "save", "end"]);

    const listed = await as("alice", "manager", () => raw.schedules.list({}));
    expect(listed.items.map((item) => item.workflowNodeId)).toContain(created.workflowNodeId);
  });

  it("puts a schedule in a folder and names the folder", async () => {
    const created = await as("alice", "manager", () =>
      raw.schedules.create({
        name: "Hourly ping",
        // A folder's slug works as well as its id.
        parentNodeId: "ops",
        schedule: { unit: "hours", every: 1 },
        action: { kind: "webhook", url: "https://example.com/ping" },
      }),
    );
    expect(created.parentNodeId).toMatch(/^nod/);
    expect(created.parentNodeId).not.toBe("ops");
    expect(created).toMatchObject({
      parentName: "Ops",
      simple: true,
      action: { kind: "webhook", method: "POST", url: "https://example.com/ping" },
      saveResult: null,
      stepCount: 1,
    });
  });

  it("refuses an agent this host cannot reach, naming the ones it can", async () => {
    const unknown = await rejection(
      as("alice", "manager", () =>
        raw.schedules.create({
          name: "Brief",
          schedule: daily,
          action: { ...brief, agentSlug: "buda-x" },
        }),
      ),
    );
    expect(unknown.code).toBe("BAD_REQUEST");
    expect(unknown.message).toBe(
      'Unknown agent "buda-x". Agents available here: claude-acp (Claude Code), buda-crm (Busabase CRM).',
    );
    expect(unknown.data).toMatchObject({
      reason: "SCHEDULE_AGENT_UNAVAILABLE",
      agentSlug: "buda-x",
    });

    const unavailable = await rejection(
      as("alice", "manager", () =>
        raw.schedules.create({
          name: "Brief",
          schedule: daily,
          action: { ...brief, agentSlug: "codex-acp" },
        }),
      ),
    );
    expect(unavailable.code).toBe("BAD_REQUEST");
    expect(unavailable.message).toContain("`npx` was not found on this machine");

    // A Buda connection's own slug is a valid agent.
    const viaConnection = await as("alice", "manager", () =>
      raw.schedules.create({
        name: "CRM digest",
        schedule: daily,
        action: { ...brief, agentSlug: "buda-crm" },
      }),
    );
    expect(viaConnection.action).toMatchObject({ agentSlug: "buda-crm" });
  });

  it("refuses a save on a non-agent step and a save into a field the Base lacks, creating nothing", async () => {
    const before = (await as("alice", "manager", () => raw.schedules.list({}))).items.length;
    const onWebhook = await rejection(
      as("alice", "manager", () =>
        raw.schedules.create({
          name: "Ping",
          schedule: daily,
          action: { kind: "webhook", url: "https://example.com/ping" },
          saveResult: { baseId: "briefs", titleField: "title", replyField: "summary" },
        }),
      ),
    );
    expect(onWebhook.code).toBe("BAD_REQUEST");
    const noField = await rejection(
      as("alice", "manager", () =>
        raw.schedules.create({
          name: "Brief",
          schedule: daily,
          action: brief,
          saveResult: { baseId: "briefs", titleField: "title", replyField: "body" },
        }),
      ),
    );
    expect(noField.code).toBe("BAD_REQUEST");
    expect(noField.message).toContain('no field "body"');
    expect((await as("alice", "manager", () => raw.schedules.list({}))).items).toHaveLength(before);
  });

  it("refuses to create where the caller can only propose, without leaving a change request", async () => {
    const error = await rejection(
      as("carol", "changeRequest", () =>
        raw.schedules.create({ name: "Mine", schedule: daily, action: brief }),
      ),
    );
    expect(error.code).toBe("FORBIDDEN");
    const proposed = await (await getDb())
      .select({ id: busabaseChangeRequests.id })
      .from(busabaseChangeRequests)
      .where(eq(busabaseChangeRequests.submittedBy, "carol"));
    expect(proposed).toEqual([]);
  });

  it("updates a simple schedule in place: same step ids, new name, caller becomes runsAs", async () => {
    const created = await as("alice", "manager", () =>
      raw.schedules.create({ name: "Standup", schedule: daily, action: brief }),
    );
    const updated = await as("bob", "write", () =>
      raw.schedules.update({
        nodeId: created.workflowNodeId,
        name: "Standup notes",
        schedule: { unit: "weeks", weekday: 1, at: "11:00", timezone: "Asia/Shanghai" },
        action: { ...brief, prompt: "Write the standup notes." },
        saveResult: { baseId, titleField: "title", replyField: "summary" },
      }),
    );
    expect(updated).toMatchObject({
      workflowNodeId: created.workflowNodeId,
      name: "Standup notes",
      schedule: { unit: "weeks", weekday: 1, at: "11:00" },
      action: { prompt: "Write the standup notes." },
      saveResult: { baseId },
      stepCount: 2,
      runsAs: { id: "bob" },
      paused: false,
    });
    const detail = await as("alice", "manager", () =>
      raw.nodes.get({ nodeId: created.workflowNodeId, type: "workflow" }),
    );
    if (detail.type !== "workflow") throw new Error("expected a workflow");
    expect(detail.node.name).toBe("Standup notes");
    expect(detail.document.nodes.map((node) => node.id)).toEqual(["schedule", "do", "save", "end"]);

    // Null stops saving results.
    const unsaved = await as("bob", "write", () =>
      raw.schedules.update({ nodeId: created.workflowNodeId, saveResult: null }),
    );
    expect(unsaved).toMatchObject({ saveResult: null, stepCount: 1 });
  });

  it("pauses and resumes idempotently; a paused schedule stays listed", async () => {
    const created = await as("alice", "manager", () =>
      raw.schedules.create({ name: "Nightly", schedule: daily, action: brief }),
    );
    const paused = await as("alice", "manager", () =>
      raw.schedules.pause({ nodeId: created.workflowNodeId }),
    );
    expect(paused).toMatchObject({ paused: true, nextRunAt: null });
    const again = await as("alice", "manager", () =>
      raw.schedules.pause({ nodeId: created.workflowNodeId }),
    );
    expect(again).toMatchObject({ paused: true, nextRunAt: null });

    const listed = await as("alice", "manager", () => raw.schedules.list({}));
    const entry = listed.items.find((item) => item.workflowNodeId === created.workflowNodeId);
    expect(entry, "a paused schedule is still listed").toMatchObject({ paused: true });
    // Paused ones come after every running one.
    const firstPaused = listed.items.findIndex((item) => item.paused);
    expect(listed.items.slice(firstPaused).every((item) => item.paused)).toBe(true);

    const resumed = await as("bob", "write", () =>
      raw.schedules.resume({ nodeId: created.workflowNodeId }),
    );
    expect(resumed).toMatchObject({ paused: false, runsAs: { id: "bob" } });
    expect(resumed.nextRunAt).not.toBeNull();
    expect((await scheduleRows(created.workflowNodeId))[0]).toMatchObject({ armedBy: "bob" });

    const resumedAgain = await as("alice", "manager", () =>
      raw.schedules.resume({ nodeId: created.workflowNodeId }),
    );
    // Already on: nothing was saved, so it still acts as bob.
    expect(resumedAgain).toMatchObject({ paused: false, runsAs: { id: "bob" } });
  });

  it("answers 409 for a workflow extended on its canvas, and lists it as not simple", async () => {
    const created = await as("alice", "manager", () =>
      raw.schedules.create({ name: "Grown", schedule: daily, action: brief }),
    );
    const detail = await as("alice", "manager", () =>
      raw.nodes.get({ nodeId: created.workflowNodeId, type: "workflow" }),
    );
    if (detail.type !== "workflow") throw new Error("expected a workflow");
    const document = detail.document;
    await as("alice", "manager", () =>
      raw.nodes.updateContent({
        nodeId: created.workflowNodeId,
        content: {
          kind: "workflow",
          document: {
            ...document,
            nodes: [
              ...document.nodes,
              {
                id: "wait",
                kind: "wait",
                position: { x: 280, y: 300 },
                label: "Wait",
                description: "",
                duration: 1,
                unit: "hours",
              },
            ],
            edges: [
              ...document.edges.filter((edge) => edge.source !== "do"),
              { id: "do-wait", source: "do", target: "wait", label: "", outcome: "default" },
              { id: "wait-end", source: "wait", target: "end", label: "", outcome: "default" },
            ],
          },
        },
      }),
    );
    const error = await rejection(
      as("alice", "manager", () =>
        raw.schedules.update({ nodeId: created.workflowNodeId, name: "Renamed" }),
      ),
    );
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toBe("This workflow has more steps now; edit it on its canvas.");
    expect(error.data).toMatchObject({ reason: "SCHEDULE_NOT_SIMPLE" });

    const listed = await as("alice", "manager", () => raw.schedules.list({}));
    expect(
      listed.items.find((item) => item.workflowNodeId === created.workflowNodeId),
    ).toMatchObject({ simple: false, action: null, saveResult: null, stepCount: 2, name: "Grown" });
    // Pausing works on any schedule, simple or not.
    await expect(
      as("alice", "manager", () => raw.schedules.pause({ nodeId: created.workflowNodeId })),
    ).resolves.toMatchObject({ paused: true });
  });

  it("shows a reader the schedule without edit rights, refuses their changes, and carries the latest run", async () => {
    const created = await as("alice", "manager", () =>
      raw.schedules.create({ name: "Weekly report", schedule: daily, action: brief }),
    );
    const store = createDbWorkflowRunStore(getDb);
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    for (const [id, offset, pause] of [
      ["wfr_sched_old", 120_000, null],
      [
        "wfr_sched_new",
        60_000,
        {
          kind: "agent" as const,
          nodeId: "do",
          resumeAt: new Date().toISOString(),
          agentWait: "reply" as const,
        },
      ],
    ] as const) {
      await store.insert(
        {
          id,
          spaceId: LOCAL_SPACE_ID,
          workflowNodeId: created.workflowNodeId,
          status: pause ? "waiting" : "failed",
          trigger: "event",
          startedBy: "alice",
          startedVia: null,
          cancelledBy: null,
          cursorNodeId: "do",
          previousNodeId: "schedule",
          outputs: {},
          recordId: null,
          payload: {},
          pause,
          error: pause ? null : "boom",
          freshness: WORKFLOW_DATA_FRESHNESS,
          startedAt: new Date(Date.now() - offset).toISOString(),
          updatedAt: startedAt,
        },
        0,
      );
    }

    const listed = await as("dave", "read", () => raw.schedules.list({}));
    const entry = listed.items.find((item) => item.workflowNodeId === created.workflowNodeId);
    expect(entry).toMatchObject({
      canEdit: false,
      lastRun: { runId: "wfr_sched_new", status: "waiting", agentWait: "reply", error: null },
    });

    const refused = await rejection(
      as("dave", "read", () => raw.schedules.pause({ nodeId: created.workflowNodeId })),
    );
    expect(refused.code).toBe("FORBIDDEN");
  });
});
