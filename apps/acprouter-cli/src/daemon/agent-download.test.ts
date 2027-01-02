import { describe, expect, it, vi } from "vitest";
import { resolveAgentDistribution } from "./agent-distribution";
import { downloadNpxPackage, npxPackageOf, waitForAgentDownload } from "./agent-download";

const npx = (pkg: string) => ({ command: "npx", args: ["-y", pkg, "--acp"] });

describe("agent downloads", () => {
  it("only applies to agents that npx downloads", async () => {
    expect(npxPackageOf(resolveAgentDistribution("codebuddy-code"))).toMatch(
      /^@tencent-ai\/codebuddy-code@\d/,
    );
    expect(npxPackageOf(resolveAgentDistribution("opencode"))).toBeNull();
    const run = vi.fn(async () => 0);
    expect(await waitForAgentDownload({ command: "agy", args: [] }, 1, run)).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("says a slow download is not ready, and never starts it twice", async () => {
    let finish = (_code: number) => {};
    const run = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    expect(await waitForAgentDownload(npx("slow@1"), 5, run)).toBe(false);
    expect(await waitForAgentDownload(npx("slow@1"), 5, run)).toBe(false);
    finish(0);
    expect(await waitForAgentDownload(npx("slow@1"), 1_000, run)).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(
      "npx",
      ["-y", "-p", "slow@1", "node", "-e", "0"],
      expect.any(Number),
    );
  });

  it("lets the agent start and report the npx error, then retries a failed download", async () => {
    const run = vi.fn(async (): Promise<number | null> => null);
    expect(await waitForAgentDownload(npx("broken@1"), 1_000, run)).toBe(true);
    expect(await downloadNpxPackage("broken@1", run)).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
