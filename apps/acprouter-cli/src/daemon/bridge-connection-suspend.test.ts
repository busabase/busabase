import type { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

/**
 * When the host ends this machine's access (close code the host says not to
 * retry), the agents this bridge started must stop too — a revoked or deleted
 * space's conversations can no longer be served, and the processes behind them
 * were left running (one per conversation) until the connector restarted.
 */

const sockets = vi.hoisted(() => [] as EventEmitter[]);
const bridgeAgent = vi.hoisted(() => ({
  closeAllSessions: vi.fn(async () => 2),
  disposeAllSessions: vi.fn(async () => {}),
  onRouterInitialize: undefined as undefined | (() => void),
}));

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeWebSocket extends EventEmitter {
    constructor() {
      super();
      sockets.push(this);
    }
    close() {
      this.emit("close", 1000, Buffer.from(""));
    }
  }
  return { WebSocket: FakeWebSocket };
});

vi.mock("./bridge-agent", () => ({
  createBridgeAgentApp: (deps: { onRouterInitialize?: () => void }) => {
    bridgeAgent.onRouterInitialize = deps.onRouterInitialize;
    return {
      app: {},
      closeAllSessions: bridgeAgent.closeAllSessions,
      disposeAllSessions: bridgeAgent.disposeAllSessions,
      liveSessionCount: () => 0,
    };
  },
}));

describe("startBridgeConnection — access ended", () => {
  it("ends every agent process when the host suspends it, and only then", async () => {
    vi.useFakeTimers();
    try {
      const { startBridgeConnection } = await import("./bridge-connection");
      const lines: string[] = [];
      const handle = startBridgeConnection(
        {
          server: "https://router.example.test",
          machineId: "machine_1",
          dir: "/work",
          intendedAgentSlug: null,
          shouldReconnect: (code) => code !== 4003,
        },
        (line) => lines.push(line),
      );
      // An ordinary drop keeps the agents for reattach.
      sockets.at(-1)?.emit("close", 1006, Buffer.from(""));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(bridgeAgent.closeAllSessions).not.toHaveBeenCalled();

      sockets.at(-1)?.emit("close", 4003, Buffer.from("Space deleted"));
      await vi.advanceTimersByTimeAsync(0);
      expect(bridgeAgent.closeAllSessions).toHaveBeenCalledTimes(1);
      expect(lines).toContain("ended 2 agent process(es) after the host ended access");

      // The host accepting the machine again (it sends `initialize`) resets the
      // refusal count, so a later one-off revoke may resume at once again.
      handle.resume();
      sockets.at(-1)?.emit("close", 4003, Buffer.from("denied"));
      await vi.advanceTimersByTimeAsync(30_000);
      handle.resume(); // second refusal waited out
      bridgeAgent.onRouterInitialize?.(); // ...and this time the host accepted the machine
      sockets.at(-1)?.emit("close", 4003, Buffer.from("revoked"));
      const dials = sockets.length;
      handle.resume();
      expect(sockets.length).toBe(dials + 1);
      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
