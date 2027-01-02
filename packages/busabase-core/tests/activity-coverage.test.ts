import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { PROCEDURE_ACTIVITY } from "busabase-contract/contract/audit-coverage";
import { and, desc, eq } from "drizzle-orm";
import { storage } from "openlib/storage";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BusabaseContext, runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseAuditEvents, busabaseNodes, busabaseRecords } from "../src/db/schema";
import { saveBudaConnection } from "../src/domains/agents/logic/buda-connection";
import type { ComputerAgentsHost } from "../src/domains/agents/logic/computer-agents";
import { busabaseAgentSessions } from "../src/domains/agents/schema/agent-sessions";
import type { AirAppSiteHost, AirAppSiteRecord } from "../src/domains/airapp/utils/site-host";
import { busabaseWorkflowRuns } from "../src/domains/workflow/schema/workflow-runs";
import { withRequestAttribution } from "../src/logic/request-attribution";
import { busabaseRouter } from "../src/router";

/**
 * `PROCEDURE_ACTIVITY` says what every write leaves in the activity feed. This
 * calls the writes on the real router and a real database, and compares: nothing
 * promised is missing, and nothing is written that is not promised.
 *
 * A new procedure that records something needs a call here. When only another test
 * can make it, name that test in `PROVEN_ELSEWHERE`.
 */

const PROVEN_ELSEWHERE: Record<string, string> = {
  // They need a repository, a device or a server at the other end.
  "install.fromGithub": "tests/install-from-github.test.ts",
  "install.fromGithubStream": "tests/install-from-github.test.ts",
  "agents.connections.connectBuda": "src/domains/agents/logic/buda-connection-storage.test.ts",
  "agents.routerEnrollment.complete": "src/domains/agents/logic/router-connection.test.ts",
};

const host = vi.hoisted(() => ({ session: { slug: "claude-acp", agentName: "Claude Code" } }));
vi.mock("../src/domains/agents/logic/agent-catalog", async (original) => ({
  ...(await original<object>()),
  listCatalog: async () => [
    { ...host.session, name: "Claude Code", available: true, connectedAgents: [] },
  ],
}));
vi.mock("../src/domains/agents/logic/agent-turn", async (original) => ({
  ...(await original<object>()),
  startAgentTurn: async () => ({ kind: "sent", sessionId: "ags_1", agentName: "Claude Code" }),
  pollAgentTurn: async () => ({ kind: "working" }),
}));
vi.mock("../src/domains/agents/logic/agent-session-store", async (original) => ({
  ...(await original<object>()),
  loadSessionRuntime: async () => ({ session: host.session }),
}));
vi.mock("../src/domains/agents/logic/agent-session-manager", async (original) => ({
  ...(await original<object>()),
  cancelAgentSession: async () => undefined,
}));

const SPACE = "coverage-space";
const OWNER = "cov-owner";
const LIN = "cov-lin";
const ZOE = "cov-zoe";
const ROSTER = [OWNER, LIN, ZOE].map((id) => ({
  id,
  name: id,
  email: `${id}@example.com`,
  image: null,
  role: id === OWNER ? "owner" : "member",
}));

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

/** procedure → the actions its calls have written */
const written = new Map<string, Set<string>>();

const eventIds = async () => {
  const db = await getDb();
  return db
    .select({ id: busabaseAuditEvents.id, action: busabaseAuditEvents.action })
    .from(busabaseAuditEvents);
};

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

/** The router client, noting what each call leaves in the audit table. One call at a time. */
const recording = <T>(target: T, at: string[] = []): T =>
  new Proxy(target as object, {
    get: (_, key) =>
      // Awaiting the proxy itself must not look like a procedure called "then".
      key === "then"
        ? undefined
        : recording(Reflect.get(target as object, key), [...at, String(key)]),
    apply: async (_, __, args) => {
      const before = new Set((await eventIds()).map(({ id }) => id));
      const result = await (target as (...input: unknown[]) => Promise<unknown>)(...args);
      // A stream does its work while it is read.
      if (isAsyncIterable(result)) for await (const _part of result);
      const seen = written.get(at.join(".")) ?? new Set();
      for (const { id, action } of await eventIds()) if (!before.has(id)) seen.add(action);
      written.set(at.join("."), seen);
      return result;
    },
  }) as T;

