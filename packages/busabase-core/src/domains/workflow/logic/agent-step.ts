import "server-only";

import { createHash } from "node:crypto";
import type { AgentSessionEventVO } from "busabase-contract/domains/agents/types";
import { and, eq, gte, min } from "drizzle-orm";
import { getContextActorId, getContextSpaceId } from "../../../context";
import { getDb } from "../../../db";
import { assertWorkspacePermission } from "../../../logic/node-acl";
import { resolveVisibleNode } from "../../../logic/node-resolve";
import { resolveLaunch } from "../../agents/logic/agent-catalog";
import {
  getJournalRuntime,
  loadSessionCommand,
} from "../../agents/logic/agent-session-journal-store";
import {
  agentSessionMcpPermissionCeiling,
  cancelAgentSession,
  createAgentSession,
  liveLocalAgentSession,
  respondToAgentInput,
  respondToAgentPermission,
  startAgentSessionPrompt,
} from "../../agents/logic/agent-session-manager";
import { loadSessionEvents, loadSessionRuntime } from "../../agents/logic/agent-session-store";
import { getBudaConnectionIssue } from "../../agents/logic/buda-connection-issue";
import { busabaseAgentSessionEvents } from "../../agents/schema/agent-session-events";
import { translateAcpExtension } from "../../agents/utils/acp-fidelity";
import {
  buildWorkflowAgentMessage,
  type WorkflowAgentAnswer,
  type WorkflowAgentCall,
  type WorkflowAgentPoll,
  type WorkflowAgentQuestion,
  type WorkflowAgentStart,
  type WorkflowAgentTurn,
  workflowAgentMessageMarker,
} from "./runs";

/**
 * The Agent step's bridge to the Agents domain: the same conversations a
 * person opens in the Agents panel, opened by a run as the person it acts as.
 *
 * Nothing here is specific to one agent. Whatever the Agents catalog can
 * launch for that person (a local Claude Code or Codex, a Buda connection, an
 * ACPRouter computer) works, and fails with the catalog's own reason when it
 * cannot.
 *
 * The run never waits on the agent inside a request or a scheduler tick:
 * `startWorkflowAgent` returns once the message is accepted, and
 * `pollWorkflowAgent` reads the stored conversation (status, transcript, and
 * on a supervised session the command's receipt) on every check.
 */

const errorText = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/** Failures that may go away by themselves: worth trying again on the next check. */
const TRANSIENT_FAILURE =
  /timed? ?out|timeout|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|fetch failed|network|socket|offline|temporarily|try again|still (starting|replying)|did not finish connecting|could not reconnect/i;

/**
 * Whether an agent that could not be started may be reachable later (offline,
 * a dropped connection) rather than needing someone to fix something (an
 * unknown agent, one not connected or signed out, a local agent on Cloud).
 */
export const isTransientAgentFailure = (error: unknown): boolean => {
  const issue = getBudaConnectionIssue(error);
  if (issue) return issue.retryable && !issue.reconnectRequired;
  // `fetch` reports an unreachable host as a TypeError.
  if (error instanceof TypeError) return true;
  return TRANSIENT_FAILURE.test(errorText(error, ""));
};

/** How far a server's clock may be behind another's when matching event times. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** The conversation's events from about `since` on, in order, scoped to the acting person. */
const loadEventsSince = async (
  sessionId: string,
  since: string,
): Promise<AgentSessionEventVO[]> => {
  const sinceMs = Date.parse(since);
  const from = new Date((Number.isNaN(sinceMs) ? 0 : sinceMs) - CLOCK_SKEW_MS);
  const db = await getDb();
  // Only a position: the events themselves are read through the Agents store,
  // which checks the conversation belongs to this person.
  const [first] = await db
    .select({ seq: min(busabaseAgentSessionEvents.seq) })
    .from(busabaseAgentSessionEvents)
    .where(
      and(
        eq(busabaseAgentSessionEvents.sessionId, sessionId),
        gte(busabaseAgentSessionEvents.at, from),
      ),
    );
  if (first?.seq === null || first?.seq === undefined) return [];
  return loadSessionEvents(sessionId, first.seq - 1);
};

