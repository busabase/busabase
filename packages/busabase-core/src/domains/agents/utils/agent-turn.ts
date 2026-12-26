import type { AgentSessionEventVO } from "busabase-contract/domains/agents/types";
import { translateAcpExtension } from "./acp-fidelity";

/**
 * Reading one message's turn out of a conversation's events. Pure: the sending
 * and the storage are `logic/agent-turn.ts`.
 */

/** How sending a message went. */
export type AgentTurnStart =
  | { kind: "sent"; sessionId: string; agentName: string }
  /**
   * The agent could not be reached this time (offline, a connection that
   * failed): try again later. `sessionId` is a conversation already opened.
   */
  | { kind: "unreachable"; message: string; agentName: string; sessionId: string | null }
  /** It never will be without someone fixing something: unknown agent, not connected, signed out. */
  | { kind: "refused"; message: string };

/** One message in a conversation, and how to find it there. */
export interface AgentTurn {
  sessionId: string;
  commandId: string;
  marker: string;
  /** ISO time the message is no older than. */
  since: string;
}

/** Something the agent asked of a person mid-turn. */
export type AgentTurnQuestion =
  | {
      kind: "permission";
      requestId: string;
      title: string;
      options: { optionId: string; name: string; kind?: string }[];
      /**
       * The agent asks to use Busabase's own tools, the connection the
       * conversation handed it. What those may do is already capped, so the
       * caller allows them itself instead of stopping for a person.
       */
      busabaseTool?: boolean;
    }
  | { kind: "input"; requestId: string; message: string };

/** Where a turn is. */
export type AgentTurnPoll =
  | { kind: "working" }
  | { kind: "asking"; questions: AgentTurnQuestion[] }
  | { kind: "done"; reply: string }
  /** The agent got the message and failed (or the conversation is gone). */
  | { kind: "failed"; message: string }
  /** The message never reached the agent: the conversation could not connect. Send it again. */
  | { kind: "unreachable"; message: string };

/** An answer to a question, given on a person's behalf. */
export type AgentTurnAnswer =
  | { kind: "permission"; requestId: string; optionId: string }
  | { kind: "input"; requestId: string };

const updateOf = (event: AgentSessionEventVO): Record<string, unknown> | null =>
  event.kind === "acpUpdate" && event.acpUpdate && typeof event.acpUpdate === "object"
    ? (event.acpUpdate as Record<string, unknown>)
    : null;

const isUserMessage = (event: AgentSessionEventVO): boolean =>
  updateOf(event)?.sessionUpdate === "user_message";

/** The turn's own message: sent under its command id, or carrying its marker. */
const isTurnMessage = (event: AgentSessionEventVO, turn: AgentTurn): boolean => {
  if (!isUserMessage(event)) return false;
  if (event.commandId && event.commandId === turn.commandId) return true;
  const text = updateOf(event)?.text;
  return typeof text === "string" && text.includes(turn.marker);
};

/** The events of a turn: after its message, up to the next message anyone sent. */
export const turnEvents = (
  events: readonly AgentSessionEventVO[],
  turn: AgentTurn,
): { found: boolean; events: AgentSessionEventVO[] } => {
  const start = events.findIndex((event) => isTurnMessage(event, turn));
  if (start < 0) return { found: false, events: [] };
  const after = events.slice(start + 1);
  const end = after.findIndex(isUserMessage);
  return { found: true, events: end < 0 ? after : after.slice(0, end) };
};

/**
 * The agent's answer: the text of its last message in the turn. Text between
 * tool calls is the agent thinking aloud, and the message asks it to end with
 * the complete answer.
 */
export const agentReplyOf = (events: readonly AgentSessionEventVO[]): string => {
  const messages: string[] = [];
  let current = "";
  for (const event of events) {
    const update = updateOf(event);
    if (!update) continue;
    if (update.sessionUpdate === "agent_message_chunk") {
      const content = update.content as { type?: unknown; text?: unknown } | undefined;
      if (
        typeof content?.text === "string" &&
        (content.type === undefined || content.type === "text")
      ) {
        current += content.text;
      }
      continue;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      if (current.trim()) messages.push(current);
      current = "";
    }
  }
  if (current.trim()) messages.push(current);
  return (messages.at(-1) ?? "").trim();
};

