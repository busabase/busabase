import { execFile } from "node:child_process";
import path from "node:path";

/**
 * Strict Stop for agents without a native "finish this turn's terminals" call
 * (Claude Code via `claude-agent-acp`).
 *
 * `session/cancel` interrupts the agent, but a shell command the agent started
 * in that turn can outlive it: Claude Code moves long commands such as
 * `sleep 120` into its background-task runner, and an interrupt never stops
 * those. The user pressed Stop, so the command must stop too.
 *
 * Same scope as the Codex strict stop (`codex-app-server-proxy.ts`), which
 * follows Paseo's interrupted-turn cleanup (getpaseo/paseo
 * packages/server/src/server/agent/providers/codex-app-server-agent.ts): only
 * what the stopped turn started is ended. Shell processes that already existed
 * when the turn began (an earlier turn's background job, another session) and
 * the agent's own processes (its CLI, MCP servers) are kept.
 */

export interface ProcessEntry {
  pid: number;
  ppid: number;
  /** Executable name, without directory or a login shell's leading dash. */
  name: string;
  /** Exited but not yet collected by its parent: already gone for our purposes. */
  zombie?: boolean;
}

export type ListProcesses = () => Promise<ProcessEntry[]>;
export type SignalProcess = (pid: number, signal: NodeJS.Signals) => boolean;

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash"]);

export const listProcesses: ListProcesses = () =>
  new Promise((resolve, reject) => {
    if (process.platform === "win32") {
      reject(new Error("strict stop process listing is not supported on Windows"));
      return;
    }
    execFile(
      "ps",
      ["-A", "-o", "pid=,ppid=,stat=,comm="],
      { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(parseProcessTable(stdout));
      },
    );
  });

export function parseProcessTable(output: string): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    entries.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      name: path.basename((match[4] ?? "").replace(/^-/, "")),
      ...((match[3] ?? "").startsWith("Z") ? { zombie: true } : {}),
    });
  }
  return entries;
}

/** Every process below `rootPid` (not including it). */
export function descendantsOf(rootPid: number, table: ProcessEntry[]): ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of table) {
    const siblings = children.get(entry.ppid) ?? [];
    siblings.push(entry);
    children.set(entry.ppid, siblings);
  }
  const result: ProcessEntry[] = [];
  const queue = [...(children.get(rootPid) ?? [])];
  const seen = new Set<number>([rootPid]);
  while (queue.length) {
    const entry = queue.shift() as ProcessEntry;
    if (seen.has(entry.pid)) continue;
    seen.add(entry.pid);
    result.push(entry);
    queue.push(...(children.get(entry.pid) ?? []));
  }
  return result;
}

/**
 * Shell commands the turn started: shells below the agent that did not exist
 * at the baseline and whose parent is not itself such a shell (so `bash -c
 * "a | b"` is one command, ended together with everything it started).
 */
export function turnCommandRoots(
  rootPid: number,
  baseline: ReadonlySet<number>,
  table: ProcessEntry[],
): ProcessEntry[] {
  const below = descendantsOf(rootPid, table);
  const byPid = new Map(below.map((entry) => [entry.pid, entry]));
  const isNewShell = (entry: ProcessEntry | undefined) =>
    Boolean(entry && !baseline.has(entry.pid) && SHELLS.has(entry.name));
  return below.filter((entry) => isNewShell(entry) && !isNewShell(byPid.get(entry.ppid)));
}

const defaultSignal: SignalProcess = (pid, signal) => {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
};

export interface TurnProcessReaper {
  /** Records what already runs below the agent. Call right before the prompt is forwarded. */
  baseline(): Promise<void>;
  /** Ends every command the turn started (SIGTERM, then SIGKILL). Returns the pids it ended. */
  reap(): Promise<number[]>;
}

export function createTurnProcessReaper(options: {
  rootPid: number;
  list?: ListProcesses;
  signal?: SignalProcess;
  graceMs?: number;
  log?: (line: string) => void;
}): TurnProcessReaper {
  const list = options.list ?? listProcesses;
  const signal = options.signal ?? defaultSignal;
  const graceMs = options.graceMs ?? 2_000;
  const log = options.log ?? (() => {});
  let known: Set<number> | null = null;
  return {
    async baseline() {
      try {
        known = new Set(descendantsOf(options.rootPid, await list()).map((entry) => entry.pid));
      } catch (error) {
        // Without a baseline nothing is ever reaped: an earlier turn's work is never at risk.
        known = null;
        log(`strict stop unavailable for this turn: ${String(error)}`);
      }
    },
    async reap() {
      if (!known) return [];
      const baseline = known;
      let table: ProcessEntry[];
      try {
        table = await list();
      } catch (error) {
        log(`strict stop could not list processes: ${String(error)}`);
        return [];
      }
      const targets = new Set<number>();
      for (const root of turnCommandRoots(options.rootPid, baseline, table)) {
        targets.add(root.pid);
        for (const entry of descendantsOf(root.pid, table)) targets.add(entry.pid);
      }
      if (!targets.size) return [];
      // Children first, so a shell cannot respawn or reap-and-replace them in between.
      const ordered = [...targets].reverse();
      for (const pid of ordered) signal(pid, "SIGTERM");
      const stillRunning = async () => {
        try {
          const running = new Set(
            (await list()).filter((entry) => !entry.zombie).map((entry) => entry.pid),
          );
          return ordered.filter((pid) => running.has(pid));
        } catch {
          return ordered;
        }
      };
      const deadline = Date.now() + graceMs;
      let remaining = await stillRunning();
      while (remaining.length && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        remaining = await stillRunning();
      }
      for (const pid of remaining) signal(pid, "SIGKILL");
      log(`strict stop ended ${ordered.length} process(es) the stopped turn started`);
      return ordered;
    },
  };
}
