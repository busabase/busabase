import { type ChildProcess, spawn } from "node:child_process";
import type { SpawnSpec } from "./agent-distribution";
import { withAgentSearchPath } from "./agent-path";

const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

export type DownloadRunner = (
  command: string,
  args: string[],
  timeoutMs: number,
) => Promise<number | null>;

const runQuietly: DownloadRunner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    // Windows ships npx as `npx.cmd`, which Node only runs through a shell.
    const windows = process.platform === "win32";
    let child: ChildProcess;
    try {
      child = spawn(windows ? `${command}.cmd` : command, args, {
        stdio: "ignore",
        windowsHide: true,
        shell: windows,
        env: withAgentSearchPath(process.env),
      });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    timer.unref?.();
    child.once("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

/** The npx package this agent starts from, or null when nothing here downloads it. */
export function npxPackageOf(spec: SpawnSpec | null): string | null {
  return spec?.command === "npx" && spec.args[0] === "-y" ? (spec.args[1] ?? null) : null;
}

/**
 * One entry per package that is on this computer or on its way. Shared by the
 * startup prefetch and the first session, so the same package is never
 * installed twice at once into one npx cache folder.
 */
const downloads = new Map<string, Promise<number | null>>();

/**
 * Puts `pkg` in the npx cache without starting it: `npx -y -p <pkg> node -e 0`
 * fills the same `_npx` entry the later `npx -y <pkg>` reuses. Resolves to the
 * exit code (0 = ready); a failed download is forgotten, so the next call retries.
 */
export function downloadNpxPackage(
  pkg: string,
  run: DownloadRunner = runQuietly,
): Promise<number | null> {
  const current = downloads.get(pkg);
  if (current) return current;
  const download = run("npx", ["-y", "-p", pkg, "node", "-e", "0"], DOWNLOAD_TIMEOUT_MS).then(
    (code) => {
      if (code !== 0) downloads.delete(pkg);
      return code;
    },
  );
  downloads.set(pkg, download);
  return download;
}

/**
 * True once `spec` can start without a long download. False when it is still
 * downloading after `waitMs`; the download carries on. A failed download also
 * returns true: starting the agent then reports the real npx error.
 */
export async function waitForAgentDownload(
  spec: SpawnSpec | null,
  waitMs: number,
  run?: DownloadRunner,
): Promise<boolean> {
  const pkg = npxPackageOf(spec);
  if (!pkg) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      downloadNpxPackage(pkg, run).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), waitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
