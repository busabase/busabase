import { execFileSync, spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  createTurnProcessReaper,
  descendantsOf,
  type ProcessEntry,
  parseProcessTable,
  turnCommandRoots,
} from "./turn-process-reaper";

const table: ProcessEntry[] = [
  { pid: 10, ppid: 1, name: "npm" },
  { pid: 11, ppid: 10, name: "sh" }, // npx's own `sh -c claude-agent-acp`
  { pid: 12, ppid: 11, name: "node" }, // the adapter
  { pid: 13, ppid: 12, name: "claude" }, // the CLI
  { pid: 20, ppid: 13, name: "bash" }, // an earlier turn's background job
  { pid: 21, ppid: 20, name: "sleep" },
  { pid: 30, ppid: 13, name: "bash" }, // this turn's command
  { pid: 31, ppid: 30, name: "bash" }, // a subshell of it
  { pid: 32, ppid: 31, name: "python3" },
  { pid: 40, ppid: 13, name: "node" }, // an MCP server started this turn
  { pid: 99, ppid: 1, name: "bash" }, // unrelated to the agent
];

describe("turn process reaper", () => {
  it("parses ps output, including full paths and login shells", () => {
    expect(
      parseProcessTable("  1     0 Ss /sbin/init\n 42 1 S+ -zsh\n 7 1 Z /bin/bash\ngarbage\n"),
    ).toEqual([
      { pid: 1, ppid: 0, name: "init" },
      { pid: 42, ppid: 1, name: "zsh" },
      { pid: 7, ppid: 1, name: "bash", zombie: true },
    ]);
  });

  it("walks only the agent's own tree", () => {
    expect(descendantsOf(10, table).map((entry) => entry.pid)).not.toContain(99);
    expect(descendantsOf(30, table).map((entry) => entry.pid)).toEqual([31, 32]);
  });

  it("targets only the topmost new shells, never earlier jobs or the agent's own processes", () => {
    const baseline = new Set([11, 12, 13, 20, 21]);
    expect(turnCommandRoots(10, baseline, table).map((entry) => entry.pid)).toEqual([30]);
  });

  it("ends the stopped turn's command tree and nothing else", async () => {
    let current = table.filter((entry) => entry.pid < 30 || entry.pid === 99);
    const signals: string[] = [];
    const live = new Set(table.map((entry) => entry.pid));
    const reaper = createTurnProcessReaper({
      rootPid: 10,
      list: async () => current.filter((entry) => live.has(entry.pid)),
      graceMs: 50,
      signal: (pid, signal) => {
        signals.push(`${signal}:${pid}`);
        live.delete(pid);
        return true;
      },
    });
    await reaper.baseline();
    current = table;
    expect((await reaper.reap()).sort()).toEqual([30, 31, 32]);
    expect(signals.every((entry) => entry.startsWith("SIGTERM:"))).toBe(true);
    expect(live.has(20) && live.has(21) && live.has(40) && live.has(99)).toBe(true);
  });

  it("reaps nothing when it could not record a baseline", async () => {
    let calls = 0;
    const reaper = createTurnProcessReaper({
      rootPid: 10,
      list: async () => {
        calls += 1;
        if (calls === 1) throw new Error("ps unavailable");
        return table;
      },
      signal: () => {
        throw new Error("must not signal");
      },
    });
    await reaper.baseline();
    expect(await reaper.reap()).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "ends a real command started after the baseline, escalating to SIGKILL",
    async () => {
      // The "agent": a shell that starts a command only once told to.
      const agent = spawn(
        "/bin/sh",
        ["-c", "read go; sh -c 'trap \"\" TERM; sleep 300; echo x' & wait"],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      const keep = spawn("/bin/sh", ["-c", "sleep 300; echo y"], { stdio: "ignore" });
      try {
        const reaper = createTurnProcessReaper({ rootPid: agent.pid as number, graceMs: 300 });
        await reaper.baseline();
        agent.stdin?.write("go\n");
        await new Promise((resolve) => setTimeout(resolve, 300));
        const ended = await reaper.reap();
        expect(ended.length).toBeGreaterThanOrEqual(2); // the TERM-ignoring shell and its sleep
        const running = (pid: number) => {
          try {
            return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)])
              .toString()
              .startsWith("Z");
          } catch {
            return false;
          }
        };
        for (const pid of ended) expect(running(pid)).toBe(false);
        expect(running(keep.pid as number)).toBe(true);
      } finally {
        agent.kill("SIGKILL");
        keep.kill("SIGKILL");
      }
    },
  );
});
