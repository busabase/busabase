import { resolvePinnedDistribution } from "@acprouter/core/registry-sync";

export interface SpawnSpec {
  command: string;
  args: string[];
  /** Variables the registry says this agent needs. */
  env?: Record<string, string>;
}

/**
 * Registry-only spawning (spec §8.2): the only input is a `registrySlug`
 * (e.g. `"claude-acp"`), never a command string — this function is the one
 * place that turns a slug into an actual `command`/`args` pair, by looking
 * it up in the CLI's own pinned registry copy and nowhere else. `npx` is the
 * most common distribution kind, `uvx` its Python counterpart. `-y` avoids
 * `npx` blocking on an interactive "ok to install" prompt, which would
 * otherwise hang a detached daemon process with no terminal to answer it.
 * `pathBinary` is for agents nothing here may download (e.g. Antigravity's
 * `agy`, Cursor's `cursor-agent`) — the person at the machine installs and
 * signs in to them themselves; acprouter only resolves the already-on-PATH
 * command.
 */
export function resolveAgentDistribution(registrySlug: string): SpawnSpec | null {
  const distribution = resolvePinnedDistribution(registrySlug);
  const withEnv = (spec: SpawnSpec, env?: Record<string, string>): SpawnSpec =>
    env ? { ...spec, env } : spec;
  if (distribution?.pathBinary) {
    const { command, args = [], env } = distribution.pathBinary;
    return withEnv({ command, args }, env);
  }
  if (distribution?.npx) {
    const { package: name, args = [], env } = distribution.npx;
    return withEnv({ command: "npx", args: ["-y", name, ...args] }, env);
  }
  if (distribution?.uvx) {
    const { package: name, args = [], env } = distribution.uvx;
    return withEnv({ command: "uvx", args: [name, ...args] }, env);
  }
  return null;
}
