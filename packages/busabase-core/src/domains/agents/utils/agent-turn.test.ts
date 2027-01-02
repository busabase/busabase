import type { AgentSessionEventVO } from "busabase-contract/domains/agents/types";
import { describe, expect, it, vi } from "vitest";
import {
  type AgentTurn,
  type AgentTurnQuestion,
  agentReplyOf,
  allowBusabaseToolQuestions,
  isBusabaseToolRequest,
  openAgentQuestions,
  turnCutShort,
  turnEvents,
} from "./agent-turn";

const turn: AgentTurn = {
  sessionId: "ags_1",
  commandId: "ask_1",
  marker: "message ask_1",
  since: "2026-12-22T00:00:00.000Z",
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
const ourMessage = () => userMessage("Do it.\n\n(message ask_1)");
const chunk = (text: string) =>
  event({ acpUpdate: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const toolCall = () => event({ acpUpdate: { sessionUpdate: "tool_call", toolCallId: "t1" } });

describe("reading the turn", () => {
  it("keeps the agent's last message of the turn, not what came before or after", () => {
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

  const finished = (stopReason: string) =>
    event({
      kind: "acpExtension",
      acpExtension: {
        method: "_acp-ui/lifecycle",
        params: {
          event: {
            version: 1,
            type: "turn_finished",
            turnId: "t1",
            at: "2026-12-22T00:00:02.000Z",
            stopReason,
          },
        },
      },
    });
  const asks = (requestId: string, title: string) =>
    event({
      kind: "permissionRequest",
      permissionRequest: {
        requestId,
        title,
        options: [
          { optionId: "allow_once", name: "Yes", kind: "allow_once" },
          { optionId: "cancel", name: "No", kind: "reject_once" },
        ],
      },
    });
  const answered = (permissionRequestId: string, permissionOptionId: string) =>
    event({ kind: "permissionResolved", permissionRequestId, permissionOptionId });

  it("does not take a turn that stopped on a no for an answer", () => {
    expect(
      turnCutShort([
        chunk("I'll run it now."),
        asks("p1", "touch a.txt"),
        answered("p1", "cancel"),
        finished("cancelled"),
      ]),
    ).toBe("the agent was told no and stopped there: touch a.txt");
    // Told no, and carried on without it: that is an answer.
    expect(
      turnCutShort([
        asks("p1", "touch a.txt"),
        answered("p1", "cancel"),
        chunk("Not allowed."),
        finished("end_turn"),
      ]),
    ).toBeNull();
    // Told yes, then stopped by a person.
    expect(
      turnCutShort([asks("p1", "sleep 100"), answered("p1", "allow_once"), finished("cancelled")]),
    ).toBe("the agent was stopped before it finished");
  });

  it("gives an agent's error as the reason, and nothing while there is no end yet", () => {
    expect(
      turnCutShort([
        event({ kind: "error", message: "Sign in to the agent first." }),
        finished("error"),
      ]),
    ).toBe("Sign in to the agent first.");
    expect(turnCutShort([finished("error")])).toBe("the agent stopped with an error");
    expect(turnCutShort([chunk("hello")])).toBeNull();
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

  it("knows one connection from another where the conversation says which one it has", () => {
    const given = (title: string, connection: string) =>
      isBusabaseToolRequest(title, {}, connection);
    expect(given("mcp__busabase__records_list", "busabase")).toBe(true);
    expect(given("busabase_workspace.records_list", "busabase_workspace")).toBe(true);
    // The owner's own, signed in with everything they may do.
    expect(given("mcp__vikabase__change_requests_merge", "busabase")).toBe(false);
    expect(given("busabase.change_requests_merge", "busabase_workspace")).toBe(false);
    expect(given("busabase_workspace.records_list", "busabase")).toBe(false);
  });

  it("never takes a command for one of Busabase's tools, whatever it is called", () => {
    for (const command of [
      "busabase/run.sh",
      "busabase.sh --all",
      "busabase/tool; rm -rf ~",
      "mcp__busabase__records_list && rm -rf ~",
    ])
      expect(isBusabaseToolRequest(command)).toBe(false);
    // Named like a tool, and still a command: the agent's own label for it decides.
    expect(isBusabaseToolRequest("busabase/run", { kind: "execute" })).toBe(false);
    expect(isBusabaseToolRequest("busabase/run", { rawInput: { command: "busabase/run" } })).toBe(
      false,
    );
    expect(
      isBusabaseToolRequest("mcp__busabase__records_list", {
        _meta: { claudeCode: { toolName: "Bash" } },
      }),
    ).toBe(false);
  });
});

describe("allowing Busabase's own tools", () => {
  const ask = (requestId: string, busabaseTool: boolean, kinds: string[]): AgentTurnQuestion => ({
    kind: "permission",
    requestId,
    title: requestId,
    options: kinds.map((kind) => ({ optionId: `${requestId}-${kind}`, name: kind, kind })),
    busabaseTool,
  });

  it("allows those once and leaves every other question for a person", async () => {
    const answer = vi.fn(async () => {});
    const shell = ask("shell", false, ["allow_once", "reject_once"]);
    const input: AgentTurnQuestion = { kind: "input", requestId: "i1", message: "Which repo?" };
    const rest = await allowBusabaseToolQuestions(
      [ask("tool", true, ["allow_always", "allow_once"]), shell, input],
      answer,
    );
    expect(answer).toHaveBeenCalledExactlyOnceWith({
      kind: "permission",
      requestId: "tool",
      optionId: "tool-allow_once",
    });
    expect(rest).toEqual([shell, input]);
  });

  it("leaves a Busabase tool with no way to allow it for a person", async () => {
    const answer = vi.fn(async () => {});
    const only = ask("tool", true, ["reject_once"]);
    expect(await allowBusabaseToolQuestions([only], answer)).toEqual([only]);
    expect(answer).not.toHaveBeenCalled();
  });
});
