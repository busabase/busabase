type RealtimeMessageHandler<T> = (message: T) => void;
type Unsubscribe = () => void;

type RedisClient = {
  connect: () => Promise<unknown>;
  duplicate: () => RedisClient;
  on: (event: "error", listener: (error: unknown) => void) => RedisClient;
  off: (event: "ready" | "end", listener: () => void) => RedisClient;
  publish: (channel: string, message: string) => Promise<unknown>;
  subscribe: (channel: string, listener: (message: string) => void) => Promise<unknown>;
  unsubscribe: (channel: string, listener?: (message: string) => void) => Promise<unknown>;
};

type ObservableRedisClient = RedisClient & {
  on(event: "ready" | "end", listener: () => void): RedisClient;
};

const localSubscribers = new Map<string, Set<(message: string) => void>>();

let redisSubscriber: RedisClient | null = null;
let redisReady: Promise<{ publisher: RedisClient; subscriber: RedisClient }> | null = null;

const localPublish = (channel: string, message: string) => {
  for (const handler of localSubscribers.get(channel) ?? []) {
    handler(message);
  }
};

const localSubscribe = (channel: string, handler: (message: string) => void): Unsubscribe => {
  let subscribers = localSubscribers.get(channel);
  if (!subscribers) {
    subscribers = new Set();
    localSubscribers.set(channel, subscribers);
  }
  subscribers.add(handler);

  return () => {
    subscribers.delete(handler);
    if (subscribers.size === 0) {
      localSubscribers.delete(channel);
    }
  };
};

const getRedisUrl = () => {
  const url = process.env.REDIS_URL ?? "";
  return url.startsWith("redis://") || url.startsWith("rediss://") ? url : null;
};

const ensureRedis = async () => {
  if (!redisReady) {
    redisReady = (async () => {
      const redisUrl = getRedisUrl();
      if (!redisUrl) {
        throw new Error("REDIS_URL is not a redis:// or rediss:// URL");
      }
      const { createClient } = (await import("redis")) as unknown as {
        createClient: (options: { url: string }) => RedisClient;
      };
      const publisher = createClient({ url: redisUrl });
      const subscriber = publisher.duplicate();
      publisher.on("error", (error) => console.warn("[openlib/realtime] Redis publisher", error));
      subscriber.on("error", (error) => console.warn("[openlib/realtime] Redis subscriber", error));
      await Promise.all([publisher.connect(), subscriber.connect()]);
      redisSubscriber = subscriber;
      return { publisher, subscriber };
    })();
  }

  return redisReady;
};

export const publishRealtimeMessage = async (channel: string, payload: unknown) => {
  const message = JSON.stringify(payload);

  if (!getRedisUrl()) {
    localPublish(channel, message);
    return;
  }

  const { publisher } = await ensureRedis();
  await publisher.publish(channel, message);
};

export const subscribeRealtimeMessages = <T>(
  channel: string,
  onMessage: RealtimeMessageHandler<T>,
  signal?: AbortSignal,
): Unsubscribe => {
  const handler = (message: string) => onMessage(JSON.parse(message) as T);

  if (!getRedisUrl()) {
    const unsubscribe = localSubscribe(channel, handler);
    signal?.addEventListener("abort", unsubscribe, { once: true });
    return unsubscribe;
  }

  let active = true;
  let unsubscribe: Unsubscribe = () => {
    active = false;
  };

  ensureRedis()
    .then(({ subscriber }) => {
      if (!active) {
        return;
      }
      void subscriber.subscribe(channel, handler);
      unsubscribe = () => {
        active = false;
        void (redisSubscriber ?? subscriber).unsubscribe(channel, handler);
      };
      signal?.addEventListener("abort", unsubscribe, { once: true });
    })
    .catch((error) => {
      active = false;
      console.warn("[openlib/realtime] Redis subscribe failed", error);
    });

  return () => unsubscribe();
};

type RecoveryListener = { recovered: (generation: number) => void; ended: () => void };
const recoveryRegistries = new WeakMap<
  RedisClient,
  { listeners: Set<RecoveryListener>; generation: number }
