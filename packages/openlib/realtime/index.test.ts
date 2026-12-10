import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("redis", () => ({ createClient: fixture.createClient }));

function deferred() {
  let finish: (() => void) | undefined;
  return {
    promise: new Promise<void>((resolve) => {
      finish = resolve;
    }),
    resolve: () => finish?.(),
  };
}
function client() {
  const emitter = new EventEmitter();
  return {
    emitter,
    connect: vi.fn(async () => {}),
    duplicate: vi.fn(),
    subscribe: vi.fn(async (_channel: string, _handler: (value: string) => void) => {}),
    unsubscribe: vi.fn(async (_channel: string, _handler: (value: string) => void) => {}),
    publish: vi.fn(async () => {}),
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
  };
}
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("REDIS_URL", "redis://127.0.0.1:34026");
  fixture.createClient.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("ready realtime subscriptions", () => {
  it("does not open a transport for a pre-aborted subscriber", async () => {
    const { subscribeReadyRealtimeMessages } = await import("./index");
    const signal = AbortSignal.abort();
    const subscription = subscribeReadyRealtimeMessages("test", vi.fn(), { signal });
    await subscription.ready;
    expect(fixture.createClient).not.toHaveBeenCalled();
  });

  it("removes a registration that finishes after cancellation during subscribe", async () => {
    const publisher = client();
    const subscriber = client();
    publisher.duplicate.mockReturnValue(subscriber);
    fixture.createClient.mockReturnValue(publisher);
    const gate = deferred();
    subscriber.subscribe.mockReturnValue(gate.promise);
    const { subscribeReadyRealtimeMessages } = await import("./index");
    const controller = new AbortController();
    const subscription = subscribeReadyRealtimeMessages("late", vi.fn(), {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(subscriber.subscribe).toHaveBeenCalledTimes(1));
    controller.abort();
    gate.resolve();
    await subscription.ready;
    expect(subscriber.unsubscribe).toHaveBeenLastCalledWith("late", expect.any(Function));
  });

  it("keeps readiness pending until Redis confirms subscribe", async () => {
    const publisher = client();
    const subscriber = client();
    publisher.duplicate.mockReturnValue(subscriber);
    fixture.createClient.mockReturnValue(publisher);
    const gate = deferred();
    subscriber.subscribe.mockReturnValue(gate.promise);
    const { subscribeReadyRealtimeMessages } = await import("./index");
    const subscription = subscribeReadyRealtimeMessages("barrier", vi.fn());
    let ready = false;
    void subscription.ready.then(() => {
      ready = true;
    });
    await vi.waitFor(() => expect(subscriber.subscribe).toHaveBeenCalledTimes(1));
    expect(ready).toBe(false);
    gate.resolve();
    await subscription.ready;
    expect(ready).toBe(true);
    subscription.unsubscribe();
  });

  it("multiplexes recovery observers instead of adding EventEmitter listeners per channel", async () => {
    const publisher = client();
    const subscriber = client();
    publisher.duplicate.mockReturnValue(subscriber);
    fixture.createClient.mockReturnValue(publisher);
    const { subscribeReadyRealtimeMessages } = await import("./index");
    const recovered = vi.fn();
    const ended = vi.fn();
    const subscriptions = Array.from({ length: 25 }, (_, index) =>
      subscribeReadyRealtimeMessages(`channel-${index}`, vi.fn(), {
        onRecovery: recovered,
        onError: ended,
      }),
    );
    await Promise.all(subscriptions.map((subscription) => subscription.ready));
    expect(subscriber.emitter.listenerCount("ready")).toBe(1);
    expect(subscriber.emitter.listenerCount("end")).toBe(1);
    subscriber.emitter.emit("ready");
    expect(recovered).toHaveBeenCalledTimes(25);
    expect(recovered).toHaveBeenLastCalledWith(1);
    for (const subscription of subscriptions) subscription.unsubscribe();
    subscriber.emitter.emit("ready");
    subscriber.emitter.emit("end");
    expect(recovered).toHaveBeenCalledTimes(25);
    expect(ended).not.toHaveBeenCalled();
  });

  it("ignores data delivered after cancellation and contains malformed messages", async () => {
    const publisher = client();
    const subscriber = client();
    publisher.duplicate.mockReturnValue(subscriber);
    fixture.createClient.mockReturnValue(publisher);
    const { subscribeReadyRealtimeMessages } = await import("./index");
    const onMessage = vi.fn();
    const onError = vi.fn();
    const subscription = subscribeReadyRealtimeMessages("data", onMessage, { onError });
    await subscription.ready;
    const handler = subscriber.subscribe.mock.calls[0]?.[1] as unknown as (value: string) => void;
    handler("{");
    expect(onError).toHaveBeenCalledTimes(1);
    subscription.unsubscribe();
    handler('{"private":"late"}');
    expect(onMessage).not.toHaveBeenCalled();
  });
});
