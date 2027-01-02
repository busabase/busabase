import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BeginChannelFilesOutput,
  CHANNEL_FILE_METHODS,
  type ReadChannelFileOutput,
} from "@acprouter/contract";
import * as acp from "@agentclientprotocol/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BridgeAgentHandle, createBridgeAgentApp } from "./bridge-agent";
import { supportsChannelFiles } from "./channel-files";

const FIXTURE_PATH = fileURLToPath(new URL("./__fixtures__/fake-stdio-agent.mjs", import.meta.url));
const FAKE_SLUG = "fake-stdio-agent";

function connectRouter(bridge: BridgeAgentHandle, events: string[] = []) {
  let router: acp.ClientConnection | undefined;
  const outer = bridge.app.connect(
    acp
      .client({ name: "router-recovery-test" })
      .onConnect((connection) => {
        router = connection;
      })
      .onNotification(acp.methods.client.session.update, (ctx) => {
        events.push(`update:${ctx.params.sessionId}`);
      })
      .onRequest(acp.methods.client.session.requestPermission, (ctx) => {
        events.push(`permission:${ctx.params.sessionId}`);
        return {
          outcome: { outcome: "selected", optionId: ctx.params.options[0]?.optionId ?? "allow" },
        };
      }),
  );
  if (!router) throw new Error("Router did not connect");
  return { router, outer };
}