const updateOf = (event: AgentSessionEventVO): Record<string, unknown> | null =>
  event.kind === "acpUpdate" && event.acpUpdate && typeof event.acpUpdate === "object"
    ? (event.acpUpdate as Record<string, unknown>)
    : null;

const isUserMessage = (event: AgentSessionEventVO): boolean =>
  updateOf(event)?.sessionUpdate === "user_message";

/** This run's message: sent under its command id, or carrying its marker. */
const isRunMessage = (event: AgentSessionEventVO, turn: WorkflowAgentTurn): boolean => {
  if (!isUserMessage(event)) return false;
  if (event.commandId && event.commandId === turn.commandId) return true;
  const text = updateOf(event)?.text;
  return (
    typeof text === "string" && text.includes(workflowAgentMessageMarker(turn.runId, turn.stepId))
  );
};

/** The events of this run's turn: after its message, up to the next message anyone sent. */
export const turnEvents = (
  events: readonly AgentSessionEventVO[],
  turn: WorkflowAgentTurn,
): { found: boolean; events: AgentSessionEventVO[] } => {
  const start = events.findIndex((event) => isRunMessage(event, turn));
  if (start < 0) return { found: false, events: [] };
  const after = events.slice(start + 1);
  const end = after.findIndex(isUserMessage);
  return { found: true, events: end < 0 ? after : after.slice(0, end) };
};

/**
 * The agent's answer: the text of its last message in the turn. Text between
 * tool calls is the agent thinking aloud, and the run's message asks it to end
 * with the complete answer.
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
export const openAgentQuestions = (
  events: readonly AgentSessionEventVO[],
): WorkflowAgentQuestion[] => {
  const open = new Map<string, WorkflowAgentQuestion>();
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

const skillName = async (skill: WorkflowAgentCall["skill"]): Promise<string | null> => {
  if (!skill) return null;
  try {
    return (await resolveVisibleNode(skill.nodeId, "skill")).name;
  } catch {
    // The node id still tells the agent where to look.
    return null;
  }
};

/** A command id derived from the step's own, so a repeat is the same command. */
const derivedCommandId = (prefix: string, ...parts: string[]): string =>
  `${prefix}_${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 40)}`;

const scope = () => ({ spaceId: getContextSpaceId(), actorId: getContextActorId() ?? null });

/**
 * Whether a conversation can take this run's message: it exists for this
 * person, talks to the same agent, has not ended, and (for a local agent)
 * has the access the step asks for. `sent` when the message is already in it.
 */
const conversationState = async (
  call: WorkflowAgentCall,
  sessionId: string,
): Promise<"sent" | "usable" | "unusable"> => {
  const record = await loadSessionRuntime(sessionId);
  if (!record || record.session.slug !== call.agentSlug) return "unusable";
  const runtime = await getJournalRuntime(sessionId, scope());
  if (runtime?.journalMode === "supervised") {
    // The receipt is the proof: a rejected message never reached the agent,
    // and the same command id cannot carry it to this conversation again.
    const command = await loadSessionCommand(sessionId, call.commandId, scope());
    if (command) return command.state === "rejected" ? "unusable" : "sent";
  }
  if (record.session.status === "failed" || record.session.status === "ended") return "unusable";
  const turn = {
    sessionId,
    commandId: call.commandId,
    runId: call.runId,
    stepId: call.stepId,
    since: call.since,
  };
  if (turnEvents(await loadEventsSince(sessionId, call.since), turn).found) return "sent";
  if (
    record.session.transport === "local-subprocess" &&
    agentSessionMcpPermissionCeiling(sessionId) !== call.access
  ) {
    return "unusable";
  }
  return "usable";
};

