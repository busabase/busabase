import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { OpenWebSocketLike } from "./acp-ws-stream";
import {
  bufferClientSocket,
  EMBEDDED_ACP_REVOKE_CHANNEL,
  type EmbeddedAcpPipeBus,
  installEmbeddedAcpCloseMachineListener,
  installEmbeddedAcpPipeHost,
  installEmbeddedAcpRevokeListener,
  openRemoteAcpPipe,
  publishEmbeddedAcpKeyRevoked,
  publishEmbeddedAcpMachineClosed,
  publishEmbeddedAcpMachineMoved,
} from "./embedded-acp-pipe";

/** In-memory stand-in for Redis pub/sub: async, ordered, JSON round-tripped like the wire. */
function createMemoryBus(enabled = true) {
  const handlers = new Map<string, Set<(message: unknown) => void>>();
  const published: Array<{ channel: string; message: unknown }> = [];
  const bus: EmbeddedAcpPipeBus = {
    enabled: () => enabled,
    ready: async () => {},
    on(channel, handler) {
      const set = handlers.get(channel) ?? new Set();
      set.add(handler);
      handlers.set(channel, set);
      return () => set.delete(handler);
    },
    async publish(channel, message) {
      const wire = JSON.stringify(message);
      published.push({ channel, message: JSON.parse(wire) });
      setImmediate(() => {
        for (const handler of handlers.get(channel) ?? []) handler(JSON.parse(wire));
      });
      return true;
    },
  };
  const subscribers = () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0);
  return { bus, published, subscribers };
}

class FakeClient extends EventEmitter {
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    if (this.closed) return;
    this.closed = { code, reason };
    this.emit("close", code ?? 1000, Buffer.from(reason ?? ""));
  }
}

