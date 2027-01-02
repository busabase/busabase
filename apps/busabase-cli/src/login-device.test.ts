import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDotEnvFile, writeDotEnvFile } from "./config-file";
import { deviceNameFromHostname, runLogin, runLogout, runRefresh, signInOnce } from "./login";
import { pendingLoginPath, savePendingLogin } from "./pending-login";

const { spawnMock, hostnameMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  hostnameMock: vi.fn<() => string>(),
}));

vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  hostname: hostnameMock,
}));

const CLOUD = "https://busabase.com";
const ACCESS_TOKEN = "opaque-device-session-secret";
const API_KEY = "sk_device_selected_secret";
const originalFetch = global.fetch;
let home: string;
let originalHome: string | undefined;
let stderr: string[];

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(async () => {
  vi.useFakeTimers();
  spawnMock.mockReset();
  hostnameMock.mockReset();
  hostnameMock.mockReturnValue("Build-Box.LOCAL");
  originalHome = process.env.HOME;
  home = await mkdtemp(join(tmpdir(), "busabase-device-"));
  process.env.HOME = home;
  stderr = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(async () => {
  process.env.HOME = originalHome;
  global.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(home, { force: true, recursive: true });
});

describe("runLogin --device-code", () => {
  it("continues authorization when the browser opener is unavailable", async () => {
    const browserProcess = Object.assign(new EventEmitter(), {
      unref: vi.fn(),
    }) as unknown as ChildProcess;
    spawnMock.mockReturnValue(browserProcess);

    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          device_code: "private-device-code",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          verification_uri_complete: `${CLOUD}/device?user_code=ABCD2345`,
          expires_in: 60,
          interval: 1,
        });
      }
      if (request.url.endsWith("/api/auth/device/token")) {
        return jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 });
      }
      if (request.url.endsWith("/api/v1/device/finalize")) {
        return jsonResponse({
          apiKey: API_KEY,
          apiKeyId: "apk_1",
          expiresAt: null,
          credentialType: "api_key",
        });
      }
      if (request.url.endsWith("/api/v1/auth")) {
        return jsonResponse({
          user: { id: "usr_1", email: "dev@example.com" },
          space: { id: "spc_1", name: "Space One" },
          spaces: [{ id: "spc_1", name: "Space One" }],
        });
      }
      throw new Error(`Unexpected request: ${request.url}`);
    }) as typeof fetch;

    const login = runLogin({
      baseUrl: CLOUD,
      deviceCode: true,
      browser: true,
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({ detached: true }),
    );
    // The opened link keeps the server's `user_code` and carries the device hints.
    const openedArgs = spawnMock.mock.calls[0]?.[1] as string[];
    const opened = new URL(openedArgs[openedArgs.length - 1] as string);
    expect(`${opened.origin}${opened.pathname}`).toBe(`${CLOUD}/device`);
    expect(opened.searchParams.get("user_code")).toBe("ABCD2345");
    expect(opened.searchParams.get("device_name")).toBe("Build-Box");
    expect(opened.searchParams.get("device_id")).toBe(loadDotEnvFile().BUSABASE_DEVICE_ID);
    expect(opened.searchParams.get("device_id")).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(() =>
      browserProcess.emit(
        "error",
        Object.assign(new Error("spawn xdg-open ENOENT"), { code: "ENOENT" }),
      ),
    ).not.toThrow();

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(login).resolves.toMatchObject({ status: "signed in", method: "device" });
    expect(loadDotEnvFile().BUSABASE_API_KEY).toBe(API_KEY);
    expect(stderr.join("\n")).toContain(
      "Could not open a browser automatically. Open the URL above manually.",
    );
  });

  it("uses the temporary session only to finalize and persists the selected API key", async () => {
    let tokenPolls = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/api/auth/device/code")) {
        expect(request.headers.get("origin")).toBe(CLOUD);
        return jsonResponse({
          device_code: "private-device-code",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          verification_uri_complete: `${CLOUD}/device?user_code=ABCD2345`,
          expires_in: 60,
          interval: 1,
        });
      }
      if (request.url.endsWith("/api/auth/device/token")) {
        expect(request.headers.get("origin")).toBe(CLOUD);
        tokenPolls += 1;
        return tokenPolls === 1
          ? jsonResponse({ error: "authorization_pending", error_description: "Pending" }, 400)
          : jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 });
      }
      if (request.url.endsWith("/api/v1/device/finalize")) {
        expect(request.headers.get("authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
        expect(await request.json()).toEqual({ deviceCode: "private-device-code" });
        return jsonResponse({
          apiKey: API_KEY,
          apiKeyId: "apk_1",
          expiresAt: "2099-01-01T00:00:00.000Z",
          credentialType: "api_key",
        });
      }
      if (request.url.endsWith("/api/v1/auth")) {
        expect(request.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
        return jsonResponse({
          user: { id: "usr_1", email: "dev@example.com" },
          space: { id: "spc_1", name: "Space One" },
          spaces: [{ id: "spc_1", name: "Space One" }],
          createdSpace: true,
          bootstrapRequired: true,
        });
      }
      throw new Error(`Unexpected request: ${request.url}`);
    }) as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, deviceCode: true, browser: false });
    await vi.advanceTimersByTimeAsync(2_000);
    const summary = await login;

    expect(summary).toMatchObject({
      status: "signed in",
      method: "device",
      credentialType: "api_key",
      createdSpace: "true",
      bootstrapRequired: "true",
    });
    const env = loadDotEnvFile();
    expect(env.BUSABASE_API_KEY).toBe(API_KEY);
    expect(env).not.toHaveProperty("BUSABASE_TOKEN_EXPIRES_AT");
    expect(summary.expiresAt).toBe("2099-01-01T00:00:00.000Z");
    expect(stderr.join("\n")).toContain("ABCD2345");
    expect(stderr.join("\n")).not.toContain(ACCESS_TOKEN);
    expect(stderr.join("\n")).not.toContain(API_KEY);
    expect(JSON.stringify(summary)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(summary)).not.toContain(API_KEY);

    const callsBeforeCredentialActions = vi.mocked(global.fetch).mock.calls.length;
    await expect(runRefresh({ baseUrl: CLOUD, apiKey: API_KEY })).resolves.toMatchObject({
      status: "nothing to refresh",
    });
    expect(vi.mocked(global.fetch).mock.calls).toHaveLength(callsBeforeCredentialActions);
    await expect(runLogout({ baseUrl: CLOUD, apiKey: API_KEY })).resolves.toMatchObject({
      detail: "Agent key cleared locally (revoke it in the dashboard to disable it)",
    });
    expect(vi.mocked(global.fetch).mock.calls).toHaveLength(callsBeforeCredentialActions);
  });

  it("does not save the temporary session when API key finalization fails", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          device_code: "private-device-code",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          expires_in: 60,
          interval: 1,
        });
      }
      if (url.endsWith("/api/auth/device/token")) {
        return jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 });
      }
      if (url.endsWith("/api/v1/device/finalize")) {
        return jsonResponse({ error: "The selected Agent key was deleted" }, 409);
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, deviceCode: true, browser: false });
    const assertion = expect(login).rejects.toThrow(/finalize.*deleted/i);
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    expect(loadDotEnvFile()).not.toHaveProperty("BUSABASE_API_KEY");
  });

  it("honors slow_down and reports denial without saving a credential", async () => {
    let polls = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          device_code: "private-device-code",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          expires_in: 60,
          interval: 1,
        });
      }
      polls += 1;
      return polls === 1
        ? jsonResponse({ error: "slow_down", error_description: "Slow down" }, 400)
        : jsonResponse({ error: "access_denied", error_description: "Denied" }, 400);
    }) as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, deviceCode: true, browser: false });
    const assertion = expect(login).rejects.toThrow(/denied/i);
    await vi.advanceTimersByTimeAsync(7_000);
    await assertion;
    expect(loadDotEnvFile()).not.toHaveProperty("BUSABASE_API_KEY");
  });

  it("reassures the user after several pending polls instead of looking frozen", async () => {
    let tokenPolls = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          device_code: "private-device-code",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          expires_in: 60,
          interval: 1,
        });
      }
      if (url.endsWith("/api/auth/device/token")) {
        tokenPolls += 1;
        return tokenPolls <= 5
          ? jsonResponse({ error: "authorization_pending", error_description: "Pending" }, 400)
          : jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 });
      }
      if (url.endsWith("/api/v1/device/finalize")) {
        return jsonResponse({
          apiKey: API_KEY,
          apiKeyId: "apk_1",
          expiresAt: null,
          credentialType: "api_key",
        });
      }
      if (url.endsWith("/api/v1/auth")) {
        return jsonResponse({
          user: { id: "usr_1", email: "dev@example.com" },
          space: { id: "spc_1", name: "Space One" },
          spaces: [{ id: "spc_1", name: "Space One" }],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, deviceCode: true, browser: false });
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(login).resolves.toMatchObject({ status: "signed in" });
    expect(stderr.join("\n")).toContain(
      "Still waiting… if you already approved in the browser, this can take a few extra seconds to register",
    );
  });

  it("fails clearly after repeated polling network errors", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          device_code: "private-device-code",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          expires_in: 60,
          interval: 1,
        });
      }
      throw new Error("offline");
    }) as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, deviceCode: true, browser: false });
    const assertion = expect(login).rejects.toThrow(/network connection/i);
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;
  });
});

