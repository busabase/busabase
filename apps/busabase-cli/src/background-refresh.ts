import { spawn } from "node:child_process";
import { mkdir, open, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { checkBusabaseSkillUpdates, skillUpdateCheckDue } from "./skill-auto-update.js";
import {
  checkForUpdate,
  checkServerVersion,
  serverCheckDue,
  updateCacheDir,
  updateCheckDue,
  updateChecksDisabled,
} from "./update-check.js";

/**
 * The network half of "tell the user when busabase-cli or its skills are out of
 * date", run in a detached process so it can never slow down the command that
 * started it. It only looks: nothing here installs or replaces anything.
 *
 * Why not just await it with a timeout: a request can be abandoned, but the DNS
 * lookup underneath it runs on a libuv thread that cannot be, and Node joins that
 * thread before the process exits. On a flaky resolver that measured as ~7 extra
 * seconds at exit, even though every request had already timed out — paid by an
 * agent on an ordinary command. The foreground now only reads caches (a few ms);
 * whatever this process finds is printed by the next command.
 *
 * The child is detached with all three stdio streams ignored, so a caller that
 * waits for the command's output (an agent's shell tool) does not wait for it.
 */

/** argv[0] that makes the CLI run the refresh and exit. Not a command anyone types. */
export const BACKGROUND_REFRESH_COMMAND = "__busabase-background-refresh";

/** A refresh still marked as running after this long has died; start another. */
const STALE_MARKER_MS = 2 * 60 * 1000;

const markerPath = () => join(updateCacheDir(), "background-refresh.lock");

export interface RefreshInput {
  /** The server the command talked to, when it talked to one. */
  baseUrl?: string;
}

/** Anything due: the registry check, this server's version, or the daily skill check. */
export async function backgroundRefreshDue(input: RefreshInput): Promise<boolean> {
  if (updateChecksDisabled({ interactiveOnly: false })) return false;
  const [cli, server, skills] = await Promise.all([
    updateCheckDue("busabase-cli"),
    input.baseUrl ? serverCheckDue(input.baseUrl) : Promise.resolve(false),
    skillUpdateCheckDue(),
  ]);
  return cli || server || skills;
}

/** Take the "a refresh is running" marker; `false` when a live one already holds it. */
async function claimMarker(): Promise<boolean> {
  try {
    await mkdir(updateCacheDir(), { recursive: true });
  } catch {
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await (await open(markerPath(), "wx")).close();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      const held = await stat(markerPath()).catch(() => null);
      if (held && Date.now() - held.mtimeMs < STALE_MARKER_MS) return false;
      await unlink(markerPath()).catch(() => {});
    }
  }
  return false;
}

const releaseMarker = () => unlink(markerPath()).catch(() => {});

export type SpawnDetached = (command: string, args: string[]) => void;

const spawnDetached: SpawnDetached = (command, args) => {
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  });
  child.on("error", () => {});
  child.unref();
};

/**
 * Start a background refresh when one is due and none is running. The marker is
 * taken here, before spawning, so a burst of parallel commands starts one child,
 * not one each. Resolves to whether a child was started. Never throws.
 */
export async function startBackgroundRefresh(
  input: RefreshInput & { entry: string | undefined; spawnImpl?: SpawnDetached },
): Promise<boolean> {
  try {
    if (!input.entry) return false;
    if (!(await backgroundRefreshDue(input))) return false;
    if (!(await claimMarker())) return false;
    try {
      (input.spawnImpl ?? spawnDetached)(process.execPath, [
        input.entry,
        BACKGROUND_REFRESH_COMMAND,
        ...(input.baseUrl ? [input.baseUrl] : []),
      ]);
      return true;
    } catch {
      await releaseMarker();
      return false;
    }
  } catch {
    return false;
  }
}

/**
 * However the network behaves, the child is gone after this. Every request has its
 * own timeout well inside it; this only catches what they cannot, such as a body
 * that stalls mid-read. Every step only reads and caches, so stopping here at worst
 * leaves a check to be repeated.
 */
const CHILD_DEADLINE_MS = 90_000;

/** The child's whole job: refresh what is due, release the marker, exit. Prints nothing. */
export async function runBackgroundRefresh(args: string[], cliVersion: string): Promise<void> {
  const baseUrl = args[0];
  const deadline = setTimeout(() => {
    void releaseMarker().finally(() => process.exit(0));
  }, CHILD_DEADLINE_MS);
  deadline.unref();
  try {
    await Promise.all([
      checkForUpdate("busabase-cli", cliVersion, { interactiveOnly: false }),
      baseUrl
        ? checkServerVersion(baseUrl, cliVersion, { interactiveOnly: false })
        : Promise.resolve(null),
      checkBusabaseSkillUpdates(),
    ]);
  } catch {
    // Every step already swallows its own failures; this is belt and braces.
  } finally {
    clearTimeout(deadline);
    await releaseMarker();
  }
}