const target = { agentId: "agt_1", keyId: "cak_1", ownerId: "space_1", machineId: "m1" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A host that echoes every frame and records the virtual socket it served. */
function echoHost(bus: EmbeddedAcpPipeBus, holds: (id: string) => boolean = (id) => id === "m1") {
  const served: Array<{ socket: OpenWebSocketLike; closed: boolean; open: unknown }> = [];
  const uninstall = installEmbeddedAcpPipeHost(bus, {
    holdsMachine: holds,
    closeConsumer: () => {},
    closeMachine: () => {},
    machineMoved: () => {},
    serve(socket, open) {
      const entry = { socket, closed: false, open };
      served.push(entry);
      socket.on("message", (data) => socket.send(`echo:${String(data)}`));
      socket.on("close", () => {
        entry.closed = true;
      });
    },
  });
  return { served, uninstall };
}

describe("embedded ACP cross-pod pipe", () => {
  it("tells the pod holding a removed machine to close its bridge", async () => {
    const { bus } = createMemoryBus();
    const closed: string[][] = [];
    const uninstall = installEmbeddedAcpCloseMachineListener(bus, (id, reason) =>
      closed.push([id, reason]),
    );
    await publishEmbeddedAcpMachineClosed(bus, "m1", "Disconnected");
    await bus.publish("close-machine", { machineId: 7 });
    await bus.publish("close-machine", null);
    await flush();
    expect(closed).toEqual([["m1", "Disconnected"]]);
    uninstall();
  });

  it("relays frames both ways, including frames sent before the owner accepted", async () => {
    const { bus, published } = createMemoryBus();
    const host = echoHost(bus);
    const client = new FakeClient();
    const buffered = bufferClientSocket(client);
    client.emit("message", Buffer.from('{"jsonrpc":"2.0","method":"initialize"}'));

    await expect(openRemoteAcpPipe(bus, target, buffered, { acceptTimeoutMs: 500 })).resolves.toBe(
      "accepted",
    );
    await flush();
    expect(client.sent).toEqual(['echo:{"jsonrpc":"2.0","method":"initialize"}']);

    client.emit("message", "second");
    await flush();
    expect(client.sent).toEqual(['echo:{"jsonrpc":"2.0","method":"initialize"}', "echo:second"]);

    // The open message names the key by id only — no secret on the bus.
    const open = published.find((entry) => entry.channel === "open");
    expect(open?.message).toEqual({ ...target, pipeId: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(host.served).toHaveLength(1);
    host.uninstall();
  });

  it("propagates an owner-side close (e.g. key revoked) to the consumer socket", async () => {
    const { bus, subscribers } = createMemoryBus();
    const host = echoHost(bus);
    const client = new FakeClient();
    await openRemoteAcpPipe(bus, target, bufferClientSocket(client), { acceptTimeoutMs: 500 });
    await flush();
    const before = subscribers();

    host.served[0]?.socket.close(4001, "Consumer API key revoked");
    await flush();
    expect(client.closed).toEqual({ code: 4001, reason: "Consumer API key revoked" });
    expect(host.served[0]?.closed).toBe(true);
    // The owner's one, and the requester's two: this pipe, and its computer moving.
    expect(subscribers()).toBe(before - 3);
    host.uninstall();
  });

  it("does not hold up a computer, or a person, for a bus that is reconnecting", async () => {
    vi.useFakeTimers();
    try {
      const { bus } = createMemoryBus();
      bus.publish = () => new Promise(() => {});
      const announced = Promise.all([
        publishEmbeddedAcpMachineMoved(bus, "m1", "pod-b"),
        publishEmbeddedAcpMachineClosed(bus, "m1", "removed"),
        publishEmbeddedAcpKeyRevoked(bus, "cak_1"),
      ]);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await announced).toEqual([false, false, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a pod that died without a word as soon as its computer has a new line", async () => {
    const { bus, subscribers } = createMemoryBus();
    echoHost(bus);
    const clients = [new FakeClient(), new FakeClient()];
    for (const client of clients)
      await openRemoteAcpPipe(bus, target, bufferClientSocket(client as never));
    const before = subscribers();

    await publishEmbeddedAcpMachineMoved(bus, "another computer", "pod-b");
    await flush();
    expect(clients.map((client) => client.closed)).toEqual([null, null]);

    await publishEmbeddedAcpMachineMoved(bus, "m1", "pod-b");
    await flush();
    expect(clients.map((client) => client.closed?.code)).toEqual([1012, 1012]);
    expect(subscribers()).toBeLessThan(before);

    // Announced before the new line answers, so a pipe to that line stays.
    const next = new FakeClient();
    await publishEmbeddedAcpMachineMoved(bus, "m1", "pod-b");
    expect(await openRemoteAcpPipe(bus, target, bufferClientSocket(next as never))).toBe(
      "accepted",
    );
    await flush();
    expect(next.closed).toBeNull();
  });

  it("propagates a consumer-side close to the owner's virtual socket", async () => {
    const { bus } = createMemoryBus();
    const host = echoHost(bus);
    const client = new FakeClient();
    await openRemoteAcpPipe(bus, target, bufferClientSocket(client), { acceptTimeoutMs: 500 });
    await flush();

    client.close(1000, "done");
    await flush();
    expect(host.served[0]?.closed).toBe(true);
    host.uninstall();
  });

  it("reports unavailable when no pod holds the machine, leaving the consumer buffered and open", async () => {
    const { bus } = createMemoryBus();
    const host = echoHost(bus, () => false);
    const client = new FakeClient();
    const buffered = bufferClientSocket(client);
    client.emit("message", "early");

    await expect(openRemoteAcpPipe(bus, target, buffered, { acceptTimeoutMs: 50 })).resolves.toBe(
      "unavailable",
    );
    expect(client.closed).toBeNull();
    expect(host.served).toHaveLength(0);

    // The caller can still serve locally: nothing was consumed.
    const received: string[] = [];
    buffered.on("message", (data) => received.push(String(data)));
    buffered.start();
    expect(received).toEqual(["early"]);
    host.uninstall();
  });

  it("does not open anything without a bus", async () => {
    const { bus, published } = createMemoryBus(false);
    const client = new FakeClient();
    await expect(openRemoteAcpPipe(bus, target, bufferClientSocket(client))).resolves.toBe(
      "unavailable",
    );
    expect(published).toHaveLength(0);
  });

  it("binds to the first owner and releases a duplicate one", async () => {
    const { bus } = createMemoryBus();
    const first = echoHost(bus);
    const second = echoHost(bus);
    const client = new FakeClient();
    await openRemoteAcpPipe(bus, target, bufferClientSocket(client), { acceptTimeoutMs: 500 });
    await flush();

    const closed = [...first.served, ...second.served].filter((entry) => entry.closed);
    expect(closed).toHaveLength(1);
    client.emit("message", "once");
    await flush();
    expect(client.sent).toEqual(["echo:once"]);
    first.uninstall();
    second.uninstall();
  });

  it("closes both ends when the other side goes silent", async () => {
    vi.useFakeTimers();
    try {
      const { bus } = createMemoryBus();
      const served: Array<{ closed: boolean }> = [];
      // Owner never answers pings: its heartbeat is far longer than the requester's idle window.
      const uninstall = installEmbeddedAcpPipeHost(
        bus,
        {
          holdsMachine: () => true,
          closeConsumer: () => {},
          closeMachine: () => {},
          machineMoved: () => {},
          serve(socket) {
            const entry = { closed: false };
            served.push(entry);
            socket.on("close", () => {
              entry.closed = true;
            });
          },
        },
        { heartbeatMs: 60_000, idleTimeoutMs: 120_000 },
      );
      const client = new FakeClient();
      const opened = openRemoteAcpPipe(bus, target, bufferClientSocket(client), {
        acceptTimeoutMs: 1_000,
        heartbeatMs: 100,
        idleTimeoutMs: 250,
      });
      await vi.advanceTimersByTimeAsync(10);
      await expect(opened).resolves.toBe("accepted");
      await vi.advanceTimersByTimeAsync(400);
      expect(client.closed?.code).toBe(1011);
      await vi.advanceTimersByTimeAsync(10);
      expect(served[0]?.closed).toBe(true);
      uninstall();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("embedded ACP key revocation broadcast", () => {
  it("reaches every pod's listener with the key id only", async () => {
    const { bus, published } = createMemoryBus();
    const podA: string[] = [];
    const podB: string[] = [];
    installEmbeddedAcpRevokeListener(bus, (keyId) => podA.push(keyId));
    installEmbeddedAcpRevokeListener(bus, (keyId) => podB.push(keyId));
    expect(await publishEmbeddedAcpKeyRevoked(bus, "cak_1")).toBe(true);
    await flush();
    expect(podA).toEqual(["cak_1"]);
    expect(podB).toEqual(["cak_1"]);
    expect(published).toEqual([
      { channel: EMBEDDED_ACP_REVOKE_CHANNEL, message: { keyId: "cak_1" } },
    ]);
  });

  it("ignores malformed revocations", async () => {
    const { bus } = createMemoryBus();
    const closed: string[] = [];
    installEmbeddedAcpRevokeListener(bus, (keyId) => closed.push(keyId));
    await bus.publish(EMBEDDED_ACP_REVOKE_CHANNEL, { keyId: 42 });
    await bus.publish(EMBEDDED_ACP_REVOKE_CHANNEL, { keyId: "" });
    await bus.publish(EMBEDDED_ACP_REVOKE_CHANNEL, null);
    await flush();
    expect(closed).toEqual([]);
  });

  it("publishes nothing without a cross-pod bus", async () => {
    const { bus, published } = createMemoryBus(false);
    expect(await publishEmbeddedAcpKeyRevoked(bus, "cak_1")).toBe(false);
    expect(published).toEqual([]);
  });
});