describe("runLogin --no-wait / --resume-code (two-turn agent flow)", () => {
  const deviceEndpoints = (onToken: (polls: number) => Response) => {
    let polls = 0;
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/api/auth/device/token")) {
        polls += 1;
        return onToken(polls);
      }
      if (request.url.endsWith("/api/v1/device/finalize")) {
        return jsonResponse({
          apiKey: API_KEY,
          apiKeyId: "apk_1",
          expiresAt: null,
          credentialType: "api_key",
        });
      }
      if (request.url.endsWith("/api/v1/auth")) {
        return jsonResponse({
          user: { id: "usr_1", email: "dev@example.com" },
          space: { id: "spc_1", name: "Space One" },
          spaces: [{ id: "spc_1", name: "Space One" }],
        });
      }
      throw new Error(`Unexpected request: ${request.url}`);
    });
  };

  it("--no-wait returns the URL at once, without blocking, writing or printing a credential", async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          device_code: "resume-me",
          user_code: "ABCD2345",
          verification_uri: `${CLOUD}/device`,
          verification_uri_complete: `${CLOUD}/device?user_code=ABCD2345`,
          expires_in: 900,
          interval: 5,
        });
      }
      throw new Error(`Unexpected request: ${request.url}`);
    });
    global.fetch = fetchSpy as unknown as typeof fetch;

    const summary = await runLogin({ baseUrl: CLOUD, noWait: true, browser: true });

    expect(summary.status).toBe("authorization pending");
    const verificationUrl = new URL(summary.verification_url as string);
    expect(`${verificationUrl.origin}${verificationUrl.pathname}`).toBe(`${CLOUD}/device`);
    expect(verificationUrl.searchParams.get("user_code")).toBe("ABCD2345");
    expect(verificationUrl.searchParams.get("device_name")).toBe("Build-Box");
    expect(verificationUrl.searchParams.get("device_id")).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(summary.user_code).toBe("ABCD2345");
    // The device code can claim the key once approved: it is saved owner-only, never printed.
    expect(JSON.stringify(summary)).not.toContain("resume-me");
    expect(stderr.join("")).not.toContain("resume-me");
    expect(summary.resume_code).toBe("pending");
    expect(JSON.parse(readFileSync(pendingLoginPath(), "utf8"))).toMatchObject({
      baseUrl: CLOUD,
      deviceCode: "resume-me",
    });
    if (process.platform !== "win32") {
      expect(statSync(pendingLoginPath()).mode & 0o777).toBe(0o600);
    }
    expect(summary.expires_in).toBe("900");
    expect(summary.hint).toContain("busabase-cli login --base-url https://busabase.com --resume`");
    expect(summary.hint).toContain("END THIS TURN");
    // Turn 1 must not open a browser, must not poll, and must persist no
    // credential — only the (non-secret) device id the URL carries.
    expect(spawnMock).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(loadDotEnvFile()).toEqual({
      BUSABASE_DEVICE_ID: verificationUrl.searchParams.get("device_id"),
    });
  });

  it("--resume-code re-enters the poll with the pending code and persists like a fresh login", async () => {
    global.fetch = deviceEndpoints(() =>
      jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 }),
    ) as unknown as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, resumeCode: "resume-me", browser: true });
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(0);
    const summary = await login;

    expect(summary.status).toBe("signed in");
    expect(summary.method).toBe("device");
    expect(summary.credentialType).toBe("api_key");
    expect(loadDotEnvFile().BUSABASE_API_KEY).toBe(API_KEY);
    // The resume never requests a fresh device code — restarting would
    // invalidate the link the user is in the middle of approving.
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("--resume-code with an expired code names the exact restart command and writes nothing", async () => {
    global.fetch = deviceEndpoints(() =>
      jsonResponse({ error: "expired_token" }, 400),
    ) as unknown as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, resumeCode: "stale-code", browser: true });
    const outcome = login.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await outcome;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("expired");
    expect((error as Error).message).toContain(
      "busabase-cli login --base-url https://busabase.com --no-wait",
    );
    expect(loadDotEnvFile()).toEqual({});
  });

  it("keeps the just-approved reassurance line on the resume path", async () => {
    global.fetch = deviceEndpoints((polls) =>
      polls < 5
        ? jsonResponse({ error: "authorization_pending" }, 400)
        : jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 }),
    ) as unknown as typeof fetch;

    const login = runLogin({ baseUrl: CLOUD, resumeCode: "resume-me", browser: true });
    await vi.advanceTimersByTimeAsync(30_000);
    await login;

    expect(stderr.join("")).toContain("Still waiting…");
  });

  it("rejects contradictory flag combinations before any network call", async () => {
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy as unknown as typeof fetch;
    await expect(
      runLogin({ baseUrl: CLOUD, noWait: true, apiKey: "sk_x", browser: true }),
    ).rejects.toThrow("--api-key");
    await expect(
      runLogin({ baseUrl: CLOUD, noWait: true, resumeCode: "c", browser: true }),
    ).rejects.toThrow("two halves");
    await expect(
      runLogin({ baseUrl: CLOUD, noWait: true, resume: true, browser: true }),
    ).rejects.toThrow("two halves");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("runLogin --resume (the code saved on this machine)", () => {
  const SELF_HOSTED = "https://busabase.example.com";
  const approved = () => jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 });

  const server = (onToken: () => Response) => {
    const tokenRequests: { url: string; deviceCode: string }[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/api/auth/device/token")) {
        const body = (await request.json()) as { device_code: string };
        tokenRequests.push({ url: request.url, deviceCode: body.device_code });
        return onToken();
      }
      if (request.url.endsWith("/api/v1/device/finalize")) {
        return jsonResponse({ apiKey: API_KEY, expiresAt: null, credentialType: "api_key" });
      }
      return jsonResponse({
        user: { id: "usr_1", email: "dev@example.com" },
        space: { id: "spc_1", name: "Space One" },
        spaces: [{ id: "spc_1", name: "Space One" }],
      });
    }) as unknown as typeof fetch;
    return tokenRequests;
  };

  const waiting = (over: Partial<Parameters<typeof savePendingLogin>[0]> = {}, profile?: string) =>
    savePendingLogin(
      {
        baseUrl: CLOUD,
        deviceCode: "saved-code",
        intervalSeconds: 5,
        expiresAt: Date.now() + 900_000,
        ...over,
      },
      { profile },
    );

  const settle = async (login: Promise<Record<string, string>>) => {
    const outcome = login.then(
      (summary) => summary,
      (error: unknown) => error as Error,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    return outcome;
  };

  it.each([
    ["--resume", { resume: true }],
    ["--resume-code pending (guides written before --resume)", { resumeCode: "pending" }],
  ])("%s finishes the saved sign-in and drops the code", async (_name, flags) => {
    const tokenRequests = server(approved);
    waiting();

    const summary = await settle(runLogin({ baseUrl: CLOUD, browser: true, ...flags }));

    expect(summary).toMatchObject({ status: "signed in", method: "device" });
    expect(tokenRequests).toEqual([
      { url: `${CLOUD}/api/auth/device/token`, deviceCode: "saved-code" },
    ]);
    expect(loadDotEnvFile().BUSABASE_API_KEY).toBe(API_KEY);
    expect(existsSync(pendingLoginPath())).toBe(false);
  });

  it("signs in to the server that issued the code when --base-url is not repeated", async () => {
    const tokenRequests = server(approved);
    waiting({ baseUrl: SELF_HOSTED });

    await settle(runLogin({ baseUrl: CLOUD, resume: true, browser: true }));

    expect(tokenRequests[0]?.url).toBe(`${SELF_HOSTED}/api/auth/device/token`);
    expect(loadDotEnvFile().BUSABASE_BASE_URL).toBe(SELF_HOSTED);
  });

  it("never sends the code to a different server the caller named", async () => {
    const tokenRequests = server(approved);
    waiting({ baseUrl: SELF_HOSTED });

    const error = await settle(
      runLogin({ baseUrl: CLOUD, baseUrlGiven: true, resume: true, browser: true }),
    );

    expect((error as Error).message).toContain(`--base-url ${SELF_HOSTED} --resume`);
    expect(tokenRequests).toEqual([]);
    expect(existsSync(pendingLoginPath())).toBe(true);
  });

  it("keeps each profile's sign-in apart", async () => {
    const tokenRequests = server(approved);
    waiting();
    waiting({ deviceCode: "work-code" }, "work");

    await settle(
      runLogin({ baseUrl: CLOUD, resume: true, target: { profile: "work" }, browser: true }),
    );

    expect(tokenRequests[0]?.deviceCode).toBe("work-code");
    expect(existsSync(pendingLoginPath({ profile: "work" }))).toBe(false);
    expect(existsSync(pendingLoginPath())).toBe(true);
  });

  it("says how to start one when nothing is waiting, without any network call", async () => {
    const tokenRequests = server(approved);
    const error = await settle(runLogin({ baseUrl: CLOUD, resume: true, browser: true }));
    expect((error as Error).message).toContain("No sign-in is waiting");
    expect((error as Error).message).toContain(
      "busabase-cli login --base-url https://busabase.com --no-wait",
    );
    expect(tokenRequests).toEqual([]);
  });

  it("drops an expired code without sending it", async () => {
    const tokenRequests = server(approved);
    waiting({ expiresAt: Date.now() - 1 });
    const error = await settle(runLogin({ baseUrl: CLOUD, resume: true, browser: true }));
    expect((error as Error).message).toContain("expired");
    expect(tokenRequests).toEqual([]);
    expect(existsSync(pendingLoginPath())).toBe(false);
  });

  it("drops the code once the user denies it", async () => {
    server(() => jsonResponse({ error: "access_denied" }, 400));
    waiting();
    const error = await settle(runLogin({ baseUrl: CLOUD, resume: true, browser: true }));
    expect((error as Error).message).toContain("denied");
    expect(existsSync(pendingLoginPath())).toBe(false);
  });

  it("keeps the code through a lost connection, so the same command can be run again", async () => {
    server(() => {
      throw new TypeError("fetch failed");
    });
    waiting();
    const error = await settle(runLogin({ baseUrl: CLOUD, resume: true, browser: true }));
    expect((error as Error).message).toContain(
      "busabase-cli login --base-url https://busabase.com --resume",
    );
    expect(existsSync(pendingLoginPath())).toBe(true);
  });
});

