/**
 * Every agent a connected computer can run over ACP: the official ACP registry
 * plus the few that are not listed there (Antigravity, Doubao, Kiro).
 *
 * One list for ACP Router and Buda Connector. It is client-safe display and
 * setup data only; how an agent is started stays in `@acprouter/core`'s
 * `registry-sync`, on the computer that runs it. `registry-sync.test.ts` fails
 * when the two drift apart.
 */
export interface HostedAgent {
  /** ACP registry id, or our own id for agents the registry does not list. */
  slug: string;
  name: string;
  /** Another name people look for, shown next to `name` and searchable. */
  alias?: string;
  /** Well-known agents, listed first. */
  featured?: boolean;
  /**
   * Needs a command already installed on the computer: the agent's own CLI, or
   * `uvx` for the Python ones. The others are downloaded through npx when they
   * first start.
   */
  requiresCli?: boolean;
  /**
   * The agent's own command, for one that does not need it to run here. Finding
   * it means the person uses this agent, and most likely signed in to it.
   */
  command?: string;
  /** Vendor page with install and sign-in instructions. */
  setupUrl: string;
  /** Install command, only where one command works on every platform. */
  install?: string;
  /** Command that signs in, run once on that computer. */
  signIn?: string;
}

export const HOSTED_AGENTS: readonly HostedAgent[] = [
  {
    slug: "codex-acp",
    name: "Codex",
    featured: true,
    command: "codex",
    setupUrl: "https://github.com/agentclientprotocol/codex-acp",
  },
  {
    slug: "claude-acp",
    name: "Claude Code",
    featured: true,
    command: "claude",
    setupUrl: "https://github.com/agentclientprotocol/claude-agent-acp",
  },
  {
    slug: "antigravity",
    name: "Antigravity",
    featured: true,
    requiresCli: true,
    setupUrl: "https://antigravity.google",
    signIn: "agy",
  },
  {
    slug: "codebuddy-code",
    name: "CodeBuddy",
    alias: "WorkBuddy",
    featured: true,
    command: "codebuddy",
    setupUrl: "https://www.codebuddy.cn/cli/",
    install: "npm install -g @tencent-ai/codebuddy-code",
    signIn: "codebuddy",
  },
  {
    slug: "doubao",
    name: "Doubao",
    alias: "豆包",
    featured: true,
    requiresCli: true,
    setupUrl: "https://www.npmjs.com/package/@bytedance/doubao-cli",
    install: "npm install -g @bytedance/doubao-cli",
    signIn: "doubao login",
  },
  {
    slug: "cursor",
    name: "Cursor",
    featured: true,
    requiresCli: true,
    setupUrl: "https://cursor.com/docs/cli/acp",
    signIn: "cursor-agent login",
  },
  {
    slug: "github-copilot-cli",
    name: "GitHub Copilot",
    featured: true,
    command: "copilot",
    setupUrl: "https://github.com/features/copilot/cli/",
  },
  {
    slug: "gemini",
    name: "Gemini CLI",
    featured: true,
    command: "gemini",
    setupUrl: "https://geminicli.com",
  },
  {
    slug: "opencode",
    name: "OpenCode",
    featured: true,
    requiresCli: true,
    setupUrl: "https://opencode.ai",
    signIn: "opencode auth login",
  },
  {
    slug: "kimi",
    name: "Kimi CLI",
    featured: true,
    requiresCli: true,
    setupUrl: "https://moonshotai.github.io/kimi-cli/",
  },
  {
    slug: "qwen-code",
    name: "Qwen Code",
    featured: true,
    command: "qwen",
    setupUrl: "https://qwenlm.github.io/qwen-code-docs/en/users/overview",
  },
  { slug: "qoder", name: "Qoder CLI", featured: true, setupUrl: "https://qoder.com" },
  { slug: "grok-build", name: "Grok Build", featured: true, setupUrl: "https://x.ai/cli" },
  {
    slug: "kiro",
    name: "Kiro CLI",
    featured: true,
    requiresCli: true,
    setupUrl: "https://kiro.dev/cli/",
    signIn: "kiro-cli login",
  },
  {
    slug: "amp-acp",
    name: "Amp",
    requiresCli: true,
    setupUrl: "https://github.com/tao12345666333/amp-acp",
  },
  { slug: "auggie", name: "Auggie CLI", setupUrl: "https://www.augmentcode.com/" },
  { slug: "autohand", name: "Autohand Code", setupUrl: "https://www.autohand.ai/cli/" },
  { slug: "cline", name: "Cline", setupUrl: "https://cline.bot/cli" },
  {
    slug: "cortex-code",
    name: "Cortex Code",
    requiresCli: true,
    setupUrl: "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code",
  },
  { slug: "corust-agent", name: "Corust Agent", requiresCli: true, setupUrl: "https://corust.ai/" },
  { slug: "crow-cli", name: "crow-cli", requiresCli: true, setupUrl: "https://crow-ai.dev" },
  {
    slug: "deepagents",
    name: "DeepAgents",
    setupUrl: "https://docs.langchain.com/oss/javascript/deepagents/overview",
  },
  { slug: "devin", name: "Devin", requiresCli: true, setupUrl: "https://docs.devin.ai/cli" },
  { slug: "dimcode", name: "DimCode", setupUrl: "https://dimcode.dev/docs/acp.html" },
  { slug: "dirac", name: "Dirac", setupUrl: "https://dirac.run" },
  { slug: "factory-droid", name: "Factory Droid", setupUrl: "https://factory.ai/product/cli" },
  { slug: "fast-agent", name: "fast-agent", requiresCli: true, setupUrl: "https://fast-agent.ai" },
  {
    slug: "glm-acp-agent",
    name: "GLM Agent",
    setupUrl: "https://github.com/stefandevo/glm-acp-agent",
  },
  { slug: "goose", name: "goose", requiresCli: true, setupUrl: "https://block.github.io/goose/" },
  { slug: "harn", name: "Harn", requiresCli: true, setupUrl: "https://harnlang.com" },
  { slug: "junie", name: "Junie", requiresCli: true, setupUrl: "https://junie.jetbrains.com" },
  { slug: "kilo", name: "Kilo", setupUrl: "https://kilo.ai/" },
  {
    slug: "minion-code",
    name: "Minion Code",
    requiresCli: true,
    setupUrl: "https://github.com/femto/minion-code",
  },
  {
    slug: "mistral-vibe",
    name: "Mistral Vibe",
    requiresCli: true,
    setupUrl: "https://mistral.ai/products/vibe",
  },
  { slug: "nova", name: "Nova", setupUrl: "https://www.compassap.ai/portfolio/nova.html" },
  { slug: "pi-acp", name: "Pi", setupUrl: "https://github.com/svkozak/pi-acp" },
  { slug: "poolside", name: "Poolside", requiresCli: true, setupUrl: "https://poolside.ai" },
  { slug: "sigit", name: "siGit Code", setupUrl: "https://github.com/getsigit/sigit" },
  { slug: "stakpak", name: "Stakpak", requiresCli: true, setupUrl: "https://stakpak.dev" },
  {
    slug: "vtcode",
    name: "VT Code",
    requiresCli: true,
    setupUrl: "https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md",
  },
];