/** Open (or go on in) the conversation and send the run's message. Never throws. */
export const startWorkflowAgent = async (call: WorkflowAgentCall): Promise<WorkflowAgentStart> => {
  let agentName = call.agentSlug;
  const unreachable = (error: unknown, sessionId: string | null): WorkflowAgentStart => ({
    kind: "unreachable",
    message: errorText(error, "the agent did not answer"),
    agentName,
    sessionId,
  });
  const classify = (error: unknown, sessionId: string | null): WorkflowAgentStart =>
    isTransientAgentFailure(error)
      ? unreachable(error, sessionId)
      : { kind: "refused", message: errorText(error, "the agent cannot be started") };

  try {
    // The Agents panel's own gate: people who can write in the space.
    assertWorkspacePermission("write");
  } catch {
    return {
      kind: "refused",
      message: "the person this run acts as cannot use agents in this space: it takes write access",
    };
  }
  try {
    agentName = (await resolveLaunch(call.agentSlug)).name;
  } catch (error) {
    return classify(error, call.sessionId);
  }

  let sessionId: string | null = null;
  if (call.sessionId) {
    try {
      const state = await conversationState(call, call.sessionId);
      if (state === "sent") return { kind: "sent", sessionId: call.sessionId, agentName };
      if (state === "usable") sessionId = call.sessionId;
    } catch {
      // Unreadable: open a new conversation instead.
    }
  }
  if (!sessionId) {
    try {
      const created = await createAgentSession({
        slug: call.agentSlug,
        spaceId: getContextSpaceId(),
        // Stable per run, step and the conversation it replaces: where
        // conversations are durable, a retry opens the same one, not a second.
        commandId: derivedCommandId("wfnew", call.commandId, call.sessionId ?? ""),
        mcpPermissionCeiling: call.access,
      });
      sessionId = created.id;
    } catch (error) {
      return classify(error, null);
    }
  }

  const message = buildWorkflowAgentMessage(call, {
    spaceId: getContextSpaceId(),
    skillName: await skillName(call.skill),
  });
  try {
    await startAgentSessionPrompt(
      sessionId,
      message,
      undefined,
      undefined,
      undefined,
      undefined,
      call.commandId,
    );
    return { kind: "sent", sessionId, agentName };
  } catch (error) {
    // The same command id already carried this run's message to this
    // conversation (its wording changed since, say a renamed skill): it is sent.
    if (errorText(error, "").includes("command identity was already used")) {
      return { kind: "sent", sessionId, agentName };
    }
    const issue = getBudaConnectionIssue(error);
    if (issue && (!issue.retryable || issue.reconnectRequired)) {
      return { kind: "refused", message: errorText(error, "the agent needs to be reconnected") };
    }
    // Most likely busy, offline, or still connecting: the next check tries again.
    return unreachable(error, sessionId);
  }
};

const failedMessage = (error: string | null | undefined) =>
  error?.trim() || "the agent stopped with an error";

