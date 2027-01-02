import type { AgentSessionVO } from "busabase-contract/domains/agents/types";
import { describe, expect, it } from "vitest";
import { agentSessionItem } from "./agent-session-item";

const now = Date.parse("2027-01-01T12:00:00Z");
const names = { fresh: "New session", untitled: (createdAt: string) => `Session of ${createdAt}` };
const session = (over: Partial<AgentSessionVO> = {}) => ({
  id: "s1",
  title: null,
  status: "idle" as const,
  createdAt: "2027-01-01T11:30:00.000Z",
  lastActivityAt: "2027-01-01T11:45:00.000Z",
  ...over,
});

describe("a session in the list", () => {
  it("goes by its own name when it has one", () => {
    expect(agentSessionItem(session({ title: "Fix the invoice" }), names, now)).toEqual({
      id: "s1",
      title: "Fix the invoice",
      status: "idle",
      updatedAt: "2027-01-01T11:45:00.000Z",
    });
  });

  it("is new while nothing was said in it, and known by its date once that is long ago", () => {
    expect(agentSessionItem(session(), names, now).title).toBe("New session");
    const old = session({ createdAt: "2026-11-02T09:00:00.000Z" });
    expect(agentSessionItem(old, names, now).title).toBe("Session of 2026-11-02T09:00:00.000Z");
  });

  it.each([
    ["connecting", "running"],
    ["busy", "running"],
    ["waiting_permission", "waiting"],
    ["failed", "failed"],
    ["idle", "idle"],
    ["ended", "ended"],
  ] as const)("%s reads as %s", (status, shown) => {
    expect(agentSessionItem(session({ status }), names, now).status).toBe(shown);
  });
});
