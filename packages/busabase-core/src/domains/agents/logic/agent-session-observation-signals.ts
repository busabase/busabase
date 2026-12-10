import { createHash } from "node:crypto";
import { publishRealtimeMessage, subscribeReadyRealtimeMessages } from "openlib/realtime";
import type { AgentSessionScope } from "./agent-session-store";

type Listener = (head?: number) => void;
interface SignalState {
  databases: WeakMap<object, Map<string, Set<Listener>>>;
  pending: Map<string, { head?: number; invalidate?: true }>;
  publishing: boolean;
}
const globals = globalThis as typeof globalThis & { __busabaseObservationSignals?: SignalState };
if (!globals.__busabaseObservationSignals)
  globals.__busabaseObservationSignals = {
    databases: new WeakMap(),
    pending: new Map(),
    publishing: false,
  };
const state = globals.__busabaseObservationSignals;
const keyFor = (scope: AgentSessionScope, sessionId: string) =>
  JSON.stringify([scope.spaceId, scope.actorId, sessionId]);
const channelFor = (key: string) =>
  `busabase:agent-observation:${createHash("sha256").update(key).digest("hex")}`;
const redisConfigured = () => /^rediss?:\/\//.test(process.env.REDIS_URL ?? "");

/** A bounded advisory publication chain. A broker outage never blocks a writer. */
function drainPublications(): void {
  if (state.publishing) return;
  state.publishing = true;
  void (async () => {
    while (state.pending.size) {
      const next = state.pending.entries().next().value;
      if (!next) break;
      const [channel, payload] = next;
      state.pending.delete(channel);
      await publishRealtimeMessage(channel, payload).catch(() => {});
    }
  })().finally(() => {
    state.publishing = false;
  });
}

export function publishAgentSessionObservationHint(
  database: object,
  scope: AgentSessionScope,
  sessionId: string,
  head?: number,
): void {
  const key = keyFor(scope, sessionId);
  for (const listener of state.databases.get(database)?.get(key) ?? []) {
    try {
      listener(head);
    } catch {
      /* Observation cannot change a committed write. */
    }
  }
  if (!redisConfigured()) return;
  const channel = channelFor(key);
  if (!state.pending.has(channel) && state.pending.size >= 256) return;
  const previous = state.pending.get(channel);
  state.pending.set(channel, {
    ...(head === undefined && previous?.head === undefined
      ? {}
      : { head: Math.max(head ?? 0, previous?.head ?? 0) }),
    ...(head === undefined || previous?.invalidate ? { invalidate: true as const } : {}),
  });
  drainPublications();
}

export function subscribeAgentSessionObservationHints(
  database: object,
  scope: AgentSessionScope,
  sessionId: string,
  listener: Listener,
): { ready: Promise<void>; release: () => void } {
  const key = keyFor(scope, sessionId);
  let channels = state.databases.get(database);
  if (!channels) {
    channels = new Map();
    state.databases.set(database, channels);
  }
  let listeners = channels.get(key);
  if (!listeners) {
    listeners = new Set();
    channels.set(key, listeners);
  }
  listeners.add(listener);
  let stopped = false;
  const subscription = redisConfigured()
    ? subscribeReadyRealtimeMessages<{ head?: number; invalidate?: boolean }>(
        channelFor(key),
        (hint) => {
          listener(
            !hint?.invalidate && typeof hint?.head === "number" && Number.isSafeInteger(hint.head)
              ? hint.head
              : undefined,
          );
        },
        {
          onRecovery: () => listener(),
          onError: () => listener(),
        },
      )
    : undefined;
  return {
    ready: subscription?.ready ?? Promise.resolve(),
    release: () => {
      if (stopped) return;
      stopped = true;
      listeners.delete(listener);
      if (!listeners.size) channels.delete(key);
      subscription?.unsubscribe();
    },
  };
}
