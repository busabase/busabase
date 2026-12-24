/**
 * `integrations connect`: get a person to connect a tool (Linear, Notion, any
 * remote MCP server) without the agent ever handling its password or token.
 *
 * The server answers with a Busabase page (`connectUrl`) that only the person
 * behind this credential can use, for 30 minutes. The agent hands the link over;
 * the person signs in to the provider there. `--open` opens it in this
 * machine's browser, `--wait` blocks until the integration works.
 *
 * The CLI and the server ship separately, so this command can reach a server
 * without the endpoint — one from before Integrations, or the open-source
 * edition, which has none. That is not the person's fault and not a reason to
 * ask them for a token in the chat, so it degrades to pointing at Settings.
 */

import {
  type IntegrationToolsDetail,
  missingToolMessage,
  selectIntegrationTools,
} from "busabase-contract/contract/integrations";
import { CliOutcomeError, isRouteMissing } from "./errors.js";

export type IntegrationScope = "personal" | "space";

export interface ConnectLinkResult {
  status: "connected" | "link";
  slug: string;
  name: string;
  scope: IntegrationScope;
  connectUrl: string | null;
  expiresAt: string | null;
  message: string;
}

export interface AgentIntegrationLike {
  slug: string;
  scope: IntegrationScope;
  status: string;
  statusMessage?: string | null;
}

/** What `integrations connect` prints when the server has no such endpoint. */
export interface ConnectUnsupportedResult {
  status: "unsupported";
  connectUrl: null;
  settingsUrl: string;
  message: string;
}

/** The settings page where a person connects integrations by hand. */
export const integrationsSettingsUrl = (baseUrl: string, scope: IntegrationScope): string =>
  `${baseUrl.replace(/\/+$/, "")}/dashboard?settings=${
    scope === "space" ? "space&tab=space-integrations" : "account&tab=integrations"
  }`;

/**
 * Ask the server for a connect link; on a server without the endpoint, say so
 * and where to connect by hand instead. Any other error (no access, unknown
 * provider…) is the server's own answer and propagates unchanged.
 */
export async function requestConnectLink(
  connect: () => Promise<ConnectLinkResult>,
  baseUrl: string,
  scope: IntegrationScope,
): Promise<ConnectLinkResult | ConnectUnsupportedResult> {
  try {
    return await connect();
  } catch (error) {
    if (!isRouteMissing(error)) throw error;
    const settingsUrl = integrationsSettingsUrl(baseUrl, scope);
    return {
      status: "unsupported",
      connectUrl: null,
      settingsUrl,
      message: `This Busabase server cannot make connect links (it predates them, or it is a self-hosted edition without Integrations). On Busabase Cloud, connect it in Settings → Integrations: ${settingsUrl}. Never ask the user to paste a password or token into the chat.`,
    };
  }
}

/**
 * For an agent harness, where only a turn's final message may reach the person:
 * the link has to BE that message, and blocking on `--wait` would hide it.
 */
export const agentConnectHint = (result: ConnectLinkResult): string =>
  `[AI agent] Send connectUrl to the user as your final message (it works for 30 minutes, only for their Busabase account) and end the turn. When they say it is done, check with \`busabase-cli integrations list\` and carry on with the original task. Use --wait only if the user can already see this output. Never ask for a password or token in the chat. (${result.name}: ${result.connectUrl})`;

export type ConnectWaitOutcome =
  | { kind: "connected"; integration: AgentIntegrationLike }
  | { kind: "timeout"; integration: AgentIntegrationLike | null };

export interface ConnectWaitOptions {
  slug: string;
  scope: IntegrationScope;
  /** Reads the caller's integrations (`integrations list`). */
  list: () => Promise<{ integrations: AgentIntegrationLike[] }>;
  timeoutMs: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  notify?: (message: string) => void;
}

const DEFAULT_POLL_MS = 3_000;

/** Poll `integrations list` until the integration is active or the budget runs out. */
export async function waitForIntegration(options: ConnectWaitOptions): Promise<ConnectWaitOutcome> {
  const {
    slug,
    scope,
    list,
    timeoutMs,
    pollMs = DEFAULT_POLL_MS,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
    notify = () => {},
  } = options;
  const deadline = now() + timeoutMs;
  for (;;) {
    const { integrations } = await list();
    const integration =
      integrations.find((item) => item.slug === slug && item.scope === scope) ?? null;
    if (integration?.status === "active") return { kind: "connected", integration };
    const remaining = deadline - now();
    if (remaining <= 0) return { kind: "timeout", integration };
    notify(
      `[busabase-cli] ${slug} is ${integration?.status ?? "not connected yet"}; waiting for the user to finish in the browser (${Math.round(
        remaining / 1000,
      )}s left)`,
    );
    await sleep(Math.min(pollMs, remaining));
  }
}

export interface IntegrationToolLike {
  name: string;
  description: string | null;
  inputSchema?: Record<string, unknown>;
  readOnly: boolean | null;
}

export interface IntegrationToolsResult {
  integration: { name: string } & Record<string, unknown>;
  tools: IntegrationToolLike[];
  /** Set by servers that apply `tool` / `detail` themselves. */
  detail?: IntegrationToolsDetail;
  total?: number;
}

export interface IntegrationToolsFlags {
  slug: string;
  scope?: IntegrationScope;
  tool?: string;
  detail?: IntegrationToolsDetail;
}

/**
 * `integrations tools`, with `--tool` and `--detail summary`.
 *
 * A server that predates those parameters ignores them and returns every tool
 * in full, without the `detail` field. That is a correct answer to a different
 * question, and an agent asking for one tool would wade through forty schemas
 * (or think `--tool` is broken). So the CLI applies the same selection itself
 * — the shared `selectIntegrationTools` — and the answer is the same against
 * either server, including the 404 for a tool that does not exist.
 */
export async function integrationToolsCommand(
  fetchTools: (input: IntegrationToolsFlags) => Promise<IntegrationToolsResult>,
  flags: IntegrationToolsFlags,
): Promise<IntegrationToolsResult> {
  const input: IntegrationToolsFlags = {
    slug: flags.slug,
    ...(flags.scope ? { scope: flags.scope } : {}),
    ...(flags.tool ? { tool: flags.tool } : {}),
    ...(flags.detail ? { detail: flags.detail } : {}),
  };
  const result = await fetchTools(input);
  if (result.detail !== undefined) return result;
  if (!input.tool && input.detail !== "summary") return result;
  const selected = selectIntegrationTools(
    result.tools.map((tool) => ({ ...tool, inputSchema: tool.inputSchema ?? {} })),
    input,
  );
  if (selected.missing) {
    throw new CliOutcomeError(
      "NOT_FOUND",
      missingToolMessage(result.integration.name, input.tool ?? "", selected.closeNames),
    );
  }
  return {
    ...result,
    tools: selected.tools,
    detail: input.tool ? "full" : (input.detail ?? "full"),
    total: selected.total,
  };
}
