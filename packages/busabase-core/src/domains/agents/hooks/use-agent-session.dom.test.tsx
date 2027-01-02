// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  AgentSessionEventVO,
  AgentSessionObservationVO,
  AgentSessionVO,
} from "busabase-contract/domains/agents/types";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentSession } from "./use-agent-session";

const transport = vi.hoisted(() => ({
  streams: [] as {
    onEvent: (event: AgentSessionEventVO) => void;
    onError: (error?: unknown) => void;
    onFinish: () => void;
    unsubscribe: ReturnType<typeof vi.fn>;
  }[],
}));
vi.mock("@orpc/client", () => ({
  consumeEventIterator: vi.fn((_iterator, callbacks) => {
    const unsubscribe = vi.fn();
    transport.streams.push({
      ...callbacks,
      onError: (error?: unknown) => {
        callbacks.onError?.(error);
        callbacks.onFinish?.({ isSuccess: false });
      },
      onFinish: () => callbacks.onFinish?.({ isSuccess: true }),
      unsubscribe,
    });
    return unsubscribe;
  }),
}));

const listKey = ["sessions", "list"];
const pagedKey = ["sessions", "paged", "agent"];
const at = "2026-10-08T00:00:00.000Z";
const model = {
  id: "model",
  name: "Model",
  currentValue: "fresh",
  options: [{ value: "fresh", name: "Fresh" }],
};
function session(id: string, modelOption: AgentSessionVO["modelOption"] = null): AgentSessionVO {
  return {
    id,
    title: null,
    slug: "agent",
    agentName: "Agent",
    transport: "local-subprocess",
    status: "connecting",
    createdAt: at,
    lastActivityAt: at,
    error: null,
    modelOption,
  };
}

type HookProps = { id: string | null; scopeKey?: string; rpc?: BusabaseQueryUtils };

function mount(
  initialModel: AgentSessionVO["modelOption"] = null,
  paged = true,
  supervised = false,
  subscribeResult?: (...args: unknown[]) => unknown,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  let authoritative = [session("a", model), session("b", model)];
  const list = vi.fn(async () => authoritative);
  const page = vi.fn(async () => ({ items: authoritative, nextCursor: null }));
  client.setQueryData(listKey, [session("a", initialModel), session("b", model)]);
  client.setQueryData(pagedKey, {
    pages: [{ items: [session("a", initialModel), session("b", model)], nextCursor: null }],
    pageParams: [null],
  });
  const subscribe = vi.fn();
  if (subscribeResult) subscribe.mockImplementation(subscribeResult);
  const observation = vi.fn<(...args: unknown[]) => Promise<AgentSessionObservationVO>>(
    async () => ({
      state: "present",
      sessionId: "a",
      status: "idle",
      transport: "remote-websocket",
      head: 0,
    }),
  );
  const orpc = {
    agents: {
      sessions: {
        list: { queryKey: () => listKey },
        subscribe: { call: subscribe },
        observation: { call: observation },
        prompt: { call: vi.fn() },
        respondToPermission: { call: vi.fn() },
        cancel: { call: vi.fn() },
      },
    },
  } as unknown as BusabaseQueryUtils;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    ({ id, scopeKey, rpc = orpc }: HookProps) => {
      const flat = useQuery({ queryKey: listKey, queryFn: list });
      const pages = useInfiniteQuery({
        queryKey: pagedKey,
        queryFn: page,
        initialPageParam: null,
        getNextPageParam: () => undefined,
      });
      return {
        chat: useAgentSession(
          rpc,
          id,
          paged ? (scopeKey ? [...pagedKey, { scopeKey }] : pagedKey) : undefined,
          undefined,
          undefined,
          {
            supervised,
          },
        ),
        flat: flat.data,
        pages: pages.data,
      };
    },
    { wrapper, initialProps: { id: "a" } as HookProps },
  );
  return {
    ...hook,
    client,
    list,
    page,
    subscribe,
    observation,
    orpc,
    setAuthoritative: (rows: AgentSessionVO[]) => {
      authoritative = rows;
    },
  };
}

