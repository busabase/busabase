import { afterEach, describe, expect, it, vi } from "vitest";
import sdkManifest from "../../../apps/busabase-sdk/package.json";
import {
  BUSABASE_SDK_PACKAGES,
  leanInstallManifest,
  packagesToWarm,
  rememberInstalledHere,
  warmRegistry,
  warmRegistryForManifest,
} from "../src/domains/airapp/components/runners/lean-install";

const plan = { runtime: "node", install: "npm install", start: "npm run dev" } as const;
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    scripts: { dev: "node server.js" },
    dependencies: { hono: "4.12.29", "busabase-sdk": "1.7.0" },
    devDependencies: { "esbuild-wasm": "0.28.1" },
    ...extra,
  });
/** The shape of every Busabase template: a bundling script nobody runs at start. */
const app = (extra: Record<string, string> = {}, pkg = manifest()) => ({
  "package.json": pkg,
  "server.js": 'import { app } from "./server/hono.js";\nimport fs from "node:fs";',
  "server/hono.js": 'import { Hono } from "hono";\nexport const app = new Hono();',
  "scripts/bundle-sdk.mjs": 'import * as esbuild from "esbuild-wasm";',
  ...extra,
});

describe("leanInstallManifest", () => {
  it("leaves out a development package only the build script uses", () => {
    const lean = leanInstallManifest(app(), plan);
    expect(lean?.skipped).toEqual(["esbuild-wasm"]);
    expect(JSON.parse(lean?.packageJson ?? "")).toEqual({
      ...JSON.parse(manifest()),
      devDependencies: {},
    });
  });

  it.each([
    ["a static import", 'import * as esbuild from "esbuild-wasm";'],
    ["a side-effect import", 'import "esbuild-wasm/esm/browser.js";'],
    ["a dynamic import", 'const e = await import("esbuild-wasm");'],
    ["a require", 'const e = require("esbuild-wasm");'],
    ["a re-export", 'export * from "esbuild-wasm";'],
    ["a computed import", "const e = await import(name);"],
    ["a templated import", "const e = await import(`esbuild-$" + "{kind}`);"],
    ["a child process", 'import { spawn } from "node:child_process";'],
    ["createRequire", 'import { createRequire } from "node:module";'],
    ["a node_modules path", 'app.get("/lib", () => read("node_modules/esbuild-wasm/x.js"));'],
    ["an unresolvable file", 'import "./generated.js";'],
    ["a subpath import", 'import "#internal";'],
  ])("keeps everything when the running app has %s", (_label, source) => {
    expect(leanInstallManifest(app({ "server/hono.js": source }), plan)).toBeNull();
  });

  it.each([
    ["a tool runs the app", { scripts: { dev: "vite" } }],
    ["node is given a loader", { scripts: { dev: "node --import tsx server.ts" } }],
    ["the dev script chains commands", { scripts: { dev: "node build.js && node server.js" } }],
    ["a predev script runs", { scripts: { dev: "node server.js", predev: "node build.js" } }],
    ["a postinstall script runs", { scripts: { dev: "node server.js", postinstall: "x" } }],
    ["it is a workspace", { workspaces: ["packages/*"] }],
    ["there is nothing to skip", { devDependencies: {} }],
  ])("installs as declared when %s", (_label, extra) => {
    expect(leanInstallManifest(app({}, manifest(extra)), plan)).toBeNull();
  });

  it("is not put off by ordinary template strings and methods", () => {
    const source =
      'import { Hono } from "hono";\nconsole.log(`ready on ${port}`);\nawait import("./late.js");';
    expect(
      leanInstallManifest(app({ "server/hono.js": source, "server/late.js": "" }), plan)?.skipped,
    ).toEqual(["esbuild-wasm"]);
  });

  it("installs as declared for a custom command, npm ci, or a broken manifest", () => {
    expect(leanInstallManifest(app(), { ...plan, install: "npm ci" })).toBeNull();
    expect(leanInstallManifest(app(), { ...plan, start: "node server.js" })).toBeNull();
    expect(leanInstallManifest(app({}, "{"), plan)).toBeNull();
  });
});