/** Where this run's turn is, read from the stored conversation. Throws only when storage does. */
export const pollWorkflowAgent = async (turn: WorkflowAgentTurn): Promise<WorkflowAgentPoll> => {
  const record = await loadSessionRuntime(turn.sessionId);
  if (!record) return { kind: "failed", message: "the conversation no longer exists" };
  const status = record.session.status;
  // A local agent's status and newest events live with the process running
  // it; the stored row and transcript lag behind (see `liveLocalAgentSession`).
  const live = liveLocalAgentSession(turn.sessionId);
  const stored = await loadEventsSince(turn.sessionId, turn.since);
  const lastStored = stored.at(-1)?.seq ?? 0;
  const ours = turnEvents(
    [...stored, ...(live?.unsaved ?? []).filter((event) => event.seq > lastStored)],
    turn,
  );
  const asking = (): WorkflowAgentPoll => ({
    kind: "asking",
    questions: openAgentQuestions(ours.events),
  });
  const done = (): WorkflowAgentPoll => ({ kind: "done", reply: agentReplyOf(ours.events) });

  const runtime = await getJournalRuntime(turn.sessionId, scope());
  if (runtime?.journalMode === "supervised") {
    // A supervised conversation keeps a receipt per command: it says whether
    // the message was ever handed to the agent, and when its turn finished.
    const command = await loadSessionCommand(turn.sessionId, turn.commandId, scope());
    if (command?.state === "completed") return done();
    if (command?.state === "rejected") {
      if (command.errorCode === "CANCELLED_BEFORE_DISPATCH") {
        return {
          kind: "failed",
          message: "the message was cancelled before the agent started on it",
        };
      }
      return {
        kind: "unreachable",
        message:
          status === "failed"
            ? failedMessage(record.session.error)
            : "the message was not delivered",
      };
    }
    if (command?.state === "unknown") {
      // Sent, but whether it ran cannot be proven, so it is never sent again.
      if ((status === "idle" || status === "ended") && ours.found) return done();
      return {
        kind: "failed",
        message: `the agent's connection was lost mid-turn and the outcome is unknown (${failedMessage(record.session.error)})`,
      };
    }
    if (status === "failed") {
      return command?.state === "queued" || command?.state === "claimed" || !record.acpSessionId
        ? { kind: "unreachable", message: failedMessage(record.session.error) }
        : { kind: "failed", message: failedMessage(record.session.error) };
    }
    return status === "waiting_permission" ? asking() : { kind: "working" };
  }

  if (
    !live &&
    record.session.transport === "local-subprocess" &&
    status !== "ended" &&
    status !== "failed"
  ) {
    // A local agent runs inside the Busabase process that started it; when
    // that process is gone (Busabase restarted) so is the turn. It had the
    // message, so it is not sent again.
    return {
      kind: "failed",
      message:
        "the agent stopped when Busabase restarted before it finished; the conversation is kept",
    };
  }
  const current = live ? live.status : status;
  const error = live ? live.error : record.session.error;
  switch (current) {
    case "connecting":
    case "busy":
      return { kind: "working" };
    case "waiting_permission":
      return asking();
    case "failed":
      // Never connected: the agent never had the message.
      return record.acpSessionId
        ? { kind: "failed", message: failedMessage(error) }
        : { kind: "unreachable", message: failedMessage(error) };
    case "idle":
      return ours.found
        ? done()
        : { kind: "failed", message: "this run's message is not in the conversation" };
    default:
      // Ended: closed, maybe mid-turn (Busabase shutting down, someone
      // closing it). Only a turn that reached idle first has an answer;
      // anything else is the agent cut off, not its reply.
      if (!ours.found) {
        return { kind: "failed", message: "this run's message is not in the conversation" };
      }
      return ours.events.some((event) => event.kind === "status" && event.status === "idle")
        ? done()
        : {
            kind: "failed",
            message:
              "the conversation was closed before the agent finished; the conversation is kept",
          };
  }
};

/** Decline one question on the person's behalf. Throws when the agent does not take it. */
export const answerWorkflowAgent = async (
  turn: WorkflowAgentTurn,
  answer: WorkflowAgentAnswer,
): Promise<void> => {
  const commandId = derivedCommandId("wfans", turn.commandId, answer.requestId);
  if (answer.kind === "permission") {
    await respondToAgentPermission(turn.sessionId, answer.requestId, answer.optionId, commandId);
    return;
  }
  await respondToAgentInput(turn.sessionId, answer.requestId, { action: "decline" }, commandId);
};

/** Stop the agent's current turn, keeping the conversation. Never throws. */
export const cancelWorkflowAgentTurn = async (sessionId: string): Promise<void> => {
  try {
    await cancelAgentSession(sessionId);
  } catch (error) {
    console.warn("[busabase] could not stop an Agent step's turn", sessionId, errorText(error, ""));
  }
};