/**
 * A tool of the Busabase connection Busabase hands every conversation (its MCP
 * server is named "busabase"): Claude Code names them `mcp__busabase__<tool>`,
 * other agents `busabase.<tool>` or `busabase/<tool>`.
 */
const BUSABASE_TOOL = /^(?:tool:\s*)?(?:mcp__busabase__|busabase[./:])[\w-]+/i;

export const isBusabaseToolRequest = (
  title: string | undefined,
  toolCall?: Record<string, unknown>,
): boolean => {
  const meta = toolCall?._meta as { claudeCode?: { toolName?: unknown } } | undefined;
  const names = [title, toolCall?.title, meta?.claudeCode?.toolName];
  return names.some((name) => typeof name === "string" && BUSABASE_TOOL.test(name.trim()));
};

/** Questions the agent asked in the turn that nobody has answered yet. */
export const openAgentQuestions = (events: readonly AgentSessionEventVO[]): AgentTurnQuestion[] => {
  const open = new Map<string, AgentTurnQuestion>();
  for (const event of events) {
    const request = event.kind === "permissionRequest" ? event.permissionRequest : undefined;
    if (request) {
      open.set(`permission:${request.requestId}`, {
        kind: "permission",
        requestId: request.requestId,
        title: request.title ?? "use a tool",
        options: request.options,
        busabaseTool: isBusabaseToolRequest(request.title, request.toolCall),
      });
    }
    if (event.kind === "permissionResolved" && event.permissionRequestId) {
      open.delete(`permission:${event.permissionRequestId}`);
    }
    const input = event.kind === "inputRequest" ? event.inputRequest : undefined;
    if (input) {
      open.set(`input:${input.requestId}`, {
        kind: "input",
        requestId: input.requestId,
        message: input.message,
      });
    }
    if (event.kind === "inputResolved" && event.inputRequestId) {
      open.delete(`input:${event.inputRequestId}`);
    }
    for (const translated of translateAcpExtension(event.acpExtension)) {
      if (translated.type === "permission_request") {
        open.set(`permission:${translated.requestId}`, {
          kind: "permission",
          requestId: translated.requestId,
          title: translated.title,
          options: translated.options,
          busabaseTool: isBusabaseToolRequest(translated.title),
        });
      } else if (
        translated.type === "permission_resolved" ||
        translated.type === "permission_cancelled"
      ) {
        open.delete(`permission:${translated.requestId}`);
      } else if (translated.type === "input_request") {
        open.set(`input:${translated.requestId}`, {
          kind: "input",
          requestId: translated.requestId,
          message: translated.message,
        });
      } else if (translated.type === "input_resolved") {
        open.delete(`input:${translated.requestId}`);
      }
    }
  }
  return [...open.values()];
};

/**
 * Allow the agent's requests to use Busabase's own tools, once each: the
 * conversation handed it that connection already capped, so asking a person
 * would only stop it for nothing. Returns the questions left for a person.
 */
export const allowBusabaseToolQuestions = async (
  questions: readonly AgentTurnQuestion[],
  answer: (answer: AgentTurnAnswer) => Promise<void>,
): Promise<AgentTurnQuestion[]> => {
  const rest: AgentTurnQuestion[] = [];
  for (const question of questions) {
    const option =
      question.kind === "permission" && question.busabaseTool
        ? (question.options.find((item) => item.kind === "allow_once") ??
          question.options.find((item) => item.kind?.startsWith("allow")))
        : undefined;
    if (!option) {
      rest.push(question);
      continue;
    }
    try {
      await answer({
        kind: "permission",
        requestId: question.requestId,
        optionId: option.optionId,
      });
    } catch {
      // Not taken this time: the question is still open on the next check.
    }
  }
  return rest;
};
