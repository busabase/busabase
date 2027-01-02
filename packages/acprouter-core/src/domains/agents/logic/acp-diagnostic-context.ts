import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const connectionTrace = new AsyncLocalStorage<string>();
const SAFE_CONNECTION_ID = /^[A-Za-z0-9_-]{8,80}$/;

/** Correlation has no bearing on consumer authorization or agent selection. */
export function resolveAcpDiagnosticConnectionId(request?: Request): string {
  const supplied = request?.headers.get("x-acp-connection-id")?.trim();
  return supplied && SAFE_CONNECTION_ID.test(supplied) ? supplied : `acp_${randomUUID()}`;
}

export function runWithAcpDiagnosticConnection<T>(connectionId: string, fn: () => T): T {
  return connectionTrace.run(connectionId, fn);
}

/** Each outbound socket gets its own ID and retains the original consumer hop. */
export function remoteAcpDiagnosticHeaders(): Record<string, string> {
  const parent = connectionTrace.getStore();
  return {
    "x-acp-connection-id": `acp_${randomUUID()}`,
    ...(parent ? { "x-acp-parent-connection-id": parent } : {}),
  };
}