function emit(
  status: AgentSessionVO["status"],
  seq = 1,
  stream = transport.streams.length - 1,
  sessionId = "a",
) {
  act(() =>
    transport.streams[stream].onEvent({
      sessionId,
      seq,
      kind: "status",
      status,
      at,
    }),
  );
}
async function connected(count = 1) {
  await waitFor(() => expect(transport.streams).toHaveLength(count));
}

function message(seq: number, text: string, stream = transport.streams.length - 1) {
  act(() =>
    transport.streams[stream].onEvent({
      sessionId: "a",
      seq,
      at,
      kind: "acpUpdate",
      acpUpdate: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    }),
  );
}

function observation(status: AgentSessionVO["status"], head = 0): AgentSessionObservationVO {
  return { state: "present", sessionId: "a", status, transport: "remote-websocket", head };
}

describe("useAgentSession readiness metadata", () => {
  beforeEach(() => {
    transport.streams.length = 0;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each(["idle", "busy", "waiting_permission"] as const)(
    "refreshes both active lists on first %s without polling",
    async (status) => {
      const h = mount();
      await connected();
      expect(h.result.current.flat?.[0].modelOption).toBeNull();
      emit("connecting", 0);
      expect(h.list).not.toHaveBeenCalled();
      emit(status);
      await waitFor(() => expect(h.result.current.flat?.[0].modelOption).toEqual(model));
      await waitFor(() =>
        expect(h.result.current.pages?.pages[0].items[0].modelOption).toEqual(model),
      );
      expect(h.list).toHaveBeenCalledTimes(1);
      expect(h.page).toHaveBeenCalledTimes(1);
      for (const next of ["busy", "waiting_permission", "idle"] as const) emit(next, 2);
      act(() => {
        for (let seq = 3; seq < 23; seq++)
          transport.streams[0].onEvent({
            sessionId: "a",
            seq,
            kind: "acpUpdate",
            at,
            acpUpdate: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "token" },
            },
          });
      });
      expect(h.list).toHaveBeenCalledTimes(1);
      expect(h.page).toHaveBeenCalledTimes(1);
    },
  );

  it("uses latest authoritative null instead of retaining warm metadata", async () => {
    const h = mount(model);
    h.setAuthoritative([session("a", null), session("b", model)]);
    await connected();
    h.client.setQueryData<AgentSessionVO[]>(listKey, (rows) =>
      rows?.map((row) => ({ ...row, status: "idle" })),
    );
    emit("idle");
    await waitFor(() => expect(h.result.current.flat?.[0].modelOption).toBeNull());
    await waitFor(() => expect(h.result.current.pages?.pages[0].items[0].modelOption).toBeNull());
    expect(h.result.current.flat?.[1].modelOption).toEqual(model);
  });

  it("resumes a normally finished owner stream but stops retrying a terminal session", async () => {
    const h = mount();
    await connected();
    emit("idle", 7);
    vi.useFakeTimers();
    act(() => transport.streams[0].onFinish());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(h.subscribe.mock.calls[1][0]).toEqual({ sessionId: "a", afterSeq: 7 });
    emit("failed", 8);
    act(() => transport.streams[1].onFinish());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(transport.streams).toHaveLength(2);
  });

  it("refreshes on replay, retains its single refresh across reconnect, and resumes afterSeq", async () => {
    const h = mount();
    await connected();
    emit("busy", 42);
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    act(() => transport.streams[0].onError());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(transport.streams).toHaveLength(2);
    expect(h.subscribe.mock.calls[1][0]).toEqual({ sessionId: "a", afterSeq: 42 });
    emit("idle", 43);
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.page).toHaveBeenCalledTimes(1);
  });

  it("still refreshes if the first readiness arrives only after reconnect", async () => {
    const h = mount();
    await connected();
    emit("connecting", 5);
    vi.useFakeTimers();
    act(() => transport.streams[0].onError());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    vi.useRealTimers();
    emit("waiting_permission", 6);
    await waitFor(() => expect(h.result.current.flat?.[0].modelOption).toEqual(model));
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.page).toHaveBeenCalledTimes(1);
  });

  it("resets readiness for a new subscription and ignores the cleaned-up stream", async () => {
    const h = mount();
    await connected();
    emit("idle");
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(1));
    h.rerender({ id: "b" });
    await connected(2);
    expect(transport.streams[0].unsubscribe).toHaveBeenCalledOnce();
    emit("idle", 2, 0);
    expect(h.list).toHaveBeenCalledTimes(1);
    emit("busy", 1, 1, "b");
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
    expect(h.page).toHaveBeenCalledTimes(2);
  });

  it("keeps config updates refreshing after readiness and supports no paged key", async () => {
    const h = mount(null, false);
    await connected();
    emit("failed");
    expect(h.list).not.toHaveBeenCalled();
    emit("idle", 2);
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(1));
    act(() =>
      transport.streams[0].onEvent({
        sessionId: "a",
        seq: 3,
        kind: "acpUpdate",
        at,
        acpUpdate: { sessionUpdate: "config_option_update" },
      }),
    );
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
    expect(h.page).not.toHaveBeenCalled();
  });

  it("refreshes the session's confirmed legacy mode after current_mode_update without losing other session metadata", async () => {
    const h = mount();
    await connected();
    const modeOption = {
      id: "mode",
      name: "Mode",
      source: "legacy" as const,
      currentValue: "code",
      options: [{ value: "code", name: "Code" }],
    };
    h.setAuthoritative([{ ...session("a", model), modeOption }, session("b", model)]);
    act(() =>
      transport.streams[0].onEvent({
        sessionId: "a",
        seq: 3,
        kind: "acpUpdate",
        at,
        acpUpdate: { sessionUpdate: "current_mode_update", currentModeId: "code" },
      }),
    );
    await waitFor(() => expect(h.result.current.flat?.[0].modeOption).toEqual(modeOption));
    expect(h.result.current.flat?.[1].modeOption).toBeUndefined();
    expect(h.result.current.pages?.pages[0].items[0].modeOption).toEqual(modeOption);
  });
});

