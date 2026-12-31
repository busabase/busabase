import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sessions: [
    { id: "session-1", slug: "buda:agent-1", agentName: "Rex" },
    { id: "session-2", slug: "codex-acp", agentName: "Codex" },
  ],
  closeAgentSessions: vi.fn(),
  listLiveAgentSessionIds: vi.fn(),
  deleteSessionsBySlug: vi.fn(),
  endSessionsBySlug: vi.fn(),
  normalizeLegacyBudaSessions: vi.fn(),
  disconnectBuda: vi.fn(),
  getOwnedBudaConnectionIdentity: vi.fn(),
  disconnectRouterConnection: vi.fn(),
  beginRouterConnectionDisconnect: vi.fn(),
  noteAuditEvent: vi.fn(),
}));

vi.mock("../../../logic/audit-writer", () => ({ noteAuditEvent: mocks.noteAuditEvent }));
vi.mock("./agent-connection-detail", () => ({
  shownAgentName: async (_slug: string, itself: string) => itself,
}));
vi.mock("./agent-session-manager", () => ({
  closeAgentSessions: mocks.closeAgentSessions,
  listLiveAgentSessionIds: mocks.listLiveAgentSessionIds,
}));
vi.mock("./agent-session-store", () => ({
  loadSessions: async () => mocks.sessions,
  deleteSessionsBySlug: mocks.deleteSessionsBySlug,
  endSessionsBySlug: mocks.endSessionsBySlug,
  normalizeLegacyBudaSessions: mocks.normalizeLegacyBudaSessions,
}));
vi.mock("./buda-connection", () => ({
  disconnectBuda: mocks.disconnectBuda,
  getOwnedBudaConnectionIdentity: mocks.getOwnedBudaConnectionIdentity,
}));
vi.mock("./router-connection", () => ({
  disconnectRouterConnection: mocks.disconnectRouterConnection,
  beginRouterConnectionDisconnect: mocks.beginRouterConnectionDisconnect,
}));

import { deleteAgentHistory, disconnectAgentConnection } from "./agent-connection";

