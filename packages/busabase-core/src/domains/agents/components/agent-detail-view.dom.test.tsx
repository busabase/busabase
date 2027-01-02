// @vitest-environment jsdom

import type { AcpAttachment, AcpBlock, AcpResourceContext, AcpUsage } from "@acp-ui/core/reduce";
import type { AcpConversationProps } from "@acp-ui/web/transcript";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  createAgentPromptEnvelope,
  createPromptResourceContext,
} from "busabase-contract/domains/agents/prompt-context";
import type { AgentConnectionVO, AgentSessionVO } from "busabase-contract/domains/agents/types";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { AgentIntegrationProvider } from "../../dashboard/agent-integration-context";
import {
  type FolderScope,
  FolderScopeContext,
} from "../../dashboard/components/folder-mode-router";
import { AGENT_CHAT_TAB_TYPE } from "../../dashboard/components/side-panel-sources";
import { SubmitPermissionProvider } from "../../dashboard/components/split-submit-button";
import type { LoadedNode } from "../../dashboard/node-detail-registry";
import { getSidePanelTab } from "../../dashboard/side-panel-registry";
import { useCurrentNodeStore } from "../../dashboard/store/current-node-store";
import { AgentModelScopeProvider } from "../agent-model-scope-context";
import { agentModelCatalogScope, useAgentModelListStore } from "../store/agent-model-list-store";

/**
 * "End this agent conversation" — the one affordance that releases a spawned
 * agent process without deleting the transcript.
 *
 * The ACP transport is stubbed out (`useAgentSession`): what is under test is
 * who is offered the control, which session it names, and how the server's
 * "there is no live process behind this id" reply reads to the user — none of
 * which involve a real agent.
 */

/**
 * jsdom ships neither `ResizeObserver` (the transcript's auto-scroll observes
 * its viewport) nor the Pointer Capture API (Radix menus call it while
 * opening). Both are browser plumbing this test has no opinion about.
 */
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const historyActions = vi.hoisted(() => ({ copy: vi.fn(), expand: vi.fn() }));

const agentSession = vi.hoisted(() => ({
  blocks: [] as AcpBlock[],
  title: null,
  usage: null as AcpUsage | null,
  sending: false,
  committedCommandIds: new Set<string>(),
  subscriptionHealth: null as null | { sessionId: string; state: "connected" | "recovering" },
  answerPermission: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("../hooks/use-agent-session", () => ({
  useAgentSession: () => agentSession,
}));

vi.mock("@acp-ui/web/composer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@acp-ui/web/composer")>()),
  AcpComposer: ({
    disabled,
    holdSend,
    initialText,
    onUnsent,
    footerControls,
    modelControls,
    permissionControls,
    headerControls,
    labels,
    onSend,
    onStop,
    sending,
    addContextAction,
    workspaceSkills,
    onWorkspaceSkillSelected,
    onResourceContextChange,
    hasAdditionalContent,
  }: {
    disabled?: boolean;
    holdSend?: boolean;
    initialText?: string;
    onUnsent?: (text: string) => void;
    footerControls?: ReactNode;
    modelControls?: ReactNode;
    permissionControls?: ReactNode;
    headerControls?: ReactNode;
    labels?: { stopPrompt?: string };
    onSend: (
      text: string,
      attachments?: AcpAttachment[],
      resourceContext?: AcpResourceContext[],
    ) => void | Promise<void>;
    onStop?: () => void;
    sending?: boolean;
    addContextAction?: { label: string; added: boolean; onSelect: () => void };
    workspaceSkills?: ReadonlyArray<{ nodeId: string; name: string; description: string }>;
    onWorkspaceSkillSelected?: (skill: {
      nodeId: string;
      name: string;
      description: string;
    }) => void;
    onResourceContextChange?: (contexts: AcpResourceContext[]) => void;
    hasAdditionalContent?: boolean;
  }) => {
    const canStop = sending && onStop;
    const field = useRef<HTMLTextAreaElement>(null);
    const unsent = useRef(onUnsent);
    unsent.current = onUnsent;
    useEffect(() => {
      const textarea = field.current;
      return () => unsent.current?.(textarea?.value ?? "");
    }, []);
    const [resourceContext, setResourceContext] = useState<AcpResourceContext[]>([]);
    const stageResourceContext = (contexts: AcpResourceContext[]) => {
      setResourceContext(contexts);
      onResourceContextChange?.(contexts);
    };
    return (
      <div
        data-testid="composer"
        data-has-additional-content={String(Boolean(hasAdditionalContent))}
      >
        <div data-testid="composer-header">{headerControls}</div>
        <textarea aria-label="Message" defaultValue={initialText} disabled={disabled} ref={field} />
        <button
          disabled={disabled}
          onClick={() => stageResourceContext([promptResourceContext()])}
          type="button"
        >
          Stage prompt resource
        </button>
        {resourceContext.length ? (
          <button disabled={disabled} onClick={() => stageResourceContext([])} type="button">
            Clear prompt resource
          </button>
        ) : null}
        {addContextAction ? (
          <button
            data-testid="composer-context-action"
            disabled={disabled || addContextAction.added}
            onClick={addContextAction.onSelect}
            type="button"
          >
            {addContextAction.label}
          </button>
        ) : null}
        <div data-testid="composer-workspace-skills">
          {(workspaceSkills ?? []).map((skill) => (
            <button
              key={skill.nodeId}
              onClick={() => onWorkspaceSkillSelected?.(skill)}
              type="button"
            >
              {`Pick skill: ${skill.name}`}
            </button>
          ))}
        </div>
        <button
          aria-label={canStop ? (labels?.stopPrompt ?? "Stop") : undefined}
          disabled={canStop ? false : disabled || holdSend}
          onClick={
            canStop
              ? onStop
              : () => {
                  void Promise.resolve(
                    resourceContext.length
                      ? onSend("Next question", undefined, resourceContext)
                      : onSend("Next question"),
                  )
                    .then(() => stageResourceContext([]))
                    .catch(() => undefined);
                }
          }
          type="button"
        >
          {canStop ? "Stop" : "Send test prompt"}
        </button>
        <div data-testid="composer-footer">{footerControls}</div>
        <div data-testid="composer-permission-controls">{permissionControls}</div>
        <div data-testid="composer-model-controls">{modelControls}</div>
      </div>
    );
  },
}));

vi.mock("@acp-ui/web/transcript", async (importOriginal) => {
  const original = await importOriginal<typeof import("@acp-ui/web/transcript")>();
  return {
    ...original,
    AcpConversation: ({ activity, blocks, slots, onAnswerPermission }: AcpConversationProps) => {
      const Permission = slots?.Permission ?? original.AcpPermissionView;
      return (
        <div data-testid="conversation">
          {activity}
          <button type="button" onClick={historyActions.copy}>
            Copy transcript
          </button>
          <button type="button" onClick={historyActions.expand}>
            Expand process
          </button>
          {blocks.map((block) =>
            block.kind === "permission" ? (
              <Permission
                key={block.id}
                block={block}
                onAnswer={(optionId) => onAnswerPermission(block, optionId)}
              />
            ) : block.kind === "message" && block.role === "user" ? (
              <p key={block.id}>{block.text}</p>
            ) : null,
          )}
        </div>
      );
    },
  };
});

/**
 * `ModelSelectorRow` renders kui's Radix menu under the hood, which has
 * its own dedicated test file (`model-selector-row.dom.test.tsx`). Mocked
 * here down to the facts these tests care about — which `modelOption` the
 * view handed it, and whether it was told to disable the picker — so a
 * regression in *which session's model* reaches the footer slot, or in
 * *when the picker is allowed to be touched*, cannot hide behind an
 * unrelated Radix rendering failure.
 */
vi.mock("./model-selector-row", () => ({
  ModelSelectorRow: ({
    modelOption,
    thinkingOption,
    contextUsage,
    disabled,
  }: {
    modelOption: { name: string } | null;
    thinkingOption?: { name: string } | null;
    contextUsage?: AcpUsage | null;
    disabled?: boolean;
  }) => (
    <span
      data-testid="model-selector-row"
      data-disabled={disabled ? "true" : "false"}
      data-model={modelOption?.name ?? ""}
      data-thinking={thinkingOption?.name ?? ""}
      data-context-usage={contextUsage ? JSON.stringify(contextUsage) : ""}
    >
      {modelOption?.name}
    </span>
  ),
}));

const { AgentDetailView } = await import("./agent-detail-view");
const { setAgentSessionPane } = await import("../hooks/use-agent-session-pane");
// Registers the side-panel tab the workbench renders (loads the view on first use).
await import("../../dashboard/components/agent-chat-side-panel");

const SESSION: AgentSessionVO = {
  id: "sess-1",
  title: null,
  slug: "test-agent",
  agentName: "Test Agent",
  transport: "local-subprocess",
  status: "idle",
  createdAt: "2026-09-13T00:00:00.000Z",
  lastActivityAt: "2026-09-13T00:00:00.000Z",
  error: null,
  modelOption: null,
};

const promptResourceContext = () =>
  createPromptResourceContext(
    createAgentPromptEnvelope({
      scenario: { id: "find-records", title: "Find matching records" },
      target: { nodeId: "nod_prompt_target", nodeName: "Prompt target", nodeType: "base" },
      source: { origin: window.location.origin, edition: "cloud", spaceId: "org_stable_workspace" },
      segments: [
        { kind: "target", text: "Target: Prompt target (nod_prompt_target)." },
        { kind: "task", text: "Find matching records and preserve the complete snapshot. 中文。" },
      ],
    }),
    "prompt-insertion-1",
  );

const renameSession = vi.fn(async (_input: { sessionId: string; title: string }) => SESSION);

