import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import {
  AskAgentInputSchema,
  GetAgentAnswerInputSchema,
} from "busabase-contract/domains/agents/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTurnPoll, AgentTurnStart } from "../utils/agent-turn";
import type { AgentTurnRequest } from "./agent-turn";

vi.mock("server-only", () => ({}));

const entry = (over: Partial<AgentCatalogEntryVO>): AgentCatalogEntryVO => ({
  slug: "claude-acp",
  name: "Claude Code",
  description: "",
  transport: "local-subprocess",
  version: null,
  available: true,
  comingSoon: false,
  unavailableReason: null,
  connectionRequired: false,
  connectedAgentName: null,
  connectedAgents: [],
  ...over,
});

const host = vi.hoisted(() => ({
  catalog: [] as unknown[],
  record: null as { session: { slug: string; agentName: string } } | null,
  start: null as unknown,
  polls: [] as unknown[],
  sent: [] as unknown[],
  answered: [] as unknown[],
  stopped: [] as string[],
  noted: [] as unknown[],
}));
vi.mock("../../../logic/audit-writer", () => ({
  noteAuditEvent: async (event: unknown) => void host.noted.push(event),
}));
vi.mock("./agent-connection-detail", () => ({
  shownAgentName: async (slug: string, itself: string) => `${itself} (${slug})`,
}));
vi.mock("./agent-catalog", () => ({ listCatalog: async () => host.catalog }));
vi.mock("./agent-session-store", () => ({ loadSessionRuntime: async () => host.record }));
vi.mock("./agent-session-manager", () => ({
  cancelAgentSession: async (id: string) => void host.stopped.push(id),
}));
vi.mock("./agent-turn", () => ({
  startAgentTurn: async (request: unknown) => {
    host.sent.push(request);
    return host.start;
  },
  // The last answer repeats, as a conversation that has settled would.
  pollAgentTurn: async () => (host.polls.length > 1 ? host.polls.shift() : host.polls[0]),
  answerAgentTurn: async (_turn: unknown, answer: unknown) => void host.answered.push(answer),
}));

const { askAgent, assertAgentAvailable, getAgentAnswer, stopAgent } = await import("./ask-agent");

const sent: AgentTurnStart = { kind: "sent", sessionId: "ags_1", agentName: "Claude Code" };
const ask = (over = {}) =>
  askAgent(
    AskAgentInputSchema.parse({ agentSlug: "claude-acp", prompt: " What is new? ", ...over }),
  );
const read = (waitSeconds: number, signal?: AbortSignal) =>
  getAgentAnswer(
    GetAgentAnswerInputSchema.parse({
      conversationId: "ags_1",
      messageId: "ask_mjm0abcd_0123456789abcdef",
      waitSeconds,
    }),
    signal,
  );
const polls = (...answers: AgentTurnPoll[]) => {
  host.polls = answers;
};

