import "server-only";

import { createHash } from "node:crypto";
import type { AgentAccess, AgentSessionEventVO } from "busabase-contract/domains/agents/types";
import { and, eq, gte, min } from "drizzle-orm";
import { getContextActorId, getContextSpaceId } from "../../../context";
import { getDb } from "../../../db";
import { assertWorkspacePermission } from "../../../logic/node-acl";
import { busabaseAgentSessionEvents } from "../schema/agent-session-events";
import {
  type AgentTurn,
  type AgentTurnAnswer,
  type AgentTurnPoll,
  type AgentTurnStart,
  agentReplyOf,
  openAgentQuestions,
  turnCutShort,
  turnEvents,
} from "../utils/agent-turn";
import { resolveLaunch } from "./agent-catalog";
import { getJournalRuntime, loadSessionCommand } from "./agent-session-journal-store";
import {
  agentSessionMcpPermissionCeiling,
  createAgentSession,
  liveLocalAgentSession,
  respondToAgentInput,
  respondToAgentPermission,
  startAgentSessionPrompt,
} from "./agent-session-manager";
import { loadSessionEvents, loadSessionRuntime } from "./agent-session-store";
import { getBudaConnectionIssue } from "./buda-connection-issue";
import { computerSessionAccess, isComputerAgentSlug } from "./computer-agents";

/**
 * One message to an agent and its answer, for callers that are not a person at
 * the Agents panel: a workflow's Agent step, and `agents.ask` over the API. They
 * are the same conversations a person opens there, opened as that person.
 *
 * Nothing here is specific to one agent. Whatever the Agents catalog can
 * launch for that person (a local Claude Code or Codex, a Buda connection, an
 * ACPRouter computer) works, and fails with the catalog's own reason when it
 * cannot.
 *
 * Nobody waits on the agent inside a request or a scheduler tick:
 * `startAgentTurn` returns once the message is accepted, and `pollAgentTurn`
 * reads the stored conversation (status, transcript, and on a supervised
 * session the command's receipt) on every check.
 */

export interface AgentTurnRequest {
  agentSlug: string;
  /** The message, `marker` included. Built once the conversation is settled. */
  buildMessage: () => string | Promise<string>;
  /** The most the agent may do in Busabase through the connection it is handed. */
  access: AgentAccess;
  /**
   * Stable for this message: sending it again is recognised as the same one, so
   * the agent never does the work twice.
   */
  commandId: string;
  /** Words in the message that tell it from every other one in the conversation. */
  marker: string;
  /** A conversation to go on in, or null to open one. */
  sessionId: string | null;
  /**
   * When `sessionId` cannot take the message (gone, ended, another agent's,
   * opened with other access): open a new conversation, or refuse and say so.
   */
  whenUnusable: "open_new" | "refuse";
  /** ISO time the message is no older than. */
  since: string;
}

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

/** A command id derived from the message's own, so a repeat is the same command. */
const derivedCommandId = (prefix: string, ...parts: string[]): string =>
  `${prefix}_${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 40)}`;

const scope = () => ({ spaceId: getContextSpaceId(), actorId: getContextActorId() ?? null });

/**
 * Whether a conversation can take this message: it exists for this person,
 * talks to the same agent, has not ended, and (for an agent on their machine)
 * has the access the message asks for. `sent` when the message is already in it.
 */
const conversationState = async (
  call: AgentTurnRequest,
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
    marker: call.marker,
    since: call.since,
  };
  if (turnEvents(await loadEventsSince(sessionId, call.since), turn).found) return "sent";
  if (
    record.session.transport === "local-subprocess" &&
    agentSessionMcpPermissionCeiling(sessionId) !== call.access
  ) {
    return "unusable";
  }
  if (
    isComputerAgentSlug(record.session.slug) &&
    (await computerSessionAccess(sessionId)) !== call.access
  ) {
    return "unusable";
  }
  return "usable";
};

/** Open (or go on in) the conversation and send the message. Never throws. */
export const startAgentTurn = async (call: AgentTurnRequest): Promise<AgentTurnStart> => {
  let agentName = call.agentSlug;
  const unreachable = (error: unknown, sessionId: string | null): AgentTurnStart => ({
    kind: "unreachable",
    message: errorText(error, "the agent did not answer"),
    agentName,
    sessionId,
  });
  const classify = (error: unknown, sessionId: string | null): AgentTurnStart =>
    isTransientAgentFailure(error)
      ? unreachable(error, sessionId)
      : { kind: "refused", message: errorText(error, "the agent cannot be started") };

  try {
    // The Agents panel's own gate: people who can write in the space.
    assertWorkspacePermission("write");
  } catch {
    return {
      kind: "refused",
      message: "the person it acts as cannot use agents in this space: it takes write access",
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
  if (call.sessionId && !sessionId && call.whenUnusable === "refuse") {
    return {
      kind: "refused",
      message:
        "that conversation cannot take the message: it has ended, belongs to another agent, or was opened with other access",
    };
  }
  if (!sessionId) {
    try {
      const created = await createAgentSession({
        slug: call.agentSlug,
        spaceId: getContextSpaceId(),
        // Stable per message and the conversation it replaces: where
        // conversations are durable, a retry opens the same one, not a second.
        commandId: derivedCommandId("wfnew", call.commandId, call.sessionId ?? ""),
        mcpPermissionCeiling: call.access,
      });
      sessionId = created.id;
    } catch (error) {
      return classify(error, null);
    }
  }

  const message = await call.buildMessage();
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
    // The same command id already carried this message to this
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

/** Where a turn is, read from the stored conversation. Throws only when storage does. */
export const pollAgentTurn = async (turn: AgentTurn): Promise<AgentTurnPoll> => {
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
  const asking = (): AgentTurnPoll => {
    const questions = openAgentQuestions(ours.events);
    return {
      kind: "asking",
      // An agent on a computer got its yes for Busabase's own tools before it came to a question.
      // What is left is its owner's to answer, whatever the tool calls itself.
      questions: isComputerAgentSlug(record.session.slug)
        ? questions.map((question) =>
            question.kind === "permission" ? { ...question, busabaseTool: false } : question,
          )
        : questions,
    };
  };
  const done = (): AgentTurnPoll => {
    const cutShort = turnCutShort(ours.events);
    return cutShort
      ? { kind: "failed", message: cutShort }
      : { kind: "done", reply: agentReplyOf(ours.events) };
  };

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
        : { kind: "failed", message: "the message is not in the conversation" };
    default:
      // Ended: closed, maybe mid-turn (Busabase shutting down, someone
      // closing it). Only a turn that reached idle first has an answer;
      // anything else is the agent cut off, not its reply.
      if (!ours.found) {
        return { kind: "failed", message: "the message is not in the conversation" };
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

/** Answer one question on the person's behalf. Throws when the agent does not take it. */
export const answerAgentTurn = async (
  turn: Pick<AgentTurn, "sessionId" | "commandId">,
  answer: AgentTurnAnswer,
): Promise<void> => {
  const commandId = derivedCommandId("wfans", turn.commandId, answer.requestId);
  if (answer.kind === "permission") {
    await respondToAgentPermission(turn.sessionId, answer.requestId, answer.optionId, commandId);
    return;
  }
  await respondToAgentInput(turn.sessionId, answer.requestId, { action: "decline" }, commandId);
};