describe("packagesToWarm", () => {
  it("names the direct packages and what the SDK pulls in", () => {
    const names = packagesToWarm(app(), leanInstallManifest(app(), plan)?.packageJson ?? "");
    expect(names).toEqual(["hono", "busabase-sdk", ...BUSABASE_SDK_PACKAGES]);
  });

  it("covers every dependency the SDK declares", () => {
    expect(BUSABASE_SDK_PACKAGES).toEqual(
      expect.arrayContaining(Object.keys(sdkManifest.dependencies)),
    );
  });

  it("skips non-registry ranges, custom registries and large apps", () => {
    const local = manifest({ dependencies: { a: "file:../a", b: "npm:c@1", d: "^1" } });
    expect(packagesToWarm(app(), local)).toEqual(["d", "esbuild-wasm"]);
    expect(packagesToWarm(app({ ".npmrc": "registry=https://x" }), manifest())).toEqual([]);
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, "1.0.0"]));
    expect(packagesToWarm(app(), manifest({ dependencies: many }))).toEqual([]);
  });
});

describe("warmRegistry", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Nodepod's registry cache, holding `known` as [package, stored at]. */
  const stubCache = (known: Array<[string, number]> = []) => {
    const entries = new Map(
      known.map(([name, at]) => [
        `https://registry.npmjs.org/${name}`,
        new Response("{}", { headers: { "x-nodepod-stored-at": String(at) } }),
      ]),
    );
    const open = vi.fn(async (_name: string) => ({
      match: async (url: string) => entries.get(url),
      put: async (url: string, response: Response) => void entries.set(url, response),
    }));
    vi.stubGlobal("caches", { open });
    return { entries, open };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("asks for each package once, skips known ones, and swallows failures", async () => {
    const fetchMock = vi.fn(async (_url: string) => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchMock);
    stubCache([
      ["hono", Date.now()],
      ["stale", Date.now() - 7 * 60 * 60 * 1000],
    ]);
    warmRegistry(["hono", "stale", "@orpc/client"]);
    await settle();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://registry.npmjs.org/stale",
      "https://registry.npmjs.org/@orpc%2fclient",
    ]);
  });

  it("leaves the answer where the engine looks before going to the network", async () => {
    const body = '{"name":"handed-over","versions":{"1.0.0":{}}}';
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { vary: "accept" } }));
    const { entries, open } = stubCache();
    warmRegistry(["handed-over"]);
    await settle();
    expect(open).toHaveBeenCalledWith("nodepod-registry-v1");
    const stored = entries.get("https://registry.npmjs.org/handed-over");
    expect(await stored?.text()).toBe(body);
    expect(Date.now() - Number(stored?.headers.get("x-nodepod-stored-at"))).toBeLessThan(5000);
    expect(stored?.headers.get("vary")).toBeNull();
  });

  it.each([
    ["a sign-in page", new Response("<html>Sign in</html>")],
    ["JSON that is not a package", new Response('{"error":"blocked"}')],
    ["an error status", new Response('{"versions":{}}', { status: 503 })],
  ])("does not store %s", async (label, response) => {
    vi.stubGlobal("fetch", async () => response);
    const { entries } = stubCache();
    warmRegistry([`bad ${label}`]);
    await settle();
    expect(entries.size).toBe(0);
  });

  it("does not warm an app this browser has already installed", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response('{"versions":{}}'));
    vi.stubGlobal("fetch", fetchMock);
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
    stubCache();
    const pkg = manifest({ dependencies: { "installed-a": "1.0.0" } });
    rememberInstalledHere(pkg);
    warmRegistryForManifest(pkg, []);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    // A changed manifest is a new install.
    warmRegistryForManifest(manifest({ dependencies: { "installed-a": "2.0.0" } }), []);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("warms from package.json alone, once, without the development packages", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response('{"versions":{}}'));
    vi.stubGlobal("fetch", fetchMock);
    stubCache();
    const pkg = manifest({ dependencies: { "early-a": "1.0.0", "early-b": "^2" } });
    warmRegistryForManifest(pkg, [".npmrc"]);
    warmRegistryForManifest("{", []);
    warmRegistryForManifest(pkg, []);
    warmRegistry(["early-a", "early-b"]);
    await settle();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://registry.npmjs.org/early-a",
      "https://registry.npmjs.org/early-b",
    ]);
  });
});
