import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heartbeatFilePath, pidFilePath, writeHeartbeat } from "../config";
import { readStatus } from "./status";

describe("bridge heartbeat", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "acprouter-status-"));
    writeFileSync(
      pidFilePath(home),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    );
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("keeps liveness separate from the Router connection", () => {
    writeHeartbeat(home, false, "0.2.6");
    expect(readStatus(home)).toMatchObject({
      status: "running",
      connected: false,
      bridgeVersion: "0.2.6",
    });
    writeHeartbeat(home, true, "0.2.6");
    expect(readStatus(home)).toMatchObject({ status: "running", connected: true });
  });

  it("accepts a heartbeat from a bridge predating version reporting", () => {
    writeFileSync(
      heartbeatFilePath(home),
      JSON.stringify({ pid: process.pid, connected: true, updatedAt: new Date().toISOString() }),
    );
    expect(readStatus(home)).toMatchObject({
      status: "running",
      connected: true,
      bridgeVersion: null,
    });
  });

  it.each([
    { pid: process.pid + 1 },
    { updatedAt: "2000-01-01T00:00:00Z" },
    { updatedAt: "invalid" },
    { connected: "false" },
  ])("discards stale or malformed transport information %j", (override) => {
    writeFileSync(
      heartbeatFilePath(home),
      JSON.stringify({
        pid: process.pid,
        connected: true,
        updatedAt: new Date().toISOString(),
        version: "0.1",
        ...override,
      }),
    );
    expect(readStatus(home)).toMatchObject({
      status: "unresponsive",
      connected: null,
      bridgeVersion: null,
    });
  });
});