const stubOrpc = (
  getItems: () => AgentSessionVO[],
  close: ReturnType<typeof vi.fn>,
  create: ReturnType<typeof vi.fn>,
  prompt: ReturnType<typeof vi.fn>,
  listPage?: (cursor?: string) => Promise<{ items: AgentSessionVO[]; nextCursor: string | null }>,
  cancel: ReturnType<typeof vi.fn> = vi.fn(async () => ({ ok: true })),
  listConnections?: () => Promise<AgentConnectionVO[]>,
  listSkillNodes: () => Promise<
    Array<{ id: string; name: string; description?: string }>
  > = async () => [],
) =>
  ({
    nodes: {
      list: {
        queryOptions: () => ({
          queryKey: ["nodes", "list", "skill"],
          queryFn: listSkillNodes,
        }),
      },
    },
    agents: {
      connections: {
        list: {
          queryOptions: () => ({
            queryKey: ["agents", "connections"],
            queryFn:
              listConnections ??
              (async () =>
                getItems().map((session) => ({
                  slug: session.slug,
                  agentName: session.agentName,
                  transport: session.transport,
                  connected: true,
                  latest: session,
                  sessionCount: 1,
                  ownedByCurrentUser: true,
                }))),
          }),
        },
      },
      sessions: {
        listPaged: {
          infiniteOptions: () => ({
            queryKey: ["agents", "sessions", "listPaged"],
            queryFn: ({ pageParam }: { pageParam?: string }) =>
              listPage ? listPage(pageParam) : { items: getItems(), nextCursor: null },
            initialPageParam: undefined,
            getNextPageParam: (page: { nextCursor: string | null }) => page.nextCursor ?? undefined,
          }),
        },
        list: { queryKey: () => ["agents", "sessions", "list"] },
        create: { mutationOptions: () => ({ mutationFn: create }) },
        prompt: { call: prompt },
        cancel: { call: cancel },
        setConfigOption: {
          mutationOptions: () => ({ mutationFn: async () => getItems()[0] }),
        },
        close: { mutationOptions: () => ({ mutationFn: close }) },
        rename: { mutationOptions: () => ({ mutationFn: renameSession }) },
      },
    },
  }) as unknown as BusabaseQueryUtils;

