import {
  AGENT_KEY_EXPIRES_HEADER,
  agentKeyDaysLeft,
  agentKeyExpiringNotice,
  agentKeySettingsUrl,
} from "busabase-contract/access-control/agent-key-expiry";
import { noticeAudience, takeDailyNotice } from "./update-check.js";

/**
 * Says that the Agent key in use is about to expire, after a command's output.
 *
 * The server sends the date on ordinary responses, only in the last days, so this
 * costs no request and a key extended in the browser goes quiet at once. An older
 * server or a key without an end sends nothing.
 */

export interface KeyExpiryObservation {
  expiresAt?: string;
}

/** Remember the date a response carries. Never changes the response or fails it. */
export const observeKeyExpiry = (
  base: typeof fetch,
  observed: KeyExpiryObservation,
): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await base(input, init);
    const expiresAt = response.headers?.get?.(AGENT_KEY_EXPIRES_HEADER);
    if (expiresAt) observed.expiresAt = expiresAt;
    return response;
  }) as typeof fetch;

/**
 * The line for stderr, at most once a day per server, or `null`. Agents read it
 * and tell the user; a person at a terminal reads it themselves.
 */
export async function takeKeyExpiryNotice(
  observed: KeyExpiryObservation,
  baseUrl: string,
): Promise<string | null> {
  if (!observed.expiresAt) return null;
  const expiresAt = new Date(observed.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || agentKeyDaysLeft(expiresAt) <= 0) return null;
  if (!(await takeDailyNotice(`key-expiry:${baseUrl}`))) return null;
  const settingsUrl = agentKeySettingsUrl(baseUrl);
  if (noticeAudience() === "agent") {
    return `[busabase-cli] ${agentKeyExpiringNotice({ expiresAt, settingsUrl })}`;
  }
  const days = agentKeyDaysLeft(expiresAt);
  return `[busabase-cli] Your Agent key expires in ${days} ${days === 1 ? "day" : "days"}. Open ${settingsUrl} and click Extend to keep using the same key.`;
}
