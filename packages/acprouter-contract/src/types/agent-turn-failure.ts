import { z } from "zod";

/**
 * Why an agent itself ended a turn with an error. The bridge on the computer
 * adds it, because only the bridge can tell an agent that answered with an
 * error from one whose process or connection was lost: the first is a known
 * end of the turn, the second leaves its result unknown.
 *
 * Only this reason travels on. The agent's own message can hold local paths
 * or account details, so callers show their own words instead.
 */
export const AgentTurnFailureSchema = z.enum(["sign_in", "usage_limit", "failed"]);
export type AgentTurnFailure = z.infer<typeof AgentTurnFailureSchema>;

/** ACP error `data` key that carries the reason between bridge, Router and consumer. */
const AGENT_TURN_FAILURE_KEY = "agentTurnFailure";

/** ACP's `auth_required`. */
const AUTH_REQUIRED_CODE = -32000;
const USAGE_LIMIT_PATTERN =
  /\b(?:usage|rate|spending|credit) limit|\bquota\b|\bout of (?:credits|quota)|\binsufficient (?:credits?|balance|funds|quota)/i;

/** Sorts an error the agent answered a prompt with. */
export function classifyAgentTurnFailure(error: {
  code: number;
  message: string;
}): AgentTurnFailure {
  // Other refusals use -32000 as well, so the standard message has to match too.
  if (error.code === AUTH_REQUIRED_CODE && error.message.startsWith("Authentication required"))
    return "sign_in";
  return USAGE_LIMIT_PATTERN.test(error.message) ? "usage_limit" : "failed";
}

export const agentTurnFailureData = (failure: AgentTurnFailure) => ({
  [AGENT_TURN_FAILURE_KEY]: failure,
});

/** ACP error `data` that says the conversation still has a reply, or a change of settings, under way. */
export const SESSION_BUSY_DATA = { reason: "session_busy" } as const;

/** Matched by shape, like the reason below. Anything else says nothing about what is running. */
export const isSessionBusyError = (error: unknown): boolean => {
  const data = error && typeof error === "object" && "data" in error ? error.data : null;
  return (
    data !== null &&
    typeof data === "object" &&
    "reason" in data &&
    data.reason === SESSION_BUSY_DATA.reason
  );
};

/**
 * The reason on an ACP error, or null when the agent did not answer with one.
 * Matched by shape: a host can load the ACP SDK more than once, which breaks
 * `instanceof`.
 */
export function readAgentTurnFailure(error: unknown): AgentTurnFailure | null {
  const data = error && typeof error === "object" && "data" in error ? error.data : null;
  if (!data || typeof data !== "object") return null;
  const parsed = AgentTurnFailureSchema.safeParse(
    (data as Record<string, unknown>)[AGENT_TURN_FAILURE_KEY],
  );
  return parsed.success ? parsed.data : null;
}
