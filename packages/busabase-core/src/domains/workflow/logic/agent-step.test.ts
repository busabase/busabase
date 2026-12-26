import { ORPCError } from "@orpc/server";
import type { AgentSessionEventVO, AgentSessionVO } from "busabase-contract/domains/agents/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildWorkflowAgentMessage,
  type WorkflowAgentCall,
  type WorkflowAgentTurn,
  workflowAgentCommandId,
  workflowAgentMessageMarker,
} from "./runs";

vi.mock("server-only", () => ({}));

/** The Agents domain as the step sees it: one conversation, its transcript and receipts. */
const agents = vi.hoisted(() => ({
  writeAccess: true,
  launch: null as Error | null,
  session: null as {
    session: Partial<AgentSessionVO>;
    acpSessionId: string | null;
  } | null,
  journalMode: "legacy" as "legacy" | "supervised",
  command: null as { state: string; errorCode?: string } | null,
  events: [] as AgentSessionEventVO[],
  createError: null as Error | null,
  promptError: null as Error | null,
  created: [] as unknown[],
  prompts: [] as unknown[][],
  permissions: [] as unknown[][],
  inputs: [] as unknown[][],
  cancels: [] as string[],
  ceiling: "changeRequest" as "read" | "changeRequest" | null,
  live: null as {
    status: AgentSessionVO["status"];
    error: string | null;
    unsaved: AgentSessionEventVO[];
  } | null,
}));

vi.mock("../../../context", () => ({
  getContextSpaceId: () => "spc_test",
  getContextActorId: () => "usr_ada",
}));
vi.mock("../../../db", () => ({
  getDb: async () => ({
    select: () => ({ from: () => ({ where: async () => [{ seq: 1 }] }) }),
  }),
}));
vi.mock("../../../logic/node-acl", () => ({
  assertWorkspacePermission: () => {
    if (!agents.writeAccess) throw new ORPCError("FORBIDDEN");
  },
}));
vi.mock("../../../logic/node-resolve", () => ({
  resolveVisibleNode: async () => ({ name: "Morning brief" }),
}));
vi.mock("../../agents/logic/agent-catalog", () => ({
  resolveLaunch: async (slug: string) => {
    if (agents.launch) throw agents.launch;
    return { slug, name: "Claude Code", transport: "local-subprocess" };
  },
}));
vi.mock("../../agents/logic/agent-session-journal-store", () => ({
  getJournalRuntime: async () =>
    agents.session ? { journalMode: agents.journalMode, session: agents.session.session } : null,
  loadSessionCommand: async () => agents.command,
}));
vi.mock("../../agents/logic/agent-session-store", () => ({
  loadSessionRuntime: async () => agents.session,
  loadSessionEvents: async () => agents.events,
}));
vi.mock("../../agents/logic/agent-session-manager", () => ({
  agentSessionMcpPermissionCeiling: () => agents.ceiling,
  liveLocalAgentSession: () => agents.live,
  createAgentSession: async (args: unknown) => {
    if (agents.createError) throw agents.createError;
    agents.created.push(args);
    return { id: `ags_${agents.created.length}` };
  },
  startAgentSessionPrompt: async (...args: unknown[]) => {
    if (agents.promptError) throw agents.promptError;
    agents.prompts.push(args);
  },
  respondToAgentPermission: async (...args: unknown[]) => {
    agents.permissions.push(args);
  },
  respondToAgentInput: async (...args: unknown[]) => {
    agents.inputs.push(args);
  },
  cancelAgentSession: async (sessionId: string) => {
    agents.cancels.push(sessionId);
    throw new Error("already idle");
  },
}));

const {
  agentReplyOf,
  answerWorkflowAgent,
  cancelWorkflowAgentTurn,
  isBusabaseToolRequest,
  isTransientAgentFailure,
  openAgentQuestions,
  pollWorkflowAgent,
  startWorkflowAgent,
  turnEvents,
} = await import("./agent-step");

const call: WorkflowAgentCall = {
  agentSlug: "claude-acp",
  prompt: "Summarise yesterday's new leads.",
  skill: null,
  keepInternal: true,
  access: "changeRequest",
  workflowName: "Daily digest",
  scheduled: true,
  runId: "wfr_1",
  stepId: "brief",
  commandId: workflowAgentCommandId("wfr_1", "brief"),
  sessionId: null,
  since: "2026-12-22T00:00:00.000Z",
};
const turn: WorkflowAgentTurn = {
  sessionId: "ags_1",
  commandId: call.commandId,
  runId: "wfr_1",
  stepId: "brief",
  since: call.since,
};