describe("useAgentSession confirmed stream recovery", () => {
  beforeEach(() => {
    transport.streams.length = 0;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each(["ended", "failed"] as const)(
    "stops reconnecting a confirmed %s row without inventing a terminal event",
    async (status) => {
      const h = mount(null, true, true);
      await connected();
      message(7, "Confirmed history remains");
      h.observation.mockResolvedValue(observation(status, 7));
      h.setAuthoritative([{ ...session("a"), status }, session("b")]);
      vi.useFakeTimers();
      await act(async () => {
        transport.streams[0].onFinish();
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(h.observation).toHaveBeenCalledTimes(1);
      expect(h.subscribe).toHaveBeenCalledTimes(1);
      expect(h.result.current.chat.subscriptionHealth).toBeNull();
      expect(JSON.stringify(h.result.current.chat.blocks)).toContain("Confirmed history remains");
      expect(h.result.current.flat?.[0].status).toBe(status);
    },
  );

  it("drains unseen final events before stopping on a terminal metadata row", async () => {
    const h = mount(null, true, true);
    await connected();
    message(7, "First part");
    h.observation.mockResolvedValue(observation("ended", 9));
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(h.subscribe.mock.calls[1][0]).toEqual({ sessionId: "a", afterSeq: 7 });
    message(7, "First part", 1);
    message(9, "Final part", 1);
    await act(async () => {
      transport.streams[1].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    const transcript = h.result.current.chat.blocks
      .filter((block) => block.kind === "message")
      .map((block) => block.text)
      .join("");
    expect(transcript.match(/First part/g)).toHaveLength(1);
    expect(transcript).toContain("Final part");
    expect(h.subscribe).toHaveBeenCalledTimes(2);
    expect(h.observation).toHaveBeenCalledTimes(2);
  });

  it("stops an empty terminal conversation without reconnecting its initial cursor", async () => {
    const h = mount();
    await connected();
    h.observation.mockResolvedValue(observation("ended", 0));
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.subscribe.mock.calls[0][0]).toEqual({ sessionId: "a", afterSeq: -1 });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(h.observation).toHaveBeenCalledTimes(1);
    expect(h.result.current.chat.blocks).toEqual([]);
  });

  it("stops for a deleted conversation and refreshes the existing conversation navigation", async () => {
    const h = mount();
    await connected();
    h.observation.mockResolvedValue({ state: "absent" });
    h.setAuthoritative([session("b")]);
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(h.result.current.flat?.map((row) => row.id)).toEqual(["b"]);
    expect(h.page).toHaveBeenCalledOnce();
  });

  it.each(["UNAUTHORIZED", "FORBIDDEN"])(
    "does not retry a typed %s stream denial",
    async (code) => {
      const h = mount(null, true, true);
      await connected();
      vi.useFakeTimers();
      await act(async () => {
        transport.streams[0].onError({ code });
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(h.subscribe).toHaveBeenCalledTimes(1);
      expect(h.observation).not.toHaveBeenCalled();
      expect(h.result.current.chat.subscriptionHealth).toBeNull();
    },
  );

  it("stops when the confirmation request itself loses authorization", async () => {
    const h = mount();
    await connected();
    h.observation.mockRejectedValue({ code: "FORBIDDEN" });
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(h.observation).toHaveBeenCalledTimes(1);
  });

  it("does not confuse an unavailable observation route during a rolling deploy with an absent conversation", async () => {
    const h = mount(null, true, true);
    await connected();
    h.observation.mockRejectedValueOnce({ code: "NOT_FOUND", status: 404 });
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(h.observation).toHaveBeenCalledTimes(2);
    expect(h.subscribe).toHaveBeenCalledTimes(2);
  });

  it("retains history and retries only confirmation while storage is unavailable", async () => {
    const h = mount(null, true, true);
    await connected();
    message(11, "Previously confirmed answer");
    h.observation.mockRejectedValue({ code: "SERVICE_UNAVAILABLE" });
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onError();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(h.observation.mock.calls.length).toBeGreaterThan(1);
    expect(h.observation.mock.calls.length).toBeLessThanOrEqual(5);
    expect(h.result.current.chat.subscriptionHealth?.state).toBe("recovering");
    expect(JSON.stringify(h.result.current.chat.blocks)).toContain("Previously confirmed answer");
    expect(h.orpc.agents.sessions.prompt.call).not.toHaveBeenCalled();
    h.observation.mockResolvedValue(observation("idle", 11));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(2);
    expect(h.subscribe.mock.calls[1][0]).toEqual({ sessionId: "a", afterSeq: 11 });
  });

  it("coalesces duplicate finish callbacks and bounds repeated empty reconnects", async () => {
    const h = mount();
    await connected();
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      transport.streams[0].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(h.observation).toHaveBeenCalledTimes(1);
    expect(h.subscribe).toHaveBeenCalledTimes(2);
    await act(async () => {
      transport.streams[1].onFinish();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(3);
  });

  it("aborts a hanging confirmation at its deadline and ignores its late result", async () => {
    let resolveLate!: (value: AgentSessionObservationVO) => void;
    const pending = new Promise<AgentSessionObservationVO>((resolve) => {
      resolveLate = resolve;
    });
    const h = mount(null, true, true);
    await connected();
    message(7, "Saved before the outage");
    h.observation.mockReturnValueOnce(pending);
    vi.useFakeTimers();
    await act(async () => {
      transport.streams[0].onFinish();
      await vi.advanceTimersByTimeAsync(15_001);
    });
    expect((h.observation.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(h.result.current.chat.subscriptionHealth?.state).toBe("recovering");
    await act(async () => {
      resolveLate(observation("ended", 100));
      await pending;
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(h.observation).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(h.observation).toHaveBeenCalledTimes(2);
    expect(h.subscribe).toHaveBeenCalledTimes(2);
    expect(h.subscribe.mock.calls[1][0]).toEqual({ sessionId: "a", afterSeq: 7 });
    expect(JSON.stringify(h.result.current.chat.blocks)).toContain("Saved before the outage");
  });

  it("aborts a late old confirmation when another RPC scope opens the same session ID", async () => {
    let resolveOld!: (value: AgentSessionObservationVO) => void;
    const pending = new Promise<AgentSessionObservationVO>((resolve) => {
      resolveOld = resolve;
    });
    const h = mount(null, true, true);
    await connected();
    h.observation.mockReturnValueOnce(pending);
    act(() =>
      transport.streams[0].onEvent({
        sessionId: "a",
        seq: 1,
        at,
        kind: "acpUpdate",
        commandId: "old_scope_command",
        acpUpdate: { sessionUpdate: "user_message", text: "old scope" },
      }),
    );
    act(() => transport.streams[0].onFinish());
    const newSubscribe = vi.fn();
    const newObservation = vi.fn(async () => observation("idle"));
    const newRpc = {
      ...h.orpc,
      agents: {
        ...h.orpc.agents,
        sessions: {
          ...h.orpc.agents.sessions,
          subscribe: { call: newSubscribe },
          observation: { call: newObservation },
        },
      },
    } as unknown as BusabaseQueryUtils;
    h.rerender({ id: "a", rpc: newRpc });
    await connected(2);
    expect((h.observation.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    expect(h.result.current.chat.committedCommandIds.size).toBe(0);
    expect(JSON.stringify(h.result.current.chat.blocks)).not.toContain("old scope");
    emit("idle", 1, 1);
    vi.useFakeTimers();
    await act(async () => {
      resolveOld(observation("ended", 100));
      await pending;
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(newSubscribe).toHaveBeenCalledTimes(1);
    expect(newObservation).not.toHaveBeenCalled();
    expect(h.result.current.chat.subscriptionHealth?.state).toBe("connected");
  });

  it("restarts for a changed query scope but keeps equivalent rerenders on one subscription", async () => {
    const h = mount();
    await connected();
    h.rerender({ id: "a" });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    h.rerender({ id: "a", scopeKey: "next-space" });
    await connected(2);
    h.rerender({ id: "a", scopeKey: "next-space" });
    expect(h.subscribe).toHaveBeenCalledTimes(2);
    expect(transport.streams[0].unsubscribe).toHaveBeenCalledOnce();
    expect((h.subscribe.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  });

  it("cancels a pending confirmation without scheduling work after unmount", async () => {
    let resolve!: (value: AgentSessionObservationVO) => void;
    const pending = new Promise<AgentSessionObservationVO>((done) => {
      resolve = done;
    });
    const h = mount();
    await connected();
    h.observation.mockReturnValueOnce(pending);
    act(() => transport.streams[0].onFinish());
    h.unmount();
    vi.useFakeTimers();
    await act(async () => {
      resolve(observation("idle", 20));
      await pending;
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect((h.observation.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  });
});

describe("useAgentSession supervised observation", () => {
  beforeEach(() => {
    transport.streams.length = 0;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("tracks committed command identity and coalesces durable-state refreshes", async () => {
    const h = mount(null, true, true);
    await connected();
    act(() => {
      for (let seq = 1; seq < 5; seq++)
        transport.streams[0].onEvent({
          sessionId: "a",
          seq,
          kind: "acpUpdate",
          at,
          commandId: "cmd_committed_fixture",
          acpUpdate: { sessionUpdate: "user_message", text: "A question" },
        });
    });
    expect(h.result.current.chat.committedCommandIds.has("cmd_committed_fixture")).toBe(true);
    expect(h.result.current.chat.subscriptionHealth).toEqual({
      sessionId: "a",
      state: "connected",
    });
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(1));
    expect(h.page).toHaveBeenCalledTimes(1);
  });

  it("marks transient observation failure without fabricating a durable terminal event", async () => {
    const h = mount(null, true, true);
    await connected();
    act(() => transport.streams[0].onError());
    expect(h.result.current.chat.subscriptionHealth).toEqual({
      sessionId: "a",
      state: "recovering",
      reason: "error",
    });
    expect(h.result.current.flat?.[0].status).toBe("connecting");
    expect(h.result.current.chat.committedCommandIds.size).toBe(0);
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(1));
  });

  it("recovers an acknowledged idle stream without requiring another committed event", async () => {
    const iterator = { next: vi.fn() };
    const h = mount(null, true, true, () => Promise.resolve(iterator));
    await connected();
    await waitFor(() => expect(h.result.current.chat.subscriptionHealth?.state).toBe("connected"));
    emit("idle", 7);
    vi.useFakeTimers();
    act(() => transport.streams[0].onError());
    expect(h.result.current.chat.subscriptionHealth?.state).toBe("recovering");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(transport.streams).toHaveLength(2);
    expect(h.subscribe.mock.calls[1][0]).toEqual({ sessionId: "a", afterSeq: 7 });
    expect(h.result.current.chat.subscriptionHealth).toEqual({
      sessionId: "a",
      state: "connected",
    });
    expect(h.result.current.chat.committedCommandIds.size).toBe(0);
    expect(h.result.current.flat?.[0].status).toBe("connecting");
    act(() => transport.streams[1].onFinish());
    expect(h.result.current.chat.subscriptionHealth?.state).toBe("recovering");
  });

  it("ignores an old subscription acknowledgement after another session has failed", async () => {
    let resolveOld!: (value: { next: ReturnType<typeof vi.fn> }) => void;
    const old = new Promise<{ next: ReturnType<typeof vi.fn> }>((resolve) => {
      resolveOld = resolve;
    });
    const h = mount(null, true, true, (input) =>
      (input as { sessionId: string }).sessionId === "a" ? old : Promise.resolve({ next: vi.fn() }),
    );
    await connected();
    h.rerender({ id: "b" });
    await connected(2);
    await waitFor(() => expect(h.result.current.chat.subscriptionHealth?.state).toBe("connected"));
    act(() => transport.streams[1].onError());
    await act(async () => {
      resolveOld({ next: vi.fn() });
      await old;
    });
    expect(h.result.current.chat.subscriptionHealth).toEqual({
      sessionId: "b",
      state: "recovering",
      reason: "error",
    });
  });

  it("does not acknowledge a malformed iterator or keep a closed stream connected", async () => {
    const h = mount(null, true, true, () => Promise.resolve({}));
    await connected();
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.result.current.chat.subscriptionHealth).toBeNull();
    act(() => transport.streams[0].onFinish());
    expect(h.result.current.chat.subscriptionHealth).toEqual({
      sessionId: "a",
      state: "recovering",
      reason: "closed",
    });
  });

  it("does not carry one session's ephemeral recovery state or committed command set to another", async () => {
    const h = mount(null, true, true);
    await connected();
    act(() => {
      transport.streams[0].onEvent({
        sessionId: "a",
        seq: 1,
        kind: "acpUpdate",
        at,
        commandId: "cmd_first_session",
        acpUpdate: { sessionUpdate: "user_message", text: "first" },
      });
      transport.streams[0].onError();
    });
    h.rerender({ id: "b" });
    await connected(2);
    expect(h.result.current.chat.subscriptionHealth).toBeNull();
    expect(h.result.current.chat.committedCommandIds.size).toBe(0);
    act(() =>
      transport.streams[0].onEvent({
        sessionId: "a",
        seq: 2,
        kind: "status",
        status: "failed",
        at,
      }),
    );
    expect(h.result.current.chat.subscriptionHealth).toBeNull();
  });
});
