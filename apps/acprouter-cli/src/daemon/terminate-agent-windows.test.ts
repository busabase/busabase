import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));

import { terminateAgent } from "./terminate-agent";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe("Windows cleanup", () => {
  it("does not block other work and coalesces a pending process tree termination", async () => {
    const fakeProcess = Object.create(process);
    Object.defineProperty(fakeProcess, "platform", { value: "win32" });
    vi.stubGlobal("process", fakeProcess);
    let finish: ((error: Error | null) => void) | undefined;
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      finish = callback;
    });
    const kill = vi.fn();
    const child = {
      pid: 123,
      exitCode: null,
      signalCode: null,
      killed: false,
      kill,
    } as unknown as ChildProcessWithoutNullStreams;
    const first = terminateAgent(child);
    const second = terminateAgent(child);
    let timerRan = false;
    await new Promise<void>((resolve) =>
      setTimeout(() => {
        timerRan = true;
        resolve();
      }, 0),
    );
    expect(timerRan).toBe(true);
    expect(first).toBe(second);
    expect(mocks.execFile).toHaveBeenCalledTimes(1);
    finish?.(null);
    await first;
    expect(kill).not.toHaveBeenCalled();
  });
});
