import assert from "node:assert/strict";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import spawn from "cross-spawn";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const scratch = mkdtempSync(path.join(tmpdir(), "acprouter-package-"));
const npxScratch = mkdtempSync(path.join(tmpdir(), "acprouter-npx-"));

function run(command, args, options = {}) {
  const result = spawn.sync(command, args, {
    cwd: scratch,
    encoding: "utf8",
    timeout: 120_000,
    ...options,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

try {
  run("pnpm", ["pack", "--pack-destination", scratch], { cwd: packageRoot });
  const tarball = readdirSync(scratch).find((name) => name.endsWith(".tgz"));
  assert.ok(tarball, "pnpm pack must produce a tarball");
  writeFileSync(path.join(scratch, "package.json"), '{"private":true,"type":"module"}\n');
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--package-lock=false",
    path.join(scratch, tarball),
    "@types/node@^26.3.0",
  ]);
  const installedRoot = path.join(scratch, "node_modules/@acprouter/cli");
  const installed = JSON.parse(readFileSync(path.join(installedRoot, "package.json"), "utf8"));
  for (const target of Object.values(installed.exports)) {
    for (const filename of typeof target === "string" ? [target] : Object.values(target)) {
      assert.ok(!filename.includes("/src/"), `published export still targets source: ${filename}`);
      accessSync(path.join(installedRoot, filename));
    }
  }
  writeFileSync(
    path.join(scratch, "smoke.mjs"),
    `
import assert from "node:assert/strict";
import { createBridgeAgentApp } from "@acprouter/cli/bridge-agent";
import { computeReconnectDelay, nextBackoffMs, startBridgeConnection } from "@acprouter/cli/bridge-connection";
import { resolveCodexBackend, proxyCodexAppServer } from "@acprouter/cli/codex-app-server-proxy";
import { readPersistentServiceStatus, resolveBridgeStatus, runBackgroundProcess } from "@acprouter/cli/background-service";
import { ensurePinnedRuntime, installRuntimeFromNpm } from "@acprouter/cli/pinned-runtime";
const bridge = createBridgeAgentApp({ dir: process.cwd(), resolveDistribution: () => null });
assert.ok(bridge.app);
await bridge.disposeAllSessions();
assert.equal(typeof startBridgeConnection, "function");
assert.equal(nextBackoffMs(false, 1000), 2000);
assert.ok(computeReconnectDelay(true, 1000) >= 250);
assert.equal(typeof proxyCodexAppServer, "function");
for (const shared of [readPersistentServiceStatus, resolveBridgeStatus, runBackgroundProcess, ensurePinnedRuntime, installRuntimeFromNpm]) assert.equal(typeof shared, "function");
assert.deepEqual(resolveCodexBackend({ ACPROUTER_CODEX_REAL_PATH: process.execPath }, ["--version"]), { command: process.execPath, args: ["--version"] });
`,
  );
  run(process.execPath, ["smoke.mjs"]);
  writeFileSync(
    path.join(scratch, "smoke.ts"),
    `
import { createBridgeAgentApp, type BridgeAgentDeps } from "@acprouter/cli/bridge-agent";
import { startBridgeConnection, type BridgeConnectionConfig, type BridgeConnectionHandle } from "@acprouter/cli/bridge-connection";
import { proxyCodexAppServer } from "@acprouter/cli/codex-app-server-proxy";
import { runBackgroundProcess, type BackgroundProcessOptions, type ServiceIdentity } from "@acprouter/cli/background-service";
import { ensurePinnedRuntime, type PinnedRuntime } from "@acprouter/cli/pinned-runtime";
const service: ServiceIdentity | null = null;
const background: BackgroundProcessOptions | null = null;
const runtime: PinnedRuntime | null = null;
void [service, background, runtime, runBackgroundProcess, ensurePinnedRuntime];
const deps: BridgeAgentDeps = { dir: "." };
const config: BridgeConnectionConfig = { server: "http://localhost", machineId: "test", dir: ".", intendedAgentSlug: null };
const handle: BridgeConnectionHandle | null = null;
void [createBridgeAgentApp(deps), startBridgeConnection, config, handle, proxyCodexAppServer];
`,
  );
  writeFileSync(
    path.join(scratch, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        types: ["node"],
      },
      include: ["smoke.ts"],
    }),
  );
  const compilerRoot = path.dirname(require.resolve("typescript/package.json"));
  const compiler = JSON.parse(readFileSync(path.join(compilerRoot, "package.json"), "utf8")).bin
    .tsc;
  run(process.execPath, [
    path.join(compilerRoot, compiler),
    "--project",
    path.join(scratch, "tsconfig.json"),
  ]);
  // Exercise npm's default executable selection, which direct node calls bypass.
  // A separate cache makes this a check of the packed release, not a cached CLI.
  const npxOptions = {
    cwd: npxScratch,
    env: { ...process.env, npm_config_cache: path.join(npxScratch, "npm-cache") },
  };
  const packedCli = ["--yes", `file:${path.join(scratch, tarball)}`];
  assert.equal(run("npx", [...packedCli, "--version"], npxOptions).trim(), installed.version);
  assert.match(run("npx", [...packedCli, "--help"], npxOptions), /Usage:/);
  assert.match(run("npx", [...packedCli, "connect", "--help"], npxOptions), /--token/);
  assert.equal(
    JSON.parse(
      run(
        "npx",
        [...packedCli, "stop", "--json", "--home", path.join(scratch, "bridge-home")],
        npxOptions,
      ),
    ).action,
    "not_running",
  );
  // Exercise the installed bin shim, including the project-local pnpm path.
  const project = path.join(scratch, "pnpm-project");
  mkdirSync(project);
  writeFileSync(path.join(project, "package.json"), '{"private":true}\n');
  run("pnpm", ["add", "--ignore-scripts", path.join(scratch, tarball)], { cwd: project });
  const executable = path.join(project, "node_modules/.bin/acprouter");
  const bin = (...args) => run(executable, args, { cwd: project });
  assert.equal(bin("--version").trim(), installed.version);
  assert.match(
    run("pnpm", ["exec", "acprouter", "connect", "--help"], { cwd: project }),
    /--token/,
  );
  assert.match(bin("update", "--help"), /--check/);
  assert.match(bin("agents", "list", "--help"), /--json/);
  assert.match(bin("logs", "--help"), /--follow/);
  const home = path.join(project, "bridge-home");
  assert.equal(JSON.parse(bin("status", "--home", home, "--json")).status, "stopped");
  assert.equal(JSON.parse(bin("stop", "--home", home, "--json")).action, "not_running");

  // A live PID with a saved enrollment lets the packed commands run without
  // touching the host bridge. Never issue stop/restart against this fixture.
  mkdirSync(home);
  const fixture = (name, data) => writeFileSync(path.join(home, name), JSON.stringify(data));
  fixture("config.json", {
    server: "https://router.example",
    machineId: "private-id",
    dir: project,
  });
  fixture("bridge.pid", { pid: process.pid, startedAt: new Date().toISOString() });
  fixture("bridge.heartbeat.json", {
    pid: process.pid,
    updatedAt: new Date().toISOString(),
    connected: true,
    version: installed.version,
  });
  const inspect = (command, ...args) => JSON.parse(bin(command, "--json", "--home", home, ...args));
  assert.equal(inspect("start").action, "already_running");
  assert.equal(inspect("wait", "--timeout", "1").connected, true);
  assert.equal(inspect("status").bridgeVersion, installed.version);
  assert.equal(inspect("doctor").ok, true);

  const cli = path.join(installedRoot, "bin/acprouter.mjs");
  assert.match(run(process.execPath, [cli, "--help"]), /Usage:/);
  assert.equal(run(process.execPath, [cli, "--version"]).trim(), installed.version);
  const proxy = path.join(installedRoot, "bin/codex-app-server.mjs");
  if (process.platform !== "win32") accessSync(proxy, constants.X_OK);
  assert.equal(
    run(
      process.platform === "win32" ? process.execPath : proxy,
      [...(process.platform === "win32" ? [proxy] : []), "-e", 'process.stdout.write("proxy-ok")'],
      { input: "", env: { ...process.env, ACPROUTER_CODEX_REAL_PATH: process.execPath } },
    ),
    "proxy-ok",
  );
  console.log(
    "PASS: installed tarball exports, TypeScript declarations, npx, pnpm exec acprouter and executable Codex proxy",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(npxScratch, { recursive: true, force: true });
}