const fakeComputerAgents = (): ComputerAgentsHost => ({
  list: async () => ({ enabled: true, connectCommand: null, computers: [] }),
  addAgent: async () => ({ name: "Codex" }),
  removeAgent: async () => true,
  rename: async () => undefined,
  disconnect: async () => undefined,
  resolve: async () => {
    throw new Error("No agent is started here.");
  },
  isLimitedToReading: async () => false,
});

const fakeSiteHost = (): AirAppSiteHost => {
  const live: AirAppSiteRecord = {
    address: "https://site.example.test",
    previewVersion: null,
    liveVersion: null,
    isPublic: false,
    previewDeployedAt: null,
    liveDeployedAt: null,
    previewUpstream: null,
  };
  const domains = {
    available: true,
    cnameTarget: "x.example.test",
    bindings: [],
    primaryHostname: null,
  };
  const address = {
    available: true,
    suffix: "example.test",
    slug: null as string | null,
    address: "https://site.example.test",
    generatedAddress: "https://site.example.test",
  };
  let environment = { available: true, sources: [], bindings: [] as unknown[] };
  return {
    isConfigured: () => true,
    readSite: async () => ({ ...live }),
    deployPreview: async ({ version }) =>
      Object.assign(live, {
        previewVersion: version,
        previewDeployedAt: new Date(),
        previewUpstream: { target: "https://preview.example.test", headers: {} },
      }),
    goLive: async ({ version }) =>
      Object.assign(live, { liveVersion: version, isPublic: true, liveDeployedAt: new Date() }),
    setPublic: async (_, isPublic) => Object.assign(live, { isPublic }),
    unpublishSites: async () => undefined,
    removeSites: async () => undefined,
    rollback: async () => ({ ...live }),
    saveEnvironment: async (_, bindings) => {
      environment = {
        ...environment,
        bindings: bindings.map((entry) => ({
          ...entry,
          sourceKey: "MAIL_TOKEN",
          kind: "secret",
          status: "ready",
        })),
      };
      return environment;
    },
    readEnvironment: async () => environment,
    readAddress: async () => ({ ...address }),
    setAddress: async (_, slug) => ({ ...Object.assign(address, { slug }) }),
    bindDomain: async () => domains,
    unbindDomain: async () => domains,
    setPrimaryDomain: async () => domains,
  } as unknown as AirAppSiteHost;
};

