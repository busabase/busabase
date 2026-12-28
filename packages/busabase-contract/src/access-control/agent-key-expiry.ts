/**
 * What an agent, and through it a person, is told when an Agent key runs out.
 *
 * One wording for every surface. The fix is always the same and never needs a
 * new key: a person opens the page and extends it, and everything already using
 * the key (CLI, MCP clients, scripts) carries on.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long before the end agents start to mention it. */
export const AGENT_KEY_EXPIRY_NOTICE_DAYS = 14;

/** ISO time on `/api/v1` responses, sent only inside the notice window. */
export const AGENT_KEY_EXPIRES_HEADER = "x-busabase-key-expires-at";

/** `data.reason` of the 401 an expired key gets, so a client can tell it from a wrong one. */
export const AGENT_KEY_EXPIRED_REASON = "agent_key_expired";

/** The settings page where a person extends a key. */
export const agentKeySettingsUrl = (baseUrl: string): string =>
  `${baseUrl.replace(/\/+$/, "")}/dashboard?settings=account&tab=api-keys`;

/** Whole days left, rounded up; 0 or less once it has expired. */
export const agentKeyDaysLeft = (expiresAt: Date, now: Date = new Date()): number =>
  Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS);

export const isAgentKeyExpiringSoon = (expiresAt: Date, now: Date = new Date()): boolean => {
  const days = agentKeyDaysLeft(expiresAt, now);
  return days > 0 && days <= AGENT_KEY_EXPIRY_NOTICE_DAYS;
};

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** Said while the key still works: finish the task first, then mention it once. */
export const agentKeyExpiringNotice = (input: {
  expiresAt: Date;
  settingsUrl: string;
  now?: Date;
}): string => {
  const days = agentKeyDaysLeft(input.expiresAt, input.now);
  return `This Agent key expires in ${days} ${days === 1 ? "day" : "days"} (${isoDay(input.expiresAt)}). Finish the current task, then tell the user once and give them this link to extend it: ${input.settingsUrl} They click Extend; the key stays the same and nothing has to be set up again.`;
};

/** Said when a request is refused because the key ran out. */
export const agentKeyExpiredMessage = (input: { expiresAt: Date; settingsUrl: string }): string =>
  `This Agent key expired on ${isoDay(input.expiresAt)}, so this agent is signed out. Nothing was changed. Ask the user to open ${input.settingsUrl} and click Extend next to the key: the same key works again at once, with nothing to set up. Signing in again (\`busabase-cli login\`, or reconnecting the MCP server) also works.`;