function renderView(options: {
  sessions?: AgentSessionVO[] | (() => AgentSessionVO[]);
  close?: ReturnType<typeof vi.fn>;
  create?: ReturnType<typeof vi.fn>;
  prompt?: ReturnType<typeof vi.fn>;
  cancel?: ReturnType<typeof vi.fn>;
  listPage?: (cursor?: string) => Promise<{ items: AgentSessionVO[]; nextCursor: string | null }>;
  permissionLevel?: ApiKeyPermissionLevel;
  compactSessionNavigation?: boolean;
  contextNode?: LoadedNode | null;
  locale?: string;
  targetSpaceId?: string;
  actorId?: string;
  workspaceKey?: string;
  agentSlug?: string;
  listConnections?: () => Promise<AgentConnectionVO[]>;
  listSkillNodes?: () => Promise<Array<{ id: string; name: string; description?: string }>>;
  initialSessionId?: string;
  onSessionChange?: (sessionId: string) => void;
  /** Folder mode: the folder the workbench is narrowed to. */
  folderScope?: FolderScope | null;
  /** Render through the side panel's registered agent-chat tab instead. */
  asSidePanelTab?: boolean;
}) {
  const close = options.close ?? vi.fn(async () => ({ ok: true }));
  const cancel = options.cancel ?? vi.fn(async () => ({ ok: true }));
  const sessions = options.sessions;
  const getItems = typeof sessions === "function" ? sessions : () => sessions ?? [SESSION];
  const create =
    options.create ?? vi.fn(async (_input: { slug: string }) => getItems()[0] as AgentSessionVO);
  const prompt = options.prompt ?? vi.fn(async () => ({ accepted: true }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrap = (children: ReactNode) =>
    options.permissionLevel ? (
      <SubmitPermissionProvider permissionLevel={options.permissionLevel}>
        {children}
      </SubmitPermissionProvider>
    ) : (
      children
    );
  const withScope = (children: ReactNode) =>
    options.actorId || options.workspaceKey ? (
      <AgentModelScopeProvider
        actorId={options.actorId}
        workspaceKey={options.workspaceKey ?? "local"}
      >
        {children}
      </AgentModelScopeProvider>
    ) : (
      children
    );
  const view = () => {
    // A fresh stub per render, as before the side-panel option existed.
    const orpc = stubOrpc(
      getItems,
      close,
      create,
      prompt,
      options.listPage,
      cancel,
      options.listConnections,
      options.listSkillNodes,
    );
    return withScope(
      <QueryClientProvider client={client}>
        <CoreI18nProvider locale={options.locale}>
          <AgentIntegrationProvider
            agentIntegration={{ edition: "cloud", targetSpaceId: options.targetSpaceId }}
          >
            <FolderScopeContext.Provider value={options.folderScope ?? null}>
              {wrap(
                options.asSidePanelTab ? (
                  <SidePanelAgentTab agentSlug={options.agentSlug ?? "test-agent"} orpc={orpc} />
                ) : (
                  <AgentDetailView
                    agentSlug={options.agentSlug ?? "test-agent"}
                    compactSessionNavigation={options.compactSessionNavigation}
                    contextNode={options.contextNode}
                    initialSessionId={options.initialSessionId}
                    onBack={() => {}}
                    onSessionChange={options.onSessionChange}
                    orpc={orpc}
                  />
                ),
              )}
            </FolderScopeContext.Provider>
          </AgentIntegrationProvider>
        </CoreI18nProvider>
      </QueryClientProvider>,
    );
  };
  const result = render(view());
  return { client, close, create, prompt, cancel, rerender: () => result.rerender(view()) };
}

/** The side panel's registered agent-chat tab, as `SidePanel` renders it. */
function SidePanelAgentTab({ agentSlug, orpc }: { agentSlug: string; orpc: BusabaseQueryUtils }) {
  const render = getSidePanelTab(AGENT_CHAT_TAB_TYPE);
  if (!render) throw new Error("agent-chat side panel tab is not registered");
  return <>{render({ orpc, payload: { agentSlug } })}</>;
}

/** Click the header's session title; answers the rows it opens, newest first. */
const openSessionList = async () => {
  fireEvent.click(await screen.findByTestId("agent-session-switcher"));
  return screen.findAllByTestId("agent-session-item");
};

const switchToSession = async (index: number) => {
  const rows = await openSessionList();
  fireEvent.click(rows[index] as HTMLElement);
  await waitFor(() => expect(screen.queryByTestId("agent-session-item")).toBeNull());
};

/** Radix opens its menu on pointerdown, which jsdom does not synthesize from a click. */
const openSessionActions = async () => {
  const trigger = await screen.findByRole("button", { name: "Session actions" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByRole("menuitem", { name: /End session/ });
};

describe("AgentDetailView — end session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentSession.blocks = [];
    agentSession.sending = false;
    agentSession.cancel = vi.fn();
  });
  afterEach(cleanup);

  it("ends the session the user is looking at, and says the transcript survives", async () => {
    const { close } = renderView({});

    fireEvent.click(await openSessionActions());

    // The promise the dialog has to make before anyone will press the button.
    expect(await screen.findByText(/End this conversation\?/)).toBeTruthy();
    // Names the agent, and promises the transcript survives — the two things
    // that decide whether anyone is willing to press the button.
    expect(screen.getByText(/Stop Test Agent .* stays here to read/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "End session" }));

    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(close.mock.calls[0]?.[0]).toEqual({ sessionId: "sess-1" });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("warns that ending interrupts a reply in flight", async () => {
    renderView({ sessions: [{ ...SESSION, status: "busy" }] });

    fireEvent.click(await openSessionActions());

    expect(await screen.findByText(/replying right now/)).toBeTruthy();
  });

  it("renders active status in the conversation instead of the header", async () => {
    renderView({ sessions: [{ ...SESSION, status: "busy" }] });

    const conversation = await screen.findByTestId("conversation");
    const indicator = screen.getByTestId("agent-activity-indicator");
    expect(conversation.contains(indicator)).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("replying…");
    expect(
      screen.getByTestId("agent-detail-view").querySelector("header [role='status']"),
    ).toBeNull();
  });

  it("keeps idle status out of the conversation", async () => {
    renderView({});

    await screen.findByTestId("conversation");
    expect(screen.queryByTestId("agent-activity-indicator")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows starting status as soon as an idle session begins sending", async () => {
    agentSession.sending = true;
    renderView({});

    await screen.findByTestId("conversation");
    expect(screen.getByRole("status").textContent).toContain("starting…");
  });

  it("keeps concurrent pending turns scoped to their own sessions", async () => {
    const sessionA = { ...SESSION, id: "sess-a" };
    const sessionB = {
      ...SESSION,
      id: "sess-b",
      createdAt: "2026-09-12T00:00:00.000Z",
      lastActivityAt: "2026-09-12T00:00:00.000Z",
    };
    const releases = new Map<string, (value: { accepted: true }) => void>();
    const prompt = vi.fn(
      ({ sessionId }: { sessionId: string }) =>
        new Promise<{ accepted: true }>((resolve) => releases.set(sessionId, resolve)),
    );
    renderView({ sessions: [sessionA, sessionB], prompt });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    expect(await screen.findByRole("button", { name: "Stop response" })).toBeTruthy();

    await switchToSession(1);
    const sessionBSend = await screen.findByRole("button", { name: "Send test prompt" });
    expect((sessionBSend as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(sessionBSend);
    expect(prompt.mock.calls.map(([input]) => input.sessionId)).toEqual(["sess-a", "sess-b"]);
    expect(await screen.findByRole("button", { name: "Stop response" })).toBeTruthy();

    releases.get("sess-a")?.({ accepted: true });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Stop response" })).toBeTruthy();
    });

    await switchToSession(0);
    const sessionASend = await screen.findByRole("button", { name: "Send test prompt" });
    expect((sessionASend as HTMLButtonElement).disabled).toBe(false);

    await switchToSession(1);
    expect(await screen.findByRole("button", { name: "Stop response" })).toBeTruthy();

    releases.get("sess-b")?.({ accepted: true });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send test prompt" })).toBeTruthy();
    });
  });

  it("shows a prompt failure only in the session that produced it", async () => {
    const sessionA = { ...SESSION, id: "sess-a" };
    const sessionB = {
      ...SESSION,
      id: "sess-b",
      createdAt: "2026-09-12T00:00:00.000Z",
      lastActivityAt: "2026-09-12T00:00:00.000Z",
    };
    let rejectSessionA: ((error: Error) => void) | undefined;
    const prompt = vi.fn(
      () =>
        new Promise<{ accepted: true }>((_resolve, reject) => {
          rejectSessionA = reject;
        }),
    );
    renderView({ sessions: [sessionA, sessionB], prompt });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    await switchToSession(1);
    rejectSessionA?.(new Error("Session A lost its connection"));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send test prompt" })).toBeTruthy();
    });
    expect(screen.queryByRole("alert")).toBeNull();

    await switchToSession(0);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Session A lost its connection",
    );
  });

  it("shows the real archived-agent reason returned by the prompt API", async () => {
    const message = "This agent is archived. Restore it from Space Settings to use it again.";
    const prompt = vi.fn(async () => ({
      accepted: false as const,
      sessionId: SESSION.id,
      status: "failed" as const,
      promptRecorded: false,
      message,
    }));
    renderView({ locale: "zh-CN", prompt });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));

    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(screen.queryByText("无法继续此会话。")).toBeNull();
  });

  it("retracts an ambiguous send error when subscribed status proves the turn was accepted", async () => {
    const prompt = vi.fn(async () => {
      throw new Error("Gateway Timeout");
    });
    const { client } = renderView({ prompt });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Gateway Timeout");

    client.setQueriesData(
      { queryKey: ["agents", "sessions", "listPaged"] },
      {
        pages: [{ items: [{ ...SESSION, status: "busy" }], nextCursor: null }],
        pageParams: [undefined],
      },
    );

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("status").textContent).toContain("replying…");
  });

  it("offers Stop in the compact side panel while the first prompt is still connecting", async () => {
    agentSession.sending = true;
    renderView({
      compactSessionNavigation: true,
      sessions: [{ ...SESSION, status: "connecting" }],
    });

    const stop = await screen.findByRole("button", { name: "Stop response" });
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(stop);
    expect(agentSession.cancel).toHaveBeenCalledTimes(1);
  });

  it("offers Stop for a restored busy session without local sending state", async () => {
    renderView({ sessions: [{ ...SESSION, status: "busy" }] });

    const stop = await screen.findByRole("button", { name: "Stop response" });
    fireEvent.click(stop);
    expect(agentSession.cancel).toHaveBeenCalledTimes(1);
  });

  it("shows connecting status in the conversation", async () => {
    renderView({ sessions: [{ ...SESSION, status: "connecting" }] });

    await screen.findByTestId("conversation");
    expect(screen.getByRole("status").textContent).toContain("connecting…");
  });

  it("removes the activity indicator when assistant content starts", async () => {
    agentSession.blocks = [
      { kind: "message", id: "user", role: "user", variant: "message", text: "Hi" },
      { kind: "message", id: "agent", role: "agent", variant: "message", text: "Hello" },
    ];
    renderView({ sessions: [{ ...SESSION, status: "busy" }] });

    await screen.findByTestId("conversation");
    expect(screen.queryByTestId("agent-activity-indicator")).toBeNull();
  });

  it.each([
    [
      "thought",
      { kind: "message", id: "thought", role: "agent", variant: "thought", text: "Thinking" },
    ],
    [
      "tool call",
      {
        kind: "tool_call",
        id: "tool",
        title: "Search",
        toolKind: null,
        status: "in_progress",
      },
    ],
    [
      "permission request",
      {
        kind: "permission",
        id: "permission",
        title: "Allow edit?",
        options: [],
        resolution: "pending",
      },
    ],
    ["session note", { kind: "note", id: "note", text: "Working" }],
  ] satisfies [string, AcpBlock][])(
    "treats the first %s block as real progress",
    async (_, block) => {
      agentSession.blocks = [
        { kind: "message", id: "user", role: "user", variant: "message", text: "Hi" },
        block,
      ];
      renderView({ sessions: [{ ...SESSION, status: "busy" }] });

      await screen.findByTestId("conversation");
      expect(screen.queryByTestId("agent-activity-indicator")).toBeNull();
    },
  );

  it("ignores earlier-turn progress through transcript reset and history reload", async () => {
    agentSession.blocks = [
      { kind: "message", id: "user-1", role: "user", variant: "message", text: "First" },
      { kind: "message", id: "agent-1", role: "agent", variant: "message", text: "Done" },
    ];
    const { rerender } = renderView({ prompt: vi.fn(() => new Promise(() => {})) });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    expect((await screen.findByRole("status")).textContent).toContain("starting…");

    agentSession.blocks = [];
    rerender();
    expect(screen.getByRole("status").textContent).toContain("starting…");

    agentSession.blocks = [
      { kind: "message", id: "user-1", role: "user", variant: "message", text: "First" },
      { kind: "message", id: "agent-1", role: "agent", variant: "message", text: "Done" },
    ];
    rerender();
    expect(screen.getByRole("status").textContent).toContain("starting…");

    agentSession.blocks = [
      ...agentSession.blocks,
      {
        kind: "message",
        id: "user-2",
        role: "user",
        variant: "message",
        text: "Next question",
      },
    ];
    rerender();
    expect(screen.getByRole("status").textContent).toContain("starting…");

    agentSession.blocks = [
      ...agentSession.blocks,
      { kind: "tool_call", id: "tool-2", title: "Search", toolKind: null, status: "in_progress" },
    ];
    rerender();
    expect(screen.queryByTestId("agent-activity-indicator")).toBeNull();
  });

  it("keeps current-turn tracking when an ended session continues in a new session", async () => {
    const ended = { ...SESSION, status: "ended" as const };
    const continued = { ...SESSION, id: "sess-2", status: "idle" as const };
    let sessions: AgentSessionVO[] = [ended];
    const create = vi.fn(async (_input: { slug: string }) => {
      sessions = [continued, ended];
      return continued;
    });
    const { rerender } = renderView({
      sessions: () => sessions,
      create,
      prompt: vi.fn(() => new Promise(() => {})),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(create.mock.calls[0]?.[0]).toEqual({ slug: "test-agent" }));
    expect((await screen.findByRole("status")).textContent).toContain("starting…");

    agentSession.blocks = [
      {
        kind: "message",
        id: "continued-user",
        role: "user",
        variant: "message",
        text: "Next question",
      },
      {
        kind: "message",
        id: "continued-agent",
        role: "agent",
        variant: "thought",
        text: "Starting",
      },
    ];
    rerender();

    expect(screen.queryByTestId("agent-activity-indicator")).toBeNull();
  });

  it("cancels the replacement session while preserving the original composer until acceptance", async () => {
    const ended = { ...SESSION, status: "ended" as const };
    const replacement = { ...SESSION, id: "sess-replacement", status: "idle" as const };
    let release: ((value: { accepted: true }) => void) | undefined;
    const prompt = vi.fn(
      () =>
        new Promise<{ accepted: true }>((resolve) => {
          release = resolve;
        }),
    );
    const { cancel } = renderView({
      sessions: [ended],
      create: vi.fn(async () => replacement),
      prompt,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Stop response" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith({ sessionId: "sess-replacement" }));
    expect(agentSession.cancel).not.toHaveBeenCalled();
    release?.({ accepted: true });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send test prompt" })).toBeTruthy(),
    );
  });

  it("keeps the original composer locked until its continuation is accepted", async () => {
    const ended = { ...SESSION, status: "ended" as const };
    const continued = { ...SESSION, id: "sess-2", status: "idle" as const };
    let created = false;
    let releaseSessionList: (() => void) | undefined;
    const sessionListGate = new Promise<void>((resolve) => {
      releaseSessionList = resolve;
    });
    let releasePrompt: ((value: { accepted: true }) => void) | undefined;
    const prompt = vi.fn(
      () =>
        new Promise<{ accepted: true }>((resolve) => {
          releasePrompt = resolve;
        }),
    );
    const create = vi.fn(async () => {
      created = true;
      return continued;
    });
    renderView({
      sessions: [ended],
      create,
      prompt,
      listPage: async () => {
        if (!created) return { items: [ended], nextCursor: null };
        await sessionListGate;
        return { items: [continued, ended], nextCursor: null };
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    // Creating a replacement must not unmount the draft before acceptance.
    // No session-list refetch is required to send to the known new session.
    expect(await screen.findByRole("button", { name: "Stop response" })).toBeTruthy();
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    releaseSessionList?.();
    expect(await screen.findByRole("button", { name: "Stop response" })).toBeTruthy();

    releasePrompt?.({ accepted: true });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send test prompt" })).toBeTruthy();
    });
  });

  it("shows the new session's model immediately, before the session list refetch resolves", async () => {
    const previousModel = {
      id: "model",
      name: "GPT-5",
      currentValue: "gpt-5",
      options: [{ value: "gpt-5", name: "GPT-5" }],
    };
    const newModel = {
      id: "model",
      name: "Claude Opus",
      currentValue: "opus",
      options: [{ value: "opus", name: "Claude Opus" }],
    };
    const previous = { ...SESSION, modelOption: previousModel };
    const created = { ...SESSION, id: "sess-2", modelOption: newModel };
    let releaseSessionList: (() => void) | undefined;
    const sessionListGate = new Promise<void>((resolve) => {
      releaseSessionList = resolve;
    });
    const create = vi.fn(async () => created);
    let calls = 0;
    renderView({
      sessions: [previous],
      create,
      listPage: async () => {
        calls += 1;
        // Only the refetch `onSuccess` triggers (the second call) is gated —
        // the initial mount load must resolve immediately, or nothing in
        // this view would ever render.
        if (calls > 1) await sessionListGate;
        return { items: calls > 1 ? [created, previous] : [previous], nextCursor: null };
      },
    });

    expect((await screen.findByTestId("model-selector-row")).textContent).toContain("GPT-5");

    fireEvent.click(await screen.findByRole("button", { name: "New session" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    // The list refetch triggered by `onSuccess` has not resolved yet — proof
    // that the new session's model came from the mutation response, not from
    // the invalidated query landing.
    expect(screen.getByTestId("model-selector-row").textContent).toContain("Claude Opus");

    releaseSessionList?.();
    await waitFor(() => expect(screen.getByTestId("model-selector-row")).toBeTruthy());
    expect(screen.getByTestId("model-selector-row").textContent).toContain("Claude Opus");
  });

  describe("opening a new session", () => {
    const created = { ...SESSION, id: "sess-2", status: "connecting" as const, title: null };
    const named = { ...SESSION, title: "Plan the launch" };
    const message = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    const openNew = async () =>
      fireEvent.click(await screen.findByRole("button", { name: "New session" }));

    it("keeps what is typed while the server is still creating it", async () => {
      let finish: (session: AgentSessionVO) => void = () => undefined;
      const onSessionChange = vi.fn();
      renderView({
        sessions: [named],
        create: vi.fn(
          () =>
            new Promise<AgentSessionVO>((resolve) => {
              finish = resolve;
            }),
        ),
        onSessionChange,
      });
      await screen.findByText("Plan the launch");
      fireEvent.change(message(), { target: { value: "for the old session" } });

      await openNew();
      // Already in the new one: its own title, its own empty field.
      expect(screen.queryByText("Plan the launch")).toBeNull();
      const field = message();
      expect(field.value).toBe("");
      fireEvent.change(field, { target: { value: "typed right away" } });

      await act(async () => finish(created));
      await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith("sess-2"));
      // The very same field, so the caret and staged files stay as well.
      expect(message()).toBe(field);
      expect(field.value).toBe("typed right away");

      await switchToSession(1);
      await waitFor(() => expect(message().value).toBe("for the old session"));
      await switchToSession(0);
      await waitFor(() => expect(message().value).toBe("typed right away"));
    });

    it("sends a message written before the session exists, once it does", async () => {
      let finish: (session: AgentSessionVO) => void = () => undefined;
      const prompt = vi.fn(async () => ({ accepted: true }));
      renderView({
        sessions: [named],
        create: vi.fn(
          () =>
            new Promise<AgentSessionVO>((resolve) => {
              finish = resolve;
            }),
        ),
        prompt,
      });
      await screen.findByText("Plan the launch");
      await openNew();
      fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
      // The field is empty by now, so the conversation has to show it.
      expect(await screen.findByText("Next question")).toBeTruthy();
      // Going elsewhere meanwhile neither loses it nor sends it there.
      await switchToSession(0);
      expect(screen.queryByText("Next question")).toBeNull();
      expect(prompt).not.toHaveBeenCalled();

      await act(async () => finish(created));
      await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
      expect(prompt).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "sess-2", text: "Next question" }),
      );
      expect(screen.getByText("Plan the launch")).toBeTruthy();
    });

    it("stays in it with the text when it could not be created, and tries again", async () => {
      const create = vi
        .fn<() => Promise<AgentSessionVO>>()
        .mockRejectedValueOnce(new Error("The agent is not answering"))
        .mockResolvedValueOnce(created);
      const onSessionChange = vi.fn();
      renderView({ sessions: [named], create, onSessionChange });
      await screen.findByText("Plan the launch");
      await openNew();
      expect((await screen.findByRole("alert")).textContent).toContain(
        "The agent is not answering",
      );
      const field = message();
      fireEvent.change(field, { target: { value: "still here" } });
      expect(screen.queryByText("Next question")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith("sess-2"));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(message()).toBe(field);
      expect(field.value).toBe("still here");
    });
  });

  it("shows only the created session's model when the previous session has no model", async () => {
    const otherAgentModel = {
      id: "model",
      name: "Claude Opus",
      currentValue: "opus",
      options: [{ value: "opus", name: "Claude Opus" }],
    };
    const created = { ...SESSION, id: "sess-2", modelOption: otherAgentModel };
    const create = vi.fn(async () => created);
    let items = [{ ...SESSION, modelOption: null } as AgentSessionVO];
    create.mockImplementation(async () => {
      items = [created, ...items];
      return created;
    });
    renderView({ sessions: () => items, create });

    expect(screen.queryByTestId("model-selector-row")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "New session" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    expect((await screen.findByTestId("model-selector-row")).textContent).toContain("Claude Opus");
  });

  it("eventually matches the authoritative list response once it resolves", async () => {
    const createdOptimistic = {
      id: "model",
      name: "Claude Opus",
      currentValue: "opus",
      options: [{ value: "opus", name: "Claude Opus" }],
    };
    // The server's own refetch can disagree with the create response (e.g. a
    // concurrent model-option change raced the creation) — the refetch must
    // win, not be shadowed by the optimistic seed.
    const createdAuthoritative = {
      ...createdOptimistic,
      currentValue: "sonnet",
      name: "Claude Sonnet",
    };
    const created = { ...SESSION, id: "sess-2", modelOption: createdOptimistic };
    const create = vi.fn(async () => created);
    let releaseSessionList: (() => void) | undefined;
    const sessionListGate = new Promise<void>((resolve) => {
      releaseSessionList = resolve;
    });
    let calls = 0;
    renderView({
      sessions: [SESSION],
      create,
      listPage: async () => {
        calls += 1;
        if (calls > 1) await sessionListGate;
        return calls > 1
          ? {
              items: [{ ...created, modelOption: createdAuthoritative }, SESSION],
              nextCursor: null,
            }
          : { items: [SESSION], nextCursor: null };
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "New session" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("model-selector-row").textContent).toContain("Claude Opus");

    releaseSessionList?.();
    await waitFor(() =>
      expect(screen.getByTestId("model-selector-row").textContent).toContain("Claude Sonnet"),
    );
  });

  it("restores the old session's own model after creating and selecting a new session", async () => {
    const oldModel = {
      id: "model",
      name: "GPT-5",
      currentValue: "gpt-5",
      options: [{ value: "gpt-5", name: "GPT-5" }],
    };
    const old = { ...SESSION, id: "sess-old", modelOption: oldModel };
    const newModel = {
      id: "model",
      name: "Claude Opus",
      currentValue: "opus",
      options: [{ value: "opus", name: "Claude Opus" }],
    };
    const created = { ...SESSION, id: "sess-2", modelOption: newModel };
    const create = vi.fn(async () => created);
    let items = [old];
    create.mockImplementation(async () => {
      items = [created, old];
      return created;
    });
    const onSessionChange = vi.fn();
    renderView({ sessions: () => items, create, onSessionChange });

    await switchToSession(0);
    expect((await screen.findByTestId("model-selector-row")).textContent).toContain("GPT-5");
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith("sess-old"));

    fireEvent.click(await screen.findByRole("button", { name: "New session" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    await waitFor(() =>
      expect(screen.getByTestId("model-selector-row").textContent).toContain("Claude Opus"),
    );
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith("sess-2"));
    await switchToSession(1);
    await waitFor(() =>
      expect(screen.getByTestId("model-selector-row").textContent).toContain("GPT-5"),
    );
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith("sess-old"));
  });

  it("keeps a newly requested session instead of saving a stale newest-session fallback", async () => {
    const latest = { ...SESSION, id: "sess-latest" };
    const older = { ...SESSION, id: "sess-older" };
    const requested = { ...SESSION, id: "sess-requested" };
    let release: ((page: { items: AgentSessionVO[]; nextCursor: null }) => void) | undefined;
    const listPage = vi
      .fn<() => Promise<{ items: AgentSessionVO[]; nextCursor: null }>>()
      .mockResolvedValueOnce({ items: [latest, older], nextCursor: null })
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
    const onSessionChange = vi.fn();
    const options = { listPage, initialSessionId: older.id, onSessionChange };
    const view = renderView(options);
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith(older.id));
    onSessionChange.mockClear();

    options.initialSessionId = requested.id;
    view.rerender();
    await waitFor(() => expect(release).toBeDefined());
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(onSessionChange).not.toHaveBeenCalled();

    await act(async () => {
      release?.({ items: [requested, latest, older], nextCursor: null });
    });
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith(requested.id));
    expect(onSessionChange).not.toHaveBeenCalledWith(latest.id);
  });

  it("loads older pages before showing or reporting the saved conversation", async () => {
    const older = { ...SESSION, id: "sess-older" };
    let release: ((page: { items: AgentSessionVO[]; nextCursor: null }) => void) | undefined;
    const listPage = vi.fn(async (cursor?: string) => {
      if (!cursor) return { items: [SESSION], nextCursor: "older-page" };
      return new Promise<{ items: AgentSessionVO[]; nextCursor: null }>((resolve) => {
        release = resolve;
      });
    });
    const onSessionChange = vi.fn();
    renderView({ listPage, initialSessionId: older.id, onSessionChange });

    await waitFor(() => expect(listPage).toHaveBeenCalledWith("older-page"));
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(onSessionChange).not.toHaveBeenCalled();
    await act(async () => release?.({ items: [older], nextCursor: null }));
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith(older.id));
    expect(await screen.findByTestId("conversation")).toBeTruthy();
    expect(onSessionChange).not.toHaveBeenCalledWith(SESSION.id);
  });

  it("stops paging after a recovery error and retries without substituting another session", async () => {
    const older = { ...SESSION, id: "sess-older" };
    let fail = true;
    const listPage = vi.fn(async (cursor?: string) => {
      if (!cursor) return { items: [SESSION], nextCursor: "older-page" };
      if (fail) throw new Error("History read failed");
      return { items: [older], nextCursor: null };
    });
    const onSessionChange = vi.fn();
    renderView({ listPage, initialSessionId: older.id, onSessionChange });

    expect(await screen.findByText("Couldn't load agent sessions")).toBeTruthy();
    expect(listPage).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(onSessionChange).not.toHaveBeenCalled();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onSessionChange).toHaveBeenLastCalledWith(older.id));
    expect(listPage).toHaveBeenCalledTimes(3);
  });

  it("offers recovery instead of another transcript when a saved session no longer exists", async () => {
    const onSessionChange = vi.fn();
    renderView({ initialSessionId: "missing-session", onSessionChange });

    expect(await screen.findByText("Couldn't load agent sessions")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Agents$/ })).toBeTruthy();
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(onSessionChange).not.toHaveBeenCalled();
  });

  it("reads a session that was already gone as an outcome, not a failure", async () => {
    const close = vi.fn(async () => {
      throw new Error("Unknown agent session: sess-1");
    });
    renderView({ close });

    fireEvent.click(await openSessionActions());
    fireEvent.click(screen.getByRole("button", { name: "End session" }));

    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalled();
    // The question is retracted either way — it has been answered.
    await waitFor(() => expect(screen.queryByText(/End this conversation\?/)).toBeNull());
  });

  it("surfaces a real failure with the server's own wording", async () => {
    const close = vi.fn(async () => {
      throw new Error("Agent is shutting down.");
    });
    renderView({ close });

    fireEvent.click(await openSessionActions());
    fireEvent.click(screen.getByRole("button", { name: "End session" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.any(String), {
        description: "Agent is shutting down.",
      }),
    );
  });

  it("offers nothing to end on a session that has already ended", async () => {
    renderView({ sessions: [{ ...SESSION, status: "ended" }] });

    await screen.findByTestId("agent-detail-view");
    expect(screen.queryByRole("button", { name: "Session actions" })).toBeNull();
  });

  it("hides the control from a member below write", async () => {
    renderView({ permissionLevel: "changeRequest" });

    await screen.findByTestId("agent-detail-view");
    expect(screen.queryByRole("button", { name: "Session actions" })).toBeNull();
  });

  it("names the agent and offers a way back in the side panel, which has no breadcrumb", async () => {
    renderView({ compactSessionNavigation: true });

    expect((await screen.findByTestId("agent-session-switcher")).textContent).toContain(
      "Test Agent",
    );
    expect(screen.getByRole("button", { name: "Agents" })).toBeTruthy();
    // A list kept open would be a third column between the node and the chat.
    await openSessionList();
    expect(screen.queryByRole("button", { name: "Keep the list on the left" })).toBeNull();
  });
});

