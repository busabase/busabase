import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAgentTurnFailure } from "@acprouter/contract/types/agent-turn-failure";
import * as acp from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BridgeAgentDeps, type BridgeAgentHandle, createBridgeAgentApp } from "./bridge-agent";
import { listProcesses } from "./turn-process-reaper";

/**
 * How many agent processes a bridge leaves running over a conversation's
 * life. Real child processes (`fake-stdio-agent.mjs`, each starting a
 * long-lived `sleep` of its own the way `npx` → adapter → the agent's server
 * does), counted in the real process table below this test process: the bug
 * these guard against was a computer collecting one agent per conversation
 * ever opened, still running after the space that used them was deleted.
 */

const FIXTURE_PATH = fileURLToPath(new URL("./__fixtures__/fake-stdio-agent.mjs", import.meta.url));
const FAKE_SLUG = "fake-stdio-agent";

const initialize: acp.InitializeRequest = {
  protocolVersion: acp.PROTOCOL_VERSION,
  clientCapabilities: {},
};

/**
 * Every running process on this computer. Not only those below this test
 * process: a child whose parent was killed is re-parented elsewhere, and it is
 * exactly such an orphan that must be counted.
 */
async function runningPids(): Promise<Set<number>> {
  return new Set(
    (await listProcesses()).filter((entry) => !entry.zombie).map((entry) => entry.pid),
  );
}

