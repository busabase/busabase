import { describe, expect, it, vi } from "vitest";
import { computeReconnectDelay, deniedResumeDelayMs, nextBackoffMs } from "./bridge-connection";

const wsConstructorCalls = vi.hoisted(
  () => [] as Array<{ url: string; options: unknown; socket: import("node:events").EventEmitter }>,
);

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeWebSocket extends EventEmitter {
    constructor(url: string, options?: unknown) {
      super();
      wsConstructorCalls.push({ url, options, socket: this });
    }
    close() {
      this.emit("close", 1000, Buffer.from(""));
    }
  }
  return { WebSocket: FakeWebSocket };
});

describe("computeReconnectDelay", () => {
  it("stays within ±20% jitter of the cold-start backoff value", () => {
    for (let i = 0; i < 200; i++) {
      const delay = computeReconnectDelay(false, 4000);
      expect(delay).toBeGreaterThanOrEqual(Math.round(4000 * 0.8));
      expect(delay).toBeLessThanOrEqual(Math.round(4000 * 1.2));
    }
  });

  it("stays within ±20% jitter of the fast-reconnect floor when the connection had opened", () => {
    for (let i = 0; i < 200; i++) {
      const delay = computeReconnectDelay(true, 30_000);
      // Base is FAST_RECONNECT_MS (500), not the cold-start backoffMs passed in —
      // the whole point of `hadOpenConnection` is ignoring the backoff ladder.
      expect(delay).toBeGreaterThanOrEqual(Math.round(500 * 0.8));
      expect(delay).toBeLessThanOrEqual(Math.round(500 * 1.2));
    }
  });

  it("never returns less than the 500ms cold-start floor even at the smallest backoff", () => {
    for (let i = 0; i < 200; i++) {
      expect(computeReconnectDelay(false, 100)).toBeGreaterThanOrEqual(500);
    }
  });

  it("never returns less than the 250ms fast-reconnect floor", () => {
    for (let i = 0; i < 200; i++) {
      expect(computeReconnectDelay(true, 1000)).toBeGreaterThanOrEqual(250);
    }
  });

  it("produces varying delays across calls — proves jitter is actually applied, not a no-op", () => {
    const delays = new Set(Array.from({ length: 50 }, () => computeReconnectDelay(false, 8000)));
    expect(delays.size).toBeGreaterThan(1);
  });
});

describe("deniedResumeDelayMs", () => {
  it("lets the first refusal resume at once, then doubles from 30 s up to 15 min", () => {
    expect(deniedResumeDelayMs(1)).toBe(0);
    expect(deniedResumeDelayMs(2)).toBe(30_000);
    expect(deniedResumeDelayMs(3)).toBe(60_000);
    expect(deniedResumeDelayMs(6)).toBe(480_000);
    expect(deniedResumeDelayMs(7)).toBe(900_000);
    expect(deniedResumeDelayMs(50)).toBe(900_000);
  });
});

describe("nextBackoffMs", () => {
  it("doubles on a cold-start failure, capped at 30s", () => {
    expect(nextBackoffMs(false, 1000)).toBe(2000);
    expect(nextBackoffMs(false, 16_000)).toBe(30_000);
    expect(nextBackoffMs(false, 30_000)).toBe(30_000);
  });

  it("resets to the 1s initial backoff after a connection that had genuinely opened", () => {
    expect(nextBackoffMs(true, 30_000)).toBe(1000);
    expect(nextBackoffMs(true, 1000)).toBe(1000);
  });
});

describe("startBridgeConnection — task #6.4 credential-as-header, never in the URL", () => {
  it("sends the bridge credential as an Authorization header, with no credential in the URL", async () => {
    wsConstructorCalls.length = 0;
    const { startBridgeConnection } = await import("./bridge-connection");

    const handle = startBridgeConnection(
      {
        server: "https://router.example.test",
        machineId: "machine_123",
        dir: "/work",
        intendedAgentSlug: null,
        bridgeCredential: "raw-bridge-secret",
      },
      () => {},
    );

    expect(wsConstructorCalls).toHaveLength(1);
    const [call] = wsConstructorCalls;
    expect(call.url).not.toContain("raw-bridge-secret");
    expect(call.options).toEqual({
      headers: { Authorization: "Bearer raw-bridge-secret" },
      handshakeTimeout: 10_000,
    });

    await handle.stop();
  });

  it("opens no Authorization header at all for a legacy machine with no bridge credential", async () => {
    wsConstructorCalls.length = 0;
    const { startBridgeConnection } = await import("./bridge-connection");

    const handle = startBridgeConnection(
      {
        server: "https://router.example.test",
        machineId: "machine_legacy",
        dir: "/work",
        intendedAgentSlug: null,
      },
      () => {},
    );

    expect(wsConstructorCalls).toHaveLength(1);
    expect(wsConstructorCalls[0].options).toEqual({ headers: undefined, handshakeTimeout: 10_000 });

    await handle.stop();
  });

  it("dials an overridden URL with overridden headers when the host supplies them", async () => {
    wsConstructorCalls.length = 0;
    const { startBridgeConnection } = await import("./bridge-connection");

    const handle = startBridgeConnection(
      {
        server: "https://router.example.test",
        machineId: "ignored",
        dir: "/work",
        intendedAgentSlug: null,
        bridgeCredential: "not-used",
        url: "wss://buda.example.test/api/connectors/acp-bridge?connectorId=cnr_1",
        headers: { "X-Buda-Connector-Id": "cnr_1" },
      },
      () => {},
    );

    expect(wsConstructorCalls).toHaveLength(1);
    expect(wsConstructorCalls[0].url).toBe(
      "wss://buda.example.test/api/connectors/acp-bridge?connectorId=cnr_1",
    );
    expect(wsConstructorCalls[0].options).toEqual({
      headers: { "X-Buda-Connector-Id": "cnr_1" },
      handshakeTimeout: 10_000,
    });

    await handle.stop();
  });
});

