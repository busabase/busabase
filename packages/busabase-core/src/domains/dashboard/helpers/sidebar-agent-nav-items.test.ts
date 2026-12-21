import type { AgentConnectionVO } from "busabase-contract/domains/agents/types";
import { Bot, CircleAlert, MessageCircleMore, TriangleAlert, Unplug } from "lucide-react";
import { describe, expect, it } from "vitest";
import { agentDetailHref, buildAgentNavItems } from "./sidebar-agent-nav-items";

const LABELS = {
  disconnected: "Disconnected",
  replying: "Replying",
  waiting: "Needs input",
  failed: "Last chat failed",
};

const connection = (
  overrides: Partial<AgentConnectionVO> & Pick<AgentConnectionVO, "slug" | "agentName">,
): AgentConnectionVO => ({
  transport: "remote-websocket",
  sessionCount: 0,
  latest: null,
  connected: true,
  ownedByCurrentUser: true,
  ...overrides,
});

/** Only `status` is read; the rest of a session summary is irrelevant here. */
const latest = (status: string) =>
  ({ id: "ses_1", status }) as unknown as NonNullable<AgentConnectionVO["latest"]>;

describe("agentDetailHref", () => {
  // Same raw form `AgentsListView` navigates with — the row must match the
  // location whichever entry point got there, or it never lights up.
  it("points at the agent's own page, slug as-is", () => {
    expect(agentDetailHref("claude-acp")).toBe("/agents/claude-acp");
    expect(agentDetailHref("acprouter:conn_42")).toBe("/agents/acprouter:conn_42");
  });
});

describe("buildAgentNavItems", () => {
  it("makes one plain navigation row per agent, opening its page", () => {
    const [row] = buildAgentNavItems(
      [connection({ slug: "codex-acp", agentName: "Codex" })],
      LABELS,
      "en",
    );

    expect(row).toEqual({ title: "Codex", url: "/agents/codex-acp", icon: Bot });
  });

  it("lists connected agents first, then disconnected ones, each by name", () => {
    const rows = buildAgentNavItems(
      [
        connection({ slug: "buda:z", agentName: "Zed Helper", connected: false, sessionCount: 2 }),
        connection({ slug: "codex-acp", agentName: "Codex" }),
        connection({ slug: "buda:a", agentName: "Archive Bot", connected: false, sessionCount: 1 }),
        connection({ slug: "claude-acp", agentName: "Claude Code" }),
      ],
      LABELS,
      "en",
    );

    expect(rows.map((row) => row.title)).toEqual([
      "Claude Code",
      "Codex",
      "Archive Bot",
      "Zed Helper",
    ]);
  });

  it("marks a disconnected agent, faintly, since its history is still readable", () => {
    const [row] = buildAgentNavItems(
      [connection({ slug: "buda:a", agentName: "Archive Bot", connected: false })],
      LABELS,
      "en",
    );

    expect(row).toMatchObject({
      statusIcon: Unplug,
      statusIconTitle: "Disconnected",
      statusIconTone: "muted",
    });
  });

  it("marks the live states that change what you would do next", () => {
    const rows = buildAgentNavItems(
      [
        connection({ slug: "a", agentName: "A", latest: latest("waiting_permission") }),
        connection({ slug: "b", agentName: "B", latest: latest("busy") }),
        connection({ slug: "c", agentName: "C", latest: latest("failed") }),
      ],
      LABELS,
      "en",
    );

    expect(rows.map((row) => [row.statusIcon, row.statusIconTitle])).toEqual([
      [CircleAlert, "Needs input"],
      [MessageCircleMore, "Replying"],
      [TriangleAlert, "Last chat failed"],
    ]);
  });

  // The normal case carries nothing, so the marked rows stand out.
  it("leaves a connected, idle agent unmarked", () => {
    const [idle, done] = buildAgentNavItems(
      [
        connection({ slug: "a", agentName: "A" }),
        connection({ slug: "b", agentName: "B", latest: latest("idle") }),
      ],
      LABELS,
      "en",
    );

    expect(idle?.statusIcon).toBeUndefined();
    expect(done?.statusIcon).toBeUndefined();
  });

  // A disconnected agent's last session can still say "failed"; the row should
  // say what matters now — that it is not connected.
  it("prefers the disconnected marker over a stale session state", () => {
    const [row] = buildAgentNavItems(
      [connection({ slug: "a", agentName: "A", connected: false, latest: latest("failed") })],
      LABELS,
      "en",
    );

    expect(row?.statusIcon).toBe(Unplug);
  });
});
