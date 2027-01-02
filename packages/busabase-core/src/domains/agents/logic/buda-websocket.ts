import { RequestError, type Stream } from "@agentclientprotocol/sdk";
import { createWebSocketStream } from "@agentclientprotocol/sdk/experimental/ws-client";
import WebSocket from "ws";
import type { ResolvedLaunch } from "./agent-catalog";
import {
  describeAgentSessionStorageError,
  logAgentSessionDiagnostic,
} from "./agent-session-diagnostics";
import { markBudaConnectionRejected } from "./buda-connection";
import {
  budaConnectionError,
  budaConnectionIssue,
  getBudaConnectionIssue,
} from "./buda-connection-issue";

const LEGACY_AUTH_MESSAGE =
  "Unauthorized: connect with a valid ACP OAuth token or `Authorization: Bearer sk_...` personal API key, plus `?agentId=<id>` naming an agent you have access to.";
type Launch = Pick<ResolvedLaunch, "slug" | "url" | "bindingRef" | "authHeader" | "hosted">;
const isBuda = (launch: Launch) => launch.slug === "buda" || launch.slug.startsWith("buda:");

/** HTTP auth rejection and ACP authRequired are independent transport stages. */
export async function normalizeBudaConnectionFailure(
  error: unknown,
  launch: Launch,
  stage: "initialize" | "websocket_upgrade" = "initialize",
): Promise<unknown> {
  if (!isBuda(launch)) return error;
  let issue = getBudaConnectionIssue(error);
  if (!issue && error && typeof error === "object") {
    const { code, data } = error as { code?: unknown; data?: { details?: unknown } };
    // -32000 is ACP Authentication required. Older Buda deployed a generic
    // internal error; match its entire fixed guidance, never arbitrary text.
    if (code === -32000 || (code === -32603 && data?.details === LEGACY_AUTH_MESSAGE))
      issue = budaConnectionIssue("credential_rejected", stage, launch.bindingRef);
  }
  if (!issue && error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      [
        "ECONNREFUSED",
        "ECONNRESET",
        "ETIMEDOUT",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "EPIPE",
        "ERR_TLS_CERT_ALTNAME_INVALID",
        "CERT_HAS_EXPIRED",
      ].includes(code)
    )
      issue = budaConnectionIssue("upstream_unavailable", stage, launch.bindingRef);
  }
  // Protocol responses are untrusted text. Preserve machine-readable auth
  // rejection above, but never surface another provider message or details.
  // Ordinary internal/database exceptions retain their original handling.
  if (!issue && error instanceof RequestError)
    issue = budaConnectionIssue("invalid_response", stage, launch.bindingRef);
  if (!issue) return error;
  if (
    issue.reason === "credential_rejected" &&
    launch.bindingRef &&
    launch.authHeader?.startsWith("Bearer ")
  ) {
    try {
      await markBudaConnectionRejected(
        launch.bindingRef,
        issue,
        launch.authHeader.slice("Bearer ".length),
      );
    } catch {
      // An unavailable database must not turn an auth rejection into a raw
      // storage exception, nor cause the rejected credential to be deleted.
      logAgentSessionDiagnostic(
        "buda_rejection_marker_failed",
        {
          diagnosticRef: issue.diagnosticRef,
          stage,
          reason: "marker_write_failed",
          outcome: "storage_failure",
        },
        { level: "warn", force: true },
      );
    }
  }
  return budaConnectionError(issue, describeAgentSessionStorageError(error).driverCode);
}

/** The SDK still owns framing and connection lifetime; only failures are projected. */
export function createAgentWebSocketStream(
  launch: Launch,
  options: {
    headers?: Record<string, string>;
    handshakeTimeout?: number;
    onSocket?: (socket: WebSocket) => void;
  } = {},
): Stream {
  // On the caller's own computer: the host holds that connection already.
  if (launch.hosted) return launch.hosted.openStream();
  class AgentWebSocket extends WebSocket {
    constructor(
      url: string,
      protocols?: string | string[],
      socketOptions?: WebSocket.ClientOptions,
    ) {
      super(url, protocols, {
        ...socketOptions,
        followRedirects: false,
        ...(options.handshakeTimeout ? { handshakeTimeout: options.handshakeTimeout } : {}),
      });
      options.onSocket?.(this);
      if (isBuda(launch)) {
        // Keep a sink after the SDK detaches its listeners on failure: aborting
        // an unfinished upgrade can emit a second ws error during cleanup.
        this.on("error", () => {});
        this.once("unexpected-response", (_request, response) => {
          const reason =
            response.statusCode === 401
              ? "credential_rejected"
              : response.statusCode === 403
                ? "access_denied"
                : "upstream_unavailable";
          const error = budaConnectionError(
            budaConnectionIssue(reason, "websocket_upgrade", launch.bindingRef),
          );
          response.resume();
          this.emit("error", error);
          this.terminate();
        });
      }
    }
  }
  return createWebSocketStream(launch.url as string, {
    headers: options.headers,
    cookies: "omit",
    WebSocket: AgentWebSocket as unknown as never,
  });
}