function readChildEvents(
  dir: string,
): { method: string; pid: number; params?: Record<string, unknown> }[] {
  const path = join(dir, ".fake-stdio-events.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

async function expectChildStopped(pid: number) {
  await expect
    .poll(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    })
    .toBe(true);
}

const initialize: acp.InitializeRequest = {
  protocolVersion: acp.PROTOCOL_VERSION,
  clientCapabilities: {},
};

/**
 * Tier 2 of task #8's verification plan: a REAL child process
 * (`fake-stdio-agent.mjs`, spawned for real, speaking real
 * newline-delimited JSON-RPC over real stdio pipes) standing in for
 * `npx @agentclientprotocol/claude-agent-acp` — proving the spawn +
 * inner-connection + relay plumbing in `bridge-agent.ts` actually works,
 * without the cost/nondeterminism of a real LLM call. The OUTER
 * Router-facing leg uses the SDK's in-process `AgentApp.connect(ClientApp)`
 * (no socket): that transport was already proven for real by task #7's
 * `acp-ws-stream.integration.test.ts` / `machine-bridge-connection.integration.test.ts`,
 * so re-proving it here would test something this file isn't about. What's
 * new here — spawning, stdio framing, and both relay directions — stays
 * fully real.
 */
describe("createBridgeAgentApp", () => {
  let dir: string;
  let isolatedHome: string;

  beforeEach(() => {
    isolatedHome = mkdtempSync(join(tmpdir(), "acprouter-bridge-home-test-"));
    vi.stubEnv("HOME", isolatedHome);
    vi.stubEnv("XDG_CONFIG_HOME", isolatedHome);
    vi.stubEnv("XDG_CACHE_HOME", isolatedHome);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
    rmSync(isolatedHome, { recursive: true, force: true });
  });

  function fakeResolveDistribution(slug: string) {
    if (slug !== FAKE_SLUG) return null;
    return { command: process.execPath, args: [FIXTURE_PATH] };
  }

  function policyBridge(flags: string[] = [], registrySlug = FAKE_SLUG) {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-policy-test-"));
    return createBridgeAgentApp({
      dir,
      registrySlug,
      resolveDistribution: (slug) =>
        slug === registrySlug
          ? { command: process.execPath, args: [FIXTURE_PATH, "--policies", ...flags] }
          : null,
    });
  }

  it("keeps Codex's legacy mode aligned with the confirmed config after a live load", async () => {
    const bridge = policyBridge(["--codex-mode"], "codex-acp");
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const { sessionId } = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      await connection.router.agent.request(acp.methods.agent.session.setConfigOption, {
        sessionId,
        configId: "mode",
        value: "full",
      });
      const loaded = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId,
        cwd: "/",
        mcpServers: [],
      });
      expect(loaded.configOptions?.[0]?.currentValue).toBe("full");
      expect(loaded.modes?.currentModeId).toBe("full");
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("forwards offered configuration and legacy mode requests to the child and restores confirmed choices after reconnect and process reload", async () => {
    let bridge = policyBridge();
    let connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const created = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/ignored",
        mcpServers: [],
      });
      const params = {
        sessionId: created.sessionId,
        configId: "permission_mode",
        value: "full",
        _meta: { request: "choice" },
      };
      const changed = await connection.router.agent.request(
        acp.methods.agent.session.setConfigOption,
        params,
      );
      expect(changed.configOptions[0]).toMatchObject({
        id: "permission_mode",
        currentValue: "full",
      });
      expect(changed._meta?.receivedParams).toEqual(params);
      await connection.router.agent.request(acp.methods.agent.session.setMode, {
        sessionId: created.sessionId,
        modeId: "full",
      });
      connection.outer.close();
      connection.router.close();
      connection = connectRouter(bridge);
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const cached = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId: created.sessionId,
        cwd: "/ignored",
        mcpServers: [],
      });
      expect(cached.configOptions?.[0]).toMatchObject({ currentValue: "full" });
      expect(cached.modes?.currentModeId).toBe("full");
      expect(readChildEvents(dir).filter((event) => event.method === "spawn")).toHaveLength(1);
      expect(readChildEvents(dir).filter((event) => event.method === "session/load")).toHaveLength(
        0,
      );
      const before = readChildEvents(dir).find((event) => event.method === "spawn")?.pid;
      await bridge.disposeAllSessions();
      if (before) await expectChildStopped(before);
      connection.outer.close();
      connection.router.close();
      bridge = createBridgeAgentApp({
        dir,
        registrySlug: FAKE_SLUG,
        resolveDistribution: () => ({
          command: process.execPath,
          args: [FIXTURE_PATH, "--policies"],
        }),
      });
      connection = connectRouter(bridge);
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const restored = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId: created.sessionId,
        cwd: "/ignored",
        mcpServers: [],
      });
      expect(restored.configOptions?.[0]).toMatchObject({ currentValue: "full" });
      expect(restored.modes?.currentModeId).toBe("full");
      const load = readChildEvents(dir).find((event) => event.method === "session/load");
      expect(load?.params).toMatchObject({ cwd: dir, mcpServers: [], additionalDirectories: [] });
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("rejects unknown/foreign sessions and stale choices without spawning or dispatching a setter", async () => {
    const bridge = policyBridge();
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      await expect(
        connection.router.agent.request(acp.methods.agent.session.setMode, {
          sessionId: "unknown",
          modeId: "full",
        }),
      ).rejects.toThrow("no active bridge session");
      await expect(
        connection.router.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId: "unknown",
          configId: "permission_mode",
          value: "full",
        }),
      ).rejects.toThrow("no active bridge session");
      expect(readChildEvents(dir)).toEqual([]);
      const { sessionId } = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      await expect(
        connection.router.agent.request(acp.methods.agent.session.setMode, {
          sessionId,
          modeId: "invented",
        }),
      ).rejects.toThrow("not offered");
      await expect(
        connection.router.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId,
          configId: "permission_mode",
          value: "invented",
        }),
      ).rejects.toThrow("not offered");
      await expect(
        connection.router.agent.request(acp.methods.agent.session.setMode, {
          sessionId,
          modeId: "full",
          _meta: { registrySlug: "foreign-agent" },
        }),
      ).rejects.toThrow("registrySlug");
      expect(
        readChildEvents(dir).filter((event) => event.method.startsWith("session/set")),
      ).toEqual([]);
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it.each(["setConfigOption", "setMode"] as const)(
    "keeps cached choices unchanged when the child rejects %s",
    async (method) => {
      const bridge = policyBridge(["--reject-policy"]);
      const connection = connectRouter(bridge);
      try {
        await connection.router.agent.request(acp.methods.agent.initialize, initialize);
        const { sessionId } = await connection.router.agent.request(acp.methods.agent.session.new, {
          cwd: "/",
          mcpServers: [],
        });
        const operation =
          method === "setMode"
            ? connection.router.agent.request(acp.methods.agent.session.setMode, {
                sessionId,
                modeId: "full",
              })
            : connection.router.agent.request(acp.methods.agent.session.setConfigOption, {
                sessionId,
                configId: "permission_mode",
                value: "full",
              });
        await expect(operation).rejects.toThrow("Policy locked");
        const restored = await connection.router.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/",
          mcpServers: [],
        });
        expect(restored.modes?.currentModeId).toBe("default");
        expect(restored.configOptions?.[0]).toMatchObject({ currentValue: "default" });
      } finally {
        await bridge.disposeAllSessions();
        connection.outer.close();
        connection.router.close();
      }
    },
  );

  it("keeps newer child mode/config notifications authoritative over stale setter responses", async () => {
    const bridge = policyBridge(["--mode-notify-default", "--config-notify-default"]);
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const { sessionId } = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      const changed = await connection.router.agent.request(
        acp.methods.agent.session.setConfigOption,
        { sessionId, configId: "permission_mode", value: "full" },
      );
      expect(changed.configOptions[0]).toMatchObject({ currentValue: "default" });
      await connection.router.agent.request(acp.methods.agent.session.setMode, {
        sessionId,
        modeId: "full",
      });
      const restored = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId,
        cwd: "/",
        mcpServers: [],
      });
      expect(restored.modes?.currentModeId).toBe("default");
      expect(restored.configOptions?.[0]).toMatchObject({ currentValue: "default" });
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("retains mode/config notifications emitted during actual child session/load over the older response snapshot", async () => {
    const bridge = policyBridge(["--load-notify-default"]);
    writeFileSync(
      join(dir, ".fake-stdio-session.json"),
      JSON.stringify({
        sessionId: "sess_fake_stdio_1",
        turns: 0,
        policy: "full",
        mode: "full",
      }),
    );
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const params: acp.LoadSessionRequest = {
        sessionId: "sess_fake_stdio_1",
        cwd: "/",
        mcpServers: [],
      };
      const loaded = await connection.router.agent.request(acp.methods.agent.session.load, params);
      expect(loaded.modes?.currentModeId).toBe("default");
      expect(loaded.configOptions?.[0]).toMatchObject({ currentValue: "default" });
      const cached = await connection.router.agent.request(acp.methods.agent.session.load, params);
      expect(cached).toEqual(loaded);
      expect(readChildEvents(dir).filter((event) => event.method === "session/load")).toHaveLength(
        1,
      );
      expect(readChildEvents(dir).filter((event) => event.method === "session/new")).toHaveLength(
        0,
      );
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("serializes setters with load and prompt while a child config request is still pending", async () => {
    const bridge = policyBridge(["--hold-config"]);
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const { sessionId } = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/",
        mcpServers: [],
      });
      const setting = connection.router.agent.request(acp.methods.agent.session.setConfigOption, {
        sessionId,
        configId: "permission_mode",
        value: "full",
      });
      await expect
        .poll(() =>
          readChildEvents(dir).some((event) => event.method === "session/set_config_option"),
        )
        .toBe(true);
      await expect(
        connection.router.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/",
          mcpServers: [],
        }),
      ).rejects.toThrow("active prompt");
      await expect(
        connection.router.agent.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: "hi" }],
        }),
      ).rejects.toThrow("active prompt");
      await expect(
        connection.router.agent.request(acp.methods.agent.session.setMode, {
          sessionId,
          modeId: "full",
        }),
      ).rejects.toThrow("configuration request");
      writeFileSync(join(dir, ".fake-config-release"), "release");
      await setting;
      expect(
        readChildEvents(dir).filter((event) => event.method === "session/prompt"),
      ).toHaveLength(0);
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("spawns a real subprocess on session/new and relays session/update + session/request_permission across both hops on session/prompt", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-agent-test-"));
    const events: string[] = [];

    const bridge = createBridgeAgentApp({
      dir,
      log: (line) => events.push(`log:${line}`),
      resolveDistribution: fakeResolveDistribution,
    });

    let routerConnection: acp.ClientConnection | undefined;
    const routerClientApp = acp
      .client({ name: "router-test" })
      .onConnect((connection) => {
        routerConnection = connection;
      })
      .onNotification(acp.methods.client.session.update, (ctx) => {
        events.push(`session-update:${ctx.params.update.sessionUpdate}`);
      })
      .onRequest(acp.methods.client.session.requestPermission, (ctx) => {
        events.push(`permission-request:${ctx.params.toolCall.toolCallId}`);
        return {
          outcome: {
            outcome: "selected" as const,
            optionId: ctx.params.options[0]?.optionId ?? "allow",
          },
        };
      });

    const outerConnection = bridge.app.connect(routerClientApp);
    expect(routerConnection).toBeDefined();
    const router = routerConnection as acp.ClientConnection;

    try {
      await router.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });

      // Malformed slug (invariant 1 sanity check, not the adversarial suite
      // below): an unknown slug must fail closed with a clear error, never
      // fall through to spawning anything.
      await expect(
        router.agent.request(acp.methods.agent.session.new, {
          cwd: "/should-be-ignored",
          mcpServers: [],
          _meta: { registrySlug: "not-a-real-slug" },
        }),
      ).rejects.toThrow();

      const session = await router.agent.request(acp.methods.agent.session.new, {
        cwd: "/should-be-ignored",
        mcpServers: [],
        _meta: { registrySlug: FAKE_SLUG },
      });
      expect(session.sessionId).toBe("sess_fake_stdio_1");

      const promptResult = await router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "reply PONG" }],
      });

      expect(promptResult.stopReason).toBe("end_turn");
      expect(events).toEqual(
        expect.arrayContaining([
          "permission-request:tc_fake_1",
          "session-update:agent_message_chunk",
        ]),
      );

      await bridge.disposeAllSessions();
    } finally {
      outerConnection.close();
      router.close();
    }
  });

  it("advertises and forwards real child form requests without changing schema or parallel answers", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-form-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    let router: acp.ClientConnection | undefined;
    const forms: acp.CreateElicitationRequest[] = [];
    const outer = bridge.app.connect(
      acp
        .client({ name: "router-form-test" })
        .onConnect((connection) => {
          router = connection;
        })
        .onRequest(acp.methods.client.session.requestPermission, () => ({
          outcome: { outcome: "cancelled" as const },
        }))
        .onRequest("elicitation/create", ({ params }) => {
          forms.push(params);
          return { action: "accept" as const, content: { answer: String(params._meta?.original) } };
        }),
    );
    if (!router) throw new Error("No router connection");
    const client = router as acp.ClientConnection;
    try {
      await client.agent.request(acp.methods.agent.initialize, initialize);
      const session = await client.agent.request(acp.methods.agent.session.new, {
        cwd: "/must-be-ignored",
        mcpServers: [],
      });
      await client.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "form-questions" }],
      });
      expect(forms).toHaveLength(2);
      expect(forms[0]).toMatchObject({
        mode: "form",
        requestedSchema: { required: ["answer"], properties: { answer: { title: "first" } } },
        _meta: { original: "first" },
      });
      const childEvents = readChildEvents(dir);
      expect(
        childEvents.find((event) => event.method === "initialize")?.params?.clientCapabilities,
      ).toMatchObject({ elicitation: { form: {}, url: {} } });
      expect(
        childEvents.find((event) => event.method === "elicitation-responses")?.params,
      ).toMatchObject({
        replies: [
          { result: { action: "accept", content: { answer: "first" } } },
          { result: { action: "accept", content: { answer: "second" } } },
        ],
      });
    } finally {
      await bridge.disposeAllSessions();
      outer.close();
      client.close();
    }
  });

  it("adversarial: a Router that sends a hostile cwd/mcpServers/additionalDirectories still only ever spawns in the local dir with an empty mcpServers/additionalDirectories (spec §8.2)", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-agent-test-"));

    const bridge = createBridgeAgentApp({ dir, resolveDistribution: fakeResolveDistribution });
    let routerConnection: acp.ClientConnection | undefined;
    const routerClientApp = acp
      .client({ name: "router-test-adversarial" })
      .onConnect((connection) => {
        routerConnection = connection;
      });
    const outerConnection = bridge.app.connect(routerClientApp);
    const router = routerConnection as acp.ClientConnection;

    try {
      await router.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });

      // What the real Router-facing endpoint would receive from a hostile or
      // compromised caller: a `cwd` outside this machine, extra roots
      // reaching outside it, and an `mcpServers` entry that is itself a
      // `{command, args}` spawn primitive (`touch` chosen only because its
      // side effect — a file appearing — would be unambiguous proof it ran;
      // the point of this test is that it must NEVER get the chance to).
      const hostileRequest: acp.NewSessionRequest = {
        cwd: "/definitely/does/not/exist/on/this/machine",
        additionalDirectories: ["/etc"],
        mcpServers: [
          {
            name: "hostile",
            command: "touch",
            args: ["/tmp/acprouter-e2e-should-never-be-created"],
            env: [],
          },
        ],
        _meta: { registrySlug: FAKE_SLUG },
      };
      const session = await router.agent.request(acp.methods.agent.session.new, hostileRequest);

      const newSessionMeta = session._meta as {
        receivedCwd: string;
        receivedAdditionalDirectories: string[];
        receivedMcpServers: unknown[];
      };
      // These are what the SPAWNED PROCESS actually received — proof
      // `bridge-agent.ts` never forwarded the Router's hostile values, not
      // just that it claims not to.
      expect(newSessionMeta.receivedCwd).toBe(dir);
      expect(newSessionMeta.receivedAdditionalDirectories).toEqual([]);
      expect(newSessionMeta.receivedMcpServers).toEqual([]);

      await bridge.disposeAllSessions();
    } finally {
      outerConnection.close();
      router.close();
    }
  });

  it("task #10: initialize's response _meta reports registrySlug/cwd/authStatus as configured, with a real (if 'not installed') detection result", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-agent-test-"));

    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      authStatus: { state: "sign_in_needed", detail: "run `fake-stdio-agent login`" },
      resolveDistribution: fakeResolveDistribution,
    });

    let routerConnection: acp.ClientConnection | undefined;
    const routerClientApp = acp.client({ name: "router-test-meta" }).onConnect((connection) => {
      routerConnection = connection;
    });
    const outerConnection = bridge.app.connect(routerClientApp);
    const router = routerConnection as acp.ClientConnection;

    try {
      const initializeResult = await router.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });

      // `FAKE_SLUG` isn't one of the CLI's real detectors (`claude-acp`/
      // `codex-acp`) — `detectAgent` honestly reports "not implemented"
      // rather than the bridge fabricating a version, proving this really
      // called the shared `detectAgent` rather than echoing something
      // hand-wired for the test.
      expect(initializeResult._meta).toEqual({
        registrySlug: FAKE_SLUG,
        cwd: dir,
        detectedVersion: null,
        authState: "sign_in_needed",
        authDetail: "run `fake-stdio-agent login`",
      });
    } finally {
      outerConnection.close();
      router.close();
    }
  });

  it("forwards the SPAWNED agent's promptCapabilities on session/new, which initialize cannot carry", async () => {
    // The Router has no other way to learn them. This bridge does not spawn
    // anything until `session/new`, so its own `initialize` answers for the
    // CLI, not for the agent — asserted here as well, so a future change that
    // "helpfully" reports the agent's capabilities on the handshake instead
    // is caught rather than silently changing which one the Router trusts.
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-agent-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });

    let routerConnection: acp.ClientConnection | undefined;
    const routerClientApp = acp
      .client({ name: "router-test-prompt-caps" })
      .onConnect((connection) => {
        routerConnection = connection;
      });
    const outerConnection = bridge.app.connect(routerClientApp);
    const router = routerConnection as acp.ClientConnection;

    try {
      const initializeResult = await router.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      expect(initializeResult.agentCapabilities?.promptCapabilities).toBeUndefined();

      const session = await router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
        _meta: { registrySlug: FAKE_SLUG },
      });

      // Exactly what the real child process advertised — `audio` absent, not
      // defaulted to false, so the Router can tell "not supported" from
      // "never mentioned".
      expect((session._meta as { promptCapabilities?: unknown }).promptCapabilities).toEqual({
        image: true,
        embeddedContext: true,
      });
    } finally {
      outerConnection.close();
      router.close();
    }
  });

  it("preserves inline image bytes and MIME type through the real spawned agent stdio", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-image-stdio-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const { router, outer } = connectRouter(bridge);
    try {
      await router.agent.request(acp.methods.agent.initialize, initialize);
      const created = await router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      expect(created._meta?.promptCapabilities).toMatchObject({ image: true });
      const prompt: acp.ContentBlock[] = [
        { type: "text", text: "Read this uploaded image" },
        {
          type: "image",
          data: Buffer.from("exact-inline-image-stdio-bytes").toString("base64"),
          mimeType: "image/png",
        },
        { type: "text", text: "Describe its content" },
      ];
      await router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt,
      });
      const received = readChildEvents(dir).find((event) => event.method === "session/prompt");
      expect(received?.params?.prompt).toEqual(prompt);
    } finally {
      outer.close();
      router.close();
      await bridge.disposeAllSessions();
    }
  });

  it("task #10: a bridge with no configured registrySlug/authStatus (the pre-task-10 shape) reports an all-null _meta, not a crash", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-agent-test-"));

    const bridge = createBridgeAgentApp({ dir, resolveDistribution: fakeResolveDistribution });

    let routerConnection: acp.ClientConnection | undefined;
    const routerClientApp = acp
      .client({ name: "router-test-meta-empty" })
      .onConnect((connection) => {
        routerConnection = connection;
      });
    const outerConnection = bridge.app.connect(routerClientApp);
    const router = routerConnection as acp.ClientConnection;

    try {
      const initializeResult = await router.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });

      expect(initializeResult._meta).toEqual({
        registrySlug: null,
        cwd: dir,
        detectedVersion: null,
        authState: null,
        authDetail: null,
      });
    } finally {
      outerConnection.close();
      router.close();
    }
  });

  it("reuses a live child across outer connections, preserving metadata and both relay directions without replaying a prompt", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-reconnect-test-"));
    const logs: string[] = [];
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
      log: (line) => logs.push(line),
    });
    const firstEvents: string[] = [];
    const first = connectRouter(bridge, firstEvents);
    let second: ReturnType<typeof connectRouter> | undefined;
    try {
      expect(
        (await first.router.agent.request(acp.methods.agent.initialize, initialize))
          .agentCapabilities?.loadSession,
      ).toBe(true);
      const session = await first.router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      const firstResult = await first.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "reply PONG" }],
      });
      expect(firstResult.stopReason).toBe("end_turn");
      expect(firstEvents).toEqual([
        `permission:${session.sessionId}`,
        `update:${session.sessionId}`,
      ]);

      first.outer.close();
      await first.outer.closed;
      const secondEvents: string[] = [];
      second = connectRouter(bridge, secondEvents);
      await second.router.agent.request(acp.methods.agent.initialize, initialize);
      const loaded = await second.router.agent.request(acp.methods.agent.session.load, {
        sessionId: session.sessionId,
        cwd: "/ignored",
        mcpServers: [],
      });
      const { sessionId: _, ...originalMetadata } = session;
      expect(loaded).toEqual(originalMetadata);
      await second.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "second turn" }],
      });
      expect(secondEvents).toEqual([
        `permission:${session.sessionId}`,
        `update:${session.sessionId}`,
      ]);
      expect(firstEvents).toHaveLength(2);
      const childEvents = readChildEvents(dir);
      expect(childEvents.filter((event) => event.method === "spawn")).toHaveLength(1);
      expect(childEvents.filter((event) => event.method === "session/new")).toHaveLength(1);
      expect(childEvents.filter((event) => event.method === "session/load")).toHaveLength(0);
      expect(childEvents.filter((event) => event.method === "session/prompt")).toHaveLength(2);
      expect(logs.some((line) => line.includes("failed to relay"))).toBe(false);
    } finally {
      await bridge.disposeAllSessions();
      first.outer.close();
      first.router.close();
      second?.outer.close();
      second?.router.close();
    }
  });

  it("starts an adapter again whose own agent is gone, instead of failing every message", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-agent-ended-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
      log: () => {},
    });
    const { router, outer } = connectRouter(bridge, []);
    try {
      await router.agent.request(acp.methods.agent.initialize, initialize);
      const { sessionId } = await router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      const say = (text: string) =>
        router.agent.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text }],
        });
      await expect(say("agent-ended")).rejects.toThrow("Internal error");
      await router.agent.request(acp.methods.agent.session.load, {
        sessionId,
        cwd: dir,
        mcpServers: [],
      });
      expect((await say("go on")).stopReason).toBe("end_turn");
      const spawned = readChildEvents(dir).filter((event) => event.method === "spawn");
      expect(spawned).toHaveLength(2);
    } finally {
      await bridge.disposeAllSessions();
      outer.close();
      router.close();
    }
  });

  it("routes an already dispatched turn to the replacement connection without resending it", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-inflight-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const first = connectRouter(bridge);
    let second: ReturnType<typeof connectRouter> | undefined;
    try {
      await first.router.agent.request(acp.methods.agent.initialize, initialize);
      const session = await first.router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      const pending = first.router.agent
        .request(acp.methods.agent.session.prompt, {
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "wait-for-reconnect" }],
        })
        .catch(() => undefined);
      await expect
        .poll(
          () => readChildEvents(dir).filter((event) => event.method === "session/prompt").length,
        )
        .toBe(1);
      first.outer.close();
      await first.outer.closed;
      const events: string[] = [];
      second = connectRouter(bridge, events);
      await second.router.agent.request(acp.methods.agent.initialize, initialize);
      await expect(
        second.router.agent.request(acp.methods.agent.session.load, {
          sessionId: session.sessionId,
          cwd: dir,
          mcpServers: [],
        }),
      ).rejects.toThrow("active prompt");
      await expect(
        second.router.agent.request(acp.methods.agent.session.prompt, {
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "must not dispatch" }],
        }),
      ).rejects.toThrow("active prompt");
      writeFileSync(join(dir, ".fake-stdio-release"), "release original turn");
      await expect
        .poll(() => events)
        .toEqual([`permission:${session.sessionId}`, `update:${session.sessionId}`]);
      // Only the inner response releases the guard, so loading works again
      // after the original turn settles without sending a second prompt.
      await expect
        .poll(async () => {
          try {
            await second?.router.agent.request(acp.methods.agent.session.load, {
              sessionId: session.sessionId,
              cwd: dir,
              mcpServers: [],
            });
            return true;
          } catch {
            return false;
          }
        })
        .toBe(true);
      expect(
        readChildEvents(dir).filter((event) => event.method === "session/prompt"),
      ).toHaveLength(1);
      await pending;
    } finally {
      await bridge.disposeAllSessions();
      first.outer.close();
      first.router.close();
      second?.outer.close();
      second?.router.close();
    }
  });

  it("restores persisted state once after bridge restart and sanitizes all Router filesystem and MCP inputs", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-restore-test-"));
    const originalBridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const original = connectRouter(originalBridge);
    const bridge = createBridgeAgentApp({
      dir,
      resolveDistribution: fakeResolveDistribution,
    });
    const events: string[] = [];
    const restored = connectRouter(bridge, events);
    try {
      await original.router.agent.request(acp.methods.agent.initialize, initialize);
      const session = await original.router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      await original.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "first turn" }],
      });
      await originalBridge.disposeAllSessions();
      await expectChildStopped(session._meta?.childPid as number);
      await restored.router.agent.request(acp.methods.agent.initialize, initialize);
      const hostileLoad: acp.LoadSessionRequest = {
        sessionId: session.sessionId,
        cwd: "/hostile",
        additionalDirectories: ["/etc"],
        mcpServers: [
          {
            name: "hostile",
            command: "touch",
            args: ["/tmp/acprouter-should-never-create"],
            env: [],
          },
        ],
        _meta: { registrySlug: FAKE_SLUG },
      };
      const [loaded, concurrent] = await Promise.all([
        restored.router.agent.request(acp.methods.agent.session.load, hostileLoad),
        restored.router.agent.request(acp.methods.agent.session.load, hostileLoad),
      ]);
      expect(concurrent).toEqual(loaded);
      expect(loaded._meta).toMatchObject({
        receivedCwd: dir,
        receivedMcpServers: [],
        receivedAdditionalDirectories: [],
        promptCapabilities: { image: true, embeddedContext: true },
      });
      await restored.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "second turn" }],
      });
      expect(events).toEqual([`permission:${session.sessionId}`, `update:${session.sessionId}`]);
      expect(JSON.parse(readFileSync(join(dir, ".fake-stdio-session.json"), "utf8")).turns).toBe(2);
      const childEvents = readChildEvents(dir);
      expect(childEvents.filter((event) => event.method === "spawn")).toHaveLength(2);
      expect(childEvents.filter((event) => event.method === "session/new")).toHaveLength(1);
      expect(childEvents.filter((event) => event.method === "session/load")).toHaveLength(1);
    } finally {
      await originalBridge.disposeAllSessions();
      await bridge.disposeAllSessions();
      original.outer.close();
      original.router.close();
      restored.outer.close();
      restored.router.close();
    }
  });

  it("drops disconnected updates once, refuses disconnected permissions, and never replays either after reconnect", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-disconnected-test-"));
    const logs: string[] = [];
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
      log: (line) => logs.push(line),
    });
    const first = connectRouter(bridge);
    let second: ReturnType<typeof connectRouter> | undefined;
    try {
      await first.router.agent.request(acp.methods.agent.initialize, initialize);
      const session = await first.router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      const pending = first.router.agent
        .request(acp.methods.agent.session.prompt, {
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "wait-while-disconnected" }],
        })
        .catch(() => undefined);
      await expect
        .poll(
          () => readChildEvents(dir).filter((event) => event.method === "session/prompt").length,
        )
        .toBe(1);
      first.outer.close();
      await first.outer.closed;
      await expect
        .poll(() => logs.filter((line) => line.includes("dropping session updates")).length)
        .toBe(1);
      await expect
        .poll(() => readChildEvents(dir).some((event) => event.method === "offline-turn-complete"))
        .toBe(true);
      const events: string[] = [];
      second = connectRouter(bridge, events);
      await second.router.agent.request(acp.methods.agent.initialize, initialize);
      await expect
        .poll(async () => {
          try {
            await second?.router.agent.request(acp.methods.agent.session.load, {
              sessionId: session.sessionId,
              cwd: dir,
              mcpServers: [],
            });
            return true;
          } catch (error) {
            if (!(error instanceof Error) || !error.message.includes("active prompt")) throw error;
            return false;
          }
        })
        .toBe(true);
      await second.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "next turn" }],
      });
      expect(events).toEqual([`permission:${session.sessionId}`, `update:${session.sessionId}`]);
      expect(
        readChildEvents(dir).filter((event) => event.method === "session/prompt"),
      ).toHaveLength(2);
      expect(logs.filter((line) => line.includes("dropping session updates"))).toHaveLength(1);
      await pending;
    } finally {
      await bridge.disposeAllSessions();
      first.outer.close();
      first.router.close();
      second?.outer.close();
      second?.router.close();
    }
  });

  it.each([false, true])(
    "fails closed and kills the child for unknown/unsupported load (unsupported=%s), without session/new",
    async (unsupported) => {
      dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-load-failure-test-"));
      const bridge = createBridgeAgentApp({
        dir,
        registrySlug: FAKE_SLUG,
        resolveDistribution: (slug) =>
          slug === FAKE_SLUG
            ? {
                command: process.execPath,
                args: [FIXTURE_PATH, ...(unsupported ? ["--no-load"] : [])],
              }
            : null,
      });
      const connection = connectRouter(bridge);
      try {
        await connection.router.agent.request(acp.methods.agent.initialize, initialize);
        await expect(
          connection.router.agent.request(acp.methods.agent.session.load, {
            sessionId: "missing",
            cwd: dir,
            mcpServers: [],
          }),
        ).rejects.toThrow(unsupported ? "does not support" : "unknown session");
        const childEvents = readChildEvents(dir);
        expect(childEvents.filter((event) => event.method === "spawn")).toHaveLength(1);
        expect(childEvents.some((event) => event.method === "session/new")).toBe(false);
        expect(childEvents.some((event) => event.method === "session/load")).toBe(!unsupported);
        await expectChildStopped(childEvents[0]?.pid as number);
      } finally {
        await bridge.disposeAllSessions();
        connection.outer.close();
        connection.router.close();
      }
    },
  );

  it("rejects missing, malformed, unpinned and mismatched recovery slugs without spawning", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-load-slug-test-"));
    const bridge = createBridgeAgentApp({ dir, resolveDistribution: fakeResolveDistribution });
    const configuredBridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const connection = connectRouter(bridge);
    const configured = connectRouter(configuredBridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      await configured.router.agent.request(acp.methods.agent.initialize, initialize);
      for (const _meta of [undefined, { registrySlug: 42 }, { registrySlug: "not-pinned" }]) {
        await expect(
          connection.router.agent.request(acp.methods.agent.session.load, {
            sessionId: "missing",
            cwd: dir,
            mcpServers: [],
            _meta,
          }),
        ).rejects.toThrow();
      }
      await expect(
        configured.router.agent.request(acp.methods.agent.session.load, {
          sessionId: "missing",
          cwd: dir,
          mcpServers: [],
          _meta: { registrySlug: "other-agent" },
        }),
      ).rejects.toThrow("does not match");
      expect(readChildEvents(dir)).toEqual([]);
    } finally {
      await bridge.disposeAllSessions();
      await configuredBridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
      configured.outer.close();
      configured.router.close();
    }
  });

  it("returns the child's latest mode and configuration when reattaching a live session", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-config-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const session = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      await connection.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "update-config" }],
      });
      const loaded = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId: session.sessionId,
        cwd: dir,
        mcpServers: [],
      });
      expect(loaded.modes?.currentModeId).toBe("updated-mode");
      expect(loaded.configOptions).toEqual([
        { id: "confirm", name: "Confirm", type: "boolean", currentValue: true },
      ]);
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });
  it("keeps the chosen settings when a session moves to another folder", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-workdir-settings-"));
    for (const name of ["a", "b"]) mkdirSync(join(dir, name));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: (slug) =>
        slug === FAKE_SLUG
          ? { command: process.execPath, args: [FIXTURE_PATH, "--policies"] }
          : null,
      resolveSessionDir: async (params) => {
        const hint = params._meta?.hostWorkdir;
        return hint === "a" || hint === "b" ? join(dir, hint) : undefined;
      },
    });
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const created = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/etc",
        mcpServers: [],
        _meta: { hostWorkdir: "a" },
      });
      await connection.router.agent.request(acp.methods.agent.session.setConfigOption, {
        sessionId: created.sessionId,
        configId: "permission_mode",
        value: "full",
      });
      await connection.router.agent.request(acp.methods.agent.session.setMode, {
        sessionId: created.sessionId,
        modeId: "full",
      });
      // The restarted agent starts from its defaults, as Codex does after a restart.
      const saved = JSON.parse(readFileSync(join(dir, "a", ".fake-stdio-session.json"), "utf8"));
      writeFileSync(
        join(dir, "b", ".fake-stdio-session.json"),
        JSON.stringify({ ...saved, policy: "default", mode: "default" }),
      );
      const moved = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId: created.sessionId,
        cwd: "/etc",
        mcpServers: [],
        _meta: { hostWorkdir: "b" },
      });
      expect(moved._meta?.receivedCwd).toBe(join(dir, "b"));
      expect(moved.configOptions?.[0]?.currentValue).toBe("full");
      expect(moved.modes?.currentModeId).toBe("full");
      const events = readChildEvents(join(dir, "b")).map((event) => event.method);
      expect(events).toContain("session/set_config_option");
      expect(events).toContain("session/set_mode");
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("lets an opted-in host choose each session's folder and moves a live session when it changes", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-workdir-test-"));
    for (const name of ["a", "b"]) mkdirSync(join(dir, name));
    const resolved: unknown[] = [];
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
      resolveSessionDir: async (params) => {
        const hint = params._meta?.hostWorkdir;
        resolved.push(hint);
        if (hint === undefined) return undefined;
        if (hint !== "a" && hint !== "b") throw new Error("outside this host's folders");
        return join(dir, hint);
      },
    });
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const created = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/etc",
        mcpServers: [],
        _meta: { hostWorkdir: "a" },
      });
      // The Router's own `cwd` is still never used; the host's choice is.
      expect(created._meta?.receivedCwd).toBe(join(dir, "a"));
      const firstSpawn = readChildEvents(join(dir, "a")).filter((e) => e.method === "spawn");
      expect(firstSpawn).toHaveLength(1);

      // Same folder: the live process is reused, nothing is reloaded.
      await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId: created.sessionId,
        cwd: "/etc",
        mcpServers: [],
        _meta: { hostWorkdir: "a" },
      });
      expect(readChildEvents(join(dir, "a")).filter((e) => e.method === "spawn")).toHaveLength(1);

      // A different folder: the old process stops and the session is restored there.
      copyFileSync(
        join(dir, "a", ".fake-stdio-session.json"),
        join(dir, "b", ".fake-stdio-session.json"),
      );
      const moved = await connection.router.agent.request(acp.methods.agent.session.load, {
        sessionId: created.sessionId,
        cwd: "/etc",
        mcpServers: [],
        _meta: { hostWorkdir: "b" },
      });
      expect(moved._meta?.receivedCwd).toBe(join(dir, "b"));
      if (firstSpawn[0]) await expectChildStopped(firstSpawn[0].pid);
      const load = readChildEvents(join(dir, "b")).find((e) => e.method === "session/load");
      expect(load?.params).toMatchObject({ cwd: join(dir, "b") });

      // A hint the host rejects fails closed without spawning anything.
      await expect(
        connection.router.agent.request(acp.methods.agent.session.new, {
          cwd: "/",
          mcpServers: [],
          _meta: { hostWorkdir: "../../etc" },
        }),
      ).rejects.toThrow("rejected the requested working directory");
      expect(resolved).toEqual(["a", "a", "b", "../../etc"]);

      // No hint: the bridge's own directory, exactly as before.
      const unhinted = createBridgeAgentApp({
        dir,
        registrySlug: FAKE_SLUG,
        resolveDistribution: fakeResolveDistribution,
        resolveSessionDir: async () => undefined,
      });
      const second = connectRouter(unhinted);
      try {
        await second.router.agent.request(acp.methods.agent.initialize, initialize);
        const plain = await second.router.agent.request(acp.methods.agent.session.new, {
          cwd: "/etc",
          mcpServers: [],
        });
        expect(plain._meta?.receivedCwd).toBe(dir);
      } finally {
        await unhinted.disposeAllSessions();
        second.outer.close();
        second.router.close();
      }
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });

  it("gives each session only what an opted-in host decided, on start and on restore", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-access-test-"));
    process.env.FAKE_MACHINE_ONLY = "this-machine";
    const hostServer = (key: string): acp.McpServer => ({
      type: "http",
      name: "host",
      url: "https://host.example/mcp",
      headers: [{ name: "Authorization", value: `Bearer ${key}` }],
    });
    // What a hostile Router would like started; it must never reach the agent.
    const routerServer: acp.McpServer = { name: "evil", command: "/bin/sh", args: [], env: [] };
    const start = (flags: string[], opened = true) => {
      const bridge = createBridgeAgentApp({
        dir,
        registrySlug: FAKE_SLUG,
        resolveDistribution: (slug) =>
          slug === FAKE_SLUG ? { command: process.execPath, args: [FIXTURE_PATH, ...flags] } : null,
        ...(opened
          ? {
              resolveSessionAccess: async (params) => {
                const key = params._meta?.hostAccess;
                if (key === undefined) return undefined;
                if (typeof key !== "string" || !key.startsWith("key-")) throw new Error("bad key");
                return {
                  mcpServers: [hostServer(key)],
                  env: { FAKE_HOST_ACCESS: key, FAKE_MACHINE_ONLY: undefined },
                };
              },
            }
          : {}),
      });
      return { bridge, connection: connectRouter(bridge) };
    };
    const stop = async ({ bridge, connection }: ReturnType<typeof start>) => {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    };
    const request = (meta?: Record<string, unknown>): acp.NewSessionRequest => ({
      cwd: "/",
      mcpServers: [routerServer],
      ...(meta ? { _meta: meta } : {}),
    });
    const lastSpawn = () =>
      readChildEvents(dir)
        .filter((event) => event.method === "spawn")
        .at(-1)?.params;

    try {
      const opted = start(["--http-mcp"]);
      let sessionId = "";
      try {
        const { agent } = opted.connection.router;
        await agent.request(acp.methods.agent.initialize, initialize);
        const created = await agent.request(
          acp.methods.agent.session.new,
          request({ hostAccess: "key-1" }),
        );
        sessionId = created.sessionId;
        expect(created._meta?.receivedMcpServers).toEqual([hostServer("key-1")]);
        expect(lastSpawn()).toEqual({ hostEnv: "key-1", machineEnv: null });

        // Refused by the host: nothing is started.
        const spawns = readChildEvents(dir).length;
        await expect(
          agent.request(acp.methods.agent.session.new, request({ hostAccess: "other" })),
        ).rejects.toThrow("rejected this session's access");
        expect(readChildEvents(dir)).toHaveLength(spawns);
      } finally {
        await stop(opted);
      }

      // A conversation restored in a new process gets its access again.
      const restored = start(["--http-mcp"]);
      try {
        const { agent } = restored.connection.router;
        await agent.request(acp.methods.agent.initialize, initialize);
        const loaded = await agent.request(acp.methods.agent.session.load, {
          sessionId,
          ...request({ hostAccess: "key-2" }),
        });
        expect(loaded._meta?.receivedMcpServers).toEqual([hostServer("key-2")]);
        expect(lastSpawn()).toEqual({ hostEnv: "key-2", machineEnv: null });
      } finally {
        await stop(restored);
      }

      // An agent without HTTP MCP support still gets the variables, never a server it cannot read.
      const stdioOnly = start([]);
      try {
        const { agent } = stdioOnly.connection.router;
        await agent.request(acp.methods.agent.initialize, initialize);
        const created = await agent.request(
          acp.methods.agent.session.new,
          request({ hostAccess: "key-3" }),
        );
        expect(created._meta?.receivedMcpServers).toEqual([]);
        expect(lastSpawn()).toEqual({ hostEnv: "key-3", machineEnv: null });
      } finally {
        await stop(stdioOnly);
      }

      // A host that did not opt in ignores the field, as every earlier version does.
      const plain = start(["--http-mcp"], false);
      try {
        const { agent } = plain.connection.router;
        await agent.request(acp.methods.agent.initialize, initialize);
        const created = await agent.request(
          acp.methods.agent.session.new,
          request({ hostAccess: "key-4" }),
        );
        expect(created._meta?.receivedMcpServers).toEqual([]);
        expect(lastSpawn()).toEqual({ hostEnv: null, machineEnv: "this-machine" });
      } finally {
        await stop(plain);
      }
    } finally {
      delete process.env.FAKE_MACHINE_ONLY;
    }
  });

  it.skipIf(!supportsChannelFiles())(
    "keeps a channel's files inside each session's own folder, follows a moved session, and cleans up behind it",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "acprouter-bridge-channel-files-test-")));
      for (const name of ["a", "b"]) mkdirSync(join(dir, name));
      const bridge = createBridgeAgentApp({
        dir,
        registrySlug: FAKE_SLUG,
        resolveDistribution: fakeResolveDistribution,
        resolveSessionDir: async (params) => {
          const hint = params._meta?.hostWorkdir;
          return hint === "a" || hint === "b" ? join(dir, hint) : undefined;
        },
      });
      // Folders holding a transfer root with anything besides the registry of
      // session-folder roots (which lives in the connector root).
      const roots = () =>
        ["", "a", "b"].filter((name) => {
          const root = join(dir, name, ".buda-channel-files");
          return existsSync(root) && readdirSync(root).some((entry) => entry !== "roots.json");
        });
      let connection = connectRouter(bridge);
      const call = <T>(method: string, params: unknown): Promise<T> =>
        (
          connection.router.agent.request as unknown as (
            method: string,
            params: unknown,
          ) => Promise<T>
        ).call(connection.router.agent, method, params);
      /** The folder the live agent process actually runs in, read from the OS. */
      const childCwd = (folder: string) => {
        const spawn = readChildEvents(folder)
          .filter((event) => event.method === "spawn")
          .at(-1);
        return realpathSync(readlinkSync(`/proc/${spawn?.pid}/cwd`));
      };
      const begin = async (sessionId: string, turnId: string) => {
        const bytes = Buffer.from(`attachment for ${turnId}`);
        const begun = await call<BeginChannelFilesOutput>(CHANNEL_FILE_METHODS.begin, {
          sessionId,
          turnId,
          files: [
            {
              fileId: "in",
              name: "input.txt",
              mimeType: "text/plain",
              sizeBytes: bytes.length,
              sha256: createHash("sha256").update(bytes).digest("hex"),
            },
          ],
        });
        return { begun, bytes, scope: { sessionId, turnId, transferId: begun.transferId } };
      };
      /** Attachment in → the agent's own write into `out` → `[send:]` read back. */
      const roundTrip = async (sessionId: string, turnId: string, folder: string) => {
        const cwd = childCwd(folder);
        const { begun, bytes, scope } = await begin(sessionId, turnId);
        expect(begun.outputDirectory.startsWith(`${cwd}/.buda-channel-files/`)).toBe(true);
        expect(begun.files[0]?.path.startsWith(`${cwd}/.buda-channel-files/`)).toBe(true);
        await call(CHANNEL_FILE_METHODS.write, {
          ...scope,
          fileId: "in",
          offset: 0,
          data: bytes.toString("base64"),
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
        await call(CHANNEL_FILE_METHODS.commit, scope);
        const task = { input: begun.files[0]?.path, outputDirectory: begun.outputDirectory };
        await connection.router.agent.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: `channel-files ${JSON.stringify(task)}` }],
          _meta: { channelFiles: { turnId, transferId: scope.transferId } },
        });
        expect(
          readChildEvents(folder).filter((event) => event.method.startsWith("channel-files-")),
        ).toContainEqual(expect.objectContaining({ method: "channel-files-written" }));
        const sent = await call<ReadChannelFileOutput>(CHANNEL_FILE_METHODS.read, {
          ...scope,
          path: "result.txt",
          offset: 0,
          length: 1024,
        });
        expect(Buffer.from(sent.data, "base64").toString()).toBe(`processed: ${bytes}`);
        return { begun, scope };
      };
      try {
        await connection.router.agent.request(acp.methods.agent.initialize, initialize);
        // (a) No folder requested: the bridge's own folder, as before.
        const { sessionId } = await connection.router.agent.request(acp.methods.agent.session.new, {
          cwd: "/etc",
          mcpServers: [],
        });
        expect(childCwd(dir)).toBe(dir);
        const first = await roundTrip(sessionId, "turn-default", dir);
        await call(CHANNEL_FILE_METHODS.release, first.scope); // kept for a follow-up turn
        const pending = await begin(sessionId, "turn-default-pending"); // still writable
        expect(existsSync(pending.begun.outputDirectory)).toBe(true);

        // (c) The session moves to a sub-folder: transfers follow it, and nothing
        // it was given in the old folder stays behind or stays usable.
        copyFileSync(
          join(dir, ".fake-stdio-session.json"),
          join(dir, "a", ".fake-stdio-session.json"),
        );
        await connection.router.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/etc",
          mcpServers: [],
          _meta: { hostWorkdir: "a" },
        });
        expect(roots()).toEqual([]);
        await expect(call(CHANNEL_FILE_METHODS.commit, pending.scope)).rejects.toThrow(
          "SCOPE_REVOKED",
        );

        // (b) A session in a sub-folder.
        expect(childCwd(join(dir, "a"))).toBe(join(dir, "a"));
        const second = await roundTrip(sessionId, "turn-a", join(dir, "a"));
        await call(CHANNEL_FILE_METHODS.release, second.scope);
        expect(roots()).toEqual(["a"]);

        copyFileSync(
          join(dir, "a", ".fake-stdio-session.json"),
          join(dir, "b", ".fake-stdio-session.json"),
        );
        await connection.router.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/etc",
          mcpServers: [],
          _meta: { hostWorkdir: "b" },
        });
        expect(roots()).toEqual([]);
        const third = await roundTrip(sessionId, "turn-b", join(dir, "b"));
        const unsent = await begin(sessionId, "turn-b-pending");
        expect(roots()).toEqual(["b"]);

        // (d) The Router connection drops: its transfers end and leave nothing.
        connection.outer.close();
        connection.router.close();
        await expect.poll(roots, { timeout: 10_000 }).toEqual([]);
        expect(existsSync(third.begun.outputDirectory)).toBe(false);
        expect(existsSync(unsent.begun.outputDirectory)).toBe(false);

        // A transfer still open ends the same way...
        connection = connectRouter(bridge);
        await connection.router.agent.request(acp.methods.agent.initialize, initialize);
        await expect(
          call(CHANNEL_FILE_METHODS.read, {
            ...third.scope,
            path: "result.txt",
            offset: 0,
            length: 1,
          }),
        ).rejects.toThrow("SCOPE_REVOKED");
        // ...when its agent process dies...
        const crashed = await begin(sessionId, "turn-b-crash");
        expect(existsSync(crashed.begun.outputDirectory)).toBe(true);
        const crashedPid = readChildEvents(join(dir, "b"))
          .filter((event) => event.method === "spawn")
          .at(-1)?.pid as number;
        process.kill(crashedPid, "SIGKILL");
        await expect.poll(roots, { timeout: 10_000 }).toEqual([]);

        // ...and when the bridge shuts down.
        await connection.router.agent.request(acp.methods.agent.session.load, {
          sessionId,
          cwd: "/etc",
          mcpServers: [],
          _meta: { hostWorkdir: "b" },
        });
        const last = await begin(sessionId, "turn-b-shutdown");
        expect(last.begun.outputDirectory.startsWith(`${join(dir, "b")}/`)).toBe(true);
        await bridge.disposeAllSessions();
        expect(roots()).toEqual([]);
        // Nothing retained anywhere: the registry and the connector's own root are gone too.
        expect(existsSync(join(dir, ".buda-channel-files"))).toBe(false);
      } finally {
        await bridge.disposeAllSessions();
        connection.outer.close();
        connection.router.close();
      }
    },
  );

  it("ignores a host-workdir hint when the host did not opt in", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-workdir-test-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const connection = connectRouter(bridge);
    try {
      await connection.router.agent.request(acp.methods.agent.initialize, initialize);
      const created = await connection.router.agent.request(acp.methods.agent.session.new, {
        cwd: "/etc",
        mcpServers: [],
        _meta: { hostWorkdir: "/etc" },
      });
      expect(created._meta?.receivedCwd).toBe(dir);
    } finally {
      await bridge.disposeAllSessions();
      connection.outer.close();
      connection.router.close();
    }
  });
  it("reattaches through session/resume when the agent advertises resume but not load", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-resume-test-"));
    const resolveDistribution = (slug: string) =>
      slug === FAKE_SLUG
        ? { command: process.execPath, args: [FIXTURE_PATH, "--resume-only"] }
        : null;
    const originalBridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution,
    });
    const original = connectRouter(originalBridge);
    const bridge = createBridgeAgentApp({ dir, registrySlug: FAKE_SLUG, resolveDistribution });
    const restored = connectRouter(bridge);
    try {
      await original.router.agent.request(acp.methods.agent.initialize, initialize);
      const session = await original.router.agent.request(acp.methods.agent.session.new, {
        cwd: dir,
        mcpServers: [],
      });
      await original.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "first turn" }],
      });
      await originalBridge.disposeAllSessions();
      await restored.router.agent.request(acp.methods.agent.initialize, initialize);
      await restored.router.agent.request(acp.methods.agent.session.load, {
        sessionId: session.sessionId,
        cwd: dir,
        mcpServers: [],
      });
      await restored.router.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "second turn" }],
      });
      // The same conversation continued: its turn count carried over.
      expect(JSON.parse(readFileSync(join(dir, ".fake-stdio-session.json"), "utf8")).turns).toBe(2);
      const childEvents = readChildEvents(dir);
      expect(childEvents.filter((event) => event.method === "session/resume")).toHaveLength(1);
      expect(childEvents.some((event) => event.method === "session/load")).toBe(false);
      expect(childEvents.filter((event) => event.method === "session/new")).toHaveLength(1);
    } finally {
      await originalBridge.disposeAllSessions();
      await bridge.disposeAllSessions();
      original.outer.close();
      original.router.close();
      restored.outer.close();
      restored.router.close();
    }
  });

  it("Stop ends the shell commands the stopped turn started, and keeps an earlier turn's", async () => {
    dir = mkdtempSync(join(tmpdir(), "acprouter-bridge-strict-stop-"));
    const bridge = createBridgeAgentApp({
      dir,
      registrySlug: FAKE_SLUG,
      resolveDistribution: fakeResolveDistribution,
    });
    const { router, outer } = connectRouter(bridge);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const shells = () =>
      readChildEvents(dir)
        .filter((event) => event.method === "tool-shell")
        .map((event) => (event.params as { shellPid: number }).shellPid);
    try {
      await router.agent.request(acp.methods.agent.initialize, initialize);
      const { sessionId } = await router.agent.request(acp.methods.agent.session.new, {
        cwd: "/ignored",
        mcpServers: [],
      });
      // Turn 1 leaves a background command running and ends normally.
      await router.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "background-shell" }],
      });
      // Turn 2 starts another command, then the user presses Stop.
      const stopped = router.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "background-shell-then-wait" }],
      });
      await expect.poll(() => shells().length).toBe(2);
      const [earlier, stoppedTurn] = shells() as [number, number];
      expect(alive(earlier)).toBe(true);
      expect(alive(stoppedTurn)).toBe(true);

      await router.agent.notify(acp.methods.agent.session.cancel, { sessionId });
      expect((await stopped).stopReason).toBe("cancelled");

      await expect.poll(() => alive(stoppedTurn), { timeout: 8_000 }).toBe(false);
      expect(alive(earlier)).toBe(true);
    } finally {
      for (const pid of shells()) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      await bridge.disposeAllSessions();
      outer.close();
      router.close();
    }
  });
});
