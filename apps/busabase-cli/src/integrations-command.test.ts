import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EXIT_CODES } from "./errors";
import {
  type AgentIntegrationLike,
  integrationsSettingsUrl,
  requestConnectLink,
  waitForIntegration,
} from "./integrations-command";
import { runCli } from "./run";

const BASE = "http://localhost:15419";
const LINK = {
  status: "link",
  slug: "linear",
  name: "Linear",
  scope: "personal",
  connectUrl: `${BASE}/integrations/connect/abc123`,
  expiresAt: "2026-12-17T10:30:00.000Z",
  message: `Open ${BASE}/integrations/connect/abc123 to connect Linear: …`,
};
const originalFetch = global.fetch;
let home: string;
let originalHome: string | undefined;

beforeAll(async () => {
  originalHome = process.env.HOME;
  home = await mkdtemp(join(tmpdir(), "busabase-integrations-home-"));
  process.env.HOME = home;
  await mkdir(join(home, ".busabase"), { recursive: true });
  await writeFile(join(home, ".busabase", "config.json"), JSON.stringify({ "space-index": "off" }));
});

afterAll(async () => {
  process.env.HOME = originalHome;
  await rm(home, { force: true, recursive: true });
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Route a fake server by `METHOD /path`; records every request it sees. */
const fakeServer = (routes: Record<string, (body: unknown) => Response>) => {
  const seen: Array<{ route: string; body: unknown }> = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const route = `${request.method} ${new URL(request.url).pathname}`;
    const text = await request.text();
    const body = text ? JSON.parse(text) : null;
    seen.push({ route, body });
    const handler = routes[route];
    return handler ? handler(body) : json({ error: "Not found", path: route }, 404);
  }) as typeof fetch;
  return seen;
};

const captureOutput = () => {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args) => void out.push(args.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...args) => void err.push(args.join(" ")));
  return { out, err };
};

describe("requestConnectLink", () => {
  it("falls back to Settings on a server without the endpoint", async () => {
    const routeMissing = Object.assign(new Error("Not found"), {
      status: 404,
      code: "HTTP_404",
    });
    const result = await requestConnectLink(
      () => Promise.reject(routeMissing),
      "https://busabase.example/",
      "space",
    );
    expect(result).toMatchObject({
      status: "unsupported",
      connectUrl: null,
      settingsUrl: "https://busabase.example/dashboard?settings=space&tab=space-integrations",
    });
    expect(result.message).toContain("Never ask the user to paste a password or token");
  });

  it("passes the server's own answer through: an unknown provider is not a missing route", async () => {
    const unknown = Object.assign(new Error("No ready-made integration"), {
      status: 404,
      code: "NOT_FOUND",
      data: { body: { code: "NOT_FOUND" } },
    });
    await expect(requestConnectLink(() => Promise.reject(unknown), BASE, "personal")).rejects.toBe(
      unknown,
    );
  });

  it("points personal integrations at account settings", () => {
    expect(integrationsSettingsUrl(BASE, "personal")).toBe(
      `${BASE}/dashboard?settings=account&tab=integrations`,
    );
  });
});

describe("waitForIntegration", () => {
  const clock = () => {
    let now = 0;
    const sleep = async (ms: number) => {
      now += ms;
    };
    return { now: () => now, sleep };
  };

  it("returns once the integration in the asked scope is active", async () => {
    const pages: AgentIntegrationLike[][] = [
      [],
      [{ slug: "linear", scope: "personal", status: "pending" }],
      [
        // A space integration of the same name does not count for a personal link.
        { slug: "linear", scope: "space", status: "active" },
        { slug: "linear", scope: "personal", status: "pending" },
      ],
      [{ slug: "linear", scope: "personal", status: "active" }],
    ];
    let calls = 0;
    const { now, sleep } = clock();
    const outcome = await waitForIntegration({
      slug: "linear",
      scope: "personal",
      list: async () => ({ integrations: pages[Math.min(calls++, pages.length - 1)] ?? [] }),
      timeoutMs: 60_000,
      now,
      sleep,
    });
    expect(outcome).toEqual({
      kind: "connected",
      integration: { slug: "linear", scope: "personal", status: "active" },
    });
    expect(calls).toBe(4);
  });

  it("gives up when the budget runs out, with what it last saw", async () => {
    const { now, sleep } = clock();
    const outcome = await waitForIntegration({
      slug: "linear",
      scope: "personal",
      list: async () => ({
        integrations: [{ slug: "linear", scope: "personal", status: "pending" }],
      }),
      timeoutMs: 10_000,
      pollMs: 3_000,
      now,
      sleep,
    });
    expect(outcome).toMatchObject({ kind: "timeout", integration: { status: "pending" } });
  });
});