beforeEach(() => {
  Object.assign(host, {
    catalog: [entry({})],
    record: { session: { slug: "claude-acp", agentName: "Claude Code" } },
    start: sent,
    polls: [{ kind: "working" }],
    sent: [],
    answered: [],
    stopped: [],
    noted: [],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("askAgent", () => {
  it("sends the message once, read-only unless the caller asked for more", async () => {
    const answer = await ask();
    const [request] = host.sent as AgentTurnRequest[];
    expect(host.sent).toHaveLength(1);
    expect(request).toMatchObject({
      agentSlug: "claude-acp",
      access: "read",
      sessionId: null,
      whenUnusable: "refuse",
      commandId: answer.messageId,
    });
    expect(answer).toMatchObject({ conversationId: "ags_1", status: "working", answer: null });
    // Activity says which agent was asked, not what: the conversation is private.
    expect(host.noted).toEqual([
      {
        action: "agent.asked",
        metadata: { agentSlug: "claude-acp", name: "Claude Code (claude-acp)" },
      },
    ]);

    const message = await request?.buildMessage();
    expect(message?.startsWith("What is new?\n\n")).toBe(true);
    // The reader finds the turn by these words, and the agent is told to do the work itself.
    expect(message).toContain(request?.marker);
    expect(message).toContain("do not ask another agent");
    // The message's own id says when it was sent.
    expect(Math.abs(Date.parse(request?.since ?? "") - Date.now())).toBeLessThan(5_000);
  });

  it("offers no way to let the agent write", () => {
    expect(
      AskAgentInputSchema.safeParse({ agentSlug: "a", prompt: "b", access: "write" }).success,
    ).toBe(false);
  });

  it("sends nothing to an agent that is unknown or not set up, and names the ones that are", async () => {
    host.catalog = [
      entry({}),
      entry({
        slug: "codex-acp",
        name: "Codex CLI",
        available: false,
        unavailableReason: "No npx.",
      }),
    ];
    await expect(ask({ agentSlug: "nope" })).rejects.toThrow(
      'Unknown agent "nope". Agents available here: claude-acp (Claude Code).',
    );
    await expect(ask({ agentSlug: "codex-acp" })).rejects.toThrow("No npx.");
    expect(host.sent).toEqual([]);
  });

  it("does not pick one of several agents behind a connection for the caller", async () => {
    const buda = (...names: string[]) =>
      entry({
        slug: "buda",
        name: "Buda",
        connectedAgents: names.map((name) => ({ slug: `buda:${name}`, name })),
      });
    host.catalog = [buda("research", "writer")];
    await expect(assertAgentAvailable("buda")).rejects.toThrow("name one of them");
    await expect(assertAgentAvailable("buda:writer")).resolves.toBeUndefined();
    host.catalog = [buda("research")];
    await expect(assertAgentAvailable("buda")).resolves.toBeUndefined();
  });

  it("says nothing was sent when the agent refused or could not be reached", async () => {
    host.start = { kind: "refused", message: "that conversation has ended" };
    await expect(ask()).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Nothing was sent: that conversation has ended",
    });
    host.start = { kind: "unreachable", message: "offline", agentName: "Laptop", sessionId: null };
    await expect(ask()).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: "Nothing was sent to Laptop: offline",
    });
  });
});

describe("getAgentAnswer", () => {
  it("answers at once when the agent is done, and with the reason when it failed", async () => {
    polls({ kind: "done", reply: "Three new leads." });
    expect(await read(20)).toMatchObject({ status: "done", answer: "Three new leads." });
    polls({ kind: "done", reply: " " });
    expect(await read(20)).toMatchObject({ status: "failed", answer: null });
    polls({ kind: "failed", message: "the agent crashed" });
    expect(await read(20)).toMatchObject({ status: "failed", error: "the agent crashed" });
  });

  it("waits while the agent works, and no longer than asked", async () => {
    vi.useFakeTimers();
    polls({ kind: "working" }, { kind: "working" }, { kind: "done", reply: "Done." });
    const finished = read(20);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await finished).toMatchObject({ status: "done" });

    polls({ kind: "working" });
    const started = Date.now();
    const timedOut = read(3);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await timedOut).toMatchObject({ status: "working" });
    expect(Date.now() - started).toBe(3_000);
  });

  it("stops looking when the caller hangs up", async () => {
    const controller = new AbortController();
    const pending = read(30, controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ status: "working" });
  });

  it("lets the agent use Busabase, and leaves anything else to a person", async () => {
    const permission = (requestId: string, title: string, busabaseTool: boolean) => ({
      kind: "permission" as const,
      requestId,
      title,
      busabaseTool,
      options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
    });
    polls({
      kind: "asking",
      questions: [
        permission("p1", "mcp__busabase__records_list", true),
        permission("p2", "Run git push", false),
      ],
    });
    expect(await read(20)).toMatchObject({
      status: "needs_person",
      questions: ["Run git push"],
      answer: null,
    });
    expect(host.answered).toEqual([{ kind: "permission", requestId: "p1", optionId: "yes" }]);
  });

  it("does not know a conversation that is not the caller's", async () => {
    host.record = null;
    await expect(read(0)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(stopAgent("ags_other")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(host.stopped).toEqual([]);
  });
});

it("stops the caller's own conversation", async () => {
  expect(await stopAgent("ags_1")).toEqual({ ok: true });
  expect(host.stopped).toEqual(["ags_1"]);
  expect(host.noted).toEqual([
    {
      action: "agent.stopped",
      metadata: { agentSlug: "claude-acp", name: "Claude Code (claude-acp)" },
    },
  ]);
});
