import { createHash, randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  type AgentConnectionIssueVO,
  AgentConnectionIssueVOSchema,
} from "busabase-contract/domains/agents/types";
import { getContextActorId, getContextSpaceId } from "../../../context";
import {
  agentSessionScopeReferences,
  describeAgentSessionStorageError,
  logAgentSessionDiagnostic,
} from "./agent-session-diagnostics";

type Reason = AgentConnectionIssueVO["reason"];
type Stage = AgentConnectionIssueVO["stage"];
const messages: Record<Reason, string> = {
  credential_unreadable:
    "This saved Buda credential could not be read. Reconnect Buda to continue.",
  credential_invalid: "This saved Buda connection is invalid. Reconnect Buda to continue.",
  credential_rejected:
    "Buda rejected this credential. It may have been deleted or expired. Reconnect Buda to continue.",
  access_denied:
    "Buda refused access to this agent. Check the API key's permissions before retrying.",
  upstream_unavailable: "Buda is temporarily unavailable. Try again shortly.",
  invalid_response: "Buda returned an invalid connection response. Try again shortly.",
  connection_changed: "The saved Buda connection changed. Try again.",
};
const failures = new Map<string, { issue: AgentConnectionIssueVO; at: number }>();
const DEDUPE_MS = 60_000;
const MAX_FAILURES = 256;

/** Bounded deduplication prevents a broken credential from flooding polling logs. */
export function budaConnectionIssue(
  reason: Reason,
  stage: Stage,
  connectionId = "unsaved",
): AgentConnectionIssueVO {
  const refs = agentSessionScopeReferences({
    spaceId: getContextSpaceId(),
    actorId: getContextActorId() ?? null,
  });
  const connectionRef = createHash("sha256").update(connectionId).digest("hex").slice(0, 16);
  const key = `${refs.spaceRef}:${refs.actorRef ?? "local"}:${connectionRef}:${stage}:${reason}`;
  const now = Date.now();
  const previous = failures.get(key);
  if (previous && now >= previous.at && now - previous.at < DEDUPE_MS) return previous.issue;
  const issue: AgentConnectionIssueVO = {
    provider: "buda",
    reason,
    stage,
    diagnosticRef: `bdiag_${randomUUID().replaceAll("-", "")}`,
    retryable: ["upstream_unavailable", "invalid_response", "connection_changed"].includes(reason),
    reconnectRequired: [
      "credential_unreadable",
      "credential_invalid",
      "credential_rejected",
    ].includes(reason),
  };
  if (failures.size >= MAX_FAILURES) failures.delete(failures.keys().next().value as string);
  failures.set(key, { issue, at: now });
  logAgentSessionDiagnostic(
    "buda_connection_unavailable",
    {
      ...refs,
      connectionId: connectionRef,
      diagnosticRef: issue.diagnosticRef,
      stage,
      reason,
      outcome: "unavailable",
    },
    { level: "warn", force: true },
  );
  return issue;
}

export function logBudaRejectionOutcome(
  issue: AgentConnectionIssueVO,
  outcome: "recorded" | "stale",
): void {
  logAgentSessionDiagnostic(
    "buda_credential_rejection_marker",
    {
      ...agentSessionScopeReferences({
        spaceId: getContextSpaceId(),
        actorId: getContextActorId() ?? null,
      }),
      diagnosticRef: issue.diagnosticRef,
      stage: issue.stage,
      reason: issue.reason,
      outcome,
    },
    { level: "info", force: true },
  );
}

export function budaConnectionError(
  issue: AgentConnectionIssueVO,
  driverCode?: string,
): ORPCError<string, AgentConnectionIssueVO> {
  // Recovery follows the existing server-side driver-code allowlist, never
  // public retry guidance. Keep only that code as a private cause; upstream
  // messages, data and credentials must not enter the projected exception.
  const confirmedDriverCode =
    issue.reason === "upstream_unavailable"
      ? describeAgentSessionStorageError({ code: driverCode }).driverCode
      : undefined;
  return new ORPCError(
    issue.reconnectRequired
      ? "AGENT_CONNECTION_RECONNECT_REQUIRED"
      : issue.reason === "access_denied"
        ? "AGENT_CONNECTION_ACCESS_DENIED"
        : "AGENT_CONNECTION_UNAVAILABLE",
    {
      status: issue.reconnectRequired ? 412 : issue.reason === "access_denied" ? 403 : 503,
      message: messages[issue.reason],
      data: issue,
      ...(confirmedDriverCode ? { cause: Object.freeze({ code: confirmedDriverCode }) } : {}),
    },
  );
}

export function getBudaConnectionIssue(error: unknown): AgentConnectionIssueVO | undefined {
  if (
    !(error instanceof ORPCError) ||
    ![
      "AGENT_CONNECTION_RECONNECT_REQUIRED",
      "AGENT_CONNECTION_ACCESS_DENIED",
      "AGENT_CONNECTION_UNAVAILABLE",
    ].includes(error.code)
  )
    return undefined;
  const parsed = AgentConnectionIssueVOSchema.safeParse(error.data);
  return parsed.success ? parsed.data : undefined;
}