const BY_SLUG = new Map(HOSTED_AGENTS.map((agent) => [agent.slug, agent]));

export function getHostedAgent(slug: string): HostedAgent | null {
  return BY_SLUG.get(slug) ?? null;
}

/** Matches name, alias and slug, ignoring case. An empty query matches everything. */
export function matchesHostedAgent(agent: HostedAgent, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [agent.name, agent.alias, agent.slug].some((text) => text?.toLowerCase().includes(needle));
}

/**
 * ACP error `data.reason` for a session a machine refused because the agent is
 * still downloading. Nothing was started, so asking again is safe.
 */
export const AGENT_DOWNLOADING_REASON = "agent_downloading";

/**
 * ACP error `data.reason` for a session that never came to exist because the
 * agent did not start or refused: most often it is not signed in on that
 * computer. Asking again after fixing that is safe.
 */
export const AGENT_NOT_STARTED_REASON = "agent_not_started";

/**
 * A computer whose bridge can start everything in `HOSTED_AGENTS`. Bridges
 * without it predate the list and only reliably run Codex and Claude Code.
 */
export const HOSTED_AGENTS_CAPABILITY = "acp-agents:v1";

/** Advertised per agent whose command was found on the computer. Only `requiresCli` agents need it. */
export const hostedAgentCliCapability = (slug: string): string => `acp-agent-cli:${slug}`;

/**
 * Whether a computer with these capabilities can run `slug` right now:
 * - `outdated`: what connects it is too old to know the shared agent list.
 * - `cli_missing`: the agent's own CLI is not installed there.
 */
export type AgentHostSupport = "ready" | "outdated" | "cli_missing";

export function hostedAgentSupport(
  capabilities: readonly string[] | null | undefined,
  slug: string,
): AgentHostSupport {
  if (!capabilities?.includes(HOSTED_AGENTS_CAPABILITY)) return "outdated";
  return getHostedAgent(slug)?.requiresCli && !capabilities.includes(hostedAgentCliCapability(slug))
    ? "cli_missing"
    : "ready";
}
