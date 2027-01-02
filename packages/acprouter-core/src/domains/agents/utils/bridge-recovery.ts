import type { AgentStatus, MachineStatus } from "@acprouter/contract";

/**
 * The CLI can spend up to roughly this long between normal reconnect attempts.
 * This is a presentation threshold, not a promise about transport recovery.
 */
export const BRIDGE_RECONNECT_GRACE_MS = 30_000;

export type BridgeRecoveryState = "reconnecting" | "needs_attention";

export interface BridgeRecoveryInput {
  agentKind: "bridged" | "remote-acp";
  agentStatus: AgentStatus;
  machineStatus?: MachineStatus;
  lastSeenAt?: string | null;
}

/** Formats an API timestamp deterministically for server and browser renders. */
export function formatBridgeLastSeen(lastSeenAt: string | null | undefined): string | null {
  if (!lastSeenAt) return null;
  const date = new Date(lastSeenAt);
  return Number.isFinite(date.getTime())
    ? date
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d{3}Z$/, " UTC")
    : null;
}

/**
 * Selects cautious user-facing recovery copy for a local bridge. The browser
 * cannot observe the local process, so a recent last-seen timestamp only means
 * that automatic recovery is plausible. A missing timestamp goes straight to
 * the actionable state rather than pretending the bridge is retrying.
 */
export function getBridgeRecoveryState(
  input: BridgeRecoveryInput,
  now = Date.now(),
): BridgeRecoveryState | null {
  if (input.agentKind !== "bridged" || input.agentStatus !== "disconnected") return null;

  if (input.machineStatus === "online") return "needs_attention";
  if (!input.lastSeenAt) return "needs_attention";

  const lastSeen = Date.parse(input.lastSeenAt);
  if (!Number.isFinite(lastSeen)) return "needs_attention";

  const age = Math.max(0, now - lastSeen);
  return age <= BRIDGE_RECONNECT_GRACE_MS ? "reconnecting" : "needs_attention";
}
