import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const proxy = {
    activePorts: vi.fn(() => [3174]),
    off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(listener);
    }),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const eventListeners = listeners.get(event) ?? new Set();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    }),
    setWatermark: vi.fn(),
  };
  const createProcess = () => {
    let complete!: (result: { exitCode: number; stderr: string; stdout: string }) => void;
    const completion = new Promise<{ exitCode: number; stderr: string; stdout: string }>(
      (resolve) => {
        complete = resolve;
      },
    );
    return { complete, completion, kill: vi.fn(), on: vi.fn() };
  };
  let process = createProcess();
  const nodepod = {
    fs: { writeFile: vi.fn(async (_path: string, _data: string) => {}) },
    instanceId: "pod-restart",
    port: vi.fn((port: number) =>
      port === 3174 ? "https://busabase.test/__virtual__/pod-restart/3174" : null,
    ),
    proxy,
    setPreviewScript: vi.fn(),
    snapshot: vi.fn(() => ({ entries: [] as unknown[] })),
    spawn: vi.fn(async () => process),
    teardown: vi.fn(),
  };
  return {
    createProcess,
    get process() {
      return process;
    },
    listeners,
    nodepod,
    proxy,
    resetProcess() {
      process = createProcess();
    },
  };
});

vi.mock("@r1ck404/nodepod", () => ({
  Nodepod: { boot: vi.fn(async () => mocks.nodepod) },
}));

vi.mock("../src/domains/airapp/utils/nodepod-service-worker", () => ({
  beginPodHeartbeat: vi.fn(() => vi.fn()),
  ensureRegistered: vi.fn(),
}));

import { Nodepod } from "@r1ck404/nodepod";
import {
  dependencyCacheKey,
  loadCachedDependencies,
  storeCachedDependencies,
} from "../src/domains/airapp/components/runners/dependency-cache";
import { NodepodRunner } from "../src/domains/airapp/components/runners/nodepod-runner";
import { createFakeCacheStorage } from "./helpers/fake-cache-storage";

