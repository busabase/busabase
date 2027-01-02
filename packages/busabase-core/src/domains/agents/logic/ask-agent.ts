import "server-only";

import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type {
  AgentAnswerVO,
  AskAgentInputSchema,
  GetAgentAnswerInputSchema,
  ListAgentsOutput,
} from "busabase-contract/domains/agents/types";
import type { z } from "zod";
import { noteAuditEvent } from "../../../logic/audit-writer";
import { agentListItems } from "../utils/agent-targets";
import { type AgentTurnPoll, allowBusabaseToolQuestions } from "../utils/agent-turn";
import { listCatalog } from "./agent-catalog";
import { shownAgentName } from "./agent-connection-detail";
import { cancelAgentSession } from "./agent-session-manager";
import { loadSessionRuntime } from "./agent-session-store";
import { answerAgentTurn, pollAgentTurn, startAgentTurn } from "./agent-turn";

/**
 * Asking an agent from outside the dashboard: a script or an assistant hands an
 * agent connected in the space a message and reads what came back.
 *
 * The conversation is an ordinary one on that person's Agents page. What keeps a
 * caller from running wild is the same as everywhere else, not a gate of its own:
 * - The connection the agent is handed never exceeds `changeRequest`, so it can
 *   propose but not write, and cannot call `agents.ask` (a `write` operation).
 *   A remote agent that brings a key of its own is limited by that key instead.
 * - A permission the agent asks for outside Busabase stays with the person: it is
 *   reported here as `needs_person`, and there is no operation to grant it.
 */

export const AGENT_UNAVAILABLE_REASON = "AGENT_UNAVAILABLE";

export const listAgents = async (): Promise<ListAgentsOutput> => ({
  items: agentListItems(await listCatalog()),
});

/**
 * The agent must be one this host can reach now. The refusal names the ones that
 * are, so a caller with a stale or guessed slug can correct itself.
 */
export const assertAgentAvailable = async (
  agentSlug: string,
  reason: string = AGENT_UNAVAILABLE_REASON,
): Promise<void> => {
  const catalog = await listCatalog();
  const items = agentListItems(catalog);
  if (items.some((item) => item.slug === agentSlug && item.available)) return;

  const available = items.filter((item) => item.available);
  const describe = (agents: readonly { slug: string; name: string }[]) =>
    agents.map((agent) => `${agent.slug} (${agent.name})`).join(", ");
  const offered =
    available.length > 0
      ? `Agents available here: ${describe(available)}.`
      : "No agents are connected in this space yet: connect one on the Agents page.";
  const refuse = (message: string) =>
    new ORPCError("BAD_REQUEST", {
      message: `${message} ${offered}`,
      data: {
        reason,
        agentSlug,
        availableAgents: available.map(({ slug, name }) => ({ slug, name })),
      },
    });

  // The bare slug of a connection that reaches exactly one agent means that agent.
  const connector = catalog.find((entry) => entry.slug === agentSlug && entry.available);
  if (connector?.connectedAgents.length === 1) return;
  if (connector) {
    throw refuse(`"${agentSlug}" reaches several agents: name one of them.`);
  }
  const listed = items.find((item) => item.slug === agentSlug);
  if (listed) {
    throw refuse(
      `Agent "${agentSlug}" (${listed.name}) is not available here: ${listed.unavailableReason}`,
    );
  }
  // Known, but its computer or account cannot be reached now: say that instead.
  const unreachable = catalog.find(
    (entry) => !entry.available && entry.connectedAgents.some((agent) => agent.slug === agentSlug),
  );
  if (unreachable) {
    throw refuse(
      `Agent "${agentSlug}" on ${unreachable.name} is not available now: ${unreachable.unavailableReason}`,
    );
  }
  throw refuse(`Unknown agent "${agentSlug}".`);
};