function events(dir: string): { method: string; pid: number; params?: Record<string, unknown> }[] {
  const path = join(dir, ".fake-stdio-events.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

/** Events of every agent the bridge started, in `dir` and its session folders. */
function allEvents(dir: string) {
  return [
    ...events(dir),
    ...readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => events(join(dir, entry.name))),
  ];
}

/** Agents this test started, and the long-lived children they started, still running. */
async function countAgentTrees(dir: string) {
  const live = await runningPids();
  const recorded = allEvents(dir);
  return {
    agents: recorded.filter((event) => event.method === "spawn" && live.has(event.pid)).length,
    grandchildren: recorded.filter(
      (event) => event.method === "grandchild" && live.has(Number(event.params?.grandchildPid)),
    ).length,
  };
}

describe("bridge agent processes stay bounded", () => {
  let root: string;
  let bridge: BridgeAgentHandle | null = null;
  let router: acp.ClientConnection | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "acprouter-bridge-lifecycle-"));
    vi.stubEnv("HOME", root);
    vi.stubEnv("XDG_CONFIG_HOME", root);
    vi.stubEnv("XDG_CACHE_HOME", root);
  });

  afterEach(async () => {
    await bridge?.disposeAllSessions();
    // Never leave a test's own processes running, even when a check failed.
    for (const event of allEvents(root)) {
      const pid = event.method === "grandchild" ? Number(event.params?.grandchildPid) : event.pid;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    router?.close();
    bridge = null;
    router = null;
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  async function start(options: Partial<BridgeAgentDeps> = {}) {
    bridge = createBridgeAgentApp({
      dir: root,
      registrySlug: FAKE_SLUG,
      resolveDistribution: (slug) =>
        slug === FAKE_SLUG
          ? {
              command: process.execPath,
              args: [FIXTURE_PATH, "--unique-sessions", "--grandchild"],
            }
          : null,
      ...options,
    });
    let connected: acp.ClientConnection | undefined;
    bridge.app.connect(
      acp
        .client({ name: "lifecycle-test-router" })
        .onConnect((connection) => {
          connected = connection;
        })
        .onRequest(acp.methods.client.session.requestPermission, (ctx) => ({
          outcome: { outcome: "selected", optionId: ctx.params.options[0]?.optionId ?? "allow" },
        })),
    );
    if (!connected) throw new Error("Router did not connect");
    router = connected;
    const initialized = await connected.agent.request(acp.methods.agent.initialize, initialize);
    return { router: connected, bridge, initialized };
  }

  const open = (connection: acp.ClientConnection, meta?: Record<string, unknown>) =>
    connection.agent.request(acp.methods.agent.session.new, {
      cwd: "/ignored",
      mcpServers: [],
      ...(meta ? { _meta: meta } : {}),
    });
  const prompt = (connection: acp.ClientConnection, sessionId: string, text = "hello") =>
    connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text }],
    });
  const alive = async (pid: unknown) => (await runningPids()).has(Number(pid));
  const load = (
    connection: acp.ClientConnection,
    sessionId: string,
    meta?: Record<string, unknown>,
  ) =>
    connection.agent.request(acp.methods.agent.session.load, {
      sessionId,
      cwd: "/ignored",
      mcpServers: [],
      ...(meta ? { _meta: meta } : {}),
    });

  it("starts nothing while the agent is still downloading, then works on the next try", async () => {
    let downloaded = false;
    const waitForDownload = vi.fn(async () => downloaded);
    const { router } = await start({ waitForDownload });
    const hint = { firstDownloadWaitMs: 15_000 };
    await expect(open(router, hint)).rejects.toMatchObject({
      data: { reason: "agent_downloading" },
    });
    expect(allEvents(root)).toHaveLength(0);
    downloaded = true;
    expect((await open(router, hint)).sessionId).toBeTruthy();
    expect(waitForDownload).toHaveBeenLastCalledWith(expect.anything(), 15_000);
    // A caller that did not ask for a limit simply waits for the agent to start.
    downloaded = false;
    expect((await open(router)).sessionId).toBeTruthy();
    expect(waitForDownload).toHaveBeenCalledTimes(2);
  });

  it("marks an error the agent answered with, but not an agent that died mid-turn", async () => {
    const { router } = await start();
    const { sessionId } = await open(router);
    await expect(prompt(router, sessionId, "usage-limit")).rejects.toMatchObject({
      code: -32003,
      data: { poolId: "p", agentTurnFailure: "usage_limit" },
    });
    // The conversation is still usable after a known failure.
    await expect(prompt(router, sessionId)).resolves.toMatchObject({ stopReason: "end_turn" });
    const died = await prompt(router, sessionId, "crash").catch((error: unknown) => error);
    expect(died).toBeInstanceOf(Error);
    expect(readAgentTurnFailure(died)).toBeNull();
  });

  it("reuses a live process on load, keeps one per conversation when moved, and ends it on session/close", async () => {
    const folders = new Map<string, string>();
    const { router, bridge, initialized } = await start({
      resolveSessionDir: async (params) => {
        const folder = params._meta?.folder;
        if (typeof folder !== "string") return undefined;
        const dir = folders.get(folder) ?? join(root, folder);
        mkdirSync(dir, { recursive: true });
        folders.set(folder, dir);
        return dir;
      },
    });
    expect(initialized.agentCapabilities?.sessionCapabilities?.close).toEqual({});

    const a = await open(router);
    const b = await open(router);
    const c = await open(router);
    expect(bridge.liveSessionCount()).toBe(3);
    expect(await countAgentTrees(root)).toEqual({ agents: 3, grandchildren: 3 });

    // Every Buda turn and settings refresh starts with session/load: it must
    // reuse the live process, never start another.
    for (let i = 0; i < 3; i += 1) await load(router, a.sessionId);
    expect(await countAgentTrees(root)).toEqual({ agents: 3, grandchildren: 3 });

    // Moving a conversation replaces its process; it does not add one.
    await load(router, b.sessionId, { folder: "moved" });
    expect(bridge.liveSessionCount()).toBe(3);
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 3, grandchildren: 3 });

    await router.agent.request(acp.methods.agent.session.close, { sessionId: c.sessionId });
    expect(bridge.liveSessionCount()).toBe(2);
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 2, grandchildren: 2 });
    // Closing again (or an id the bridge never had) is a no-op.
    await router.agent.request(acp.methods.agent.session.close, { sessionId: c.sessionId });
  });

  it("ends a process nobody used for the idle timeout, children included, and restores the conversation on its next load", async () => {
    const { router, bridge } = await start({ idleTimeoutMs: 400, blankIdleTimeoutMs: 2_500 });
    const a = await open(router);
    await prompt(router, a.sessionId);
    const blank = await open(router);
    expect(await countAgentTrees(root)).toEqual({ agents: 2, grandchildren: 2 });

    // The conversation that had a turn goes first...
    await expect
      .poll(() => countAgentTrees(root), { timeout: 2_000 })
      .toEqual({ agents: 1, grandchildren: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1_000)); // well past the 400 ms
    expect(await alive(blank._meta?.childPid)).toBe(true);
    // ...a blank one (it could not be loaded again) only after its longer wait.
    await expect
      .poll(() => countAgentTrees(root), { timeout: 5_000 })
      .toEqual({ agents: 0, grandchildren: 0 });
    expect(bridge.liveSessionCount()).toBe(0);

    const restored = await load(router, a.sessionId);
    expect(restored._meta?.childPid).toBeTypeOf("number");
    expect(await countAgentTrees(root)).toEqual({ agents: 1, grandchildren: 1 });
    const loads = allEvents(root).filter((event) => event.method === "session/load");
    expect(loads.at(-1)?.params?.sessionId).toBe(a.sessionId);
    expect((await prompt(router, a.sessionId)).stopReason).toBe("end_turn");
  });

  it("does not end a conversation that is still being used (every turn and refresh starts with a load)", async () => {
    const { router } = await start({ idleTimeoutMs: 600 });
    const a = await open(router);
    await prompt(router, a.sessionId);
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await load(router, a.sessionId);
    }
    expect(await alive(a._meta?.childPid)).toBe(true);
    await expect.poll(() => alive(a._meta?.childPid), { timeout: 3_000 }).toBe(false);
  });

  it("never ends a process while its turn is still running, however long it takes", async () => {
    const { router, bridge } = await start({ idleTimeoutMs: 300 });
    const a = await open(router);
    const turn = router.agent.request(acp.methods.agent.session.prompt, {
      sessionId: a.sessionId,
      prompt: [{ type: "text", text: "background-shell-then-wait" }],
    });
    await expect.poll(() => events(root).some((event) => event.method === "tool-shell")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(bridge.liveSessionCount()).toBe(1);
    expect((await countAgentTrees(root)).agents).toBe(1);

    await router.agent.notify(acp.methods.agent.session.cancel, { sessionId: a.sessionId });
    expect((await turn).stopReason).toBe("cancelled");
    await expect.poll(() => countAgentTrees(root), { timeout: 5_000 }).toMatchObject({ agents: 0 });
  });

  it("keeps at most maxLiveSessions processes, ending a saved conversation before a blank one, least recently used first", async () => {
    const { router, bridge } = await start({ maxLiveSessions: 2 });
    const blank = await open(router);
    const a = await open(router);
    await prompt(router, a.sessionId); // a is saved, and more recent than blank
    await open(router);
    expect(bridge.liveSessionCount()).toBe(2);
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 2, grandchildren: 2 });
    // a went (it can be loaded again); the blank one, which could not, stayed.
    await expect.poll(() => alive(a._meta?.childPid)).toBe(false);
    expect(await alive(blank._meta?.childPid)).toBe(true);

    const spawnsBefore = allEvents(root).filter((event) => event.method === "spawn").length;
    await load(router, a.sessionId);
    expect(allEvents(root).filter((event) => event.method === "spawn")).toHaveLength(
      spawnsBefore + 1,
    );
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 2, grandchildren: 2 });

    // Only blank ones left to choose from: the limit still holds.
    const c = await open(router);
    await open(router);
    expect(bridge.liveSessionCount()).toBe(2);
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 2, grandchildren: 2 });
    expect(await alive(c._meta?.childPid)).toBe(true);
  });

  it("ends every process tree when access ends, and can still restore a conversation afterwards", async () => {
    const { router, bridge } = await start();
    const a = await open(router);
    await open(router);
    await open(router);
    expect(await countAgentTrees(root)).toEqual({ agents: 3, grandchildren: 3 });

    expect(await bridge.closeAllSessions()).toBe(3);
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 0, grandchildren: 0 });

    await load(router, a.sessionId);
    expect(await countAgentTrees(root)).toEqual({ agents: 1, grandchildren: 1 });
  });

  it("leaves no grandchild behind on shutdown", async () => {
    const { router, bridge } = await start();
    await open(router);
    await open(router);
    expect(await countAgentTrees(root)).toEqual({ agents: 2, grandchildren: 2 });
    await bridge.disposeAllSessions();
    await expect.poll(() => countAgentTrees(root)).toEqual({ agents: 0, grandchildren: 0 });
  });
});
