import * as acp from "@agentclientprotocol/sdk";

/**
 * An error the other side answered with. Also matched by shape: a host such as Next.js can load
 * the ACP SDK once per route, which breaks `instanceof`.
 */
export const isRequestError = (error: unknown): error is Error & { code: number; data?: unknown } =>
  error instanceof acp.RequestError ||
  (error instanceof Error &&
    error.name === "RequestError" &&
    "code" in error &&
    typeof error.code === "number");
