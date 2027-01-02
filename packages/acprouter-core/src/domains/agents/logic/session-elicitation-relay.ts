import type * as acp from "@agentclientprotocol/sdk";

type RequestContext = { signal?: AbortSignal };
type Handler = (
  request: acp.CreateElicitationRequest,
  context?: RequestContext,
) => Promise<acp.CreateElicitationResponse>;
type PermissionHandler = (
  request: acp.RequestPermissionRequest,
  context?: RequestContext,
) => Promise<acp.RequestPermissionResponse>;
type Relay = {
  handler: Handler;
  permission?: PermissionHandler;
  answerWithinMs: number;
  pending: Map<string, () => void>;
};
const DEFAULT_ANSWER_WITHIN_MS = 5 * 60_000;
const state = globalThis as typeof globalThis & {
  __acprouterElicitationRelays?: Map<string, Relay>;
};
const relays = () => {
  state.__acprouterElicitationRelays ??= new Map();
  return state.__acprouterElicitationRelays;
};

/** A prompt owns its consumer port. Another socket cannot replace that port. */
export function registerSessionElicitationHandler(
  sessionId: string,
  handler: Handler,
  permission?: PermissionHandler,
  /** How long a question waits for a person before it counts as not answered. */
  answerWithinMs = DEFAULT_ANSWER_WITHIN_MS,
): () => void {
  if (relays().has(sessionId))
    throw new Error("This conversation already has an interaction owner.");
  const relay: Relay = { handler, permission, answerWithinMs, pending: new Map() };
  relays().set(sessionId, relay);
  return () => {
    if (relays().get(sessionId) !== relay) return;
    relays().delete(sessionId);
    for (const cancel of relay.pending.values()) cancel();
    relay.pending.clear();
  };
}

/** Request cancellation, expiry and owner loss also cancel the downstream RPC. */
async function runRelayRequest<T>(
  relay: Relay,
  operation: (signal: AbortSignal, interactionId: string) => Promise<T>,
  cancelled: T,
  upstreamSignal?: AbortSignal,
): Promise<T> {
  if (upstreamSignal?.aborted || relay.pending.size >= 100) return cancelled;
  const interactionId = crypto.randomUUID();
  const controller = new AbortController();
  let cancel = () => {};
  const cancellation = new Promise<T>((resolve) => {
    cancel = () => {
      resolve(cancelled);
      controller.abort();
    };
  });
  relay.pending.set(interactionId, cancel);
  upstreamSignal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, relay.answerWithinMs);
  timer.unref?.();
  if (upstreamSignal?.aborted) cancel();
  try {
    return await Promise.race([
      cancellation,
      Promise.resolve().then(() =>
        controller.signal.aborted ? cancelled : operation(controller.signal, interactionId),
      ),
    ]);
  } finally {
    clearTimeout(timer);
    upstreamSignal?.removeEventListener("abort", cancel);
    relay.pending.delete(interactionId);
  }
}

/** Consumer permissions keep independent RPC identities, including native cancellation. */
export function requestConsumerSessionPermission(
  request: acp.RequestPermissionRequest,
  context?: RequestContext,
): Promise<acp.RequestPermissionResponse> | null {
  const relay = relays().get(request.sessionId);
  const permission = relay?.permission;
  if (!relay || !permission) return null;
  return runRelayRequest(
    relay,
    (signal, interactionId) =>
      permission(
        {
          ...request,
          _meta: { ...request._meta, "acprouter.interactionId": interactionId },
        },
        { signal },
      ),
    { outcome: { outcome: "cancelled" } },
    context?.signal,
  );
}

/** Keep each native question's independent RPC identity, including parallel forms. */
export async function requestSessionElicitation(
  request: acp.CreateElicitationRequest,
  context?: RequestContext,
): Promise<acp.CreateElicitationResponse> {
  if (!("sessionId" in request) || typeof request.sessionId !== "string")
    return { action: "decline" };
  const relay = relays().get(request.sessionId);
  if (!relay) return { action: "decline" };
  return runRelayRequest(
    relay,
    (signal, interactionId) =>
      relay.handler(
        {
          ...request,
          _meta: { ...request._meta, "acprouter.interactionId": interactionId },
        },
        { signal },
      ),
    { action: "cancel" },
    context?.signal,
  );
}
