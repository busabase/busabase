import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDaemonConfig, updateDaemonConfig } from "./daemon/store";
import { registerDaemonCommand } from "./daemon-command";

/** Everything but the computer's own service manager is real: files, requests, a server. */
const lifecycle = vi.hoisted(() => ({
  running: false,
  stuck: false,
  startsAtSignIn: false,
  version: "1.0.0",
  started: [] as Array<{ atSignIn: boolean }>,
  removed: 0,
}));

vi.mock("./daemon/lifecycle.js", () => ({
  ensureRuntime: async (version: string) => ({ version }),
  startRuntime: async (_runtime: unknown, { atSignIn }: { atSignIn: boolean }) => {
    lifecycle.started.push({ atSignIn });
    Object.assign(lifecycle, { running: true, startsAtSignIn: atSignIn });
    return {};
  },
  stopRunning: async () => {
    const was = lifecycle.running;
    lifecycle.running = false;
    return was;
  },
  removeService: async () => {
    lifecycle.running = false;
    lifecycle.removed += 1;
  },
  readDaemon: () => ({
    running: lifecycle.running,
    stuck: lifecycle.stuck,
    version: lifecycle.version,
    startsAtSignIn: lifecycle.startsAtSignIn,
    logPath: "/log",
  }),
  readLog: () => [],
  waitForServer: async () => ({ status: "connected", since: "2027-01-01T00:00:00.000Z" }),
}));

