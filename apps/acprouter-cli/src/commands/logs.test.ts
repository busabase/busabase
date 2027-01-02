import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logFilePath } from "../config";
import { runLogs } from "./logs";

describe("acprouter logs", () => {
  let home: string;
  let path: string;
  let interrupt: (() => void) | undefined;
  const output: string[] = [];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "acprouter-logs-"));
    path = logFilePath(home);
    output.length = 0;
    vi.spyOn(console, "log").mockImplementation((line) => output.push(line));
    vi.useFakeTimers();
  });

  afterEach(() => {
    interrupt?.();
    interrupt = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  function follow(lines = "1", json = false) {
    const existing = process.listeners("SIGINT");
    runLogs({ home, follow: true, lines, json });
    // Interrupt only this command, not the test worker.
    const stop = process.listeners("SIGINT").find((listener) => !existing.includes(listener));
    expect(stop).toBeDefined();
    interrupt = () => stop?.("SIGINT");
  }

  it("counts complete entries, preserves blank lines and emits one JSON object per line", () => {
    writeFileSync(path, 'older\r\nsecond\r\n\r\n"last"\r\n');
    runLogs({ home, lines: "3" });
    expect(output).toEqual(["second", "", '"last"']);
    output.length = 0;
    runLogs({ home, lines: "2", json: true });
    expect(output.map((line) => JSON.parse(line))).toEqual([{ line: "" }, { line: '"last"' }]);
  });

  it("shows the last unterminated line in snapshots", () => {
    writeFileSync(path, "old\nnew");
    runLogs({ home, lines: "1" });
    expect(output).toEqual(["new"]);
  });

  it("waits for a missing log, follows complete UTF-8 records and stops on interrupt", () => {
    runLogs({ home });
    expect(output).toEqual(["No logs yet."]);
    output.length = 0;
    follow("0", true);
    vi.advanceTimersByTime(1000);
    const record = Buffer.from("first\n更新\r\n");
    writeFileSync(path, record.subarray(0, 7));
    vi.advanceTimersByTime(1000);
    expect(output).toEqual(['{"line":"first"}']);
    appendFileSync(path, record.subarray(7));
    vi.advanceTimersByTime(1000);
    interrupt?.();
    appendFileSync(path, "after\n");
    vi.advanceTimersByTime(1000);
    expect(output).toEqual(['{"line":"first"}', '{"line":"更新"}']);
  });

  it("drains the old file before rotation and never joins fragments across files", () => {
    writeFileSync(path, "older\nrecent\npending");
    follow();
    appendFileSync(path, " done\ndiscard");
    renameSync(path, `${path}.1`);
    vi.advanceTimersByTime(500);
    writeFileSync(path, "next\nlast\n");
    vi.advanceTimersByTime(1500);
    expect(output).toEqual(["recent", "pending done", "next", "last"]);
  });

  it("supports follow from zero lines and handles truncation with immediate regrowth", () => {
    writeFileSync(path, "old\n");
    follow("0");
    appendFileSync(path, "more\n");
    vi.advanceTimersByTime(500);
    writeFileSync(path, "a longer replacement\n");
    vi.advanceTimersByTime(500);
    writeFileSync(path, "");
    vi.advanceTimersByTime(500);
    appendFileSync(path, "end\n");
    vi.advanceTimersByTime(1000);
    expect(output).toEqual(["more", "a longer replacement", "end"]);
  });
});
