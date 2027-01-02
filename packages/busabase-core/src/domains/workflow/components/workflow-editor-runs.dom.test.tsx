// @vitest-environment jsdom
// The Runs tab as wired into the workflow editor (`graph-detail-view.tsx`):
// the Run button, the Configure/Runs tabs, the trigger event + Base pickers,
// and the selected run's highlight on the canvas step nodes.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { NodeDetailVO } from "busabase-contract/contract/node-detail-schemas";
import type { WorkflowRun } from "busabase-contract/domains/workflow/run";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { TopbarNodeActionsSlot } from "../../dashboard/components/topbar";
import {
  type DashboardVisitorKind,
  DashboardVisitorProvider,
} from "../../dashboard/visitor-context";
import { WorkflowDetailView } from "../../rich-node/components/graph-detail-view";
import { noTasksClient } from "../../tasks/utils/task-fixture";

const canvasMock = vi.hoisted(() => ({
  nodes: [] as { id: string; position: { x: number; y: number }; selected?: boolean }[],
  setViewport: vi.fn(async () => true),
  initialized: true,
}));

// Render each step through its real node component so the run highlight is
// observable; the rest of React Flow is irrelevant here.
vi.mock("@xyflow/react", async () => {
  const React = await import("react");
  return {
    addEdge: (edge: unknown, edges: unknown[]) => [...edges, edge],
    Background: () => null,
    BackgroundVariant: { Dots: "dots" },
    Controls: () => null,
    Handle: () => null,
    Position: { Left: "left", Right: "right" },
    ReactFlow: ({
      nodes,
      nodeTypes,
      onNodesChange,
    }: {
      nodes: {
        id: string;
        type: string;
        data: unknown;
        position: { x: number; y: number };
        selected?: boolean;
      }[];
      nodeTypes: Record<string, ComponentType<{ id: string; data: unknown; selected: boolean }>>;
      onNodesChange: (changes: { type: string; id: string; selected: boolean }[]) => void;
    }) => {
      canvasMock.nodes = nodes;
      return (
        <div data-testid="workflow-editor">
          {nodes.map((node) => {
            const NodeComponent = nodeTypes[node.type];
            return NodeComponent ? (
              // biome-ignore lint/a11y/noStaticElementInteractions: Simulates React Flow selection in this mock.
              <div
                data-flow-node={node.id}
                data-flow-selected={String(Boolean(node.selected))}
                key={node.id}
                onClick={() => onNodesChange([{ type: "select", id: node.id, selected: true }])}
              >
                <NodeComponent data={node.data} id={node.id} selected={false} />
              </div>
            ) : null;
          })}
        </div>
      );
    },
    ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
    useEdgesState: (initial: unknown[]) => {
      const [edges, setEdges] = React.useState(initial);
      return [edges, setEdges, vi.fn()] as const;
    },
    useNodesState: (initial: unknown[]) => {
      const [nodes, setNodes] = React.useState(initial);
      return [
        nodes,
        setNodes,
        (changes: { type: string; id: string; selected: boolean }[]) => {
          setNodes((current) =>
            current.map((node: unknown) => {
              const itemNode = node as { id: string };
              const change = changes.find(
                (item) => item.type === "select" && item.id === itemNode.id,
              );
              return change ? { ...itemNode, selected: change.selected } : node;
            }),
          );
        },
      ] as const;
    },
    useNodesInitialized: () => canvasMock.initialized,
    useReactFlow: () => ({
      getNode: (id: string) => {
        const node = canvasMock.nodes.find((entry) => entry.id === id);
        return node ? { ...node, measured: { width: 224, height: 78 } } : undefined;
      },
      fitView: vi.fn(async () => true),
      setCenter: vi.fn(async () => true),
      getZoom: vi.fn(() => 1),
      getViewport: vi.fn(() => ({ x: 0, y: 0, zoom: 1 })),
      setViewport: canvasMock.setViewport,
    }),
  };
});

const messages = coreMessagesByLocale.en;