describe("disconnectAgentConnection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessions = [
      { id: "session-1", slug: "buda:agent-1", agentName: "Rex" },
      { id: "session-2", slug: "codex-acp", agentName: "Codex" },
    ];
    mocks.deleteSessionsBySlug.mockResolvedValue(1);
    mocks.endSessionsBySlug.mockImplementation(async (slug: string) =>
      mocks.sessions.filter((session) => session.slug === slug).map((session) => session.id),
    );
    mocks.listLiveAgentSessionIds.mockReturnValue([]);
    mocks.disconnectBuda.mockResolvedValue(true);
    mocks.disconnectRouterConnection.mockResolvedValue(true);
    mocks.getOwnedBudaConnectionIdentity.mockResolvedValue({
      canonicalSlug: "buda:agent-1",
      legacy: false,
    });
  });

  it("revokes a stored Router device even if no session was ever started", async () => {
    expect(await disconnectAgentConnection("acprouter:device-1")).toEqual({
      ok: true,
      endedSessionCount: 0,
    });
    expect(mocks.disconnectRouterConnection).toHaveBeenCalledWith("acprouter:device-1");
    expect(mocks.beginRouterConnectionDisconnect.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.closeAgentSessions.mock.invocationCallOrder[0],
    );
    expect(mocks.disconnectBuda).not.toHaveBeenCalled();
  });

  it("tombstones active sessions, revokes Buda, and retains scoped history", async () => {
    mocks.sessions.push({ id: "session-failed", slug: "buda:agent-1", agentName: "Rex" });
    mocks.endSessionsBySlug.mockResolvedValueOnce(["session-1"]);

    await expect(disconnectAgentConnection("buda:agent-1")).resolves.toEqual({
      ok: true,
      endedSessionCount: 1,
    });

    expect(mocks.closeAgentSessions).toHaveBeenCalledWith(["session-1", "session-failed"]);
    expect(mocks.disconnectBuda).toHaveBeenCalledWith("buda:agent-1");
    expect(mocks.deleteSessionsBySlug).not.toHaveBeenCalled();
  });

  it("removes local-agent sessions without OAuth revocation", async () => {
    await disconnectAgentConnection("codex-acp");

    expect(mocks.closeAgentSessions).toHaveBeenCalledWith(["session-2"]);
    expect(mocks.disconnectBuda).not.toHaveBeenCalled();
    expect(mocks.endSessionsBySlug).toHaveBeenCalledWith("codex-acp");
  });

  it("rejects an unknown local connection", async () => {
    mocks.sessions = mocks.sessions.filter((session) => session.slug !== "claude-acp");

    await expect(disconnectAgentConnection("claude-acp")).rejects.toThrow(
      "Agent connection not found.",
    );
  });

  it("does not let canonical agent B claim legacy agent A history", async () => {
    mocks.sessions = [
      { id: "legacy-a", slug: "buda", agentName: "Rex" },
      { id: "canonical-b", slug: "buda:agent-b", agentName: "Rex" },
    ];
    mocks.getOwnedBudaConnectionIdentity.mockResolvedValue({
      canonicalSlug: "buda:agent-b",
      legacy: false,
    });
    mocks.endSessionsBySlug.mockResolvedValue(["canonical-b"]);

    await disconnectAgentConnection("buda:agent-b");

    expect(mocks.normalizeLegacyBudaSessions).not.toHaveBeenCalled();
    expect(mocks.endSessionsBySlug).toHaveBeenCalledWith("buda:agent-b");
    expect(mocks.closeAgentSessions).toHaveBeenCalledWith(["canonical-b"]);
  });

  it("deletes history separately without revoking the credential", async () => {
    await expect(deleteAgentHistory("buda:agent-1")).resolves.toEqual({
      ok: true,
      deletedSessionCount: 1,
    });
    expect(mocks.endSessionsBySlug).toHaveBeenCalledWith("buda:agent-1");
    expect(mocks.deleteSessionsBySlug).toHaveBeenCalledWith("buda:agent-1");
    expect(mocks.closeAgentSessions).toHaveBeenCalledWith(["session-1"]);
    expect(mocks.disconnectBuda).not.toHaveBeenCalled();
    expect(mocks.noteAuditEvent).toHaveBeenCalledExactlyOnceWith({
      action: "agent.history_deleted",
      metadata: { agentSlug: "buda:agent-1", name: "Rex", count: 1 },
    });
  });

  it("normalizes owned legacy Buda history before deleting it", async () => {
    mocks.sessions = [
      { id: "legacy-session", slug: "buda", agentName: "Rex" },
      { id: "other-session", slug: "buda:agent-2", agentName: "Rex" },
    ];
    mocks.getOwnedBudaConnectionIdentity.mockResolvedValue({
      canonicalSlug: "buda:agent-1",
      legacy: true,
    });
    mocks.normalizeLegacyBudaSessions.mockImplementation(async (slug: string) => {
      mocks.sessions = mocks.sessions.map((session) =>
        session.slug === "buda" ? { ...session, slug } : session,
      );
      return 1;
    });

    await expect(deleteAgentHistory("buda:agent-1")).resolves.toEqual({
      ok: true,
      deletedSessionCount: 1,
    });

    expect(mocks.normalizeLegacyBudaSessions).toHaveBeenCalledWith("buda:agent-1");
    expect(mocks.endSessionsBySlug).toHaveBeenCalledWith("buda:agent-1");
    expect(mocks.deleteSessionsBySlug).toHaveBeenCalledWith("buda:agent-1");
    expect(mocks.closeAgentSessions).toHaveBeenCalledWith(["legacy-session"]);
    expect(mocks.disconnectBuda).not.toHaveBeenCalled();
  });

  it("closes a live-only local session when deleting history", async () => {
    mocks.sessions = [];
    mocks.deleteSessionsBySlug.mockResolvedValue(0);
    mocks.listLiveAgentSessionIds.mockReturnValue(["live-only"]);

    await expect(deleteAgentHistory("codex-acp")).resolves.toEqual({
      ok: true,
      deletedSessionCount: 0,
    });

    expect(mocks.endSessionsBySlug).toHaveBeenCalledWith("codex-acp");
    expect(mocks.deleteSessionsBySlug).toHaveBeenCalledWith("codex-acp");
    expect(mocks.closeAgentSessions).toHaveBeenCalledWith(["live-only"]);
  });
});
