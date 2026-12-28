import { describe, expect, it } from "vitest";
import {
  agentKeyDaysLeft,
  agentKeyExpiredMessage,
  agentKeyExpiringNotice,
  agentKeySettingsUrl,
  isAgentKeyExpiringSoon,
} from "./agent-key-expiry";

const now = new Date("2027-01-01T12:00:00Z");
const inDays = (days: number) => new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

describe("agent key expiry", () => {
  it("starts to mention it 14 days before, and not once it has expired", () => {
    expect(isAgentKeyExpiringSoon(inDays(14.5), now)).toBe(false);
    expect(isAgentKeyExpiringSoon(inDays(14), now)).toBe(true);
    expect(isAgentKeyExpiringSoon(inDays(0.01), now)).toBe(true);
    expect(isAgentKeyExpiringSoon(inDays(0), now)).toBe(false);
    expect(agentKeyDaysLeft(inDays(0.01), now)).toBe(1);
  });

  it("says when, and gives the page where the same key is extended", () => {
    const settingsUrl = agentKeySettingsUrl("https://busabase.com/");
    expect(settingsUrl).toBe("https://busabase.com/dashboard?settings=account&tab=api-keys");
    const soon = agentKeyExpiringNotice({ expiresAt: inDays(1), settingsUrl, now });
    expect(soon).toContain("expires in 1 day (2027-01-02)");
    expect(soon).toContain(settingsUrl);
    expect(agentKeyExpiredMessage({ expiresAt: inDays(-3), settingsUrl })).toMatch(
      /expired on 2026-12-29.*click Extend.*busabase-cli login/,
    );
  });
});