let seq = 0;
const event = (fields: Partial<AgentSessionEventVO>): AgentSessionEventVO => {
  seq += 1;
  return {
    sessionId: "ags_1",
    seq,
    kind: "acpUpdate",
    at: "2026-12-22T00:00:01.000Z",
    ...fields,
  };
};
const userMessage = (text: string) => event({ acpUpdate: { sessionUpdate: "user_message", text } });
const ourMessage = () => userMessage(`Do it.\n\n(${workflowAgentMessageMarker("wfr_1", "brief")})`);
const chunk = (text: string) =>
  event({ acpUpdate: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const toolCall = () => event({ acpUpdate: { sessionUpdate: "tool_call", toolCallId: "t1" } });

beforeEach(() => {
  Object.assign(agents, {
    writeAccess: true,
    launch: null,
    session: null,
    journalMode: "legacy",
    command: null,
    events: [],
    createError: null,
    promptError: null,
    created: [],
    prompts: [],
    permissions: [],
    inputs: [],
    cancels: [],
    ceiling: "changeRequest",
    live: null,
  });
});

describe("the Agent step's message", () => {
  it("asks for the skill first, keeps results inside, and says nobody is watching", () => {
    const message = buildWorkflowAgentMessage(
      { ...call, skill: { nodeId: "nod_skill", filePath: "" } },
      { spaceId: "spc_test", skillName: "Morning brief" },
    );
    expect(message.startsWith("Summarise yesterday's new leads.\n\n")).toBe(true);
    expect(message).toContain(
      'read the Busabase skill "Morning brief" (node nod_skill, file SKILL.md, in Busabase space spc_test) and follow it strictly',
    );
    expect(message).toContain("If you cannot read it, stop and say so");
    expect(message).toContain("Put your results only in Busabase.");
    expect(message).toContain("Your last message is saved as the result exactly as you write it");
    expect(message).toContain(
      'This is an unattended scheduled run of the Busabase workflow "Daily digest" (run wfr_1, step brief)',
    );
  });

  it("leaves out the skill and keep-inside lines when the step does not ask for them", () => {
    const message = buildWorkflowAgentMessage(
      { ...call, keepInternal: false, scheduled: false },
      { spaceId: "spc_test", skillName: null },
    );
    expect(message).not.toContain("skill");
    expect(message).not.toContain("only in Busabase");
    expect(message).toContain("This is an unattended run of");
  });

  it("uses one command id per run and step that fits the Agents domain's format", () => {
    expect(workflowAgentCommandId("wfr_1", "brief")).toBe(workflowAgentCommandId("wfr_1", "brief"));
    expect(workflowAgentCommandId("wfr_2", "brief")).not.toBe(
      workflowAgentCommandId("wfr_1", "brief"),
    );
    expect(workflowAgentCommandId("wfr_1", "other")).not.toBe(
      workflowAgentCommandId("wfr_1", "brief"),
    );
    expect(workflowAgentCommandId(`wfr_${"x".repeat(300)}`, "s")).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  });
});

describe("reading the turn", () => {
  it("keeps the agent's last message of this run's turn, not what came before or after", () => {
    const events = [
      userMessage("an earlier question"),
      chunk("an earlier answer"),
      ourMessage(),
      chunk("Let me look. "),
      toolCall(),
      chunk("Three new leads"),
      chunk("; Acme looks hot."),
      userMessage("a later question"),
      chunk("a later answer"),
    ];
    const ours = turnEvents(events, turn);
    expect(ours.found).toBe(true);
    expect(agentReplyOf(ours.events)).toBe("Three new leads; Acme looks hot.");
  });

  it("finds the message by its command id too, and reports when it is not there", () => {
    const byCommand = event({
      commandId: turn.commandId,
      acpUpdate: { sessionUpdate: "user_message", text: "no marker" },
    });
    expect(turnEvents([byCommand, chunk("hi")], turn).events).toHaveLength(1);
    expect(turnEvents([userMessage("someone else"), chunk("hi")], turn).found).toBe(false);
  });

  it("lists questions nobody answered yet, from both event shapes", () => {
    const questions = openAgentQuestions([
      event({
        kind: "permissionRequest",
        permissionRequest: {
          requestId: "p1",
          title: "Run git push",
          options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
        },
      }),
      event({
        kind: "permissionRequest",
        permissionRequest: { requestId: "p2", options: [] },
      }),
      event({ kind: "permissionResolved", permissionRequestId: "p2", permissionOptionId: "x" }),
      event({
        kind: "acpExtension",
        acpExtension: {
          method: "_buda.im/session_event",
          params: {
            event: {
              type: "input_request",
              requestId: "i1",
              message: "Which repo?",
              requestedSchema: {},
            },
          },
        },
      }),
    ]);
    expect(questions).toEqual([
      {
        kind: "permission",
        requestId: "p1",
        title: "Run git push",
        options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
        busabaseTool: false,
      },
      { kind: "input", requestId: "i1", message: "Which repo?" },
    ]);
  });

  it("tells a request to use Busabase's own tools from any other", () => {
    expect(isBusabaseToolRequest("mcp__busabase__space_instructions_get")).toBe(true);
    expect(
      isBusabaseToolRequest("Read workspace", {
        _meta: { claudeCode: { toolName: "mcp__busabase__records_list" } },
      }),
    ).toBe(true);
    expect(isBusabaseToolRequest("busabase.records_list")).toBe(true);
    expect(isBusabaseToolRequest("Tool: busabase/nodes_get")).toBe(true);

    expect(isBusabaseToolRequest("mcp__github__create_issue")).toBe(false);
    expect(isBusabaseToolRequest("Run busabase-cli records list")).toBe(false);
    expect(isBusabaseToolRequest("mcp__busabase_evil__records_list")).toBe(false);
    expect(isBusabaseToolRequest(undefined)).toBe(false);
  });
});

describe("telling a passing problem from one someone must fix", () => {
  it("retries a dropped connection or an offline computer", () => {
    expect(isTransientAgentFailure(new TypeError("fetch failed"))).toBe(true);
    expect(isTransientAgentFailure(new Error("connect ETIMEDOUT 10.0.0.1:443"))).toBe(true);
    expect(isTransientAgentFailure(new Error("The computer is offline"))).toBe(true);
    expect(
      isTransientAgentFailure(
        new ORPCError("AGENT_CONNECTION_UNAVAILABLE", {
          data: {
            provider: "buda",
            reason: "upstream_unavailable",
            stage: "websocket_upgrade",
            diagnosticRef: `bdiag_${"a".repeat(32)}`,
            retryable: true,
            reconnectRequired: false,
          },
        }),
      ),
    ).toBe(true);
  });

  it("does not retry an unknown agent, a missing sign-in, or a local agent on Cloud", () => {
    expect(isTransientAgentFailure(new Error('Unknown agent "nope"'))).toBe(false);
    expect(
      isTransientAgentFailure(new Error("Buda is not connected. Sign in to Buda first.")),
    ).toBe(false);
    expect(
      isTransientAgentFailure(
        new Error("Local agents run on your own machine, not on Busabase Cloud."),
      ),
    ).toBe(false);
    expect(
      isTransientAgentFailure(
        new ORPCError("AGENT_CONNECTION_RECONNECT_REQUIRED", {
          data: {
            provider: "buda",
            reason: "credential_rejected",
            stage: "oauth_refresh",
            diagnosticRef: `bdiag_${"b".repeat(32)}`,
            retryable: false,
            reconnectRequired: true,
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("startWorkflowAgent", () => {
  it("opens a conversation as the person and sends the message under the step's command id", async () => {
    const started = await startWorkflowAgent({ ...call, access: "read" });

    expect(started).toEqual({ kind: "sent", sessionId: "ags_1", agentName: "Claude Code" });
    expect(agents.created).toEqual([
      expect.objectContaining({
        slug: "claude-acp",
        spaceId: "spc_test",
        mcpPermissionCeiling: "read",
        commandId: expect.stringMatching(/^wfnew_[a-f0-9]{40}$/),
      }),
    ]);
    expect(agents.prompts[0]?.[0]).toBe("ags_1");
    expect(agents.prompts[0]?.[6]).toBe(call.commandId);
  });

  it("refuses when the person cannot use agents, or the agent is not set up", async () => {
    agents.writeAccess = false;
    expect((await startWorkflowAgent(call)).kind).toBe("refused");

    agents.writeAccess = true;
    agents.launch = new Error("Buda is not connected. Sign in to Buda first.");
    expect(await startWorkflowAgent(call)).toEqual({
      kind: "refused",
      message: "Buda is not connected. Sign in to Buda first.",
    });
    expect(agents.created).toEqual([]);
  });

  it("reports an agent it could not reach yet, keeping the conversation it opened", async () => {
    agents.createError = new TypeError("fetch failed");
    expect(await startWorkflowAgent(call)).toMatchObject({
      kind: "unreachable",
      message: "fetch failed",
      sessionId: null,
    });

    agents.createError = null;
    agents.promptError = new Error("The agent is still starting. Try again.");
    expect(await startWorkflowAgent(call)).toMatchObject({
      kind: "unreachable",
      sessionId: "ags_1",
    });
  });

  it("does not send again into a conversation that already has this run's message", async () => {
    agents.session = {
      session: { slug: "claude-acp", status: "busy", transport: "local-subprocess" },
      acpSessionId: "acp_1",
    };
    agents.events = [ourMessage()];

    const started = await startWorkflowAgent({ ...call, sessionId: "ags_9" });

    expect(started).toEqual({ kind: "sent", sessionId: "ags_9", agentName: "Claude Code" });
    expect(agents.prompts).toEqual([]);
    expect(agents.created).toEqual([]);
  });

  it("goes on in a usable earlier conversation, and opens a new one for an ended one", async () => {
    agents.session = {
      session: { slug: "claude-acp", status: "idle", transport: "local-subprocess" },
      acpSessionId: "acp_1",
    };
    expect(await startWorkflowAgent({ ...call, sessionId: "ags_9" })).toMatchObject({
      kind: "sent",
      sessionId: "ags_9",
    });
    expect(agents.created).toEqual([]);

    // A local conversation opened with more access than the step allows is not reused.
    expect(await startWorkflowAgent({ ...call, sessionId: "ags_9", access: "read" })).toMatchObject(
      { sessionId: "ags_1" },
    );

    agents.created = [];
    agents.session.session.status = "ended";
    expect(await startWorkflowAgent({ ...call, sessionId: "ags_9" })).toMatchObject({
      sessionId: "ags_1",
    });
    expect(agents.created).toHaveLength(1);
  });

  it("counts a repeat of the same command with other words as already sent", async () => {
    agents.promptError = new Error(
      "This command identity was already used with different content.",
    );
    expect((await startWorkflowAgent(call)).kind).toBe("sent");
  });
});

describe("pollWorkflowAgent", () => {
  const conversation = (
    status: AgentSessionVO["status"],
    acpSessionId: string | null = "acp_1",
    error: string | null = null,
  ) => {
    agents.session = {
      session: { slug: "claude-acp", status, error, transport: "remote-websocket" },
      acpSessionId,
    };
  };

  it("is done with the agent's answer once the turn ends", async () => {
    conversation("idle");
    agents.events = [ourMessage(), chunk("All good.")];
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "done", reply: "All good." });
  });

  it("is working while the agent is, and asking while it waits on a person", async () => {
    conversation("busy");
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "working" });

    conversation("waiting_permission");
    agents.events = [
      ourMessage(),
      event({
        kind: "permissionRequest",
        permissionRequest: { requestId: "p1", title: "Edit a file", options: [] },
      }),
    ];
    expect(await pollWorkflowAgent(turn)).toEqual({
      kind: "asking",
      questions: [
        {
          kind: "permission",
          requestId: "p1",
          title: "Edit a file",
          options: [],
          busabaseTool: false,
        },
      ],
    });
  });

  it("reads a local agent's status and newest events from the process running it", async () => {
    // The stored row of a local conversation can stay at "connecting" all turn.
    agents.session = {
      session: {
        slug: "claude-acp",
        status: "connecting",
        error: null,
        transport: "local-subprocess",
      },
      acpSessionId: "acp_1",
    };
    const permission = (requestId: string, title: string) =>
      event({
        kind: "permissionRequest",
        permissionRequest: { requestId, title, options: [] },
      });
    // Two requests at once: only the first is written yet.
    agents.events = [ourMessage(), permission("p1", "mcp__busabase__space_instructions_get")];
    agents.live = {
      status: "waiting_permission",
      error: null,
      unsaved: [permission("p2", "mcp__busabase__nodes_get")],
    };
    expect(await pollWorkflowAgent(turn)).toEqual({
      kind: "asking",
      questions: [
        {
          kind: "permission",
          requestId: "p1",
          title: "mcp__busabase__space_instructions_get",
          options: [],
          busabaseTool: true,
        },
        {
          kind: "permission",
          requestId: "p2",
          title: "mcp__busabase__nodes_get",
          options: [],
          busabaseTool: true,
        },
      ],
    });

    // Finished; the end of the answer is not written yet.
    agents.events = [ourMessage(), chunk("Three ")];
    agents.live = { status: "idle", error: null, unsaved: [chunk("bullets.")] };
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "done", reply: "Three bullets." });
  });

  it("fails a local turn whose process is gone instead of waiting it out", async () => {
    agents.session = {
      session: {
        slug: "claude-acp",
        status: "connecting",
        error: null,
        transport: "local-subprocess",
      },
      acpSessionId: "acp_1",
    };
    agents.events = [ourMessage(), chunk("I'll start by reading the skill.")];
    agents.live = null;
    expect(await pollWorkflowAgent(turn)).toEqual({
      kind: "failed",
      message:
        "the agent stopped when Busabase restarted before it finished; the conversation is kept",
    });
  });

  it("takes an ended conversation's last words as the answer only if the turn finished", async () => {
    conversation("ended");
    agents.events = [ourMessage(), chunk("I'll start by reading the skill.")];
    expect(await pollWorkflowAgent(turn)).toEqual({
      kind: "failed",
      message: "the conversation was closed before the agent finished; the conversation is kept",
    });

    agents.events = [ourMessage(), chunk("All done."), event({ kind: "status", status: "idle" })];
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "done", reply: "All done." });
  });

  it("tells a conversation that never connected from one that failed mid-turn", async () => {
    conversation("failed", null, "Could not connect");
    expect(await pollWorkflowAgent(turn)).toEqual({
      kind: "unreachable",
      message: "Could not connect",
    });

    conversation("failed", "acp_1", "The agent crashed");
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "failed", message: "The agent crashed" });
  });

  it("on a supervised conversation, goes by the command's receipt", async () => {
    agents.journalMode = "supervised";
    conversation("idle");
    agents.events = [ourMessage(), chunk("Done.")];

    agents.command = { state: "dispatching" };
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "working" });
    agents.command = { state: "completed" };
    expect(await pollWorkflowAgent(turn)).toEqual({ kind: "done", reply: "Done." });
    agents.command = { state: "rejected", errorCode: "COMMAND_NOT_DISPATCHED" };
    expect((await pollWorkflowAgent(turn)).kind).toBe("unreachable");
    agents.command = { state: "rejected", errorCode: "CANCELLED_BEFORE_DISPATCH" };
    expect((await pollWorkflowAgent(turn)).kind).toBe("failed");
  });

  it("fails when the conversation is gone", async () => {
    expect(await pollWorkflowAgent(turn)).toEqual({
      kind: "failed",
      message: "the conversation no longer exists",
    });
  });
});

describe("answers and stopping", () => {
  it("declines under a stable command id per question", async () => {
    await answerWorkflowAgent(turn, { kind: "permission", requestId: "p1", optionId: "deny" });
    await answerWorkflowAgent(turn, { kind: "permission", requestId: "p1", optionId: "deny" });
    await answerWorkflowAgent(turn, { kind: "input", requestId: "i1" });

    expect(agents.permissions[0]?.slice(0, 3)).toEqual(["ags_1", "p1", "deny"]);
    expect(agents.permissions[0]?.[3]).toBe(agents.permissions[1]?.[3]);
    expect(agents.permissions[0]?.[3]).toMatch(/^wfans_[a-f0-9]{40}$/);
    expect(agents.inputs[0]?.slice(0, 3)).toEqual(["ags_1", "i1", { action: "decline" }]);
  });

  it("stops a turn without throwing when there is nothing to stop", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(cancelWorkflowAgentTurn("ags_1")).resolves.toBeUndefined();
    expect(agents.cancels).toEqual(["ags_1"]);
    warn.mockRestore();
  });
});