describe("NodepodRunner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.listeners.clear();
    mocks.resetProcess();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // On localhost, upstream's default previewOrigin ("auto") waits up to 10s
  // for a bridge document we do not serve before falling back to the path URL.
  it("boots with path-URL previews so localhost starts skip the bridge wait", async () => {
    const runner = new NodepodRunner();
    await runner.mount({
      "package.json": JSON.stringify({ scripts: { dev: "node server.js" } }),
      "server.js": "// test",
    });

    expect(Nodepod.boot).toHaveBeenCalledWith(expect.objectContaining({ previewOrigin: false }));

    runner.dispose();
  });

  it("recovers an already-listening preview port when server-ready was missed", async () => {
    const runner = new NodepodRunner();
    const onReady = vi.fn();
    runner.onReady(onReady);

    await runner.mount({
      "package.json": JSON.stringify({ scripts: { dev: "node server.js" } }),
      "server.js": "// test",
    });
    const started = runner.start();
    await vi.advanceTimersByTimeAsync(100);
    await started;

    expect(mocks.proxy.activePorts).toHaveBeenCalledWith("pod-restart");
    expect(onReady).toHaveBeenCalledWith("https://busabase.test/__virtual__/pod-restart/3174");

    runner.dispose();
  });

  it("rejects when the dev process exits before opening a preview port", async () => {
    mocks.proxy.activePorts.mockReturnValueOnce([]);
    const runner = new NodepodRunner();
    await runner.mount({
      "package.json": JSON.stringify({ scripts: { dev: "node server.js" } }),
      "server.js": "// test",
    });

    const started = runner.start();
    mocks.process.complete({
      exitCode: 1,
      stderr: "Cannot find module './missing.js'",
      stdout: "",
    });

    await expect(started).rejects.toThrow(
      "Dev server exited with code 1 before opening a preview port: Cannot find module './missing.js'",
    );
    runner.dispose();
  });

  describe("development packages the app does not load", () => {
    const packageJson = JSON.stringify({
      scripts: { dev: "node server.js" },
      devDependencies: { "esbuild-wasm": "0.28.1" },
    });
    const files = { "package.json": packageJson, "server.js": 'import "node:http";' };

    it("installs from a manifest without them, then restores the app's own", async () => {
      const runner = new NodepodRunner();
      await runner.mount(files);
      const installed = runner.install();
      await vi.waitFor(() => expect(mocks.nodepod.spawn).toHaveBeenCalledWith("npm", ["install"]));
      expect(mocks.nodepod.fs.writeFile.mock.calls).toEqual([
        [
          "/package.json",
          JSON.stringify({ scripts: { dev: "node server.js" }, devDependencies: {} }),
        ],
      ]);
      mocks.process.complete({ exitCode: 0, stderr: "", stdout: "" });
      await installed;
      expect(mocks.nodepod.fs.writeFile).toHaveBeenLastCalledWith("/package.json", packageJson);
      runner.dispose();
    });

    it("installs everything and starts again when the app dies on the way up", async () => {
      const lean = mocks.createProcess();
      const install = mocks.createProcess();
      const full = mocks.createProcess();
      mocks.nodepod.spawn
        .mockResolvedValueOnce(lean)
        .mockResolvedValueOnce(install)
        .mockResolvedValueOnce(full);
      mocks.proxy.activePorts.mockReturnValueOnce([]);
      const onExit = vi.fn();
      const runner = new NodepodRunner();
      runner.onExit(onExit);
      await runner.mount(files);
      const started = runner.start();
      await vi.waitFor(() => expect(lean.on).toHaveBeenCalledWith("exit", expect.anything()));
      lean.on.mock.calls.find(([event]) => event === "exit")?.[1](1);
      lean.complete({ exitCode: 1, stderr: "Cannot find package 'x'", stdout: "" });
      install.complete({ exitCode: 0, stderr: "", stdout: "" });
      await vi.waitFor(() => expect(mocks.nodepod.spawn).toHaveBeenCalledTimes(3));
      await vi.advanceTimersByTimeAsync(100);
      await started;

      expect(mocks.nodepod.spawn.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual(
        [
          ["npm", ["run", "dev"]],
          ["npm", ["install"]],
          ["npm", ["run", "dev"]],
        ],
      );
      // The app's own package.json is in place for that second install.
      expect(mocks.nodepod.fs.writeFile).not.toHaveBeenCalled();
      // The panel must not announce "stopped" for an attempt that is retried.
      expect(onExit).not.toHaveBeenCalled();
      runner.dispose();
    });
  });

  describe("dependency cache", () => {
    const appFiles = {
      "package.json": JSON.stringify({
        scripts: { dev: "node server.js" },
        dependencies: { hono: "^4.12.29" },
      }),
      "server.js": "// test",
    };
    const plan = { runtime: "node", install: "npm install" } as const;
    let fake: ReturnType<typeof createFakeCacheStorage>;

    beforeEach(() => {
      fake = createFakeCacheStorage();
      vi.stubGlobal("caches", fake.storage);
    });
    afterEach(() => vi.unstubAllGlobals());

    it("installs on a miss, then caches the node_modules the install wrote", async () => {
      mocks.nodepod.snapshot.mockReturnValueOnce({
        entries: [
          { path: "/server.js", kind: "file", data: btoa("// test") },
          { path: "/node_modules/hono/index.js", kind: "file", data: btoa("export {}") },
        ],
      });
      const runner = new NodepodRunner();
      await runner.mount(appFiles);
      const installed = runner.install();
      await vi.waitFor(() => expect(mocks.nodepod.spawn).toHaveBeenCalledWith("npm", ["install"]));
      mocks.process.complete({ exitCode: 0, stderr: "", stdout: "" });
      await installed;

      expect(mocks.nodepod.snapshot).toHaveBeenCalledWith({ shallow: false });
      const key = await dependencyCacheKey(appFiles, plan);
      await vi.waitFor(() => expect(fake.entries.has(key as string)).toBe(true));
      const cached = await loadCachedDependencies(key as string);
      expect(Object.keys(cached ?? {})).toEqual(["node_modules/hono/index.js"]);
      runner.dispose();
    });

    it("mounts cached node_modules with the app's files and skips the install on a hit", async () => {
      const key = await dependencyCacheKey(appFiles, plan);
      await storeCachedDependencies(key as string, {
        "node_modules/hono/index.js": new TextEncoder().encode("export {}"),
      });
      const logs: string[] = [];
      const runner = new NodepodRunner();
      runner.onLog((line) => logs.push(line));
      await runner.mount(appFiles);

      const bootFiles = vi.mocked(Nodepod.boot).mock.calls[0][0]?.files ?? {};
      expect(Object.keys(bootFiles).sort()).toEqual([
        "node_modules/hono/index.js",
        "package.json",
        "server.js",
      ]);
      await runner.install();
      expect(mocks.nodepod.spawn).not.toHaveBeenCalled();
      expect(logs.join("")).toContain("Restored 1 dependency files from this device's cache");
      runner.dispose();
    });

    describe("when development packages were skipped", () => {
      const packageJson = JSON.stringify({
        scripts: { dev: "node server.js" },
        devDependencies: { nanoid: "^5.0.0" },
      });
      const lean = { "package.json": packageJson, "server.js": 'import "node:http";' };
      const modules = { "node_modules/x/index.js": new TextEncoder().encode("export {}") };

      const install = async (files: Record<string, string>) => {
        const runner = new NodepodRunner();
        await runner.mount(files);
        const installed = runner.install();
        await vi.waitFor(() => expect(mocks.nodepod.spawn).toHaveBeenCalled());
        mocks.process.complete({ exitCode: 0, stderr: "", stdout: "" });
        await installed;
        return runner;
      };

      it("does not restore that tree once the app loads one of them", async () => {
        mocks.nodepod.snapshot.mockReturnValueOnce({
          entries: [{ path: "/node_modules/x/index.js", kind: "file", data: btoa("export {}") }],
        });
        (await install(lean)).dispose();
        await vi.waitFor(() => expect(fake.entries.size).toBe(1));
        mocks.nodepod.spawn.mockClear();

        const again = new NodepodRunner();
        await again.mount(lean);
        await again.install();
        expect(mocks.nodepod.spawn).not.toHaveBeenCalled();
        again.dispose();

        const edited = await install({ ...lean, "server.js": 'import "nanoid";' });
        expect(mocks.nodepod.spawn).toHaveBeenCalledWith("npm", ["install"]);
        edited.dispose();
      });

      it("restores a complete tree cached before packages were skipped", async () => {
        const key = await dependencyCacheKey(lean, plan);
        await storeCachedDependencies(key as string, modules);
        const runner = new NodepodRunner();
        await runner.mount(lean);
        await runner.install();
        expect(mocks.nodepod.spawn).not.toHaveBeenCalled();
        runner.dispose();
      });
    });

    it("drops cached dependencies the app cannot start from", async () => {
      const key = await dependencyCacheKey(appFiles, plan);
      await storeCachedDependencies(key as string, {
        "node_modules/hono/index.js": new TextEncoder().encode("broken"),
      });
      mocks.proxy.activePorts.mockReturnValueOnce([]);
      const runner = new NodepodRunner();
      await runner.mount(appFiles);
      await runner.install();
      const started = runner.start();
      await vi.waitFor(() => expect(mocks.nodepod.spawn).toHaveBeenCalled());
      mocks.process.complete({ exitCode: 1, stderr: "SyntaxError", stdout: "" });

      await expect(started).rejects.toThrow("Dev server exited with code 1");
      await vi.waitFor(() => expect(fake.cache.delete).toHaveBeenCalledWith(key));
      expect(await loadCachedDependencies(key as string)).toBeNull();
      runner.dispose();
    });
  });
});