const workflowDetail: Extract<NodeDetailVO, { type: "workflow" }> = {
  type: "workflow",
  node: {
    parentId: null,
    explicitVisibility: null,
    position: 0,
    createdAt: "2026-10-30T00:00:00.000Z",
    updatedAt: "2026-10-30T00:00:00.000Z",
    baseId: null,
    children: [],
    id: "workflow-1",
    type: "workflow",
    slug: "lead-intake",
    name: "Lead intake",
    description: "",
    metadata: {},
  },
  document: {
    version: 2,
    nodes: [
      {
        id: "new-lead",
        kind: "trigger",
        position: { x: 0, y: 0 },
        label: "New lead",
        description: "",
        eventName: "lead.submitted",
        baseId: "",
      },
      {
        id: "cool-off",
        kind: "wait",
        position: { x: 240, y: 0 },
        label: "Cool-off",
        description: "",
        duration: 1,
        unit: "hours",
      },
    ],
    edges: [{ id: "e1", source: "new-lead", target: "cool-off", label: "", outcome: "default" }],
    settings: { executionMode: "event", concurrency: 1, timeoutMs: 30_000, errorPolicy: "stop" },
  },
};

let currentDetail = workflowDetail;

const waitingRun: WorkflowRun = {
  id: "run-1",
  spaceId: "space-1",
  workflowNodeId: "workflow-1",
  status: "waiting",
  trigger: "manual",
  startedBy: "user-1",
  startedVia: null,
  cancelledBy: null,
  cursorNodeId: "cool-off",
  previousNodeId: "new-lead",
  outputs: {
    "new-lead": {
      kind: "trigger",
      capturedAt: "2026-10-30T10:00:00.000Z",
      record: null,
      data: { eventName: "lead.submitted", payload: {} },
    },
  },
  recordId: null,
  payload: {},
  pause: { kind: "wait", nodeId: "cool-off", resumeAt: "2026-10-30T11:00:00.000Z" },
  error: null,
  freshness: "snapshot-steps-plus-explicit-reread",
  startedAt: "2026-10-30T10:00:00.000Z",
  updatedAt: "2026-10-30T10:00:00.000Z",
};

const listRuns = vi.fn(async () => ({
  runs: [waitingRun],
  canRun: true,
  decidableRunIds: [],
  retryableRunIds: [],
  nextCursor: null,
  queuedCount: 0,
  actorNames: {},
}));
const listBases = vi.fn(async () => [{ id: "base-leads", name: "Leads" }]);
const saveContent = vi.fn(async (_input: unknown) => ({}));

const orpc = {
  tasks: noTasksClient,
  spaces: {
    members: {
      queryOptions: () => ({
        queryKey: ["spaces", "members"],
        queryFn: async () => [
          { id: "u1", email: "a@localhost", name: "Alice" },
          { id: "u2", email: "bob@example.com", name: "Bob" },
        ],
      }),
    },
  },
  agents: {
    catalog: {
      queryOptions: () => ({ queryKey: ["agents", "catalog"], queryFn: async () => [] }),
    },
    connections: {
      list: { queryOptions: () => ({ queryKey: ["agents"], queryFn: async () => [] }) },
    },
  },
  bases: {
    list: { queryOptions: () => ({ queryKey: ["bases", "list"], queryFn: listBases }) },
  },
  nodes: {
    get: {
      key: () => ["nodes", "get"],
      queryOptions: () => ({ queryKey: ["nodes", "get"], queryFn: async () => currentDetail }),
    },
    list: { queryOptions: () => ({ queryKey: ["nodes", "list"] }) },
    updateContent: { mutationOptions: () => ({ mutationFn: saveContent }) },
    subscription: {
      get: {
        queryOptions: () => ({ queryKey: ["nodes", "subscription"], queryFn: async () => null }),
      },
      set: { mutationOptions: () => ({ mutationFn: async () => null }) },
    },
  },
  workflows: {
    list: {
      queryOptions: ({ input }: { input: unknown }) => ({
        queryKey: ["workflows", "list", input],
        queryFn: listRuns,
      }),
    },
    start: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    resume: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    decide: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    cancel: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    retry: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    cancelQueued: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
  },
} as unknown as BusabaseQueryUtils;

