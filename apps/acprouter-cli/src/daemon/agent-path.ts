import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { HOSTED_AGENTS } from "@acprouter/contract/types/hosted-agents";
import { resolveAgentDistribution } from "./agent-distribution";

/**
 * Folders agent installers use that a background service's PATH often lacks:
 * services start without the user's shell profile, which is what adds them.
 */
function userCliDirs(env: NodeJS.ProcessEnv): string[] {
  const home = homedir();
  if (process.platform === "win32") {
    return [
      ...(env.APPDATA ? [path.join(env.APPDATA, "npm")] : []),
      path.join(home, ".local", "bin"),
    ];
  }
  return [".local/bin", ".opencode/bin", ".kimi-code/bin"].map((dir) => path.join(home, dir));
}

/**
 * A copy of `env` whose PATH also covers the usual install folders. Existing
 * entries stay first, and Windows' original `Path` spelling is preserved.
 */
export function withAgentSearchPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const pathKey =
    process.platform === "win32"
      ? (Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "Path")
      : "PATH";
  const paths = env[pathKey]?.split(path.delimiter) ?? [];
  const fallbacks = [path.dirname(process.execPath)];
  if (process.platform === "darwin") fallbacks.push("/opt/homebrew/bin", "/usr/local/bin");
  // npm also needs sh to run an adapter, even if the service has no PATH.
  if (process.platform !== "win32") fallbacks.push("/usr/bin", "/bin");
  for (const dir of [...fallbacks, ...userCliDirs(env)]) {
    if (path.isAbsolute(dir) && !paths.includes(dir)) paths.push(dir);
  }
  return { ...env, [pathKey]: paths.join(path.delimiter) };
}

function isRunnable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Looks a command up the way spawning it would, without running anything. */
export function isCommandInstalled(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const search = withAgentSearchPath(env);
  const pathKey = Object.keys(search).find((key) => key.toUpperCase() === "PATH");
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  return (pathKey ? (search[pathKey] ?? "") : "")
    .split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir))
    .some((dir) => extensions.some((extension) => isRunnable(path.join(dir, command + extension))));
}

/** The `requiresCli` agents whose CLI this computer has. Cheap enough to call on every heartbeat. */
export function findInstalledAgentClis(env: NodeJS.ProcessEnv = process.env): string[] {
  return HOSTED_AGENTS.filter((agent) => {
    if (!agent.requiresCli) return false;
    const spec = resolveAgentDistribution(agent.slug);
    return spec !== null && isCommandInstalled(spec.command, env);
  }).map((agent) => agent.slug);
}

/** Every agent whose own command this computer has, whether or not running it here needs that. */
export function findAgentsInUse(env: NodeJS.ProcessEnv = process.env): string[] {
  const needed = findInstalledAgentClis(env);
  return HOSTED_AGENTS.filter(
    ({ slug, command }) =>
      needed.includes(slug) || (command !== undefined && isCommandInstalled(command, env)),
  ).map((agent) => agent.slug);
}