const originalEnv = { HOME: process.env.HOME, BUSABASE_API_KEY: process.env.BUSABASE_API_KEY };
let home: string;
let server: Server;
let url: string;
let asked: string[];
let answer: (path: string, token: string) => { status: number; body: unknown } | undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "busabase-daemon-command-"));
  process.env.HOME = home;
  delete process.env.BUSABASE_API_KEY;
  Object.assign(lifecycle, {
    running: false,
    stuck: false,
    startsAtSignIn: false,
    version: "1.0.0",
    started: [],
    removed: 0,
  });
  asked = [];
  answer = () => undefined;
  let approved = false;
  server = createServer((request, response) => {
    const path = (request.url ?? "").split("?")[0] ?? "";
    const token = (request.headers.authorization ?? "").replace("Bearer ", "");
    let text = "";
    request.on("data", (chunk) => {
      text += chunk;
    });
    request.on("end", () => {
      asked.push(`${path.split("/").pop()} ${token}`.trim());
      const send = (status: number, body: unknown) =>
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(body));
      const said = answer(path, token);
      if (said) return send(said.status, said.body);
      if (path.endsWith("/register")) {
        if (!token.startsWith("sk_")) return send(401, { message: "Sign in again." });
        const { name, endSignIn } = JSON.parse(text) as { name: string; endSignIn: boolean };
        asked.push(`endSignIn ${endSignIn}`);
        return send(200, {
          computerId: "computer-1",
          credential: "credential-1",
          name,
          agents: [],
          url: `${url}/dashboard/team/agents`,
        });
      }
      if (path.endsWith("/check-in"))
        return send(200, { active: true, name: "Renamed on the web" });
      if (path.endsWith("/disconnect")) return send(200, { ok: true });
      if (path.endsWith("/device/code"))
        return send(200, {
          device_code: "device-secret",
          user_code: "ABCD-EFGH",
          verification_uri: `${url}/device`,
          verification_uri_complete: `${url}/device?user_code=ABCD-EFGH`,
          interval: 1,
          expires_in: 900,
        });
      if (path.endsWith("/device/token")) {
        if (!approved) {
          approved = true;
          return send(400, { error: "authorization_pending" });
        }
        return send(200, { access_token: "one-time", token_type: "Bearer" });
      }
      return send(200, { credentialType: "api_key", apiKey: "sk_one_time" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(async () => {
  for (const [name, value] of Object.entries(originalEnv))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

async function run(
  args: string[],
  { apiKey, baseUrl = url }: { apiKey?: string; baseUrl?: string } = {},
) {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    printed.push(line);
  });
  const program = new Command().exitOverride();
  registerDaemonCommand(program, {
    addGlobalFlags: (cmd) => cmd.option("--base-url <url>"),
    version: () => "1.0.0",
    connection: (opts) => ({
      baseUrl: (opts.baseUrl as string | undefined) ?? baseUrl,
      apiKey,
      output: "json",
    }),
  });
  if (apiKey) {
    process.env.BUSABASE_API_KEY = apiKey;
    process.env.BUSABASE_BASE_URL = url;
  }
  try {
    await program.parseAsync(["daemon", ...args], { from: "user" });
  } finally {
    delete process.env.BUSABASE_BASE_URL;
  }
  return JSON.parse(printed.join("\n")) as Record<string, unknown>;
}

const connect = () =>
  updateDaemonConfig(() => ({
    servers: [
      { server: url, computerId: "computer-1", credential: "credential-1", name: "Laptop", url },
    ],
  }));

describe("daemon start", () => {
  it("uses the account already signed in here, and leaves that sign-in alone", async () => {
    const said = await run(["start"], { apiKey: "sk_saved" });
    expect(said).toMatchObject({ status: "connected", url: `${url}/dashboard/team/agents` });
    expect(asked).toEqual(["register none", "register sk_saved", "endSignIn false"]);
    expect(lifecycle.started).toEqual([{ atSignIn: true }]);
    const { servers } = readDaemonConfig();
    expect(servers).toMatchObject([{ server: url, credential: "credential-1" }]);
    expect(JSON.stringify(servers)).not.toContain("sk_saved");
  });

  it("starts nothing again when it is already up to date", async () => {
    connect();
    lifecycle.running = true;
    await run(["start"]);
    expect(asked).toEqual(["check-in credential-1"]);
    expect(lifecycle.started).toEqual([]);
    expect(readDaemonConfig().servers).toMatchObject([{ name: "Renamed on the web" }]);
  });

  it("starts again with the server it is connected to when none is named", async () => {
    connect();
    expect(await run(["start"], { baseUrl: "https://busabase.com" })).toMatchObject({
      status: "connected",
      server: url,
    });
    expect(asked).toEqual(["check-in credential-1"]);
    expect(lifecycle.started).toEqual([{ atSignIn: true }]);
  });

  it("replaces an older version that is still running", async () => {
    connect();
    Object.assign(lifecycle, { running: true, version: "0.9.0" });
    await run(["start"]);
    expect(lifecycle.started).toEqual([{ atSignIn: true }]);
  });

  it("does not start by itself later when told not to", async () => {
    await run(["start", "--no-autostart"], { apiKey: "sk_saved" });
    expect(lifecycle.started).toEqual([{ atSignIn: false }]);
  });

  it("stops starting by itself when told so while it runs", async () => {
    connect();
    Object.assign(lifecycle, { running: true, startsAtSignIn: true });
    await run(["start", "--no-autostart"]);
    expect(lifecycle.started).toEqual([{ atSignIn: false }]);
  });

  it("tells the running process about folders new to PATH, without starting it again", async () => {
    connect();
    lifecycle.running = true;
    const remembered = mkdtempSync(join(home, "remembered-"));
    const added = mkdtempSync(join(home, "added-"));
    updateDaemonConfig(() => ({ searchPath: [remembered, join(home, "gone")] }));
    const path = process.env.PATH;
    process.env.PATH = added;
    try {
      await run(["start"]);
    } finally {
      process.env.PATH = path;
    }
    expect(readDaemonConfig().searchPath).toEqual([added, remembered]);
    expect(lifecycle.started).toEqual([]);
  });

  it("connects again as the same computer after it was removed on the web", async () => {
    connect();
    const { deviceId } = readDaemonConfig();
    answer = (path) =>
      path.endsWith("/check-in") ? { status: 401, body: { message: "Disconnected." } } : undefined;
    await run(["start"], { apiKey: "sk_saved" });
    expect(asked).toContain("register sk_saved");
    expect(readDaemonConfig()).toMatchObject({ deviceId, servers: [{ server: url }] });
  });

  it("starts with what it has while the server cannot be reached", async () => {
    connect();
    answer = () => ({ status: 502, body: null });
    await run(["start"]);
    expect(lifecycle.started).toHaveLength(1);
  });

  it("asks nobody to sign in to a server that cannot do this yet", async () => {
    answer = () => ({ status: 404, body: { message: undefined } });
    await expect(run(["start"])).rejects.toThrow("cannot use agents on your own computers yet");
    expect(asked).toEqual(["register none"]);
  });

  it("hands an agent the link, and finishes when the same command runs again", async () => {
    const first = await run(["start"]);
    expect(first).toMatchObject({
      status: "waiting for approval",
      verification_url: expect.stringContaining("ABCD-EFGH"),
      user_code: "ABCD-EFGH",
    });
    expect(JSON.stringify(first)).not.toContain("device-secret");
    expect(lifecycle.started).toEqual([]);
    const second = await run(["start"]);
    expect(second).toMatchObject({ status: "connected" });
    // Used for this alone: the server ends it, and nothing of it stays here.
    expect(asked).toContain("endSignIn true");
    expect(JSON.stringify(readDaemonConfig())).not.toContain("one_time");
  }, 20_000);
});

describe("daemon remove", () => {
  it("disconnects and stops running for good", async () => {
    connect();
    const said = await run(["remove"]);
    expect(said).toMatchObject({ removed: [url], notTold: [] });
    expect(asked).toEqual(["disconnect credential-1"]);
    expect(lifecycle.removed).toBe(1);
    expect(readDaemonConfig().servers).toEqual([]);
  });

  it("says so when the server still lists this computer", async () => {
    connect();
    answer = () => ({ status: 502, body: null });
    expect(await run(["remove"])).toMatchObject({ notTold: [url] });
    expect(readDaemonConfig().servers).toEqual([]);
  });

  it("keeps the other servers connected", async () => {
    connect();
    updateDaemonConfig(({ servers }) => ({
      servers: [...servers, { ...servers[0], server: "https://other.example" } as never],
    }));
    await run(["remove", "--base-url", url]);
    expect(lifecycle.removed).toBe(0);
    expect(readDaemonConfig().servers.map((item) => item.server)).toEqual([
      "https://other.example",
    ]);
  });
});

it("says how to connect when there is nothing to restart", async () => {
  await expect(run(["restart"])).rejects.toThrow("daemon start");
});
