import { describe, expect, it } from "vitest";
import {
  BRIDGE_RECONNECT_GRACE_MS,
  formatBridgeLastSeen,
  getBridgeRecoveryState,
} from "./bridge-recovery";

const now = Date.parse("2026-12-21T00:00:00.000Z");

describe("getBridgeRecoveryState", () => {
  it("formats last-seen timestamps deterministically", () => {
    expect(formatBridgeLastSeen("2026-12-21T00:00:00.000Z")).toBe("2026-12-21 00:00:00 UTC");
    expect(formatBridgeLastSeen("not-a-date")).toBeNull();
  });

  it("does not add local recovery copy to connected or remote agents", () => {
    expect(
      getBridgeRecoveryState({ agentKind: "bridged", agentStatus: "connected" }, now),
    ).toBeNull();
    expect(
      getBridgeRecoveryState({ agentKind: "remote-acp", agentStatus: "disconnected" }, now),
    ).toBeNull();
  });

  it("shows reconnecting for a recent offline bridge", () => {
    expect(
      getBridgeRecoveryState(
        {
          agentKind: "bridged",
          agentStatus: "disconnected",
          machineStatus: "offline",
          lastSeenAt: new Date(now - BRIDGE_RECONNECT_GRACE_MS).toISOString(),
        },
        now,
      ),
    ).toBe("reconnecting");
  });

  it("shows attention when the machine was last seen too long ago", () => {
    expect(
      getBridgeRecoveryState(
        {
          agentKind: "bridged",
          agentStatus: "disconnected",
          machineStatus: "offline",
          lastSeenAt: new Date(now - BRIDGE_RECONNECT_GRACE_MS - 1).toISOString(),
        },
        now,
      ),
    ).toBe("needs_attention");
  });

  it("uses attention when last-seen data is missing, invalid or contradictory", () => {
    expect(
      getBridgeRecoveryState(
        { agentKind: "bridged", agentStatus: "disconnected", machineStatus: "offline" },
        now,
      ),
    ).toBe("needs_attention");
    expect(
      getBridgeRecoveryState(
        {
          agentKind: "bridged",
          agentStatus: "disconnected",
          machineStatus: "offline",
          lastSeenAt: "not-a-date",
        },
        now,
      ),
    ).toBe("needs_attention");
    expect(
      getBridgeRecoveryState(
        {
          agentKind: "bridged",
          agentStatus: "disconnected",
          machineStatus: "online",
          lastSeenAt: new Date(now).toISOString(),
        },
        now,
      ),
    ).toBe("needs_attention");
  });

  it("treats a future timestamp as recent instead of showing a false failure", () => {
    expect(
      getBridgeRecoveryState(
        {
          agentKind: "bridged",
          agentStatus: "disconnected",
          machineStatus: "offline",
          lastSeenAt: new Date(now + 60_000).toISOString(),
        },
        now,
      ),
    ).toBe("reconnecting");
  });
});