describe("AgentDetailView — finding a session", () => {
  const named = (id: string, title: string | null, daysAgo: number): AgentSessionVO => {
    const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
    return { ...SESSION, id, title, createdAt: at, lastActivityAt: at };
  };
  const threeSessions = [
    { ...named("sess-a", "Weekly sales report", 0), status: "busy" as const },
    {
      ...named("sess-b", "Clean up duplicate customers", 1),
      status: "waiting_permission" as const,
    },
    named("sess-c", null, 9),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    agentSession.blocks = [];
    agentSession.sending = false;
    setAgentSessionPane({ pinned: false, width: 256 });
  });
  afterEach(cleanup);

  it("shows only the chat, with the session named in the header", async () => {
    renderView({ sessions: threeSessions });

    const switcher = await screen.findByTestId("agent-session-switcher");
    expect(switcher.textContent).toContain("Weekly sales report");
    // Another session needs a decision: said here, because its row is not visible.
    expect(within(switcher).getByRole("img", { name: "Waiting for you" })).toBeTruthy();
    expect(screen.queryByTestId("agent-session-pane")).toBeNull();
    expect(screen.queryByTestId("agent-session-item")).toBeNull();
  });

  it("groups sessions by day and says when an unnamed old one started", async () => {
    renderView({ sessions: threeSessions });

    const rows = await openSessionList();
    expect(screen.getByRole("region", { name: "Today" })).toContain(rows[0]);
    expect(screen.getByRole("region", { name: "Yesterday" })).toContain(rows[1]);
    expect(rows[2]?.textContent).toMatch(/Session of \w+/);
  });

  it("renames a session in place and keeps the new name while the list catches up", async () => {
    let release: (session: AgentSessionVO) => void = () => {};
    renameSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { client } = renderView({ sessions: threeSessions });

    await openSessionList();
    fireEvent.click(screen.getByRole("button", { name: "Rename: Weekly sales report" }));
    const field = screen.getByRole("textbox", { name: "Session name" });
    fireEvent.change(field, { target: { value: "  Q4 report  " } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(renameSession).toHaveBeenCalledOnce());
    expect(renameSession.mock.calls[0]?.[0]).toEqual({ sessionId: "sess-a", title: "Q4 report" });
    expect(screen.getByTestId("agent-session-switcher").textContent).toContain("Q4 report");

    // A poll that left before the save brings the old name back; it must not show.
    await act(async () => release({ ...SESSION, title: "Q4 report" }));
    await act(() => client.refetchQueries({ queryKey: ["agents", "sessions", "listPaged"] }));
    expect(screen.getByTestId("agent-session-switcher").textContent).toContain("Q4 report");
  });

  it("says so when a rename fails and shows the old name again", async () => {
    renameSession.mockRejectedValueOnce(new Error("This workspace is being restored."));
    renderView({ sessions: threeSessions });

    await openSessionList();
    fireEvent.click(screen.getByRole("button", { name: "Rename: Weekly sales report" }));
    const field = screen.getByRole("textbox", { name: "Session name" });
    fireEvent.change(field, { target: { value: "Q4 report" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't rename this session.", expect.anything()),
    );
    expect(screen.getByTestId("agent-session-switcher").textContent).toContain(
      "Weekly sales report",
    );
  });

  it("does not offer renaming to a member below write", async () => {
    renderView({ sessions: threeSessions, permissionLevel: "changeRequest" });

    await openSessionList();
    expect(screen.queryByRole("button", { name: /^Rename/ })).toBeNull();
  });

  it("keeps the list open on the left, resizable by keyboard, and remembers both", async () => {
    renderView({ sessions: threeSessions });

    await openSessionList();
    fireEvent.click(screen.getByRole("button", { name: "Keep the list on the left" }));
    const pane = await screen.findByTestId("agent-session-pane");
    expect(within(pane).getAllByTestId("agent-session-item")).toHaveLength(3);

    const separator = within(pane).getByRole("separator");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator.getAttribute("aria-valuenow")).toBe("272");
    fireEvent.keyDown(separator, { key: "End" });
    expect(separator.getAttribute("aria-valuenow")).toBe("420");
    expect(JSON.parse(localStorage.getItem("busabase.agents.sessionPane.v1") ?? "")).toEqual({
      pinned: true,
      width: 420,
    });

    cleanup();
    renderView({ sessions: threeSessions });
    fireEvent.click(await screen.findByRole("button", { name: "Hide the list" }));
    await waitFor(() => expect(screen.queryByTestId("agent-session-pane")).toBeNull());
  });
});

describe("AgentDetailView — node context chip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentSession.blocks = [];
    agentSession.sending = false;
  });
  afterEach(cleanup);

  const node: LoadedNode = { id: "nod_visits", type: "base", name: "Visits", slug: "visits" };

  it("dispatches an explicit node reference without route-dependent text on a customized address", async () => {
    window.history.replaceState({}, "", "/dashboard/custom-workspace-slug/base/visits");
    try {
      const { prompt } = renderView({ contextNode: node, targetSpaceId: "org_stable_workspace" });
      fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
      await waitFor(() => expect(prompt).toHaveBeenCalled());
      expect(prompt.mock.calls[0]?.[0]).toEqual({
        sessionId: SESSION.id,
        text: "Next question",
        contextReferences: [{ nodeId: "nod_visits" }],
      });
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("lands the chip inside the composer's header slot, not as a sibling before it", async () => {
    renderView({ contextNode: node });

    await screen.findByTestId("agent-detail-view");
    const header = screen.getByTestId("composer-header");
    const group = within(header).getByRole("group", {
      name: "Your message will include this page as a reference.",
    });
    expect(group.title).toBe("Your message will include this page as a reference.");
    expect(header.textContent).toContain("Visits");
    expect(header.textContent).not.toContain("Context");
    expect(within(group).getByRole("button", { name: "Don't send this as context" })).toBeTruthy();
    expect((screen.getByTestId("composer-context-action") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "Send test prompt" })).toBeTruthy();
  });

  it("preserves the full node name and reference when the chip label is long", async () => {
    const longName = "Visits and follow-up appointments for every regional clinic this quarter";
    const { prompt } = renderView({ contextNode: { ...node, name: longName } });

    const header = await screen.findByTestId("composer-header");
    expect(within(header).getByText(longName)).toBeTruthy();
    expect(within(header).getByTitle(longName)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([{ nodeId: node.id }]);
  });

  it("keeps the chip's remove control focusable and clickable without a hover gesture", async () => {
    // Check focus and dismissal here; hover/touch CSS needs a real browser.
    const { prompt } = renderView({ contextNode: node });
    const remove = await screen.findByRole("button", { name: "Don't send this as context" });

    remove.focus();
    expect(document.activeElement).toBe(remove);

    fireEvent.click(remove);
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    expect(prompt.mock.calls[0]?.[0].contextReferences).toBeUndefined();
  });

  it("renders no chip when there is no context node", async () => {
    const { prompt } = renderView({});

    await screen.findByTestId("agent-detail-view");
    expect(screen.getByTestId("composer-header").textContent).toBe("");
    expect(screen.queryByTestId("composer-context-action")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({ text: "Next question" });
    expect(prompt.mock.calls[0]?.[0].contextReferences).toBeUndefined();
  });

  it("sends only visible references and permits restoring the removed page", async () => {
    const { prompt } = renderView({ contextNode: node });
    fireEvent.click(await screen.findByRole("button", { name: "Don't send this as context" }));
    expect(screen.getByTestId("composer-header").textContent).toBe("");
    expect((screen.getByTestId("composer-context-action") as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toEqual({ sessionId: SESSION.id, text: "Next question" });
    fireEvent.click(screen.getByRole("button", { name: "Reference current page" }));
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1]?.[0].contextReferences).toEqual([{ nodeId: node.id }]);
  });

  it("preserves the current page chip and sends its reference with an inserted prompt", async () => {
    const { prompt } = renderView({ contextNode: node });
    fireEvent.click(await screen.findByRole("button", { name: "Stage prompt resource" }));

    expect(within(screen.getByTestId("composer-header")).getByText("Visits")).toBeTruthy();
    expect(screen.getByTestId("composer").dataset.hasAdditionalContent).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toEqual({
      sessionId: SESSION.id,
      text: "Next question",
      contextReferences: [{ nodeId: node.id }],
      resourceContext: [promptResourceContext()],
    });
  });

  it("keeps a deliberately dismissed page out of an inserted prompt until the user restores it", async () => {
    const { prompt } = renderView({ contextNode: node });
    fireEvent.click(await screen.findByRole("button", { name: "Don't send this as context" }));
    fireEvent.click(screen.getByRole("button", { name: "Stage prompt resource" }));
    expect(screen.getByTestId("composer-header").textContent).toBe("");
    expect((screen.getByTestId("composer-context-action") as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toEqual({
      sessionId: SESSION.id,
      text: "Next question",
      resourceContext: [promptResourceContext()],
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Clear prompt resource" })).toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Stage prompt resource" }));
    fireEvent.click(screen.getByRole("button", { name: "Reference current page" }));
    expect(within(screen.getByTestId("composer-header")).getByText("Visits")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear prompt resource" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1]?.[0]).toMatchObject({
      contextReferences: [{ nodeId: node.id }],
      resourceContext: [promptResourceContext()],
    });
  });

  it("dismisses references per session and initializes new sessions from the current page", async () => {
    const sessions = [SESSION, { ...SESSION, id: "sess-2", createdAt: "2026-09-12T00:00:00.000Z" }];
    const { prompt } = renderView({ contextNode: node, sessions });
    fireEvent.click(await screen.findByRole("button", { name: "Don't send this as context" }));
    await switchToSession(1);
    expect(screen.getByTestId("composer-header").textContent).toContain("Visits");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "sess-2",
      contextReferences: [{ nodeId: node.id }],
    });
    await switchToSession(0);
    expect(screen.getByTestId("composer-header").textContent).not.toContain("Visits");
    expect(screen.getByRole("button", { name: "Reference current page" })).toBeTruthy();
  });

  it("removing the chip clears it from the header slot without affecting the rest of the composer", async () => {
    const { prompt } = renderView({ contextNode: node });

    await screen.findByTestId("agent-detail-view");
    const header = screen.getByTestId("composer-header");
    expect(header.textContent).toContain("Visits");

    fireEvent.click(screen.getByRole("button", { name: "Don't send this as context" }));

    expect(header.textContent).not.toContain("Visits");
    expect(screen.getByRole("button", { name: "Reference current page" })).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({ text: "Next question" });
    expect(prompt.mock.calls[0]?.[0].contextReferences).toBeUndefined();
  });
});