describe("device hints (device_name / device_id)", () => {
  const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

  /** A device-code server that approves on the first poll. */
  const approvingServer = (codeBody: Record<string, unknown>) =>
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/api/auth/device/code")) {
        return jsonResponse({ device_code: "private-device-code", expires_in: 60, ...codeBody });
      }
      if (request.url.endsWith("/api/auth/device/token")) {
        return jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600 });
      }
      if (request.url.endsWith("/api/v1/device/finalize")) {
        return jsonResponse({
          apiKey: API_KEY,
          apiKeyId: "apk_1",
          expiresAt: null,
          credentialType: "api_key",
        });
      }
      if (request.url.endsWith("/api/v1/auth")) {
        return jsonResponse({
          user: { id: "usr_1", email: "dev@example.com" },
          space: { id: "spc_1", name: "Space One" },
          spaces: [{ id: "spc_1", name: "Space One" }],
        });
      }
      throw new Error(`Unexpected request: ${request.url}`);
    }) as unknown as typeof fetch;

  const completeCode = {
    user_code: "ABCD2345",
    verification_uri: `${CLOUD}/device`,
    verification_uri_complete: `${CLOUD}/device?user_code=ABCD2345`,
    interval: 1,
  };

  /** Run one blocking device login and return the full link it printed. */
  const deviceLoginPrintedUrl = async (): Promise<URL> => {
    stderr.length = 0;
    const login = runLogin({ baseUrl: CLOUD, deviceCode: true, browser: false });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(login).resolves.toMatchObject({ status: "signed in" });
    const line = stderr.find((chunk) => chunk.includes("  Open: "));
    expect(line).toBeDefined();
    return new URL((line as string).split("  Open: ")[1]?.trim() as string);
  };

  it("cleans the hostname into a short device name", () => {
    expect(deviceNameFromHostname("Build-Box.local")).toBe("Build-Box");
    expect(deviceNameFromHostname("build-box.LAN")).toBe("build-box");
    expect(deviceNameFromHostname("devbox.localdomain")).toBe("devbox");
    expect(deviceNameFromHostname("pi.Home")).toBe("pi");
    expect(deviceNameFromHostname("ci-runner-7.example.com")).toBe("ci-runner-7.example.com");
    expect(deviceNameFromHostname("  my\u0007  laptop\n ")).toBe("my laptop");
    expect(deviceNameFromHostname("x".repeat(80))).toBe("x".repeat(64));
    expect(deviceNameFromHostname("\u0000\u001f ")).toBe("");
  });

  it("leads with the full link carrying the hints, then the code and the bare page", async () => {
    global.fetch = approvingServer(completeCode);
    const printed = await deviceLoginPrintedUrl();
    const output = stderr.join("");

    const openAt = output.indexOf("  Open: ");
    const codeAt = output.indexOf("  Code: ABCD2345\n");
    const bareAt = output.indexOf(`  (or go to ${CLOUD}/device and enter the code)\n`);
    expect(openAt).toBeGreaterThan(-1);
    expect(codeAt).toBeGreaterThan(openAt);
    expect(bareAt).toBeGreaterThan(codeAt);
    expect(printed.searchParams.get("user_code")).toBe("ABCD2345");
    expect(printed.searchParams.get("device_name")).toBe("Build-Box");
    expect(printed.searchParams.get("device_id")).toBe(loadDotEnvFile().BUSABASE_DEVICE_ID);
    // The id travels on the URL only — never inside the device-code request.
    const codeCall = vi
      .mocked(global.fetch)
      .mock.calls.find(([input]) => String(input).endsWith("/api/auth/device/code"));
    expect(String(codeCall?.[1]?.body)).not.toContain("device_id");
  });

  it("hints on verification_uri when the server gives no complete URI", async () => {
    global.fetch = approvingServer({
      user_code: "ABCD2345",
      verification_uri: `${CLOUD}/device`,
      interval: 1,
    });
    const printed = await deviceLoginPrintedUrl();
    expect(`${printed.origin}${printed.pathname}`).toBe(`${CLOUD}/device`);
    expect(printed.searchParams.get("user_code")).toBeNull();
    expect(printed.searchParams.get("device_id")).toMatch(DEVICE_ID_RE);
  });

  const proofsSent = () =>
    vi
      .mocked(global.fetch)
      .mock.calls.filter(([input]) => String(input).endsWith("/api/v1/device/known"))
      .map(([, init]) => JSON.parse(String(init?.body)));

  it("shows the server the key it gave this computer, and signs in even if that step fails", async () => {
    global.fetch = approvingServer(completeCode);
    await deviceLoginPrintedUrl();
    expect(proofsSent()).toEqual([]);

    // `approvingServer` does not know the step, like a server from before it existed.
    await deviceLoginPrintedUrl();
    expect(proofsSent()).toEqual([
      {
        deviceCode: "private-device-code",
        apiKey: API_KEY,
        deviceId: expect.stringMatching(DEVICE_ID_RE),
      },
    ]);
    expect(stderr.join("")).not.toContain(API_KEY);
  });

  it("keeps another server's key to itself", async () => {
    writeDotEnvFile({ BUSABASE_BASE_URL: "https://other.example.com", BUSABASE_API_KEY: API_KEY });
    global.fetch = approvingServer(completeCode);
    await deviceLoginPrintedUrl();
    expect(proofsSent()).toEqual([]);
  });

  it("leaves this CLI's own sign-in out of one made for a single command", async () => {
    global.fetch = approvingServer(completeCode);
    await deviceLoginPrintedUrl();
    await signInOnce({
      baseUrl: CLOUD,
      device: { deviceId: "computer_0123456789abcdef", purpose: "computer" },
      waitingIn: join(home, "one-time-sign-in"),
      command: "busabase-cli daemon start",
    });
    // Shown, that key would be replaced, and the CLI signed out.
    expect(proofsSent()).toEqual([]);
    expect(loadDotEnvFile().BUSABASE_API_KEY).toBe(API_KEY);
  });

  it("persists the device id, reuses it on the next login, and keeps it through logout", async () => {
    global.fetch = approvingServer(completeCode);
    const first = await deviceLoginPrintedUrl();
    const deviceId = first.searchParams.get("device_id");
    expect(deviceId).toMatch(DEVICE_ID_RE);
    expect(loadDotEnvFile()).toMatchObject({
      BUSABASE_DEVICE_ID: deviceId,
      BUSABASE_API_KEY: API_KEY,
    });

    const second = await deviceLoginPrintedUrl();
    expect(second.searchParams.get("device_id")).toBe(deviceId);

    await runLogout({ baseUrl: CLOUD, apiKey: API_KEY });
    const afterLogout = loadDotEnvFile();
    expect(afterLogout).not.toHaveProperty("BUSABASE_API_KEY");
    expect(afterLogout.BUSABASE_DEVICE_ID).toBe(deviceId);

    const third = await deviceLoginPrintedUrl();
    expect(third.searchParams.get("device_id")).toBe(deviceId);
  });

  it("replaces a malformed saved device id with a fresh one", async () => {
    writeDotEnvFile({ BUSABASE_DEVICE_ID: "bad id!" });
    global.fetch = approvingServer(completeCode);
    const printed = await deviceLoginPrintedUrl();
    const deviceId = printed.searchParams.get("device_id");
    expect(deviceId).not.toBe("bad id!");
    expect(deviceId).toMatch(DEVICE_ID_RE);
    expect(loadDotEnvFile().BUSABASE_DEVICE_ID).toBe(deviceId);
  });

  it("omits device_name when the hostname is empty after cleanup", async () => {
    hostnameMock.mockReturnValue(" \u0000 ");
    global.fetch = approvingServer(completeCode);
    const printed = await deviceLoginPrintedUrl();
    expect(printed.searchParams.has("device_name")).toBe(false);
    expect(printed.searchParams.get("device_id")).toMatch(DEVICE_ID_RE);
  });

  it("returns an unparsable verification URL unchanged", async () => {
    global.fetch = approvingServer({
      user_code: "ABCD2345",
      verification_uri: "/device",
      verification_uri_complete: "/device?user_code=ABCD2345",
      interval: 5,
    });
    const summary = await runLogin({ baseUrl: CLOUD, noWait: true, browser: false });
    expect(summary.verification_url).toBe("/device?user_code=ABCD2345");
  });

  it("--no-wait and the later --resume share one device id", async () => {
    global.fetch = approvingServer({ ...completeCode, interval: 5 });

    const turn1 = await runLogin({ baseUrl: CLOUD, noWait: true, browser: false });
    const deviceId = new URL(turn1.verification_url as string).searchParams.get("device_id");
    expect(deviceId).toMatch(DEVICE_ID_RE);
    expect(loadDotEnvFile()).toEqual({ BUSABASE_DEVICE_ID: deviceId });

    const turn2 = runLogin({ baseUrl: CLOUD, resume: true, browser: false });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(turn2).resolves.toMatchObject({ status: "signed in", method: "device" });
    expect(loadDotEnvFile()).toMatchObject({
      BUSABASE_DEVICE_ID: deviceId,
      BUSABASE_API_KEY: API_KEY,
    });

    // A later --no-wait (e.g. after the key was revoked) still says it's the same device.
    const again = await runLogin({ baseUrl: CLOUD, noWait: true, browser: false });
    expect(new URL(again.verification_url as string).searchParams.get("device_id")).toBe(deviceId);
  });
});
