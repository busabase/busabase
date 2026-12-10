/** Owns an isolated OSS workspace for the real AgentPanel browser story. */
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = await mkdtemp(path.join(os.tmpdir(), "busabase-picker-qa-"));
const port = Number(process.env.PLAYWRIGHT_PICKER_PORT ?? 34240);
const acpPort = Number(process.env.PLAYWRIGHT_ACP_FIXTURE_PORT ?? 34241);
const token = "sk_qa_busabase_picker_native_fixture";
const agentId = "agt_picker_native_fixture";
await mkdir(path.join(root, "storage"), { recursive: true });
const originalApp = process.cwd();
const qaApp = await mkdtemp(path.resolve(originalApp, "../.qa-busabase-picker-"));
const excluded = new Set([
  ".next",
  "node_modules",
  "test-results",
  "playwright-report",
  "scripts",
  "tests",
  "next.config.mjs",
  "package.json",
]);
for (const item of await readdir(originalApp)) {
  if (excluded.has(item) || item.startsWith(".env")) continue;
  if (item === "public") await symlink(path.join(originalApp, item), path.join(qaApp, item));
  else
    await cp(path.join(originalApp, item), path.join(qaApp, item), {
      recursive: true,
      dereference: true,
    });
}
const packageJson = JSON.parse(await readFile(path.join(originalApp, "package.json"), "utf8"));
await writeFile(
  path.join(qaApp, "package.json"),
  JSON.stringify({ ...packageJson, name: `busabase-picker-qa-${path.basename(root)}` }),
);
await writeFile(path.join(qaApp, ".picker-qa-owned"), root, { mode: 0o600 });
await writeFile(path.join(qaApp, ".gitignore"), ".next/\nnode_modules/\n");
await writeFile(
  path.join(qaApp, "next.config.mjs"),
  [
    `import config from ${JSON.stringify(pathToFileURL(path.join(originalApp, "next.config.mjs")).href)};`,
    `export default {...config,turbopack:{...config.turbopack,root:${JSON.stringify(path.resolve(originalApp, "../../.."))}},experimental:{...config.experimental,turbopackFileSystemCacheForDev:false,optimizePackageImports:[...(config.experimental?.optimizePackageImports??[]),'busabase-core']}};`,
  ].join("\n"),
);
const env = {
  ...process.env,
  PG_DATABASE_URL: `pglite://${path.join(root, "db")}`,
  PG_DATABASE_READ_URL: "",
  STORAGE_URL: `local://${path.join(root, "storage")}?base_url=/api/storage&upload_url=/api/storage/upload`,
  REDIS_URL: "",
  REDIS_CONNECTION_STRING: "",
  KV_URL: "",
  BUDA_ACP_URL: `ws://127.0.0.1:${acpPort}/api/acp`,
  BUDA_API_KEY: token,
  BUDA_AGENT_ID: agentId,
  BUSABASE_ACP_FIXTURE_PORT: String(acpPort),
  BUSABASE_ACP_FIXTURE_TOKEN: token,
  BUSABASE_ACP_FIXTURE_AGENT_ID: agentId,
  BUSABASE_ACP_PICKER_FIXTURE: "1",
  BUSABASE_LOCAL_USER_NAME: "Picker acceptance operator",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  MOONROUTER_API_KEY: "",
  GH_TOKEN: "",
  GITHUB_TOKEN: "",
  NEXT_TELEMETRY_DISABLED: "1",
};
const children = [];
const native = spawn(
  process.execPath,
  ["--import", "tsx", "tests/e2e/fixtures/acp-agent-server.ts"],
  {
    env,
    stdio: "inherit",
  },
);
children.push(native);
const app = spawn(
  process.execPath,
  [path.resolve(originalApp, "../../node_modules/next/dist/bin/next"), "dev", "-p", String(port)],
  {
    cwd: qaApp,
    env: { ...env, NODE_OPTIONS: "--max-old-space-size=3072 --dns-result-order=ipv4first" },
    stdio: "inherit",
  },
);
children.push(app);
await writeFile(
  path.join(root, ".owned-picker-processes.json"),
  JSON.stringify({
    root,
    ownerPid: process.pid,
    appPid: app.pid,
    nativePid: native.pid,
    port,
    acpPort,
    cwd: process.cwd(),
    physicalSourceCopy: qaApp,
  }),
  { mode: 0o600 },
);
console.log(`Picker acceptance fixture root: ${root}`);
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
for (const child of children) child.once("exit", stop);
await Promise.all(children.map((child) => new Promise((resolve) => child.once("exit", resolve))));
if (
  path.dirname(qaApp) !== path.resolve(originalApp, "..") ||
  !path.basename(qaApp).startsWith(".qa-busabase-picker-") ||
  (await readFile(path.join(qaApp, ".picker-qa-owned"), "utf8")) !== root
)
  throw new Error("Refusing to clean a workspace without this task's ownership marker");
await rm(qaApp, { recursive: true, force: true });
await rm(root, { recursive: true, force: true });
// Browser media live in a separate private output directory and are preserved.