>();
let pendingReadiness = 0;

function observeRedisRecovery(client: RedisClient, listener: RecoveryListener): Unsubscribe {
  let registry = recoveryRegistries.get(client);
  if (!registry) {
    registry = { listeners: new Set(), generation: 0 };
    recoveryRegistries.set(client, registry);
    const current = registry;
    const recovered = () => {
      current.generation += 1;
      for (const observer of current.listeners) {
        try {
          observer.recovered(current.generation);
        } catch {
          /* An observer cannot break Redis. */
        }
      }
    };
    const ended = () => {
      for (const observer of current.listeners) {
        try {
          observer.ended();
        } catch {
          /* An observer cannot break Redis. */
        }
      }
    };
    (client as ObservableRedisClient).on("ready", recovered);
    (client as ObservableRedisClient).on("end", ended);
    // Exactly one pair per process-owned client; no EventEmitter listener
    // growth as conversation channels are added and removed.
  }
  if (registry.listeners.size >= 4096)
    throw new Error("Realtime recovery observer capacity exceeded");
  registry.listeners.add(listener);
  const current = registry;
  return () => current.listeners.delete(listener);
}

/** Ready barrier plus recovery signals for consumers with durable backfill.
 * Cancellation is synchronous, including while Redis subscribe is pending.
 * A ready connection alone never replaces the consumer's durable fallback.
 */
export function subscribeReadyRealtimeMessages<T>(
  channel: string,
  onMessage: RealtimeMessageHandler<T>,
  options: {
    signal?: AbortSignal;
    onRecovery?: (generation: number) => void;
    onError?: (error: unknown) => void;
  } = {},
): { ready: Promise<void>; unsubscribe: Unsubscribe } {
  const signal = options.signal;
  let messageCallback: RealtimeMessageHandler<T> | undefined = onMessage;
  let recoveryCallback = options.onRecovery;
  let errorCallback = options.onError;
  let active = !signal?.aborted;
  let stopped = false;
  let release: Unsubscribe = () => {};
  const reportError = (error: unknown) => {
    try {
      errorCallback?.(error);
    } catch {
      /* Observational. */
    }
  };
  const abort = () => {
    if (stopped) return;
    stopped = true;
    active = false;
    signal?.removeEventListener("abort", abort);
    release();
    messageCallback = undefined;
    recoveryCallback = undefined;
    errorCallback = undefined;
  };
  const handler = (message: string) => {
    if (!active) return;
    try {
      messageCallback?.(JSON.parse(message) as T);
    } catch (error) {
      reportError(error);
    }
  };
  if (!active) {
    abort();
    return { ready: Promise.resolve(), unsubscribe: abort };
  }
  signal?.addEventListener("abort", abort, { once: true });
  if (!getRedisUrl()) {
    release = localSubscribe(channel, handler);
    return { ready: Promise.resolve(), unsubscribe: abort };
  }
  // Pending connects retain a permit until they really settle, even if their
  // consumer cancels. Churn during an unavailable broker cannot create an
  // unbounded chain of await continuations.
  if (pendingReadiness >= 256) {
    abort();
    return {
      ready: Promise.reject(new Error("Realtime connection capacity exceeded")),
      unsubscribe: abort,
    };
  }
  pendingReadiness += 1;
  const ready = (async () => {
    const { subscriber } = await ensureRedis();
    if (!active) return;
    const removeObservers = observeRedisRecovery(subscriber, {
      recovered: (generation) => {
        if (active) recoveryCallback?.(generation);
      },
      ended: () => {
        if (active) reportError(new Error("Realtime subscription ended"));
      },
    });
    let removed = false;
    release = () => {
      if (!removed) {
        removed = true;
        removeObservers();
      }
      void subscriber.unsubscribe(channel, handler).catch(() => {});
    };
    try {
      await subscriber.subscribe(channel, handler);
      // An abort during subscribe must remove the registration created later.
      if (!active) release();
    } catch (error) {
      removeObservers();
      if (active) reportError(error);
      throw error;
    }
  })().finally(() => {
    pendingReadiness -= 1;
  });
  return { ready, unsubscribe: abort };
}
