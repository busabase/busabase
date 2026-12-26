import { describe, expect, it } from "vitest";
import { feishuMcpHeaders, narrowFeishuScopes } from "../utils/feishu";
import {
  FeishuError,
  pollFeishuAppRegistration,
  pollFeishuUserAuthorization,
  refreshFeishuUserToken,
} from "./feishu";

/** One canned answer, and what was sent for it. */
const answering = (status: number, body: unknown) => {
  const sent: { url: string; form: URLSearchParams }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), form: new URLSearchParams(String(init?.body)) });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fetchImpl, sent };
};

const app = { appId: "cli_1", appSecret: "test-secret-app", brand: "lark" as const };
const registration = { deviceCode: "test-secret-code", brand: "feishu" as const };

describe("polling the app registration", () => {
  it.each([
    [{ error: "authorization_pending" }, { status: "pending", slowDown: false }],
    [{ error: "slow_down" }, { status: "pending", slowDown: true }],
    [{ error: "access_denied" }, { status: "failed", failure: "denied" }],
    [{ error: "expired_token" }, { status: "failed", failure: "expired" }],
    [{ error: "something_else" }, { status: "failed", failure: "rejected" }],
    [{ user_info: { tenant_brand: "lark" } }, { status: "switch_brand", brand: "lark" }],
  ])("reads %o", async (body, expected) => {
    const { fetchImpl } = answering(400, body);
    expect(await pollFeishuAppRegistration(fetchImpl, registration)).toEqual(expected);
  });

  it("returns the app with the brand it was polled on", async () => {
    const { fetchImpl, sent } = answering(200, {
      client_id: "cli_1",
      client_secret: "test-secret-app",
      user_info: { tenant_brand: "lark" },
    });
    expect(await pollFeishuAppRegistration(fetchImpl, { ...registration, brand: "lark" })).toEqual({
      status: "created",
      app,
    });
    expect(sent[0]?.url).toBe("https://accounts.larksuite.com/oauth/v1/app/registration");
  });
});

describe("user tokens", () => {
  it("refreshes for the listed scopes only", async () => {
    const { fetchImpl, sent } = answering(200, {
      access_token: "test-secret-access",
      refresh_token: "test-secret-refresh",
      expires_in: 7200,
      scope: "offline_access task:task:read",
    });
    const token = await refreshFeishuUserToken(fetchImpl, app, "test-secret-old", [
      "offline_access",
      "task:task:read",
    ]);
    expect(sent[0]?.form.get("scope")).toBe("offline_access task:task:read");
    expect(token.scopes).toEqual(["offline_access", "task:task:read"]);
    await expect(refreshFeishuUserToken(fetchImpl, app, "test-secret-old", [])).rejects.toThrow(
      "needs the scopes",
    );
  });

  it.each([
    [20064, "reauthorization_required", false],
    [20048, "reauthorization_required", true],
    [20050, "temporarily_unavailable", false],
  ])("reads code %i as %s", async (code, kind, appIsUnusable) => {
    const { fetchImpl } = answering(400, { code, error: "invalid_grant" });
    const error = await refreshFeishuUserToken(fetchImpl, app, "test-secret-old", ["a"]).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(FeishuError);
    expect(error).toMatchObject({ kind, appIsUnusable });
    expect(String(error)).not.toContain("test-secret");
  });

  it("treats a server error or no network as temporary", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    for (const fetchImpl of [down, answering(502, {}).fetchImpl]) {
      await expect(
        pollFeishuUserAuthorization(fetchImpl, app, "test-secret-code"),
      ).rejects.toMatchObject({ kind: "temporarily_unavailable" });
    }
  });
});

describe("what is asked for and offered", () => {
  it("never widens a grant beyond the doc scopes", () => {
    expect(narrowFeishuScopes(["offline_access", "im:message:readonly", "task:task:read"])).toEqual(
      ["offline_access", "task:task:read"],
    );
  });

  it("leaves out the search tool without the search permission", () => {
    const tools = (search: boolean) =>
      feishuMcpHeaders("test-secret-access", { search })["X-Lark-MCP-Allowed-Tools"]?.split(",");
    expect(tools(true)).toHaveLength(10);
    expect(tools(false)).toHaveLength(9);
    expect(tools(false)).not.toContain("search-doc");
  });
});