describe("startBridgeConnection — host-controlled suspension", () => {
  const config = {
    server: "https://router.example.test",
    machineId: "machine_1",
    dir: "/work",
    intendedAgentSlug: null,
  };
  const revoked = (code: number) => code !== 4003;

  it("publishes the disconnect immediately when an attached transport is suspended", async () => {
    wsConstructorCalls.length = 0;
    const { startBridgeConnection } = await import("./bridge-connection");
    const onConnectionChange = vi.fn();
    const handle = startBridgeConnection(
      { ...config, shouldReconnect: revoked, onConnectionChange },
      () => {},
    );
    try {
      const socket = wsConstructorCalls[0].socket;
      socket.emit("open");
      expect(handle.isConnected()).toBe(true);
      socket.emit("close", 4003, Buffer.from("revoked"));
      expect(handle.isConnected()).toBe(false);
      expect(onConnectionChange.mock.calls).toEqual([[true], [false]]);
    } finally {
      await handle.stop();
    }
  });

  it("stops redialing when the host closes with a code it should not retry, until resumed", async () => {
    vi.useFakeTimers();
    try {
      wsConstructorCalls.length = 0;
      const lines: string[] = [];
      const { startBridgeConnection } = await import("./bridge-connection");
      const handle = startBridgeConnection({ ...config, shouldReconnect: revoked }, (line) =>
        lines.push(line),
      );
      wsConstructorCalls[0].socket.emit("close", 4003, Buffer.from("Connector access revoked"));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(wsConstructorCalls).toHaveLength(1);
      expect(lines.at(-1)).toBe(
        "bridge closed by server (4003 Connector access revoked); waiting to resume",
      );

      handle.resume();
      expect(wsConstructorCalls).toHaveLength(2);
      handle.resume(); // not suspended any more: no extra dial
      expect(wsConstructorCalls).toHaveLength(2);
      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits longer and longer before redialing a host that keeps refusing it, instead of every heartbeat", async () => {
    vi.useFakeTimers();
    try {
      wsConstructorCalls.length = 0;
      const lines: string[] = [];
      const { startBridgeConnection } = await import("./bridge-connection");
      const handle = startBridgeConnection({ ...config, shouldReconnect: revoked }, (line) =>
        lines.push(line),
      );
      const refuse = () =>
        wsConstructorCalls
          .at(-1)
          ?.socket.emit("close", 4003, Buffer.from("Connector access denied"));
      // A heartbeat calls resume() every 5 s.
      const heartbeatsFor = async (ms: number) => {
        for (let waited = 0; waited < ms; waited += 5_000) {
          handle.resume();
          await vi.advanceTimersByTimeAsync(5_000);
        }
      };

      refuse();
      handle.resume(); // the first refusal may be a revoke undone a moment later
      expect(wsConstructorCalls).toHaveLength(2);

      refuse();
      expect(lines.at(-1)).toBe(
        "bridge closed by server (4003 Connector access denied); waiting to resume (refused 2 times in a row; next try in 30s at the earliest)",
      );
      await heartbeatsFor(25_000);
      expect(wsConstructorCalls).toHaveLength(2);
      await heartbeatsFor(10_000);
      expect(wsConstructorCalls).toHaveLength(3);

      refuse();
      await heartbeatsFor(55_000);
      expect(wsConstructorCalls).toHaveLength(3);
      await heartbeatsFor(10_000);
      expect(wsConstructorCalls).toHaveLength(4);

      // Ten minutes of heartbeats against a host that keeps refusing: a
      // handful of dials, not one per heartbeat (120).
      const before = wsConstructorCalls.length;
      for (let i = 0; i < 4; i += 1) {
        refuse();
        await heartbeatsFor(150_000);
      }
      expect(wsConstructorCalls.length - before).toBeLessThanOrEqual(3);
      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps retrying other close codes, and every code when the host gives no policy", async () => {
    vi.useFakeTimers();
    try {
      wsConstructorCalls.length = 0;
      const { startBridgeConnection } = await import("./bridge-connection");
      const withPolicy = startBridgeConnection({ ...config, shouldReconnect: revoked }, () => {});
      wsConstructorCalls[0].socket.emit("close", 1006, Buffer.from(""));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(wsConstructorCalls).toHaveLength(2);
      await withPolicy.stop();

      wsConstructorCalls.length = 0;
      const noPolicy = startBridgeConnection(config, () => {});
      wsConstructorCalls[0].socket.emit("close", 4003, Buffer.from(""));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(wsConstructorCalls).toHaveLength(2);
      noPolicy.resume(); // never suspended: no-op
      expect(wsConstructorCalls).toHaveLength(2);
      await noPolicy.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
