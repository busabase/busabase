import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { proxyCodexAppServer, resolveCodexBackend } from "./codex-app-server-proxy";

const fixture = fileURLToPath(new URL("./__fixtures__/fake-codex-app-server.mjs", import.meta.url));
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
async function harness(
  mode = "complete-first",
  cleanupTimeoutMs = 2000,
  replacedMcpServers?: RegExp,
  askFirst?: boolean,
) {
  const backend = spawn(process.execPath, [fixture, mode], { stdio: ["pipe", "pipe", "pipe"] });
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Array<Record<string, unknown>> = [];
  const warnings: string[] = [];
  let pending = "";
  output.on("data", (chunk) => {
    pending += chunk.toString();
    let end = pending.indexOf("\n");
    while (end >= 0) {
      frames.push(JSON.parse(pending.slice(0, end)));
      pending = pending.slice(end + 1);
      end = pending.indexOf("\n");
    }
  });
  const settled = proxyCodexAppServer(backend, input, output, {
    cleanupTimeoutMs,
    replacedMcpServers,
    askFirst,
    onCleanupWarning: () => warnings.push("cleanup-unverified"),
  }).then(
    (code) => ({ code, error: undefined }),
    (error: Error) => ({ code: undefined, error }),
  );
  cleanups.push(async () => {
    input.end();
    await settled;
    if (backend.exitCode === null) backend.kill();
  });
  const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify(message)}\n`);
  const wait = async (predicate: (frame: Record<string, unknown>) => boolean) => {
    await expect.poll(() => frames.some(predicate), { timeout: 2000 }).toBe(true);
    return frames.find(predicate) as Record<string, unknown>;
  };
  let counter = 0;
  const call = async (method: string, params = {}) => {
    const id = `client:${++counter}`;
    send({ id, method, params });
    return (await wait((frame) => frame.id === id && !frame.method)).result as Record<
      string,
      unknown
    >;
  };
  await call("test/seed");
  return { input, frames, warnings, send, wait, call, settled };
}

describe("native Codex scoped cancellation proxy", () => {
  it("leaves the default reviewer to Codex and preserves explicit thread settings", async () => {
    const peer = await harness();
    const base = { cwd: "/workspace", config: { features: { cwd_relative_turn_diffs: false } } };
    const defaults = { ...base, approvalsReviewer: "auto_review" };
    expect(await peer.call("thread/start", defaults)).toEqual(base);
    for (const explicit of [
      { approvalsReviewer: "user" },
      { sandbox: "read-only" },
      { permissions: "custom" },
      { approvalPolicy: "never" },
      { config: { approvals_reviewer: "auto_review" } },
      { config: { sandbox_mode: "read-only" } },
      { config: { default_permissions: "custom" } },
    ]) {
      const params = { ...defaults, ...explicit };
      expect(await peer.call("thread/start", params)).toEqual(params);
    }
    expect(await peer.call("thread/resume", defaults)).toEqual(defaults);
    expect(await peer.call("thread/settings/update", defaults)).toEqual(defaults);
  });

  it("makes Codex ask before commands in its sandbox when the host wants that", async () => {
    const sandboxPolicy = { type: "workspaceWrite" };
    const workspace = { approvalPolicy: "on-request", approvalsReviewer: "user", sandboxPolicy };
    const asking = await harness("complete-first", 2000, undefined, true);
    const update = (params: object) =>
      asking.call("thread/settings/update", { threadId: "a", ...params });
    expect(await update(workspace)).toEqual({
      threadId: "a",
      ...workspace,
      approvalPolicy: "untrusted",
    });
    // What the person picked to be asked less, and changes that are about something else.
    for (const params of [
      { ...workspace, approvalsReviewer: "auto_review" },
      { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } },
      { cwd: "/workspace" },
    ])
      expect(await update(params)).toEqual({ threadId: "a", ...params });

    const start = { cwd: "/workspace", approvalsReviewer: "auto_review", config: {} };
    expect(await asking.call("thread/start", start)).toEqual({
      cwd: "/workspace",
      config: {},
      approvalPolicy: "untrusted",
    });
    expect(await asking.call("thread/resume", { threadId: "a" })).toEqual({ threadId: "a" });

    const other = await harness();
    expect(await other.call("thread/settings/update", workspace)).toEqual(workspace);
    expect(await other.call("thread/start", { cwd: "/workspace" })).toEqual({ cwd: "/workspace" });
  });

  it("switches off the person's own connections the host replaced, for that thread only", async () => {
    const peer = await harness("complete-first", 2000, /busabase/i);
    const own = {
      url: "https://busabase.com/api/mcp",
      http_headers: { Authorization: "Bearer x" },
    };
    const params = {
      cwd: "/workspace",
      config: { features: { hooks: true }, mcp_servers: { busabase_workspace: own } },
    };
    await peer.call("config/read", { cwd: "/workspace", includeLayers: true });
    for (const method of ["thread/start", "thread/resume"]) {
      const sent = await peer.call(method, params);
      expect(sent.config).toEqual({
        features: { hooks: true },
        // By name, by address in any settings layer, and never one that is something else.
        mcp_servers: {
          busabase_workspace: own,
          busabase: { enabled: false },
          work: { enabled: false },
        },
      });
    }
    expect((await peer.call("thread/start", {})).config).toEqual({
      mcp_servers: { busabase: { enabled: false }, work: { enabled: false } },
    });
  });

  it("leaves the person's connections alone when the host replaced none", async () => {
    const peer = await harness();
    await peer.call("config/read", { cwd: "/workspace", includeLayers: true });
    const params = { cwd: "/workspace", config: { features: {} } };
    expect(await peer.call("thread/start", params)).toEqual(params);
  });

  it.each(["complete-first", "reply-first", "failed-item", "null-process", "late-item"])(
    "stops only interrupted-turn commands and keeps the same SDK session (%s)",
    async (mode) => {
      const peer = await harness(mode);
      peer.send({
        id: "stop",
        method: "turn/interrupt",
        params: { threadId: "a", turnId: "turn-a" },
      });
      await peer.wait((frame) => frame.id === "stop");
      await peer.wait(
        (frame) =>
          frame.method === "turn/completed" &&
          (frame.params as { turn?: { id?: string } })?.turn?.id === "turn-a",
      );
      const state = await peer.call("test/inspect");
      expect(state.active).toEqual(expect.arrayContaining(["process-old", "process-sibling"]));
      expect(state.active).not.toContain("process-current");
      expect(state.active).not.toContain("process-late");
      expect(
        (state.terminated as Array<{ threadId: string }>).every((item) => item.threadId === "a"),
      ).toBe(true);
      expect(await peer.call("turn/start", { threadId: "a" })).toEqual({
        threadId: "a",
        sameSession: true,
      });
    },
  );

  it("holds both interruption acknowledgements and completion until process cleanup finishes", async () => {
    const peer = await harness("held");
    peer.send({
      id: "stop",
      method: "turn/interrupt",
      params: { threadId: "a", turnId: "turn-a" },
    });
    await peer.wait((frame) => frame.method === "test/list-observed");
    expect(peer.frames.some((frame) => frame.id === "stop")).toBe(false);
    expect(
      peer.frames.some(
        (frame) =>
          frame.method === "turn/completed" &&
          (frame.params as { turn?: { id?: string } })?.turn?.id === "turn-a",
      ),
    ).toBe(false);
    await peer.call("test/release");
    await peer.wait((frame) => frame.id === "stop");
  });

  it("cleans a late command notification after the original interrupted completion was released", async () => {
    const peer = await harness();
    peer.send({
      id: "stop",
      method: "turn/interrupt",
      params: { threadId: "a", turnId: "turn-a" },
    });
    await peer.wait((frame) => frame.id === "stop");
    await peer.call("test/late-item");
    await expect
      .poll(async () => (await peer.call("test/inspect")).active)
      .not.toContain("process-after-stop");
    const state = await peer.call("test/inspect");
    expect(state.active).toEqual(expect.arrayContaining(["process-old", "process-sibling"]));
    expect(state.terminated).toContainEqual({ threadId: "a", processId: "process-after-stop" });
  });

  it("routes a native permission request even when it shares an internal client request id", async () => {
    const peer = await harness("id-routing");
    peer.send({
      id: "stop",
      method: "turn/interrupt",
      params: { threadId: "a", turnId: "turn-a" },
    });
    const approval = await peer.wait((frame) => frame.method === "test/approval");
    peer.send({ id: approval.id, result: { allowed: true } });
    await peer.wait((frame) => frame.id === "stop");
    expect(
      peer.frames.filter(
        (frame) =>
          !frame.method && typeof frame.id === "string" && frame.id.startsWith("acprouter-stop-"),
      ),
    ).toHaveLength(0);
    expect(await peer.call("test/echo", { text: "分块 UTF-8", image: "iVBORw0KGgo=" })).toEqual({
      text: "分块 UTF-8",
      image: "iVBORw0KGgo=",
    });
  });

  it.each(["unsupported", "false-termination", "timeout"])(
    "retains the native result and live session when cleanup is unverified (%s)",
    async (mode) => {
      const peer = await harness(mode, 250);
      peer.send({
        id: "stop",
        method: "turn/interrupt",
        params: { threadId: "a", turnId: "turn-a" },
      });
      await peer.wait((frame) => frame.id === "stop");
      expect(peer.warnings).toEqual(["cleanup-unverified"]);
      const state = await peer.call("test/inspect");
      expect(state.active).toEqual(
        expect.arrayContaining(["process-current", "process-old", "process-sibling"]),
      );
      expect(await peer.call("turn/start", { threadId: "a" })).toEqual({
        threadId: "a",
        sameSession: true,
      });
    },
  );

  it.each(["late-native-completion-first", "late-native-reply-first"])(
    "passes native interruption frames that arrive after the cleanup budget (%s)",
    async (mode) => {
      const peer = await harness(mode, 30);
      peer.send({
        id: "stop",
        method: "turn/interrupt",
        params: { threadId: "a", turnId: "turn-a" },
      });
      await expect.poll(() => peer.warnings).toEqual(["cleanup-unverified"]);
      await peer.call("test/release-native");
      await peer.wait((frame) => frame.id === "stop");
      await peer.wait(
        (frame) =>
          frame.method === "turn/completed" &&
          (frame.params as { turn?: { id?: string } })?.turn?.id === "turn-a",
      );
      expect(peer.warnings).toEqual(["cleanup-unverified"]);
      expect(peer.frames.filter((frame) => frame.id === "stop")).toHaveLength(1);
      expect((await peer.call("test/inspect")).active).toEqual(
        expect.arrayContaining(["process-current", "process-old", "process-sibling"]),
      );
      expect(await peer.call("turn/start", { threadId: "a" })).toEqual({
        threadId: "a",
        sameSession: true,
      });
    },
  );

  it("forwards a native interrupt error unchanged without killing commands or the SDK", async () => {
    const peer = await harness("interrupt-error", 100);
    peer.send({
      id: "stop",
      method: "turn/interrupt",
      params: { threadId: "a", turnId: "turn-a" },
    });
    const result = await peer.wait((frame) => frame.id === "stop");
    expect(result.error).toEqual({ code: -32000, message: "Already idle" });
    expect(peer.frames.some((frame) => frame.method === "test/list-observed")).toBe(false);
    expect(peer.warnings).toHaveLength(0);
    expect((await peer.call("test/inspect")).active).toEqual(
      expect.arrayContaining(["process-current", "process-old", "process-sibling"]),
    );
    expect(await peer.call("turn/start", { threadId: "a" })).toEqual({
      threadId: "a",
      sameSession: true,
    });
  });

  it.each(["completed-race", "failed-race"])(
    "does not turn a racing native terminal result into a broken SDK (%s)",
    async (mode) => {
      const peer = await harness(mode, 100);
      peer.send({
        id: "stop",
        method: "turn/interrupt",
        params: { threadId: "a", turnId: "turn-a" },
      });
      await peer.wait((frame) => frame.id === "stop");
      expect(peer.frames.some((frame) => frame.method === "test/list-observed")).toBe(false);
      expect(peer.warnings).toHaveLength(0);
      expect((await peer.call("test/inspect")).active).toEqual(
        expect.arrayContaining(["process-current", "process-old", "process-sibling"]),
      );
      expect(await peer.call("turn/start", { threadId: "a" })).toEqual({
        threadId: "a",
        sameSession: true,
      });
    },
  );

  // Its stdin stays open: the adapter that started it waits for it to exit.
  it.skipIf(process.platform === "win32")(
    "exits when Codex itself dies, so its adapter does not wait for an answer",
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "codex-died-"));
      const codex = path.join(dir, "codex");
      writeFileSync(
        codex,
        `#!${process.execPath}\nconsole.log(JSON.stringify({ pid: process.pid }));\nprocess.stdin.resume();\n`,
        { mode: 0o755 },
      );
      const proxy = new URL("./codex-app-server-proxy.ts", import.meta.url).href;
      const wrapper = spawn(
        process.execPath,
        [
          ...["--import", "tsx", "--input-type=module", "-e"],
          `import { runCodexAppServerProxy } from ${JSON.stringify(proxy)};
           process.exitCode = await runCodexAppServerProxy();`,
          ...["codex-app-server", "app-server"],
        ],
        {
          env: { ...process.env, ACPROUTER_CODEX_REAL_PATH: codex },
          stdio: ["pipe", "pipe", "inherit"],
        },
      );
      try {
        const exited = once(wrapper, "exit");
        const [line] = await once(wrapper.stdout, "data");
        process.kill(JSON.parse(String(line)).pid, "SIGKILL");
        const waited = new Promise((resolve) => setTimeout(resolve, 5_000, ["still running"]));
        expect(await Promise.race([exited, waited])).toEqual([1, null]);
      } finally {
        wrapper.kill("SIGKILL");
        rmSync(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it("keeps explicit binary overrides and resolves defaults from the actual npx package installation", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "codex-proxy-resolve-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const modules = path.join(root, "node_modules");
    const adapter = path.join(modules, "@agentclientprotocol/codex-acp");
    const codex = path.join(modules, "@openai/codex");
    mkdirSync(adapter, { recursive: true });
    mkdirSync(path.join(codex, "bin"), { recursive: true });
    writeFileSync(
      path.join(adapter, "package.json"),
      JSON.stringify({ name: "@agentclientprotocol/codex-acp" }),
    );
    writeFileSync(path.join(codex, "package.json"), JSON.stringify({ name: "@openai/codex" }));
    const bundled = path.join(codex, "bin/codex.js");
    writeFileSync(bundled, "");
    expect(
      resolveCodexBackend({ ACPROUTER_CODEX_REAL_PATH: "/local/custom codex", PATH: "/usr/bin" }, [
        "app-server",
      ]),
    ).toEqual({ command: "/local/custom codex", args: ["app-server"] });
    expect(resolveCodexBackend({ PATH: path.join(modules, ".bin") }, ["app-server"])).toEqual({
      command: process.execPath,
      args: [bundled, "app-server"],
    });
    expect(() => resolveCodexBackend({ PATH: "/usr/bin" }, ["app-server"])).toThrow(
      "refusing a global fallback",
    );
  });
});
