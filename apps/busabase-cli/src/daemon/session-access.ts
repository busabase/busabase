import type { BridgeSessionAccess } from "@acprouter/cli/bridge-agent";
import { CODEX_ASK_FIRST_ENV, CODEX_REPLACED_MCP_ENV } from "@acprouter/cli/codex-app-server-proxy";
import { readHostAccessMeta } from "@acprouter/contract/types/bridge-meta";
import { BUSABASE_AGENT_HEADER } from "busabase-contract/contract/agent-client";
import { ComputerSessionAccessSchema } from "busabase-contract/domains/agents/computer-service";

/**
 * What one conversation's agent gets to use Busabase with: a key for its space
 * that can only propose changes, sent by the server this computer is connected to.
 */

/** This computer's own Busabase settings. An agent working for the server never gets them. */
const OWN_SETTINGS =
  /^(?:BUSABASE|VIKABASE)_(?:API_KEY|BASE_URL|WEB_URL|SPACE_ID|CONFIG|PROFILE|TOKEN_EXPIRES_AT|REFRESH_TOKEN|DEVICE_ID)$/;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The names these agents go by in Busabase's history. */
const AGENT_CLIENTS: Record<string, string> = {
  "claude-acp": "claude-code",
  "codex-acp": "codex",
  gemini: "gemini-cli",
};

/** Busabase connections someone may have added to their own agent, by name or address. */
const OWN_CONNECTIONS = ["busa", "vika"].map((name) => `${name}base`).join("|");

export function toSessionAccess(
  server: string,
  meta: Record<string, unknown> | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): BridgeSessionAccess {
  const withoutOwn = Object.fromEntries(
    Object.keys(env)
      .filter((name) => OWN_SETTINGS.test(name))
      .map((name) => [name, undefined]),
  );
  const sent = readHostAccessMeta(meta);
  if (sent === undefined) return { env: withoutOwn };
  const access = ComputerSessionAccessSchema.safeParse(sent);
  if (!access.success)
    throw new Error("Update busabase-cli on this computer: run `busabase-cli daemon start` again.");
  const { apiKey, spaceId, agent, connection } = access.data;
  const client = AGENT_CLIENTS[agent.slug] ?? agent.slug;
  // Codex can be told to leave out the Busabase connections in its own settings.
  const codex = agent.slug === "codex-acp";
  return {
    mcpServers: [
      {
        type: "http",
        // The server answers the agent's questions about this connection, so it picks the name.
        name: connection,
        // Only ever the server this computer is connected to; an address is never taken from it.
        url: `${server}/api/mcp`,
        headers: [
          { name: "Authorization", value: `Bearer ${apiKey}` },
          { name: BUSABASE_AGENT_HEADER, value: client },
        ],
      },
    ],
    // The same for the agent's own `busabase-cli` commands.
    env: {
      ...withoutOwn,
      BUSABASE_API_KEY: apiKey,
      BUSABASE_BASE_URL: server,
      BUSABASE_SPACE_ID: spaceId,
      BUSABASE_AGENT: client,
      ...(codex && {
        // By itself Codex runs commands in its folder without asking.
        [CODEX_ASK_FIRST_ENV]: "1",
        [CODEX_REPLACED_MCP_ENV]: `${OWN_CONNECTIONS}|${escapeRegExp(new URL(server).host)}`,
      }),
    },
  };
}
