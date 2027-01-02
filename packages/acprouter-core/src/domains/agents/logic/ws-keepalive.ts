/**
 * WebSocket keepalive (task #11, spec §5.5a) — chrome-acp's reference shape:
 * a ping/pong loop per connection. Two jobs:
 *
 * 1. Keep a socket that's quiet between tool calls from reading as idle to a
 *    proxy/load balancer in front of it. A prompt that runs for minutes with
 *    only occasional `session/update` traffic needs SOMETHING crossing the
 *    wire regularly.
 * 2. Notice a peer that is gone without closing: a computer that went to
 *    sleep, lost its network, or whose process is frozen keeps its TCP socket
 *    "open" from this side, so without this its machine would read as online
 *    (and keep being handed new work) until a TCP timeout minutes later.
 *
 * `ws` (the library both `machine-bridge-connection.ts` and
 * `apps/acprouter-cli/src/daemon/bridge-connection.ts` use) answers an
 * incoming `ping` frame with a `pong` automatically, at the protocol level,
 * with no application code required on the receiving side — confirmed
 * against `ws`'s own `Receiver`/`Sender` implementation, not assumed. A busy
 * but healthy peer (a long, quiet Codex turn) therefore keeps answering; only
 * a peer whose whole process or network is gone stops. That's why this module
 * only ever needs to be wired on the side that's deciding whether the OTHER
 * side is still alive; calling it from BOTH sides makes detection mutual.
 */

/** How often a ping is sent. */
export const WS_KEEPALIVE_INTERVAL_MS = 5_000;
/**
 * Consecutive unanswered pings before the peer is declared gone. With the
 * 5s interval a frozen peer is cut off 15–20s after it stopped answering —
 * inside the 30s a user tolerates seeing a gone computer as "online", while
 * still riding out a few seconds of a congested link without a false offline.
 */
export const WS_KEEPALIVE_MAX_MISSED_PONGS = 3;

/** The minimal shape this needs from a `ws` WebSocket — a real one satisfies it structurally, no adapter required. */
export interface KeepaliveWebSocketLike {
  ping(): void;
  terminate(): void;
  on(type: "pong", listener: () => void): unknown;
}

export interface WebSocketKeepaliveOptions {
  intervalMs?: number;
  maxMissedPongs?: number;
}

/**
 * Starts the ping loop and returns a stop function. Call the stop function
 * once the connection closes for any other reason, or the interval leaks
 * for the life of the process.
 *
 * A bare number is the legacy "interval" argument: it keeps the original
 * one-miss rule (terminate when the previous ping is still unanswered at the
 * next tick).
 */
export function startWebSocketKeepalive(
  socket: KeepaliveWebSocketLike,
  options: number | WebSocketKeepaliveOptions = {},
): () => void {
  const { intervalMs, maxMissedPongs } =
    typeof options === "number"
      ? { intervalMs: options, maxMissedPongs: 1 }
      : {
          intervalMs: options.intervalMs ?? WS_KEEPALIVE_INTERVAL_MS,
          maxMissedPongs: Math.max(1, options.maxMissedPongs ?? WS_KEEPALIVE_MAX_MISSED_PONGS),
        };
  let awaitingPong = false;
  let missed = 0;
  const onPong = () => {
    awaitingPong = false;
    missed = 0;
  };
  socket.on("pong", onPong);

  const interval = setInterval(() => {
    if (awaitingPong) {
      missed += 1;
      if (missed >= maxMissedPongs) {
        // Dead, not just quiet. `terminate()` (not `close()`): the socket is
        // presumed unresponsive, so there is no point attempting a graceful
        // close handshake that will itself never complete.
        clearInterval(interval);
        socket.terminate();
        return;
      }
    }
    awaitingPong = true;
    try {
      socket.ping();
    } catch {
      // A socket that can no longer send is as gone as one that never answers.
      clearInterval(interval);
      socket.terminate();
    }
  }, intervalMs);
  (interval as { unref?: () => void }).unref?.();

  return () => clearInterval(interval);
}