describe("AgentDetailView — workspace Skills in the composer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentSession.blocks = [];
    agentSession.sending = false;
  });
  afterEach(cleanup);

  const skillNode = { id: "nod_weekly_report", name: "weekly-report", description: "Draft it" };

  it("passes discovered skill nodes to the composer as workspaceSkills", async () => {
    renderView({ listSkillNodes: async () => [skillNode] });

    expect(await screen.findByRole("button", { name: "Pick skill: weekly-report" })).toBeTruthy();
  });

  it("sends a picked skill as an invocation context reference, tagged apart from a page reference", async () => {
    const node: LoadedNode = { id: "nod_visits", type: "base", name: "Visits", slug: "visits" };
    const { prompt } = renderView({ contextNode: node, listSkillNodes: async () => [skillNode] });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([
      { nodeId: "nod_visits" },
      { nodeId: "nod_weekly_report", kind: "invocation" },
    ]);
  });

  it("adds prompt resources alongside the current page and picked skill invocations", async () => {
    const node: LoadedNode = { id: "nod_visits", type: "base", name: "Visits", slug: "visits" };
    const { prompt } = renderView({
      contextNode: node,
      targetSpaceId: "org_stable_workspace",
      listSkillNodes: async () => [skillNode],
    });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    expect(screen.getByTestId("composer-header").textContent).toContain("Visits");
    fireEvent.click(screen.getByRole("button", { name: "Stage prompt resource" }));

    const header = screen.getByTestId("composer-header");
    expect(within(header).getByText("Visits")).toBeTruthy();
    expect(within(header).getByText("weekly-report")).toBeTruthy();
    expect((screen.getByTestId("composer-context-action") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId("composer").dataset.hasAdditionalContent).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toEqual({
      sessionId: SESSION.id,
      text: "Next question",
      resourceContext: [promptResourceContext()],
      contextReferences: [{ nodeId: node.id }, { nodeId: skillNode.id, kind: "invocation" }],
    });
    await waitFor(() => expect(within(header).queryByText("weekly-report")).toBeNull());
  });

  it("keeps the current page and explicitly picked skills when prompt resources are cleared", async () => {
    const node: LoadedNode = { id: "nod_visits", type: "base", name: "Visits", slug: "visits" };
    const { prompt } = renderView({ contextNode: node, listSkillNodes: async () => [skillNode] });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    fireEvent.click(screen.getByRole("button", { name: "Stage prompt resource" }));
    const header = screen.getByTestId("composer-header");
    expect(within(header).getByText("Visits")).toBeTruthy();
    expect(within(header).getByText("weekly-report")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear prompt resource" }));

    expect(within(header).getByText("Visits")).toBeTruthy();
    expect(within(header).getByText("weekly-report")).toBeTruthy();
    expect(screen.getByTestId("composer-context-action")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toEqual({
      sessionId: SESSION.id,
      text: "Next question",
      contextReferences: [{ nodeId: node.id }, { nodeId: skillNode.id, kind: "invocation" }],
    });
  });

  it("retains picked skill invocations and the complete resource snapshot after a failed send", async () => {
    const node: LoadedNode = { id: "nod_visits", type: "base", name: "Visits", slug: "visits" };
    const prompt = vi
      .fn()
      .mockRejectedValueOnce(new Error("not accepted"))
      .mockResolvedValue({ accepted: true });
    renderView({ contextNode: node, listSkillNodes: async () => [skillNode], prompt });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    fireEvent.click(screen.getByRole("button", { name: "Stage prompt resource" }));
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not accepted");
    const header = screen.getByTestId("composer-header");
    expect(within(header).getByText("weekly-report")).toBeTruthy();
    expect(within(header).getByText("Visits")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear prompt resource" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1]?.[0]).toEqual(prompt.mock.calls[0]?.[0]);
    expect(prompt.mock.calls[1]?.[0]).toMatchObject({
      resourceContext: [promptResourceContext()],
      contextReferences: [{ nodeId: node.id }, { nodeId: skillNode.id, kind: "invocation" }],
    });
    await waitFor(() => expect(within(header).queryByText("weekly-report")).toBeNull());
  });

  it("resolves to a single invocation reference when the current page IS the picked skill", async () => {
    // The automatic page reference and the explicit skill pick can name the
    // same node (the user is viewing the Skill and also picks it from the
    // palette). Invocation must win — sending it as a plain, non-executable
    // reference would silently downgrade "run this" to "here's some reading".
    const node: LoadedNode = {
      id: "nod_weekly_report",
      type: "skill",
      name: "weekly-report",
      slug: "weekly-report",
    };
    const { prompt } = renderView({ contextNode: node, listSkillNodes: async () => [skillNode] });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([
      { nodeId: "nod_weekly_report", kind: "invocation" },
    ]);
  });

  it("shows a removable chip for a picked skill and drops it from the next send once removed", async () => {
    const { prompt } = renderView({ listSkillNodes: async () => [skillNode] });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    const header = screen.getByTestId("composer-header");
    expect(within(header).getByText("weekly-report")).toBeTruthy();

    fireEvent.click(within(header).getByRole("button", { name: "Don't send this skill" }));
    expect(within(header).queryByText("weekly-report")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toBeUndefined();
  });

  it("picking the same skill twice does not duplicate the chip or the reference", async () => {
    const { prompt } = renderView({ listSkillNodes: async () => [skillNode] });

    const pick = () =>
      fireEvent.click(screen.getByRole("button", { name: "Pick skill: weekly-report" }));
    await screen.findByRole("button", { name: "Pick skill: weekly-report" });
    pick();
    pick();

    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([
      { nodeId: "nod_weekly_report", kind: "invocation" },
    ]);
  });

  it("keeps the ten node-reference limit when a prompt is staged alongside the page and skills", async () => {
    const node: LoadedNode = { id: "nod_visits", type: "base", name: "Visits", slug: "visits" };
    const skills = Array.from({ length: 10 }, (_, index) => ({
      id: `nod_skill_${index}`,
      name: `skill-${index}`,
    }));
    const { prompt } = renderView({ contextNode: node, listSkillNodes: async () => skills });
    await screen.findByRole("button", { name: "Pick skill: skill-0" });
    for (const skill of skills) {
      fireEvent.click(screen.getByRole("button", { name: `Pick skill: ${skill.name}` }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Stage prompt resource" }));
    expect(within(screen.getByTestId("composer-header")).queryByText("skill-9")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      contextReferences: [
        { nodeId: node.id },
        ...skills.slice(0, 9).map((skill) => ({ nodeId: skill.id, kind: "invocation" })),
      ],
      resourceContext: [promptResourceContext()],
    });
  });

  it("clears picked skills after a successful send but keeps them after a failed one", async () => {
    const failingPrompt = vi.fn(async (): Promise<{ accepted: boolean }> => {
      throw new Error("boom");
    });
    renderView({
      listSkillNodes: async () => [skillNode],
      prompt: failingPrompt,
    });

    fireEvent.click(await screen.findByRole("button", { name: "Pick skill: weekly-report" }));
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(failingPrompt).toHaveBeenCalledTimes(1));
    expect(within(screen.getByTestId("composer-header")).getByText("weekly-report")).toBeTruthy();

    // Swap in a prompt mock that succeeds, then send again — the failed
    // attempt must not have silently cleared the pick.
    failingPrompt.mockResolvedValue({ accepted: true });
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(failingPrompt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("composer-header").textContent).toBe(""));
  });
});

describe("AgentDetailView — model selector availability", () => {
  afterEach(cleanup);

  const MODEL = {
    id: "model",
    name: "GPT-5",
    currentValue: "gpt-5",
    options: [{ value: "gpt-5", name: "GPT-5" }],
  };

  it("places confirmed model and native mode in their dedicated footer slots with one real usage source", async () => {
    agentSession.usage = { used: 24_000, size: 200_000, cost: { amount: 0, currency: "EUR" } };
    try {
      renderView({
        sessions: [
          {
            ...SESSION,
            status: "idle",
            modelOption: MODEL,
            modeOption: {
              id: "permission_mode",
              name: "Permission mode",
              source: "config",
              currentValue: "default",
              options: [{ value: "default", name: "Default" }],
            },
          },
        ],
      });
      const picker = await screen.findByTestId("model-selector-row");
      expect(
        within(screen.getByTestId("composer-model-controls")).getByTestId("model-selector-row"),
      ).toBe(picker);
      expect(picker.dataset.contextUsage).toBe(
        JSON.stringify({ used: 24_000, size: 200_000, cost: { amount: 0, currency: "EUR" } }),
      );
      expect(
        within(screen.getByTestId("composer-permission-controls")).getByRole("button", {
          name: "Permission mode",
        }),
      ).toBeTruthy();
      expect(screen.getByTestId("composer-footer").textContent).toBe("");
      expect(screen.queryByTestId("acp-session-usage")).toBeNull();
    } finally {
      agentSession.usage = null;
    }
  });

  it("enables the selector while idle", async () => {
    renderView({ sessions: [{ ...SESSION, status: "idle", modelOption: MODEL }] });

    expect((await screen.findByTestId("model-selector-row")).dataset.disabled).toBe("false");
  });

  it("retains reported context in the model slot even when the agent has no model selector", async () => {
    agentSession.usage = { used: 0, size: 32_768 };
    try {
      renderView({ sessions: [{ ...SESSION, modelOption: null, thinkingOption: null }] });
      const picker = await screen.findByTestId("model-selector-row");
      expect(
        within(screen.getByTestId("composer-model-controls")).getByTestId("model-selector-row"),
      ).toBe(picker);
      expect(picker.dataset.model).toBe("");
      expect(picker.dataset.contextUsage).toBe(JSON.stringify({ used: 0, size: 32_768 }));
      expect(screen.queryByTestId("acp-session-usage")).toBeNull();
    } finally {
      agentSession.usage = null;
    }
  });

  it("enables the selector while connecting over remote-websocket, for the cached list", async () => {
    renderView({
      sessions: [
        { ...SESSION, status: "connecting", transport: "remote-websocket", modelOption: MODEL },
      ],
    });

    expect((await screen.findByTestId("model-selector-row")).dataset.disabled).toBe("false");
  });

  it("keeps the selector disabled while connecting over local-subprocess", async () => {
    renderView({
      sessions: [
        { ...SESSION, status: "connecting", transport: "local-subprocess", modelOption: MODEL },
      ],
    });

    expect((await screen.findByTestId("model-selector-row")).dataset.disabled).toBe("true");
  });

  it("keeps the selector disabled once a turn is busy or the agent is gone", async () => {
    for (const status of ["busy", "waiting_permission", "failed", "ended"] as const) {
      renderView({
        sessions: [
          { ...SESSION, status, transport: "remote-websocket", modelOption: MODEL, id: status },
        ],
      });

      expect((await screen.findByTestId("model-selector-row")).dataset.disabled).toBe("true");
      cleanup();
    }
  });
});

describe("AgentDetailView — storage-first catalog", () => {
  afterEach(() => {
    cleanup();
    useAgentModelListStore.setState({ catalogs: {} });
  });

  it("offers persisted choices while remote startup has no model metadata, without inventing a selected model", async () => {
    useAgentModelListStore
      .getState()
      .setCatalog(agentModelCatalogScope("local", "local", "anonymous", "test-agent"), {
        configId: "model",
        name: "Model",
        options: [{ value: "cached", name: "Cached model" }],
        updatedAt: SESSION.lastActivityAt,
      });
    renderView({
      sessions: [
        { ...SESSION, status: "connecting", transport: "remote-websocket", modelOption: null },
      ],
    });
    const selector = await screen.findByTestId("model-selector-row");
    expect(selector.dataset.disabled).toBe("false");
    expect(selector.textContent).not.toContain("Cached model");
  });

  it("never attaches confirmed thinking choices to a speculative cached model", async () => {
    useAgentModelListStore
      .getState()
      .setCatalog(agentModelCatalogScope("local", "local", "anonymous", "test-agent"), {
        configId: "model",
        name: "Cached model catalog",
        options: [{ value: "old", name: "Old model" }],
        updatedAt: SESSION.lastActivityAt,
      });
    renderView({
      sessions: [
        {
          ...SESSION,
          status: "idle",
          modelOption: null,
          thinkingOption: {
            id: "effort",
            name: "Thinking Level",
            currentValue: "high",
            options: [{ value: "high", name: "High" }],
          },
        },
      ],
    });
    const selector = await screen.findByTestId("model-selector-row");
    expect(selector.dataset.model).toBe("");
    expect(selector.dataset.thinking).toBe("Thinking Level");
  });

  it("does not rewrite the latest catalog when opening an older ready session", async () => {
    const scope = agentModelCatalogScope("local", "local", "anonymous", "test-agent");
    const catalog = {
      configId: "model",
      name: "Latest",
      options: [],
      updatedAt: SESSION.lastActivityAt,
    };
    useAgentModelListStore.getState().setCatalog(scope, catalog);
    renderView({
      sessions: [
        {
          ...SESSION,
          status: "idle",
          modelOption: {
            id: "model",
            name: "Historical",
            currentValue: "old",
            options: [{ value: "old", name: "Old" }],
          },
        },
      ],
    });
    await screen.findByTestId("model-selector-row");
    expect(useAgentModelListStore.getState().getCatalog(scope)).toEqual(catalog);
  });
});

describe("AgentDetailView — remote connection availability", () => {
  afterEach(() => {
    agentSession.blocks = [];
    cleanup();
  });
  const remote: AgentSessionVO = { ...SESSION, transport: "remote-websocket" };
  const saved: AgentConnectionVO = {
    slug: remote.slug,
    agentName: remote.agentName,
    transport: remote.transport,
    connected: true,
    sessionCount: 1,
    latest: remote,
    ownedByCurrentUser: true,
  };

  it.each(["idle", "ended", "failed"] as const)(
    "blocks send and automatic continuation from a disconnected %s session",
    async (status) => {
      const { create, prompt } = renderView({
        sessions: [{ ...remote, status }],
        listConnections: async () => [],
      });
      expect(await screen.findByText("Disconnected")).toBeTruthy();
      const send = screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      expect(
        (screen.getByRole("button", { name: "New session" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      fireEvent.click(send);
      expect(create).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
      expect(screen.getByTestId("conversation")).toBeTruthy();
    },
  );

  it("keeps history copy and process navigation usable while new messages and permissions are blocked", async () => {
    historyActions.copy.mockClear();
    historyActions.expand.mockClear();
    agentSession.answerPermission.mockClear();
    agentSession.blocks = [
      {
        kind: "permission",
        id: "permission-1",
        title: "Run a command",
        options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
        resolution: "pending",
      },
    ];
    const { create, prompt } = renderView({ sessions: [remote], listConnections: async () => [] });
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    const copy = screen.getByRole("button", { name: "Copy transcript" });
    const expand = screen.getByRole("button", { name: "Expand process" });
    const permission = screen.getByRole("button", { name: "Allow once" });
    expect(copy.matches(":disabled")).toBe(false);
    expect(expand.matches(":disabled")).toBe(false);
    expect(permission.matches(":disabled")).toBe(true);
    fireEvent.click(copy);
    fireEvent.click(expand);
    fireEvent.click(permission);
    expect(historyActions.copy).toHaveBeenCalledOnce();
    expect(historyActions.expand).toHaveBeenCalledOnce();
    expect(agentSession.answerPermission).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("uses the remote slug to guard the empty-state New session button", async () => {
    const { create } = renderView({
      sessions: [],
      agentSlug: "acprouter:removed",
      listConnections: async () => [],
    });
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    for (const button of screen.getAllByRole("button", { name: "New session" })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the compact side-panel composer and menu unavailable", async () => {
    const { create, prompt } = renderView({
      sessions: [remote],
      compactSessionNavigation: true,
      listConnections: async () => [],
    });
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "New session" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(create).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });

  it("pauses while connection status is loading, then enables sending after confirmation", async () => {
    let resolve!: (connections: AgentConnectionVO[]) => void;
    const pending = new Promise<AgentConnectionVO[]>((complete) => {
      resolve = complete;
    });
    const { prompt } = renderView({ sessions: [remote], listConnections: () => pending });
    expect(await screen.findByText("Checking connection…")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await act(async () => {
      resolve([saved]);
      await pending;
    });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  });

  it("exposes a status-check retry after lookup failure and recovers without losing the conversation", async () => {
    let failing = true;
    renderView({
      sessions: [remote],
      listConnections: async () => {
        if (failing) throw new Error("offline");
        return [saved];
      },
    });
    expect(await screen.findByText("Connection status unavailable")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(screen.getByTestId("conversation")).toBeTruthy();
  });

  it("restores the next send when an unavailable connection is added", async () => {
    let connected = false;
    const { client, prompt } = renderView({
      sessions: [remote],
      listConnections: async () => (connected ? [saved] : []),
    });
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    connected = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["agents", "connections"] });
    });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  });
});

describe("AgentDetailView — supervised acceptance and recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentSession.blocks = [];
    agentSession.sending = false;
    agentSession.cancel = vi.fn();
    agentSession.committedCommandIds = new Set();
    agentSession.subscriptionHealth = null;
  });
  afterEach(cleanup);
  const supervised = (overrides: Partial<AgentSessionVO> = {}): AgentSessionVO => ({
    ...SESSION,
    transport: "remote-websocket",
    reliability: { connection: "connected", execution: "idle", synchronization: "synced" },
    ...overrides,
  });

  it("shows connection, execution and history separately with a safe reference", async () => {
    renderView({
      sessions: [
        supervised({
          reliability: {
            connection: "connected",
            execution: "unknown",
            synchronization: "degraded",
            diagnosticRef: "diag_fixture_123",
          },
          error: "raw SQL and private server error must not be shown",
        }),
      ],
    });
    const status = await screen.findByTestId("agent-session-reliability");
    expect(within(status).getByText("Connection:")).toBeTruthy();
    expect(within(status).getByText("Message:")).toBeTruthy();
    expect(within(status).getByText("History:")).toBeTruthy();
    expect(within(status).getByText("Execution unknown")).toBeTruthy();
    expect(within(status).getByText("History sync interrupted")).toBeTruthy();
    expect(within(status).getByText(/diag_fixture_123/)).toBeTruthy();
    expect(screen.queryByText(/raw SQL and private server error/)).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("keeps a stable command identity on network retry, then gives the next send a new identity", async () => {
    const prompt = vi
      .fn()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValue({ accepted: true });
    renderView({ sessions: [supervised()], prompt });
    fireEvent.click(await screen.findByRole("button", { name: "Send test prompt" }));
    expect(await screen.findByText(/We could not confirm acceptance/)).toBeTruthy();
    const commandId = prompt.mock.calls[0][0].commandId;
    expect(commandId).toMatch(/^cmd_[A-Za-z0-9_-]+$/);
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1][0].commandId).toBe(commandId);
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
    expect(prompt.mock.calls[2][0].commandId).not.toBe(commandId);
  });

  it("keeps staged context after a rejected admission without creating another session", async () => {
    const prompt = vi.fn(async (_input: Record<string, unknown>) => ({
      accepted: false,
      promptRecorded: false,
      status: "failed",
      message: "rejected",
    }));
    const { create } = renderView({ sessions: [supervised()], prompt });
    fireEvent.click(await screen.findByRole("button", { name: "Stage prompt resource" }));
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    expect(await screen.findByText(/The message was not accepted/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear prompt resource" })).toBeTruthy();
    expect(prompt.mock.calls[0][0].resourceContext).toHaveLength(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("replaces a durable pending presentation only after its command is journaled", async () => {
    const session = supervised({
      pendingCommands: [
        {
          commandId: "cmd_pending_fixture",
          kind: "prompt",
          state: "queued",
          createdAt: "2026-11-03T00:00:00Z",
          expiresAt: "2026-11-04T00:00:00Z",
          payload: {
            text: "Durable question",
            attachments: [{ filename: "report.pdf" }],
            resourceContext: [{ name: "Saved context" }],
          },
        },
      ],
    });
    const view = renderView({ sessions: [session] });
    const pending = await screen.findByTestId("agent-pending-command");
    expect(within(pending).getByText("Durable question")).toBeTruthy();
    expect(within(pending).getByText("report.pdf")).toBeTruthy();
    expect(within(pending).getByText(/Saved context/)).toBeTruthy();
    agentSession.committedCommandIds = new Set(["some_other_command"]);
    view.rerender();
    expect(screen.getByTestId("agent-pending-command")).toBeTruthy();
    agentSession.committedCommandIds = new Set(["cmd_pending_fixture"]);
    view.rerender();
    await waitFor(() => expect(screen.queryByTestId("agent-pending-command")).toBeNull());
  });

  it("checks authoritative status without resending or silently replacing an incomplete conversation", async () => {
    const session = supervised({
      reliability: { connection: "disconnected", execution: "idle", synchronization: "gap" },
    });
    const listPage = vi.fn(async () => ({ items: [session], nextCursor: null }));
    const { prompt, create } = renderView({ sessions: [session], listPage });
    const check = await screen.findByRole("button", { name: "Check status" });
    const before = listPage.mock.calls.length;
    fireEvent.click(check);
    await waitFor(() => expect(listPage.mock.calls.length).toBeGreaterThan(before));
    expect(prompt).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("retains a rejected accepted draft and its attachment names while the binding gap blocks sending", async () => {
    const session = supervised({
      reliability: { connection: "disconnected", execution: "idle", synchronization: "gap" },
      pendingCommands: [
        {
          commandId: "cmd_saved_unsent",
          kind: "prompt",
          state: "rejected",
          errorCode: "CONNECTION_BINDING_CHANGED",
          createdAt: "2026-11-03T00:00:00Z",
          expiresAt: "2026-11-04T00:00:00Z",
          payload: {
            text: "Saved but not sent",
            attachments: [
              {
                filename: "retained-note.txt",
                kind: "file",
                mimeType: "text/plain",
                data: "cmV0YWluZWQ=",
              },
            ],
          },
        },
      ],
    });
    const { prompt, create } = renderView({ sessions: [session] });
    const unsent = await screen.findByTestId("agent-pending-command");
    expect(within(unsent).getByText("Not sent")).toBeTruthy();
    expect(within(unsent).getByText("Saved but not sent")).toBeTruthy();
    expect(within(unsent).getByText("retained-note.txt")).toBeTruthy();
    expect(within(unsent).getByText(/Your saved message is kept here/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("labels subscription loss as update recovery without changing the remote execution outcome", async () => {
    agentSession.subscriptionHealth = { sessionId: SESSION.id, state: "recovering" };
    renderView({ sessions: [supervised()] });
    const status = await screen.findByTestId("agent-session-reliability");
    expect(within(status).getByText(/Reconnecting to conversation updates/)).toBeTruthy();
    expect(within(status).getByText("Ready")).toBeTruthy();
    expect(within(status).queryByText("Finished")).toBeNull();
  });

  it("retains cached history and unsent intent through a database refetch failure, then restores readiness", async () => {
    let unavailable = false;
    const session = supervised({
      pendingCommands: [
        {
          commandId: "cmd_cached_unsent",
          kind: "prompt",
          state: "queued",
          createdAt: "2026-11-03T00:00:00Z",
          expiresAt: "2026-11-04T00:00:00Z",
          payload: {
            text: "Cached accepted question",
            attachments: [{ filename: "saved-note.txt" }],
          },
        },
      ],
    });
    const listPage = async () => {
      if (unavailable)
        throw Object.assign(new Error("Database unavailable"), {
          code: "INTERNAL_SERVER_ERROR",
          status: 500,
        });
      return { items: [session], nextCursor: null };
    };
    const { client, prompt, create } = renderView({ sessions: [session], listPage });
    await screen.findByText("Cached accepted question");
    unavailable = true;
    await act(() => client.refetchQueries({ queryKey: ["agents", "sessions", "listPaged"] }));
    const status = await screen.findByTestId("agent-session-reliability");
    expect(within(status).getByText(/Reconnecting to conversation updates/)).toBeTruthy();
    expect(within(status).getByText("Connecting")).toBeTruthy();
    expect(within(status).queryByText("Connected")).toBeNull();
    expect(screen.getByTestId("conversation")).toBeTruthy();
    expect(screen.getByText("Cached accepted question")).toBeTruthy();
    expect(screen.getByText("saved-note.txt")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Copy transcript" }));
    expect(historyActions.copy).toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    unavailable = false;
    await act(() => client.refetchQueries({ queryKey: ["agents", "sessions", "listPaged"] }));
    await waitFor(() =>
      expect(screen.queryByText(/Reconnecting to conversation updates/)).toBeNull(),
    );
    expect(
      (screen.getByRole("button", { name: "Send test prompt" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it.each([{ code: "FORBIDDEN" }, { code: "UNAUTHORIZED" }, { status: 403 }])(
    "does not retain a formerly authorized conversation after explicit access failure %j",
    async (failure) => {
      let revoked = false;
      const listPage = async () => {
        if (revoked) throw Object.assign(new Error("Access denied"), failure);
        return { items: [supervised()], nextCursor: null };
      };
      const { client } = renderView({ sessions: [supervised()], listPage });
      await screen.findByTestId("conversation");
      revoked = true;
      await act(() => client.refetchQueries({ queryKey: ["agents", "sessions", "listPaged"] }));
      await screen.findByRole("heading", { name: "Couldn't load agent sessions" });
      expect(screen.queryByTestId("conversation")).toBeNull();
      expect(screen.queryByTestId("agent-session-reliability")).toBeNull();
    },
  );

  it.each([
    { actorId: "actor-b", workspaceKey: "workspace-a" },
    { actorId: "actor-a", workspaceKey: "workspace-b" },
  ])("does not reuse cached history across an actor or workspace change %j", async (nextScope) => {
    let denied = false;
    const options = {
      actorId: "actor-a",
      workspaceKey: "workspace-a",
      sessions: [supervised()],
      listPage: async () => {
        if (denied) throw new Error("Database unavailable");
        return { items: [supervised()], nextCursor: null };
      },
    };
    const view = renderView(options);
    await screen.findByTestId("conversation");
    denied = true;
    Object.assign(options, nextScope);
    view.rerender();
    await screen.findByRole("heading", { name: "Couldn't load agent sessions" });
    expect(screen.queryByTestId("conversation")).toBeNull();
  });
});

describe("AgentDetailView — folder mode work location", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentSession.blocks = [];
    agentSession.sending = false;
    useCurrentNodeStore.setState({ node: null, scopeKey: null });
  });
  afterEach(() => {
    cleanup();
    useCurrentNodeStore.setState({ node: null, scopeKey: null });
  });

  const folderScope: FolderScope = {
    id: "nod_sales_kit",
    slug: "sales-kit",
    name: "Sales Kit",
    icon: null,
    nodeIds: new Set(["nod_price_list"]),
  };
  const folderNode: LoadedNode = {
    id: "nod_sales_kit",
    type: "folder",
    name: "Sales Kit",
    slug: "sales-kit",
    icon: null,
  };
  const doc: LoadedNode = { id: "nod_price_list", type: "doc", name: "Price list", slug: "price" };
  const folderHint =
    "Your agent will work in Sales Kit: new pages go here, and it looks for playbooks here first.";
  // `AgentChatSidePanelTab` reads the main-area node under this scope key.
  const defaultScopeKey = JSON.stringify(["local", "anonymous"]);

  it("sends the folder as the work location when it is the open page (folder home)", async () => {
    const { prompt } = renderView({ contextNode: folderNode, folderScope });

    const header = await screen.findByTestId("composer-header");
    const group = within(header).getByRole("group", { name: folderHint });
    expect(group.title).toBe(folderHint);
    expect(header.textContent).toContain("Sales Kit");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([
      { nodeId: "nod_sales_kit", kind: "location" },
    ]);
  });

  it("lets an open node win over the folder, as a plain reference", async () => {
    const { prompt } = renderView({ contextNode: doc, folderScope });

    const header = await screen.findByTestId("composer-header");
    expect(
      within(header).getByRole("group", {
        name: "Your message will include this page as a reference.",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([{ nodeId: "nod_price_list" }]);
  });

  it("sends a folder as a plain reference outside folder mode", async () => {
    const { prompt } = renderView({ contextNode: folderNode });

    await screen.findByTestId("composer-header");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([{ nodeId: "nod_sales_kit" }]);
  });

  it("side panel: with nothing open, the chat works in the folder", async () => {
    const { prompt } = renderView({ asSidePanelTab: true, folderScope });

    const header = await screen.findByTestId("composer-header");
    expect(within(header).getByRole("group", { name: folderHint })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([
      { nodeId: "nod_sales_kit", kind: "location" },
    ]);
  });

  it("side panel: the node open in the main area wins over the folder", async () => {
    useCurrentNodeStore.getState().setNode(doc, defaultScopeKey);
    const { prompt } = renderView({ asSidePanelTab: true, folderScope });

    const header = await screen.findByTestId("composer-header");
    expect(header.textContent).toContain("Price list");
    expect(header.textContent).not.toContain("Sales Kit");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toEqual([{ nodeId: "nod_price_list" }]);
  });

  it("side panel: outside folder mode with nothing open, no context is sent", async () => {
    const { prompt } = renderView({ asSidePanelTab: true });

    await screen.findByTestId("agent-detail-view");
    expect(screen.getByTestId("composer-header").textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0]?.[0].contextReferences).toBeUndefined();
  });
});