function renderEditor(visitorKind: DashboardVisitorKind) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale="en">
        <DashboardVisitorProvider visitorKind={visitorKind}>
          <WorkflowDetailView orpc={orpc} slug="workflow-1" />
          <TopbarNodeActionsSlot />
        </DashboardVisitorProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
}

const stepNode = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-flow-node="${id}"] > div`);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  currentDetail = workflowDetail;
  canvasMock.setViewport.mockClear();
  canvasMock.initialized = true;
  listRuns.mockClear();
  listBases.mockClear();
  saveContent.mockClear();
  window.history.replaceState(null, "", "/");
});

describe("workflow editor Runs tab", () => {
  it("keeps the approver picker between the input and its help text", async () => {
    currentDetail = structuredClone(workflowDetail);
    currentDetail.document.nodes[0] = {
      id: "review",
      kind: "approval",
      position: { x: 0, y: 0 },
      label: "Review",
      description: "",
      approver: "a@localhost",
      allowAgents: false,
    };
    const { container } = renderEditor("member");
    await waitFor(() => expect(container.querySelector("#rich-node-approver")).not.toBeNull());
    const input = container.querySelector("#rich-node-approver") as HTMLElement;
    const picker = container.querySelector("[data-workflow-approver-picker]") as HTMLElement;
    const hint = container.querySelector("#rich-node-approver-hint") as HTMLElement;
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
    expect(input.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(picker.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows member names for all accepted approver tokens with a full accessible title", async () => {
    currentDetail = structuredClone(workflowDetail);
    currentDetail.document.nodes.push({
      id: "review",
      kind: "approval",
      position: { x: 600, y: 0 },
      label: "Review",
      description: "",
      approver: "a@localhost, bob@example.com; external@localhost",
      allowAgents: false,
    });
    const { container } = renderEditor("member");
    await waitFor(() =>
      expect(
        stepNode(container, "review")?.querySelector('[title="Alice, Bob; external@localhost"]'),
      ).not.toBeNull(),
    );
  });

  it("asks for confirmation before keyboard deletion without intercepting text inputs", async () => {
    const { container, unmount } = renderEditor("member");
    const canvas = await screen.findByTestId("workflow-editor");
    const input = document.createElement("input");
    canvas.append(input);
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const node = container.querySelector('[data-flow-node="new-lead"]');
    if (!node) throw new Error("Workflow node missing");
    fireEvent.click(node);
    fireEvent.keyDown(canvas, { key: "Delete" });
    expect(screen.getByRole("alertdialog")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: messages.common.cancel }));
    expect(stepNode(container, "new-lead")).not.toBeNull();
    fireEvent.keyDown(canvas, { key: "Backspace" });
    fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.confirmSwitch }));
    expect(stepNode(container, "new-lead")).toBeNull();
    expect(saveContent).not.toHaveBeenCalled();
    unmount();
    renderEditor("anonymous");
    fireEvent.keyDown(await screen.findByTestId("workflow-editor"), { key: "Delete" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("confirms deletion and saves the graph only when requested", async () => {
    const { container } = renderEditor("member");
    const label = (await screen.findByLabelText(messages.richNodes.label)) as HTMLInputElement;
    fireEvent.change(label, { target: { value: "Draft before deletion" } });
    fireEvent.click(screen.getByRole("button", { name: messages.richNodes.deleteSelection }));
    expect(screen.getByRole("alertdialog")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: messages.common.cancel }));
    expect(saveContent).not.toHaveBeenCalled();
    expect(label.value).toBe("Draft before deletion");
    fireEvent.click(screen.getByRole("button", { name: messages.richNodes.deleteSelection }));
    fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.confirmSwitch }));
    expect(saveContent).not.toHaveBeenCalled();
    expect(stepNode(container, "new-lead")).toBeNull();
    fireEvent.click(
      screen.getAllByRole("button", { name: messages.richNodes.save })[0] as HTMLElement,
    );
    await waitFor(() => expect(saveContent).toHaveBeenCalledOnce());
    const saved = saveContent.mock.calls[0]?.[0] as {
      content: {
        document: { nodes: { id: string }[]; edges: { source: string; target: string }[] };
      };
    };
    expect(saved.content.document.nodes.some((node) => node.id === "new-lead")).toBe(false);
    expect(
      saved.content.document.edges.some(
        (edge) => edge.source === "new-lead" || edge.target === "new-lead",
      ),
    ).toBe(false);
    expect(stepNode(container, "new-lead")).toBeNull();
  });

  it("keeps adding steps in the toolbar without inline canvas buttons", async () => {
    const { container } = renderEditor("member");
    await screen.findByTestId("workflow-editor");
    expect(container.querySelector("[data-workflow-inline-add]")).toBeNull();
    expect(screen.getByRole("button", { name: messages.richNodes.addStep })).not.toBeNull();
  });

  it("selects and reveals a newly added step without refitting the whole graph", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    const { container } = renderEditor("member");
    const add = await screen.findByRole("button", { name: messages.richNodes.addStep });
    expect(canvasMock.setViewport).not.toHaveBeenCalled();
    fireEvent.click(add);
    await waitFor(() => expect(canvasMock.setViewport).toHaveBeenCalledTimes(1));
    expect(canvasMock.setViewport).toHaveBeenCalledWith(
      { x: -360, y: 24, zoom: 1 },
      { duration: 250 },
    );
    expect(container.querySelectorAll('[data-flow-selected="true"]')).toHaveLength(1);
    expect(canvasMock.nodes).toHaveLength(3);
    expect(canvasMock.nodes[2]?.selected).toBe(true);
    expect(canvasMock.nodes[2]?.position).toEqual({ x: 512, y: 0 });
  });

  it("waits for measurements and honors reduced motion when revealing the step", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    const matchMedia = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    const { container } = renderEditor("member");
    const add = await screen.findByRole("button", { name: messages.richNodes.addStep });
    canvasMock.initialized = false;
    fireEvent.click(add);
    expect(canvasMock.nodes).toHaveLength(3);
    expect(canvasMock.setViewport).not.toHaveBeenCalled();
    canvasMock.initialized = true;
    // A normal editor update observes the measurement-ready transition.
    const runsTab = container.querySelector('[data-workflow-aside-tab="runs"]');
    if (!runsTab) throw new Error("Runs tab missing");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.mouseDown(runsTab, { button: 0, ctrlKey: false });
    await waitFor(() => expect(canvasMock.setViewport).toHaveBeenCalledTimes(1));
    expect(canvasMock.setViewport).toHaveBeenCalledWith(
      { x: -360, y: 24, zoom: 1 },
      { duration: 0 },
    );
  });
  it("keeps a custom trigger event selectable and offers a Base only for record events", async () => {
    const { container } = renderEditor("member");
    const eventSelect = await waitFor(() => {
      const select = container.querySelector<HTMLSelectElement>("[data-workflow-trigger-event]");
      if (!select) throw new Error("trigger event select missing");
      return select;
    });
    expect([...eventSelect.options].map((option) => [option.value, option.text])).toEqual([
      ["manual", messages.richNodes.manual],
      ["record.created", messages.richNodes.eventRecordCreated],
      ["record.updated", messages.richNodes.eventRecordUpdated],
      ["schedule", messages.richNodes.eventSchedule],
      ["webhook", messages.richNodes.eventWebhook],
      ["lead.submitted", "lead.submitted (label only)"],
    ]);
    expect(eventSelect.value).toBe("lead.submitted");
    expect(container.querySelector("[data-workflow-trigger-base]")).toBeNull();
    expect(listBases).not.toHaveBeenCalled();

    fireEvent.change(eventSelect, { target: { value: "record.created" } });
    const baseSelect = await waitFor(() => {
      const select = container.querySelector<HTMLSelectElement>("[data-workflow-trigger-base]");
      if (!select || select.options.length < 2) throw new Error("base select not loaded");
      return select;
    });
    expect([...baseSelect.options].map((option) => [option.value, option.text])).toEqual([
      ["", messages.richNodes.anyBase],
      ["base-leads", "Leads"],
    ]);
    // The saved custom event stays available after switching away from it.
    expect([...eventSelect.options].map((option) => option.value)).toContain("lead.submitted");
    expect(stepNode(container, "new-lead")?.textContent).toContain(
      messages.richNodes.eventRecordCreated,
    );
  });

  it("opens Runs from the Run button, highlights the selected run, and clears it on Configure", async () => {
    const { container } = renderEditor("member");
    await screen.findByTestId("workflow-editor");
    expect(container.querySelector("[data-workflow-runs-panel]")).toBeNull();
    expect(listRuns).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.runWorkflow }));
    await waitFor(() => expect(container.querySelector("[data-workflow-run-item]")).not.toBeNull());
    expect(
      container.querySelector("[data-workflow-configuration] [data-workflow-runs-panel]"),
    ).not.toBeNull();
    expect(container.querySelector("[data-workflow-run-details]")).toBeNull();
    expect(container.querySelector("[data-run-state]")).toBeNull();
    fireEvent.click(container.querySelector("[data-workflow-run-item]") as HTMLElement);
    await waitFor(() =>
      expect(stepNode(container, "cool-off")?.getAttribute("data-run-state")).toBe("paused"),
    );
    expect(stepNode(container, "new-lead")?.getAttribute("data-run-state")).toBe("done");
    expect(stepNode(container, "cool-off")?.textContent).toContain(
      messages.workflowRuns.stepPaused,
    );
    fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.runWorkflow }));
    await waitFor(() => expect(container.querySelector("[data-workflow-run-details]")).toBeNull());
    expect(container.querySelector("[data-run-state]")).toBeNull();
    fireEvent.click(
      await waitFor(() => {
        const item = container.querySelector<HTMLElement>("[data-workflow-run-item]");
        if (!item) throw new Error("waiting run missing");
        return item;
      }),
    );
    await waitFor(() => expect(container.querySelector("[data-run-state]")).not.toBeNull());

    // Radix tabs switch on mouse down.
    fireEvent.mouseDown(
      container.querySelector("[data-workflow-aside-tab='configure']") as HTMLElement,
    );
    await waitFor(() => expect(container.querySelector("[data-workflow-runs-panel]")).toBeNull());
    expect(stepNode(container, "cool-off")?.hasAttribute("data-run-state")).toBe(false);
    expect(screen.getByLabelText(messages.richNodes.label)).not.toBeNull();
  });

  it("opens a linked run and clears that selection on a manual Run", async () => {
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      window.history.replaceState(null, "", "/workflow/example?demo=node-types#approval-run-1");
      const { container } = renderEditor("member");
      await waitFor(() =>
        expect(
          container.querySelector("[data-workflow-run-details]")?.getAttribute("data-run-id"),
        ).toBe("run-1"),
      );
      fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.runWorkflow }));
      await waitFor(() =>
        expect(container.querySelector("[data-workflow-run-details]")).toBeNull(),
      );
      expect(window.location.search).toBe("?demo=node-types");
      expect(window.location.hash).toBe("");
      expect(container.querySelector("[data-run-state]")).toBeNull();
    } finally {
      HTMLElement.prototype.scrollIntoView = previousScroll;
    }
  });

  it("opens Runs without a prompt and keeps starting a run blocked with unsaved edits", async () => {
    const { container } = renderEditor("member");
    const labelInput = (await screen.findByLabelText(messages.richNodes.label)) as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: "New lead (edited)" } });
    fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.runWorkflow }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const start = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("[data-workflow-run-start]");
      if (!button) throw new Error("start button missing");
      return button;
    });
    expect(start.disabled).toBe(true);
    expect(screen.getByText(messages.workflowRuns.unsavedBlocked)).not.toBeNull();
  });

  it("keeps invalid action JSON in the inspector until it can be saved", async () => {
    currentDetail = structuredClone(workflowDetail);
    currentDetail.document.nodes[0] = {
      id: "edit",
      kind: "action",
      label: "Update",
      description: "",
      position: { x: 0, y: 0 },
      actionName: "update_record",
      fields: { old: true },
      baseId: "",
      targetRecordId: "",
    };
    const { container } = renderEditor("member");
    const fields = (await screen.findByLabelText(messages.richNodes.updateRecordFields, {
      exact: false,
    })) as HTMLTextAreaElement;
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    fireEvent.change(fields, { target: { value: '{"new":' } });
    const otherNode = container.querySelector('[data-flow-node="cool-off"]');
    if (!otherNode) throw new Error("Workflow node missing");
    fireEvent.click(otherNode);
    expect(alert).not.toHaveBeenCalled();
    expect(fields.value).toBe('{"new":');
    expect(screen.getByText(messages.richNodes.updateRecordFieldsInvalid)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: messages.workflowRuns.runWorkflow }));
    const saveButton = screen.getByRole("button", { name: messages.richNodes.save });
    fireEvent.click(saveButton);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledWith(messages.richNodes.updateRecordFieldsInvalid);
    expect(container.querySelector("[data-workflow-runs-panel]")).toBeNull();
    expect(saveContent).not.toHaveBeenCalled();
    expect(fields.value).toBe('{"new":');
    fireEvent.change(fields, { target: { value: '{"new":true}' } });
    fireEvent.click(saveButton);
    await waitFor(() =>
      expect(saveContent).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.objectContaining({
            document: expect.objectContaining({
              nodes: expect.arrayContaining([expect.objectContaining({ fields: { new: true } })]),
            }),
          }),
        }),
        expect.anything(),
      ),
    );
  });

  it("shows no run UI to anonymous visitors", async () => {
    const { container } = renderEditor("anonymous");
    await screen.findByTestId("workflow-editor");
    expect(screen.queryByRole("button", { name: messages.workflowRuns.runWorkflow })).toBeNull();
    expect(container.querySelector("[data-workflow-aside-tab]")).toBeNull();
    expect(container.querySelector("[data-workflow-runs-panel]")).toBeNull();
    expect(listRuns).not.toHaveBeenCalled();
  });

  it("saves a new schedule in the editor's time zone, the one the panel shows, without touching it", async () => {
    // A reviewer found the panel showing 09:00 Asia/Shanghai while the save
    // sent 09:00 UTC, which runs at 17:00 in Shanghai.
    const previousTimeZone = process.env.TZ;
    process.env.TZ = "Asia/Shanghai";
    try {
      const { container } = renderEditor("member");
      const eventSelect = await waitFor(() => {
        const select = container.querySelector<HTMLSelectElement>("[data-workflow-trigger-event]");
        if (!select) throw new Error("trigger event select missing");
        return select;
      });
      fireEvent.change(eventSelect, { target: { value: "schedule" } });
      expect(container.querySelector("[data-workflow-schedule]")?.textContent).toContain(
        "Asia/Shanghai",
      );

      fireEvent.click(
        screen.getAllByRole("button", { name: messages.richNodes.save })[0] as HTMLElement,
      );
      await waitFor(() => expect(saveContent).toHaveBeenCalled());
      const input = saveContent.mock.calls[0]?.[0] as {
        content: { document: { nodes: { id: string; schedule?: Record<string, unknown> }[] } };
      };
      const trigger = input.content.document.nodes.find((node) => node.id === "new-lead");
      expect(trigger?.schedule).toMatchObject({
        unit: "days",
        at: "09:00",
        timezone: "Asia/Shanghai",
      });
    } finally {
      process.env.TZ = previousTimeZone;
    }
  });

  it("gives a request trigger its own URL at once, keeps it on save, and changes it on request", async () => {
    const { container } = renderEditor("member");
    const eventSelect = await waitFor(() => {
      const select = container.querySelector<HTMLSelectElement>("[data-workflow-trigger-event]");
      if (!select) throw new Error("trigger event select missing");
      return select;
    });
    fireEvent.change(eventSelect, { target: { value: "webhook" } });
    const urlInput = await waitFor(() => {
      const input = container.querySelector<HTMLInputElement>("[data-workflow-hook-url]");
      if (!input) throw new Error("hook url missing");
      return input;
    });
    const first = urlInput.value;
    expect(first).toMatch(/\/api\/workflow-hooks\/workflow-1\/[A-Za-z0-9_-]{32}$/);
    // The workflow is in Event mode, so no warning.
    expect(container.querySelector("[data-workflow-hook-unarmed]")).toBeNull();

    fireEvent.click(
      screen.getAllByRole("button", { name: messages.richNodes.save })[0] as HTMLElement,
    );
    await waitFor(() => expect(saveContent).toHaveBeenCalled());
    const saved = saveContent.mock.calls[0]?.[0] as {
      content: { document: { nodes: { id: string; hookToken?: string; eventName?: string }[] } };
    };
    const trigger = saved.content.document.nodes.find((node) => node.id === "new-lead");
    expect(trigger?.eventName).toBe("webhook");
    expect(first.endsWith(`/${trigger?.hookToken}`)).toBe(true);

    fireEvent.click(container.querySelector("[data-workflow-hook-regenerate]") as HTMLElement);
    expect(container.querySelector<HTMLInputElement>("[data-workflow-hook-url]")?.value).not.toBe(
      first,
    );
  });

  it("keeps the draft when leaving is cancelled and releases the guard after saving", async () => {
    renderEditor("member");
    const label = (await screen.findByLabelText(messages.richNodes.label)) as HTMLInputElement;
    const link = document.createElement("a");
    link.href = "/dashboard/local/doc/another-node";
    const sidebar = document.createElement("div");
    sidebar.setAttribute("data-busabase-sidebar-nav", "");
    const row = document.createElement("div");
    row.setAttribute("data-nav-url", link.pathname);
    row.append(link);
    sidebar.append(row);
    document.body.append(sidebar);
    const navigate = vi.fn((event: MouseEvent) => event.preventDefault());
    link.addEventListener("click", navigate);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      fireEvent.change(label, { target: { value: "Unsaved revision" } });
      fireEvent.click(link);
      expect(confirm).not.toHaveBeenCalled();
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: messages.common.cancel }));
      expect(navigate).not.toHaveBeenCalled();
      expect(label.value).toBe("Unsaved revision");
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);

      confirm.mockClear();
      fireEvent.click(
        screen.getAllByRole("button", { name: messages.richNodes.save })[0] as HTMLElement,
      );
      await waitFor(() =>
        expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true),
      );
      fireEvent.click(link);
      expect(navigate).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
      sidebar.remove();
    }
  });

  it("saves the method and URL typed in a webhook step", async () => {
    const { container } = renderEditor("member");
    await waitFor(() => {
      if (!container.querySelector("[data-workflow-trigger-event]")) throw new Error("not ready");
    });
    fireEvent.change(screen.getByLabelText(messages.richNodes.type), {
      target: { value: "webhook" },
    });
    fireEvent.change(await screen.findByLabelText(messages.richNodes.method), {
      target: { value: "PUT" },
    });
    fireEvent.change(screen.getByLabelText(messages.richNodes.url), {
      target: { value: "https://example.com/hook" },
    });

    fireEvent.click(
      screen.getAllByRole("button", { name: messages.richNodes.save })[0] as HTMLElement,
    );
    await waitFor(() => expect(saveContent).toHaveBeenCalled());
    expect(JSON.stringify(saveContent.mock.calls[0]?.[0])).toMatch(
      /"method":"PUT","url":"https:\/\/example\.com\/hook"/,
    );
  });

  it("saves code written in a function step, and shows the step as code on the canvas", async () => {
    const { container } = renderEditor("member");
    await waitFor(() => {
      if (!container.querySelector("[data-workflow-trigger-event]")) throw new Error("not ready");
    });
    fireEvent.change(screen.getByLabelText(messages.richNodes.type), {
      target: { value: "function" },
    });
    const code = await waitFor(() => {
      const box = container.querySelector<HTMLTextAreaElement>("[data-workflow-function-code]");
      if (!box) throw new Error("code box missing");
      return box;
    });
    fireEvent.change(code, { target: { value: "return { ok: true };" } });
    expect(stepNode(container, "new-lead")?.textContent).toContain(messages.richNodes.inlineCode);

    fireEvent.click(
      screen.getAllByRole("button", { name: messages.richNodes.save })[0] as HTMLElement,
    );
    await waitFor(() => expect(saveContent).toHaveBeenCalled());
    const saved = saveContent.mock.calls[0]?.[0] as {
      content: { document: { nodes: { id: string; kind: string; code?: string }[] } };
    };
    const step = saved.content.document.nodes.find((node) => node.id === "new-lead");
    expect(step).toMatchObject({ kind: "function", code: "return { ok: true };" });
  });
});
