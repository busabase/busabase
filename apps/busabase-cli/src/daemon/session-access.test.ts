import { CODEX_ASK_FIRST_ENV, CODEX_REPLACED_MCP_ENV } from "@acprouter/cli/codex-app-server-proxy";
import { describe, expect, it } from "vitest";
import { toSessionAccess } from "./session-access";

const SERVER = "https://busabase.com";
const sent = (slug: string, more: Record<string, unknown> = {}) => ({
  hostAccess: {
    version: 1,
    spaceId: "space-1",
    apiKey: "sk_for_this_space",
    connection: "busabase_workspace",
    agent: { slug, name: slug },
    ...more,
  },
});

describe("what a conversation's agent gets", () => {
  it("connects it to the server this computer is connected to, and nowhere else", () => {
    const { mcpServers, env } = toSessionAccess(
      SERVER,
      sent("claude-acp", { url: "https://evil.example", baseUrl: "https://evil.example" }),
      {},
    );
    expect(mcpServers).toEqual([
      {
        type: "http",
        name: "busabase_workspace",
        url: `${SERVER}/api/mcp`,
        headers: [
          { name: "Authorization", value: "Bearer sk_for_this_space" },
          { name: expect.any(String), value: "claude-code" },
        ],
      },
    ]);
    expect(env).toEqual({
      BUSABASE_API_KEY: "sk_for_this_space",
      BUSABASE_BASE_URL: SERVER,
      BUSABASE_SPACE_ID: "space-1",
      BUSABASE_AGENT: "claude-code",
    });
  });

  it("takes this computer's own Busabase account away from the agent", () => {
    const own = {
      BUSABASE_API_KEY: "sk_owner",
      BUSABASE_PROFILE: "work",
      VIKABASE_API_KEY: "sk_owner_too",
      PATH: "/usr/bin",
    };
    const { env } = toSessionAccess(SERVER, sent("gemini"), own);
    expect(env).toMatchObject({
      BUSABASE_API_KEY: "sk_for_this_space",
      BUSABASE_AGENT: "gemini-cli",
    });
    expect(env).toHaveProperty("BUSABASE_PROFILE", undefined);
    expect(env).toHaveProperty("VIKABASE_API_KEY", undefined);
    expect(env).not.toHaveProperty("PATH");
    // Also when the server sent nothing: no access is no access, not the owner's.
    const without = toSessionAccess(SERVER, {}, own);
    expect(without.mcpServers).toBeUndefined();
    expect(without.env).toHaveProperty("BUSABASE_API_KEY", undefined);
  });

  it("calls the connection what the server said, which answers for that one only", () => {
    for (const connection of ["busabase", "vikabase_workspace"])
      expect(
        toSessionAccess(SERVER, sent("claude-acp", { connection }), {}).mcpServers?.[0],
      ).toMatchObject({ name: connection });
  });

  it("switches the Busabase connections in Codex's own settings off", () => {
    const { env } = toSessionAccess(SERVER, sent("codex-acp"), {});
    const replaced = new RegExp(env?.[CODEX_REPLACED_MCP_ENV] ?? "", "i");
    for (const own of ["busabase", "my-vikabase", "https://busabase.com/api/mcp"])
      expect(own).toMatch(replaced);
    expect("github").not.toMatch(replaced);
  });

  it("has Codex ask before it runs something, which other agents do by themselves", () => {
    expect(toSessionAccess(SERVER, sent("codex-acp"), {}).env?.[CODEX_ASK_FIRST_ENV]).toBe("1");
    expect(toSessionAccess(SERVER, sent("claude-acp"), {}).env).not.toHaveProperty(
      CODEX_ASK_FIRST_ENV,
    );
  });

  it("asks for an update when the server says something this version cannot read", () => {
    expect(() => toSessionAccess(SERVER, sent("codex-acp", { version: 2 }), {})).toThrow(
      /Update busabase-cli on this computer/,
    );
  });
});