describe("what a write leaves in the activity feed", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let folder = "";
  let doc = "";
  let base = "";
  let skillField = "";
  let noteField = "";
  let record = "";

  const as = <T>(actorId: string, fn: () => Promise<T>, extra: Partial<BusabaseContext> = {}) =>
    runWithBusabaseContext(
      {
        spaceId: SPACE,
        actorId,
        isSpaceManager: actorId === OWNER,
        permissionLevel: actorId === OWNER ? "manage" : "write",
        listMembers: async () => ROSTER as never,
        resolveUsers: async () => new Map(ROSTER.map((person) => [person.id, person as never])),
        ...extra,
      } as BusabaseContext,
      fn,
    );
  const owner = <T>(fn: () => Promise<T>, extra?: Partial<BusabaseContext>) => as(OWNER, fn, extra);
  /** A call made on behalf of a task, as a person or as their agent does it. */
  const forTask = <T>(taskId: string | undefined, fn: () => Promise<T>) =>
    withRequestAttribution(
      { method: "POST", headers: new Headers(taskId ? { "x-busabase-task": taskId } : {}) },
      fn,
    );
  const agentOf = <T>(
    actorId: string,
    fn: () => Promise<T>,
    taskId?: string,
    extra: Partial<BusabaseContext> = {},
  ) =>
    as(actorId, () => forTask(taskId, fn), {
      ...extra,
      sourceProvenance: {
        owner: null,
        apiKey: { id: "key_1", name: "Key" },
        channel: "cli",
        agent: { id: "codex", name: "Codex" },
      },
    } as unknown as Partial<BusabaseContext>);

  const nodeId = async (slug: string) => {
    const db = await getDb();
    const [row] = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.spaceId, SPACE), eq(busabaseNodes.slug, slug)));
    if (!row) throw new Error(`missing node ${slug}`);
    return row.id;
  };
  /** Newest first. */
  const recordIds = async () => {
    const db = await getDb();
    const rows = await db
      .select({ id: busabaseRecords.id })
      .from(busabaseRecords)
      .where(eq(busabaseRecords.baseId, base))
      .orderBy(desc(busabaseRecords.createdAt));
    return rows.map(({ id }) => id);
  };
  const createNode = async (nodeType: "folder" | "form" | "workflow", slug: string) => {
    await client.nodes.createChangeRequest({
      operations: [{ kind: "create", nodeType, slug, name: slug }],
      autoMerge: true,
    });
    return nodeId(slug);
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-coverage-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-coverage-storage-"));
    vi.stubEnv("PG_DATABASE_URL", `pglite://${dataDir}`);
    vi.stubEnv("STORAGE_URL", `local:${storageDir}?base_url=/api/test/storage`);
    vi.stubEnv("BETTER_AUTH_SECRET", "coverage-secret");
    vi.stubEnv("ACPROUTER_ENROLLMENT_ORIGIN", "https://acprouter.example");
    client = recording(createRouterClient(busabaseRouter));

    await owner(async () => {
      folder = await createNode("folder", "cov-folder");
      await client.docs.create({ slug: "cov-doc", name: "Doc", body: "one", autoMerge: true });
      doc = await nodeId("cov-doc");
      const made = await client.bases.create({
        slug: "cov-base",
        name: "Base",
        fields: [
          { slug: "name", name: "Name", type: "text" },
          { slug: "how", name: "How", type: "skill" },
          { slug: "note", name: "Note", type: "text" },
        ],
        autoMerge: true,
      });
      if ("status" in made) throw new Error("expected a base");
      base = made.id;
      [, skillField = "", noteField = ""] = made.fields.map(({ id }) => id);
      await client.bases.createChangeRequest({
        baseId: base,
        fields: { name: "Ada" },
        autoMerge: true,
      });
      [record = ""] = await recordIds();
    });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("content", () =>
    owner(async () => {
      await client.nodes.move({ nodeId: doc, parentNodeId: folder });
      await client.nodes.updateContent({
        nodeId: doc,
        content: { kind: "doc", body: "two" },
        autoMerge: true,
      });
      await client.nodes.updateMetadata({ nodeId: doc, metadata: { topic: "price" } });
      await client.nodes.updateAgentPrompts({
        nodeId: doc,
        agentPrompts: [{ key: "sum", label: "Sum up", body: "Sum it up" }],
      });
      await client.nodes.toggleFavorite({ nodeId: doc });

      await client.bases.createBulkChangeRequest({
        baseId: base,
        records: [{ name: "Bo" }],
        autoMerge: true,
      });
      await client.bases.createBulkUpdateChangeRequest({
        baseId: base,
        updates: [{ recordId: record, fields: { name: "Ada L" } }],
        autoMerge: true,
      });
      await client.bases.createField({ baseId: base, slug: "age", name: "Age", type: "number" });
      await client.bases.fieldChangeRequest({
        operation: "create",
        baseId: base,
        slug: "city",
        name: "City",
        type: "text",
        autoMerge: true,
      } as never);
      await client.bases.updateFieldAgentPrompts({
        baseId: base,
        fieldId: skillField,
        agentPrompts: [{ key: "fill", label: "Fill in", body: "Fill it in" }],
      });
      await client.records.changeRequest({
        operation: "update",
        recordId: record,
        fields: { note: "Mathematician" },
        autoMerge: true,
      });
      const [spareRecord] = await recordIds();
      await client.records.changeRequest({
        operation: "delete",
        recordId: spareRecord,
        autoMerge: true,
      });
      await client.views.changeRequest({
        operation: "create",
        baseId: base,
        name: "All",
        type: "table",
        autoMerge: true,
      } as never);
      const views = await client.bases.listViews({ baseId: base });
      const viewId = views.at(-1)?.id ?? "";
      await client.views.changeRequest({
        operation: "update",
        viewId,
        name: "All of them",
        autoMerge: true,
      } as never);
      await client.views.changeRequest({ operation: "delete", viewId, autoMerge: true } as never);
      const layout = { baseId: base, name: "Short", config: { pinnedFieldIds: [noteField] } };
      await client.bases.createRecordLayoutChangeRequest({ ...layout, autoMerge: true });
      const [made] = await client.bases.listRecordLayouts({ baseId: base });
      const one = { baseId: base, layoutId: made?.id ?? "", autoMerge: true };
      await client.bases.updateRecordLayoutChangeRequest({ ...one, name: "Shorter" });
      await client.bases.deleteRecordLayoutChangeRequest(one);
      await client.bases.restoreRecordLayoutChangeRequest(one);

      const spare = await client.bases.create({
        slug: "cov-spare",
        name: "Spare",
        autoMerge: true,
      });
      if ("status" in spare) throw new Error("expected a base");
      await client.bases.lifecycleChangeRequest({
        operation: "archive",
        baseId: spare.id,
        autoMerge: true,
      });

      await client.fileTrees.create({
        type: "skill",
        slug: "cov-skill",
        name: "Skill",
        autoMerge: true,
      });
      await client.fileTrees.createChangeRequest({
        type: "skill",
        nodeId: await nodeId("cov-skill"),
        operations: [{ kind: "create", path: "notes.md", content: "hello" }],
        autoMerge: true,
      });

      const gone = await createNode("folder", "cov-gone");
      await client.nodes.createChangeRequest({
        operations: [{ kind: "delete", nodeId: gone }],
        autoMerge: true,
      });
      await client.nodes.purge({ nodeId: gone });
    }));

  it("the space", () =>
    owner(async () => {
      await client.spaceInstructions.update({ body: "Be brief", expectedVersion: 0 });
      await client.spaceWelcome.update({ nodeId: doc, expectedVersion: 0 });
      await client.folderFocus.set({ folderNodeId: folder } as never);
      await client.folderFocus.setDefault({ folderNodeId: folder });
      await client.vault.update({ items: [{ kind: "variable", key: "REGION", value: "eu" }] });
      await client.vault.clear();
      const hook = {
        name: "Hook",
        eventType: "record.created" as const,
        actionKind: "webhook" as const,
        config: { targetUrl: "https://hooks.example.com/x" },
      };
      const { id } = await client.webhooks.create(hook);
      await client.webhooks.update({ ...hook, id, name: "Hook 2" });
      await client.webhooks.delete({ id });
      await client.dump.exportTables({ table: "nodes" });
      // Once an hour per person and space, whichever way it is taken out.
      await owner(() => client.dump.exportSnapshot({}), { spaceId: "coverage-exported" });
    }));

  it("the space's own PreviewFile key", () =>
    owner(() => client.vault.updatePreviewFileCredential({ apiKey: "pf_key" }), {
      filePreview: {
        provider: "previewfile",
        baseUrl: "https://previewfile.dev",
        maxFileSizeBytes: 1,
        sessionTtlMinutes: 1,
        credentialSource: "none",
        vaultEncryptionConfigured: true,
      },
    } as unknown as Partial<BusabaseContext>));

  it("access and review", () =>
    owner(async () => {
      const lin = { nodeId: doc, principalType: "user" as const, principalId: LIN };
      await client.nodes.updateVisibility({ nodeId: doc, visibility: "private" });
      await client.nodes.principals.add({ ...lin, role: "write" });
      await client.nodes.principals.remove(lin);
      await client.nodes.updateVisibility({ nodeId: doc, visibility: null });
      await client.nodes.share.set({ nodeId: doc, scope: "public" });
      await client.nodes.share.disable({ nodeId: doc });
      const link = await client.embedLinks.create({ type: "node", typeId: doc });
      await client.embedLinks.revoke({ id: link.id });
      await client.nodes.setReviewer({ nodeId: doc, reviewer: LIN });

      const propose = (name: string) =>
        client.records.changeRequest({
          operation: "update",
          recordId: record,
          fields: { name },
          autoMerge: false,
        }) as Promise<{ id: string; primaryOperation: { id: string } | null }>;
      const change = await propose("Grace");
      await client.changeRequests.setReviewer({ changeRequestId: change.id, reviewer: LIN });
      await client.changeRequests.setReviewer({ changeRequestId: change.id, reviewer: null });
      await client.changeRequests.createPreviewLink({ changeRequestId: change.id });
      await client.operations.revise({
        operationId: change.primaryOperation?.id ?? "",
        fields: { name: "Grace H" },
      });
      await client.changeRequests.review({ changeRequestIds: [change.id], verdict: "approved" });
      const { results } = await client.changeRequests.merge({ changeRequestIds: [change.id] });
      expect(results[0]).toMatchObject({ ok: true });
      await client.changeRequests.close({ changeRequestId: (await propose("Nobody")).id });
      await client.auditEvents.create({ action: "record.viewed", recordId: record });
    }));

  it("comments", () =>
    owner(async () => {
      const { id: commentId } = await client.comments.create({
        subjectType: "node",
        subjectId: doc,
        body: "Looks right",
      });
      await client.comments.update({ commentId, body: "Looks wrong" });
      await client.comments.resolve({ commentId });
      await client.comments.reopen({ commentId });
      await client.comments.markMentionsRead({ commentId });
      await client.comments.delete({ commentId });
    }));

  it("tasks", async () => {
    const ask = async (title: string, more = {}) => {
      const { tasks } = await owner(() =>
        client.tasks.create({ tasks: [{ title, assignee: LIN, ...more }] }),
      );
      return tasks[0]?.id ?? "";
    };
    const change = (actorId: string, taskId: string, what: object) =>
      as(actorId, () => client.tasks.update({ taskId, ...what }));

    const task = await ask("Change the price");
    await change(OWNER, task, { title: "Change the prices" });
    await change(OWNER, task, { dueDate: "2099-01-01", timeZone: "UTC" });
    const { claimId } = await agentOf(LIN, () => client.tasks.claim({ taskId: task }));
    await agentOf(LIN, () => client.tasks.claim({ taskId: task, claimId, release: true }));
    await change(LIN, task, { status: "done", note: "It is done" });
    await change(OWNER, task, { status: "open" });
    await change(OWNER, task, { visibility: "involved" });
    await change(OWNER, task, { status: "cancelled" });

    const shared = await ask("Clean up", { nodeId: folder });
    await change(OWNER, shared, { assignee: OWNER });
    await change(ZOE, shared, { join: true });
    await change(ZOE, shared, { leave: true });

    // What an agent prepares for a task waits for its person's yes...
    const rename = (name: string) =>
      client.records.changeRequest({ operation: "update", recordId: record, fields: { name } });
    const prepared = await ask("Fix the name", { recordId: record });
    await agentOf(LIN, () => rename("Ada Lovelace"), prepared);
    await as(LIN, () => client.tasks.approve({ taskId: prepared }));
    // ...and when that person may not decide, the task goes to the reviewers with it.
    const reviewed = await ask("Fix it again", { recordId: record });
    const proposer = { permissionLevel: "changeRequest" as const };
    await agentOf(LIN, () => rename("Countess"), reviewed, proposer);
    await as(LIN, () => client.tasks.approve({ taskId: reviewed }), proposer);
    await as(LIN, () => client.tasks.update({ taskId: reviewed, status: "done" }), proposer);
  });

  it("forms", () =>
    owner(async () => {
      const form = await createNode("form", "cov-form");
      await client.forms.create({
        nodeId: form,
        targetBaseId: base,
        name: "Sign up",
        bindings: [{ inputName: "who", fieldSlug: "name", required: true }],
      });
      await client.forms.update({ nodeId: form, name: "Sign up here" });
      await client.forms.submit({ nodeId: form, values: { who: "Joan" } });
    }));

  it("files", () =>
    owner(async () => {
      const drive = await client.fileTrees.create({
        type: "drive",
        slug: "cov-drive",
        name: "Drive",
        files: [{ path: "notes.md", content: "Hello ACME" }],
        autoMerge: true,
      });
      if (!("files" in drive)) throw new Error("expected a drive");
      const mounted = drive.files.find((file) => file.path === "notes.md")?.assetId ?? "";
      await client.assets.editContent({
        assetId: mounted,
        edits: [{ oldString: "ACME", newString: "Umbrella" }],
        autoMerge: true,
      });

      const bytes = Buffer.from("a file of its own");
      const file = {
        fileName: "own.txt",
        mimeType: "text/plain",
        sizeBytes: bytes.length,
        contentHash: createHash("sha256").update(bytes).digest("hex"),
      };
      const { storageKey } = await client.assets.createUploadUrl(file);
      await storage.uploadFileToKey(bytes, storageKey, file.mimeType);
      const { assetId } = await client.assets.confirm({ ...file, storageKey });
      if (!assetId) throw new Error("expected an asset");
      await client.assets.updateMetadata({ assetId, metadata: { source: "mail" } });
      await client.assets.putText({ assetId, text: "What it says" });
      await client.assets.putText({ assetId, none: true });
      await client.assets.delete({ assetId });

      const { assetId: another } = await client.assets.confirm({
        ...file,
        storageKey: await (async () => {
          const { storageKey: key } = await client.assets.createUploadUrl(file);
          await storage.uploadFileToKey(bytes, key, file.mimeType);
          return key;
        })(),
      });
      if (!another) throw new Error("expected an asset");
      await client.files.create({
        slug: "cov-file",
        name: "File",
        assetId: another,
        autoMerge: true,
      });
    }));

  it("runs and schedules", () =>
    owner(async () => {
      const { workflowNodeId: schedule } = await client.schedules.create({
        name: "Daily",
        schedule: { every: 1, unit: "days", at: "09:00", timezone: "UTC" },
        action: { kind: "function", code: "return 1" },
      } as never);
      await client.schedules.update({ nodeId: schedule, name: "Every day" });
      await client.schedules.pause({ nodeId: schedule });
      await client.schedules.resume({ nodeId: schedule });

      const workflow = await createNode("workflow", "cov-flow");
      const at = (x: number) => ({ x, y: 0 });
      await client.nodes.updateContent({
        nodeId: workflow,
        content: {
          kind: "workflow",
          document: {
            version: 2,
            nodes: [
              { id: "go", kind: "trigger", label: "Go", position: at(0), eventName: "manual" },
              { id: "ask", kind: "approval", label: "Ask", position: at(1), approver: OWNER },
              { id: "ok", kind: "end", label: "OK", position: at(2), outcome: "approved" },
              { id: "no", kind: "end", label: "No", position: at(3), outcome: "rejected" },
            ],
            edges: [
              { id: "e1", source: "go", target: "ask", outcome: "default" },
              { id: "e2", source: "ask", target: "ok", outcome: "approved" },
              { id: "e3", source: "ask", target: "no", outcome: "rejected" },
            ],
            settings: {},
          },
        },
        autoMerge: true,
      } as never);
      const decided = await client.workflows.start({ nodeId: workflow });
      await client.workflows.decide({ runId: decided.id, decision: "approved" });
      const stopped = await client.workflows.start({ nodeId: workflow });
      await client.workflows.cancel({ runId: stopped.id });
      const db = await getDb();
      const [row] = await db
        .update(busabaseWorkflowRuns)
        .set({ status: "failed", cursorNodeId: "ask" })
        .where(eq(busabaseWorkflowRuns.id, stopped.id))
        .returning();
      if (!row) throw new Error("expected a run");
      await client.workflows.retry({ runId: stopped.id });
      await db.insert(busabaseWorkflowRuns).values({ ...row, id: "run_queued", status: "queued" });
      await client.workflows.cancelQueued({ nodeId: workflow });
    }));

  it("websites", async () => {
    const siteHost = fakeSiteHost();
    await owner(
      async () => {
        const app = await client.fileTrees.create({
          type: "airapp",
          slug: "cov-app",
          name: "App",
          mergeMode: "replace",
          files: [
            {
              path: "airapp.json",
              content: JSON.stringify({ requiredEngine: "site", site: { entry: "worker.js" } }),
            },
            {
              path: "worker.js",
              content: "export default { fetch() { return new Response('') } }",
            },
          ],
          autoMerge: true,
        });
        if (!("node" in app) || !app.node) throw new Error("expected an app");
        const site = { nodeId: app.node.id };
        await client.nodes.updateSettings({ ...site, settings: { airappEngine: "site" } });
        await client.airapps.siteSaveEnvironment({
          ...site,
          bindings: [{ envName: "MAIL_TOKEN", vaultItemId: "vlt_mail" }],
        });
        await client.airapps.siteDeployPreview(site);
        await client.airapps.siteGoLive(site);
        await client.airapps.siteRollback({ ...site, version: "a".repeat(64) });
        await client.airapps.siteSetAddress({ ...site, slug: "haoke" });
        await client.airapps.siteClearAddress(site);
        const domain = { ...site, hostname: "www.example.com" };
        await client.airapps.siteBindDomain(domain);
        await client.airapps.siteSetPrimaryDomain(domain);
        await client.airapps.siteUnbindDomain(domain);
        await client.airapps.siteUnpublish(site);
        await client.airapps.siteRepublish(site);
      },
      { airAppSiteHost: siteHost },
    );
  });

  it("agents", () =>
    owner(async () => {
      const { conversationId } = await client.agents.ask({
        agentSlug: host.session.slug,
        prompt: "What is new?",
      });
      await client.agents.stop({ conversationId });
      const db = await getDb();
      await db.insert(busabaseAgentSessions).values({
        id: "ags_old",
        spaceId: SPACE,
        actorId: OWNER,
        slug: host.session.slug,
        agentName: host.session.agentName,
        transport: "local-subprocess",
        status: "ended",
      });
      await client.agents.deleteHistory({ slug: host.session.slug });
      const slug = await saveBudaConnection({
        kind: "api-token",
        endpoint: "wss://buda.im/api/acp?agentId=agt_1",
        accessToken: "token",
        agentId: "agt_1",
        agentName: "Buda",
      });
      await client.agents.connections.rename({ slug, name: "Research" });
      await client.agents.disconnect({ slug });
    }));

  it("the agents on a person's computer", () =>
    owner(
      async () => {
        const computerId = "lac_1";
        const { slug } = await client.agents.computers.addAgent({ computerId, agentSlug: "codex" });
        await client.agents.disconnect({ slug });
        await client.agents.computers.disconnect({ computerId });
      },
      { computerAgents: fakeComputerAgents() },
    ));

  it("a restore", async () => {
    const { rows } = await owner(() => client.dump.exportTables({ table: "nodes" }));
    const restored = { ...rows.find((row) => row.id === folder), id: "nod_restored" };
    await owner(
      async () => {
        const { sessionId } = await client.dump.importBegin({ sourceSpaceId: SPACE });
        await client.dump.importTables({ sessionId, table: "nodes", rows: [restored] });
        await client.dump.importCommit({ sessionId });
      },
      { spaceId: "coverage-restored" },
    );
  });

  describe("compared with what PROCEDURE_ACTIVITY promises", () => {
    const promised = Object.entries(PROCEDURE_ACTIVITY).flatMap(([procedure, entry]) =>
      "records" in entry ? [{ procedure, actions: entry.records }] : [],
    );
    it("every procedure writes all it promises", () => {
      const missing = promised
        .filter(({ procedure }) => !(procedure in PROVEN_ELSEWHERE))
        .flatMap(({ procedure, actions }) =>
          actions
            .filter((action) => !written.get(procedure)?.has(action))
            .map((action) => `${procedure} → ${action}`),
        );
      expect(missing).toEqual([]);
    });

    it("no call wrote anything that is not promised", () => {
      const surprises = [...written].flatMap(([procedure, actions]) => {
        const entry = PROCEDURE_ACTIVITY[procedure];
        const allowed: readonly string[] = entry && "records" in entry ? entry.records : [];
        return [...actions]
          .filter((action) => !allowed.includes(action))
          .map((action) => `${procedure} → ${action}`);
      });
      expect(surprises).toEqual([]);
    });

    it.each(Object.entries(PROVEN_ELSEWHERE))("%s is proven by %s", async (procedure, file) => {
      const source = await readFile(path.resolve(__dirname, "..", file), "utf8");
      const entry = PROCEDURE_ACTIVITY[procedure];
      const actions = entry && "records" in entry ? entry.records : [];
      expect(actions.filter((action) => !source.includes(`"${action}"`))).toEqual([]);
      expect(written.has(procedure), "it is called here now: remove it from the list").toBe(false);
    });
  });
});