describe("busabase-cli integrations connect", () => {
  it("asks for a personal link and tells an agent to hand it over and end the turn", async () => {
    const seen = fakeServer({ "POST /api/v1/integrations/connect": () => json(LINK) });
    const { out, err } = captureOutput();
    expect(
      await runCli([
        "--base-url",
        BASE,
        "integrations",
        "connect",
        "--provider",
        "linear",
        "--output",
        "json",
      ]),
    ).toBe(0);
    expect(seen).toEqual([
      {
        route: "POST /api/v1/integrations/connect",
        body: { provider: "linear", scope: "personal" },
      },
    ]);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ connectUrl: LINK.connectUrl });
    // vitest's stdin is not a TTY: the run looks like an agent harness.
    expect(err.join("\n")).toContain(
      "[AI agent] Send connectUrl to the user as your final message",
    );
  });

  it("sends a custom server for the space", async () => {
    const seen = fakeServer({
      "POST /api/v1/integrations/connect": () =>
        json({ ...LINK, slug: "tools", name: "Team tools", scope: "space" }),
    });
    captureOutput();
    expect(
      await runCli([
        "--base-url",
        BASE,
        "integrations",
        "connect",
        "--server-url",
        "https://mcp.example.com/mcp",
        "--name",
        "Team tools",
        "--scope",
        "space",
      ]),
    ).toBe(0);
    expect(seen[0]?.body).toEqual({
      serverUrl: "https://mcp.example.com/mcp",
      name: "Team tools",
      scope: "space",
    });
  });

  it("refuses to guess between --provider and --server-url", async () => {
    const seen = fakeServer({});
    captureOutput();
    expect(await runCli(["--base-url", BASE, "integrations", "connect"])).toBe(EXIT_CODES.USAGE);
    expect(
      await runCli([
        "--base-url",
        BASE,
        "integrations",
        "connect",
        "--provider",
        "linear",
        "--server-url",
        "https://mcp.example.com/mcp",
      ]),
    ).toBe(EXIT_CODES.USAGE);
    expect(seen).toEqual([]);
  });

  it("points at Settings on a server that predates connect links", async () => {
    fakeServer({});
    const { out } = captureOutput();
    expect(
      await runCli([
        "--base-url",
        BASE,
        "integrations",
        "connect",
        "--provider",
        "linear",
        "--output",
        "json",
      ]),
    ).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      status: "unsupported",
      settingsUrl: `${BASE}/dashboard?settings=account&tab=integrations`,
    });
  });

  it("keeps the server's refusal as the command's error", async () => {
    fakeServer({
      "POST /api/v1/integrations/connect": () =>
        json(
          {
            error: "Connecting an integration needs a write-level or higher Agent key.",
            code: "FORBIDDEN",
          },
          403,
        ),
    });
    const { err } = captureOutput();
    expect(
      await runCli(["--base-url", BASE, "integrations", "connect", "--provider", "linear"]),
    ).toBe(EXIT_CODES.FORBIDDEN);
    expect(err.join("\n")).toContain("write-level");
  });

  it("with --wait, prints the link first and returns once the person has connected", async () => {
    let lists = 0;
    fakeServer({
      "POST /api/v1/integrations/connect": () => json(LINK),
      "GET /api/v1/integrations": () => {
        lists += 1;
        return json({
          integrations: [
            {
              slug: "linear",
              name: "Linear",
              scope: "personal",
              status: lists < 2 ? "pending" : "active",
              statusMessage: null,
              toolCount: lists < 2 ? null : 87,
              canCall: true,
            },
          ],
          available: [],
        });
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const { out } = captureOutput();
      const run = runCli([
        "--base-url",
        BASE,
        "integrations",
        "connect",
        "--provider",
        "linear",
        "--wait",
        "--output",
        "json",
      ]);
      await vi.runAllTimersAsync();
      expect(await run).toBe(0);
      expect(lists).toBe(2);
      expect(out[0]).toContain(LINK.connectUrl);
      expect(JSON.parse(out.at(-1) ?? "")).toMatchObject({ slug: "linear", status: "active" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("with --wait, times out without pretending anything failed", async () => {
    fakeServer({
      "POST /api/v1/integrations/connect": () => json(LINK),
      "GET /api/v1/integrations": () => json({ integrations: [], available: [] }),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const { err } = captureOutput();
      const run = runCli([
        "--base-url",
        BASE,
        "integrations",
        "connect",
        "--provider",
        "linear",
        "--wait",
        "--wait-timeout",
        "5",
      ]);
      await vi.runAllTimersAsync();
      expect(await run).toBe(EXIT_CODES.TIMEOUT);
      expect(err.join("\n")).toContain("The link still works until");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("busabase-cli integrations tools", () => {
  const INTEGRATION = {
    slug: "linear",
    name: "Linear",
    scope: "personal",
    status: "active",
    statusMessage: null,
    toolCount: 3,
    canCall: true,
  };
  const FULL = [
    {
      name: "list_issues",
      description: "List issues in a team.\nFilters by state.",
      inputSchema: { type: "object", properties: { teamId: { type: "string" } } },
      readOnly: true,
    },
    {
      name: "get_issue",
      description: "Get one issue.",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
      readOnly: true,
    },
    {
      name: "create_issue",
      description: "Create an issue.",
      inputSchema: { type: "object", properties: { title: { type: "string" } } },
      readOnly: false,
    },
  ];

  /** A server from before `tool` / `detail`: ignores both, always answers in full, no `detail`. */
  const oldServer = () => {
    const queries: URLSearchParams[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      queries.push(url.searchParams);
      if (request.method === "GET" && url.pathname === "/api/v1/integrations/linear/tools") {
        return json({ integration: INTEGRATION, tools: FULL });
      }
      return json({ error: "Not found" }, 404);
    }) as typeof fetch;
    return queries;
  };

  const run = async (...flags: string[]) => {
    const { out, err } = captureOutput();
    const code = await runCli([
      "--base-url",
      BASE,
      "integrations",
      "tools",
      "--slug",
      "linear",
      ...flags,
      "--output",
      "json",
    ]);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  it("sends --tool and --detail to the server", async () => {
    const queries = oldServer();
    await run("--tool", "get_issue");
    expect(queries[0]?.get("tool")).toBe("get_issue");
    await run("--detail", "summary");
    expect(queries[1]?.get("detail")).toBe("summary");
  });

  it("keeps the default answer in full, schemas included", async () => {
    oldServer();
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(JSON.parse(out).tools).toEqual(FULL);
  });

  it("narrows to one tool itself when an older server ignored --tool", async () => {
    oldServer();
    const { code, out } = await run("--tool", "get_issue");
    expect(code).toBe(0);
    const result = JSON.parse(out);
    expect(result.tools).toEqual([FULL[1]]);
    expect(result).toMatchObject({ detail: "full", total: 3 });
  });

  it("summarizes itself when an older server ignored --detail summary", async () => {
    oldServer();
    const { out } = await run("--detail", "summary");
    expect(JSON.parse(out).tools).toEqual([
      { name: "list_issues", description: "List issues in a team.", readOnly: true },
      { name: "get_issue", description: "Get one issue.", readOnly: true },
      { name: "create_issue", description: "Create an issue.", readOnly: false },
    ]);
  });

  it("answers an unknown --tool with the closest names, against an older server too", async () => {
    oldServer();
    const { code, err } = await run("--tool", "list_issue");
    expect(code).toBe(EXIT_CODES.NOT_FOUND);
    expect(err).toContain('Linear has no tool named "list_issue". Closest: "list_issues"');
  });

  it("trusts a server that applied the selection itself", async () => {
    global.fetch = vi.fn(async () =>
      json({ integration: INTEGRATION, tools: [FULL[0]], detail: "full", total: 3 }),
    ) as typeof fetch;
    const { out } = await run("--tool", "list_issues");
    expect(JSON.parse(out)).toMatchObject({ tools: [FULL[0]], detail: "full", total: 3 });
  });
});
