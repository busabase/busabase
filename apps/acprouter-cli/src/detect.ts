/// <reference path="./cross-spawn.d.ts" />
import { getHostedAgent, HOSTED_AGENTS } from "@acprouter/contract/types/hosted-agents";
import spawn from "cross-spawn";
import { resolveAgentDistribution } from "./daemon/agent-distribution";
import { isCommandInstalled, withAgentSearchPath } from "./daemon/agent-path";

export interface DetectionResult {
  slug: string;
  installed: boolean;
  version: string | null;
  reason: string | null;
}

/**
 * Agents fetched through `npx` whose own CLI also tells us whether the person
 * uses them here: the ACP adapter wraps that CLI, or shares its sign-in. The
 * `requiresCli` agents need no entry, their command comes from the same pinned
 * registry copy that spawns them. No network and no registry fetch: the CLI
 * stays a focused, fast-starting package (spec §6.1).
 */
const ADAPTED_AGENTS: readonly string[] = ["claude-acp", "codex-acp", "codebuddy-code"];

function cliFor(slug: string): string | null {
  const agent = getHostedAgent(slug);
  if (ADAPTED_AGENTS.includes(slug)) return agent?.command ?? null;
  if (!agent?.requiresCli) return null;
  return resolveAgentDistribution(slug)?.command ?? null;
}

/** Agents with a CLI to look for. The rest start through npx / uvx on first use. */
export const KNOWN_AGENT_SLUGS = HOSTED_AGENTS.map((agent) => agent.slug).filter(
  (slug) => cliFor(slug) !== null,
);

/**
 * Detects whether the underlying tool for a bridged agent is installed on
 * this machine, and its version. Never throws — a missing binary, a PATH
 * miss, or a nonzero exit are all just different `reason` strings, per spec
 * §2b: "on failure, show a specific reason... never let the user fire a
 * request that is guaranteed to fail."
 */
export function detectAgent(slug: string): DetectionResult {
  const binary = cliFor(slug);
  if (!binary) {
    const spec = resolveAgentDistribution(slug);
    if (spec && isCommandInstalled(spec.command))
      return { slug, installed: true, version: null, reason: null };
    return {
      slug,
      installed: false,
      version: null,
      reason: spec
        ? `"${spec.command}" was not found on PATH. Install it, then run connect again.`
        : `Detection not implemented for "${slug}".`,
    };
  }

  const versionArgs = ["--version"];
  const result = spawn.sync(binary, versionArgs, {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
    env: withAgentSearchPath(process.env),
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    const reason =
      code === "ENOENT"
        ? `"${binary}" was not found on PATH. Install it, then run connect again.`
        : result.error.message;
    return { slug, installed: false, version: null, reason };
  }

  if (result.status !== 0) {
    return {
      slug,
      installed: false,
      version: null,
      reason: `"${binary} ${versionArgs.join(" ")}" exited with code ${result.status}.`,
    };
  }

  const version = (result.stdout || result.stderr || "").trim().split("\n")[0] || null;
  return { slug, installed: true, version, reason: null };
}

/** Detects every known bridged agent — the real `agents ls` (task #6). */
export function detectAllKnownAgents(): DetectionResult[] {
  return KNOWN_AGENT_SLUGS.map(detectAgent);
}
