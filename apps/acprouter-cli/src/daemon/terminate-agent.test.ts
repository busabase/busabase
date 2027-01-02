import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { terminateAgent } from "./terminate-agent";

describe("terminateAgent", () => {
  it("retries after termination fails and shares concurrent cleanup", async () => {
    const kill = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const child = {
      exitCode: null,
      signalCode: null,
      killed: false,
      kill,
    } as unknown as ChildProcessWithoutNullStreams;
    const log = vi.fn();
    const first = terminateAgent(child, log);
    const second = terminateAgent(child, log);
    expect(second).toBe(first);
    await first;
    expect(kill).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalled();
    await terminateAgent(child, log);
    expect(kill).toHaveBeenCalledTimes(2);
  });
});