/** `ask_<ms since epoch, base 36>_<random>`: says when it was sent, so its turn is found without a search. */
const newMessageId = () =>
  `ask_${Date.now().toString(36)}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

const sentAt = (messageId: string): string => {
  const ms = Number.parseInt(/^ask_([0-9a-z]{6,10})_/.exec(messageId)?.[1] ?? "0", 36);
  return new Date(Math.min(ms, Date.now())).toISOString();
};

const messageMarker = (messageId: string) => `message ${messageId}`;

/** In English, like the agents' own instructions. */
const buildMessage = (prompt: string, messageId: string) =>
  [
    prompt,
    `Sent for the person you work for by the assistant they are using, through their Busabase (${messageMarker(messageId)}). Your last message goes back to that assistant exactly as you write it, so make it the complete answer and nothing else. Ask for permission as you normally would: the person answers it in Busabase. Do the work yourself: do not ask another agent to do it.`,
  ].join("\n\n");

export const askAgent = async (
  input: z.output<typeof AskAgentInputSchema>,
): Promise<AgentAnswerVO> => {
  await assertAgentAvailable(input.agentSlug);
  const messageId = newMessageId();
  const started = await startAgentTurn({
    agentSlug: input.agentSlug,
    buildMessage: () => buildMessage(input.prompt, messageId),
    access: input.access,
    commandId: messageId,
    marker: messageMarker(messageId),
    sessionId: input.conversationId ?? null,
    whenUnusable: "refuse",
    since: sentAt(messageId),
  });
  if (started.kind === "refused") {
    throw new ORPCError("BAD_REQUEST", { message: `Nothing was sent: ${started.message}` });
  }
  if (started.kind === "unreachable") {
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: `Nothing was sent to ${started.agentName}: ${started.message}`,
      data: { agentSlug: input.agentSlug, conversationId: started.sessionId },
    });
  }
  // What was asked stays in the conversation, which is private to whoever asked.
  await noteAuditEvent({
    action: "agent.asked",
    metadata: {
      agentSlug: input.agentSlug,
      name: await shownAgentName(input.agentSlug, started.agentName),
    },
  });
  return {
    conversationId: started.sessionId,
    messageId,
    agentSlug: input.agentSlug,
    agentName: started.agentName,
    status: "working",
    answer: null,
    questions: [],
    error: null,
  };
};

const conversationNotFound = (conversationId: string) =>
  new ORPCError("NOT_FOUND", {
    message: `No conversation ${conversationId} of yours in this space.`,
  });

/** How often a waiting read looks again. */
const LOOK_AGAIN_MS = 1_000;

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

const outcome = (
  polled: AgentTurnPoll,
): Pick<AgentAnswerVO, "status" | "answer" | "questions" | "error"> => {
  const none = { answer: null, questions: [], error: null };
  switch (polled.kind) {
    case "done":
      return polled.reply.trim()
        ? { ...none, status: "done", answer: polled.reply }
        : { ...none, status: "failed", error: "The agent stopped without an answer." };
    case "asking":
      return {
        ...none,
        status: "needs_person",
        questions: polled.questions.map((question) =>
          question.kind === "permission" ? question.title : question.message,
        ),
      };
    case "failed":
      return { ...none, status: "failed", error: polled.message };
    case "unreachable":
      return {
        ...none,
        status: "failed",
        error: `The agent never got the message: ${polled.message}`,
      };
    case "working":
      return { ...none, status: "working" };
  }
};

export const getAgentAnswer = async (
  { conversationId, messageId, waitSeconds }: z.output<typeof GetAgentAnswerInputSchema>,
  signal?: AbortSignal,
): Promise<AgentAnswerVO> => {
  const record = await loadSessionRuntime(conversationId);
  if (!record) throw conversationNotFound(conversationId);
  const turn = {
    sessionId: conversationId,
    commandId: messageId,
    marker: messageMarker(messageId),
    since: sentAt(messageId),
  };
  const deadline = Date.now() + waitSeconds * 1_000;
  for (;;) {
    let polled = await pollAgentTurn(turn);
    if (polled.kind === "asking") {
      const questions = await allowBusabaseToolQuestions(polled.questions, (answer) =>
        answerAgentTurn(turn, answer),
      );
      polled = questions.length > 0 ? { kind: "asking", questions } : { kind: "working" };
    }
    const left = deadline - Date.now();
    if (polled.kind !== "working" || left <= 0 || signal?.aborted) {
      return {
        conversationId,
        messageId,
        agentSlug: record.session.slug,
        agentName: record.session.agentName,
        ...outcome(polled),
      };
    }
    await pause(Math.min(LOOK_AGAIN_MS, left), signal);
  }
};

export const stopAgent = async (conversationId: string): Promise<{ ok: boolean }> => {
  const session = await loadSessionRuntime(conversationId);
  if (!session) throw conversationNotFound(conversationId);
  await cancelAgentSession(conversationId);
  const { slug, agentName } = session.session;
  await noteAuditEvent({
    action: "agent.stopped",
    metadata: { agentSlug: slug, name: await shownAgentName(slug, agentName) },
  });
  return { ok: true };
};
