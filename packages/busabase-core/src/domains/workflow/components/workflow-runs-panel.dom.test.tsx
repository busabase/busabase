// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ListWorkflowRunsOutput, WorkflowRun } from "busabase-contract/domains/workflow/run";
import { createRef, type ReactNode, type Ref } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { useSidePanelStore } from "../../dashboard/store/side-panel-store";
import type { WorkflowRunStepState } from "../utils/run-view";
import { WorkflowRunsPanel } from "./workflow-runs-panel";

const messages = coreMessagesByLocale.en;

const run = (overrides: Partial<WorkflowRun>): WorkflowRun => ({
  id: "run",
  spaceId: "space-1",
  workflowNodeId: "workflow-1",
  status: "completed",
  trigger: "manual",
  startedBy: "user-1",
  startedVia: null,
  cancelledBy: null,
  cursorNodeId: null,
  previousNodeId: null,
  outputs: {},
  recordId: null,
  payload: {},
  pause: null,
  error: null,
  freshness: "snapshot-steps-plus-explicit-reread",
  startedAt: "2026-10-30T10:00:00.000Z",
  updatedAt: "2026-10-30T10:00:00.000Z",
  ...overrides,
});

const completedRun = run({
  id: "run-completed",
  startedAt: "2026-10-30T12:00:00.000Z",
  outputs: {
    end: {
      kind: "end",
      capturedAt: "2026-10-30T12:00:02.000Z",
      record: null,
      data: { outcome: "completed" },
    },
    trigger: {
      kind: "trigger",
      capturedAt: "2026-10-30T12:00:01.000Z",
      record: {
        recordId: "rec-1",
        baseId: "base-1",
        headCommitId: "commit-1",
        fields: { score: 91 },
      },
      data: { eventName: "manual", payload: {} },
    },
  },
});

const waitingRun = run({
  id: "run-waiting",
  status: "waiting",
  trigger: "event",
  startedAt: "2026-10-30T11:00:00.000Z",
  cursorNodeId: "wait",
  outputs: {
    trigger: {
      kind: "trigger",
      capturedAt: "2026-10-30T11:00:01.000Z",
      record: null,
      data: {},
    },
  },
  pause: { kind: "wait", nodeId: "wait", resumeAt: "2026-10-31T11:00:00.000Z" },
});

const approvalRun = run({
  id: "run-approval",
  status: "waiting_approval",
  startedAt: "2026-10-30T10:00:00.000Z",
  cursorNodeId: "review",
  pause: { kind: "approval", nodeId: "review", resumeAt: null },
});

const failedRun = run({
  id: "run-failed",
  status: "failed",
  startedAt: "2026-10-30T09:00:00.000Z",
  cursorNodeId: "hook",
  error: 'Webhook step "Notify" failed: 500',
});

const steps = [
  { id: "trigger", label: "New lead" },
  { id: "wait", label: "Cool-off" },
  { id: "review", label: "Manager review" },
  { id: "end", label: "Done" },
];

function setup(
  initialRuns: WorkflowRun[],
  {
    canRun = true,
    decidable,
    retryable = [],
    stepNames = steps,
  }: {
    canRun?: boolean;
    decidable?: string[];
    retryable?: string[];
    stepNames?: { id: string; label: string; agentSlug?: string }[];
  } = {},
) {
  let serverRuns = initialRuns;
  const list = vi.fn(
    async (_input: unknown): Promise<ListWorkflowRunsOutput> => ({
      runs: serverRuns,
      canRun,
      // By default an editor may decide every approval that names nobody.
      decidableRunIds:
        decidable ??
        (canRun ? serverRuns.filter((r) => r.status === "waiting_approval").map((r) => r.id) : []),
      retryableRunIds: canRun ? retryable : [],
      nextCursor: null,
      queuedCount: serverRuns.filter((r) => r.status === "queued").length,
      actorNames: { "user-1": "Ada Lovelace" },
    }),
  );
  const start = vi.fn(async (input: { nodeId: string }) => {
    const started = run({
      id: "run-started",
      status: "running",
      startedAt: "2026-10-30T13:00:00.000Z",
    });
    serverRuns = [started, ...serverRuns];
    return { ...started, workflowNodeId: input.nodeId };
  });
  const resume = vi.fn(async (input: { runId: string }) => {
    const resumed = { ...waitingRun, id: input.runId, status: "completed" as const, pause: null };
    serverRuns = serverRuns.map((entry) => (entry.id === input.runId ? resumed : entry));
    return resumed;
  });
  const decide = vi.fn(async (input: { runId: string }) => {
    const decided = { ...approvalRun, id: input.runId, status: "completed" as const, pause: null };
    serverRuns = serverRuns.map((entry) => (entry.id === input.runId ? decided : entry));
    return decided;
  });
  const cancel = vi.fn(async (input: { runId: string }) => {
    const target = serverRuns.find((entry) => entry.id === input.runId) ?? waitingRun;
    const cancelled = {
      ...target,
      status: "cancelled" as const,
      cancelledBy: "user-1",
      pause: null,
    };
    serverRuns = serverRuns.map((entry) => (entry.id === input.runId ? cancelled : entry));
    return cancelled;
  });
  const retry = vi.fn(async (input: { runId: string }) => {
    const retried = run({
      id: "run-retried",
      status: "running",
      startedAt: "2026-10-30T14:00:00.000Z",
      payload: { retryOf: input.runId },
    });
    serverRuns = [
      retried,
      ...serverRuns.map((entry) =>
        entry.id === input.runId
          ? { ...entry, payload: { ...entry.payload, retriedAs: retried.id } }
          : entry,
      ),
    ];
    retryable = retryable.filter((id) => id !== input.runId);
    return retried;
  });
  const cancelQueued = vi.fn(async () => ({ cancelled: 0 }));
  const orpc = {
    workflows: {
      list: {
        queryOptions: ({ input }: { input: unknown }) => ({
          queryKey: ["workflows", "list", input],
          queryFn: () => list(input),
        }),
      },
      start: { mutationOptions: () => ({ mutationFn: start }) },
      resume: { mutationOptions: () => ({ mutationFn: resume }) },
      decide: { mutationOptions: () => ({ mutationFn: decide }) },
      cancel: { mutationOptions: () => ({ mutationFn: cancel }) },
      retry: { mutationOptions: () => ({ mutationFn: retry }) },
      cancelQueued: { mutationOptions: () => ({ mutationFn: cancelQueued }) },
    },
  } as unknown as BusabaseQueryUtils;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const highlights: (ReadonlyMap<string, WorkflowRunStepState> | null)[] = [];
  const onHighlightChange = (states: ReadonlyMap<string, WorkflowRunStepState> | null) => {
    highlights.push(states);
  };
  const Providers = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale="en">{children}</CoreI18nProvider>
    </QueryClientProvider>
  );
  const renderPanel = (hasUnsavedChanges = false, resetSelectionRef?: Ref<() => void>) =>
    render(
      <Providers>
        <WorkflowRunsPanel
          hasUnsavedChanges={hasUnsavedChanges}
          onHighlightChange={onHighlightChange}
          orpc={orpc}
          resetSelectionRef={resetSelectionRef}
          steps={stepNames}
          workflowNodeId="workflow-1"
        />
      </Providers>,
    );
  return {
    cancel,
    cancelQueued,
    client,
    decide,
    highlights,
    list,
    renderPanel,
    resume,
    retry,
    start,
  };
}

const runItem = (container: HTMLElement, runId: string) => {
  const item = container.querySelector<HTMLButtonElement>(
    `[data-workflow-run-item][data-run-id="${runId}"]`,
  );
  if (!item) throw new Error(`run item ${runId} not rendered`);
  return item;
};

const openRun = async (container: HTMLElement, runId: string) => {
  fireEvent.click(await waitFor(() => runItem(container, runId)));
};

afterEach(() => {
  cleanup();
});

describe("WorkflowRunsPanel", () => {
  it("lists runs newest first with their status, trigger and failure reason", async () => {
    const { list, renderPanel } = setup([completedRun, waitingRun, approvalRun, failedRun]);
    const { container } = renderPanel();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-workflow-run-item]")).toHaveLength(4),
    );
    expect(list).toHaveBeenCalledWith({ nodeId: "workflow-1", limit: 20 });
    const items = [...container.querySelectorAll<HTMLElement>("[data-workflow-run-item]")];
    expect(items.map((item) => item.dataset.status)).toEqual([
      "completed",
      "waiting",
      "waiting_approval",
      "failed",
    ]);
    expect(runItem(container, "run-approval").textContent).toContain(
      messages.workflowRuns.statusWaitingApproval,
    );
    expect(runItem(container, "run-waiting").textContent).toContain(
      messages.workflowRuns.triggerEvent,
    );
    expect(runItem(container, "run-failed").textContent).toContain(
      'Webhook step "Notify" failed: 500',
    );
  });

  it("prompts users to select a run before showing details", async () => {
    const { renderPanel } = setup([completedRun]);
    const { container } = renderPanel();
    await screen.findByText(messages.workflowRuns.selectRunHint);
    await openRun(container, completedRun.id);
    expect(screen.queryByText(messages.workflowRuns.selectRunHint)).toBeNull();
  });

  it("shows the selected run's steps in execution order with their saved names and data", async () => {
    const { highlights, renderPanel } = setup([completedRun, waitingRun]);
    const { container } = renderPanel();
    await openRun(container, completedRun.id);
    await waitFor(() =>
      expect(container.querySelectorAll("[data-workflow-run-step]")).toHaveLength(2),
    );
    const stepElements = [...container.querySelectorAll<HTMLElement>("[data-workflow-run-step]")];
    expect(stepElements.map((step) => step.dataset.stepId)).toEqual(["trigger", "end"]);
    expect(stepElements[0]?.textContent).toContain("New lead");
    expect(stepElements[0]?.textContent).toContain('"score": 91');
    const latest = highlights.at(-1);
    expect(latest && Object.fromEntries(latest)).toEqual({ trigger: "done", end: "done" });
  });

  it("keeps a previous failure in history when preparing and starting a new run", async () => {
    const { renderPanel, highlights } = setup([failedRun], { retryable: [failedRun.id] });
    const { container } = renderPanel();
    await waitFor(() => runItem(container, failedRun.id));
    expect(runItem(container, failedRun.id).getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("[data-workflow-run-details]")).toBeNull();
    expect(highlights.some((states) => states?.get("hook") === "failed")).toBe(false);
    fireEvent.click(container.querySelector("[data-workflow-run-start]") as HTMLElement);
    await waitFor(() =>
      expect(
        container.querySelector("[data-workflow-run-details]")?.getAttribute("data-run-id"),
      ).toBe("run-started"),
    );
    expect(container.querySelector("[data-workflow-run-failure]")).toBeNull();
    expect(runItem(container, failedRun.id).dataset.status).toBe("failed");
  });

  it("continues a waiting run now with force", async () => {
    const { highlights, renderPanel, resume } = setup([completedRun, waitingRun]);
    const { container } = renderPanel();
    await waitFor(() => runItem(container, "run-waiting"));
    fireEvent.click(runItem(container, "run-waiting"));
    const continueButton = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("[data-workflow-run-continue]");
      if (!button) throw new Error("continue button missing");
      return button;
    });
    const latest = highlights.at(-1);
    expect(latest && Object.fromEntries(latest)).toEqual({ trigger: "done", wait: "paused" });
    fireEvent.click(continueButton);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(resume.mock.calls[0]?.[0]).toEqual({ runId: "run-waiting", force: true });
    await waitFor(() => expect(runItem(container, "run-waiting").dataset.status).toBe("completed"));
    expect(container.querySelector("[data-workflow-run-continue]")).toBeNull();
  });

  it("approves a run that waits for a decision, next to a Reject button", async () => {
    const { decide, renderPanel } = setup([approvalRun]);
    const { container } = renderPanel();
    await openRun(container, approvalRun.id);
    const approve = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("[data-workflow-run-approve]");
      if (!button) throw new Error("approve button missing");
      return button;
    });
    expect(container.querySelector("[data-workflow-run-pause='approval']")?.textContent).toContain(
      "Manager review",
    );
    expect(container.querySelector("[data-workflow-run-reject]")).not.toBeNull();
    fireEvent.click(approve);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect(decide.mock.calls[0]?.[0]).toEqual({ runId: "run-approval", decision: "approved" });
  });

  it("shows a viewer the runs but no way to start, continue, or decide one", async () => {
    const { renderPanel } = setup([approvalRun, waitingRun], { canRun: false });
    const { container } = renderPanel();
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-readonly]")?.textContent).toContain(
        "needs edit access",
      ),
    );
    expect(container.querySelectorAll("[data-workflow-run-item]")).toHaveLength(2);
    await openRun(container, approvalRun.id);
    expect(container.querySelector("[data-workflow-run-pause='approval']")?.textContent).toContain(
      "Manager review",
    );
    expect(container.querySelector("[data-workflow-run-start]")).toBeNull();
    expect(container.querySelector("[data-workflow-run-approve]")).toBeNull();
    expect(container.querySelector("[data-workflow-run-reject]")).toBeNull();
    expect(container.querySelector("[data-workflow-run-cannot-decide]")?.textContent).toContain(
      "Only the approvers named on this step",
    );
    fireEvent.click(runItem(container, "run-waiting"));
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-pause='wait']")).not.toBeNull(),
    );
    expect(container.querySelector("[data-workflow-run-continue]")).toBeNull();
  });

  it("gives a named approver who cannot edit the workflow Approve and Reject, and nothing else", async () => {
    const { decide, renderPanel } = setup([approvalRun, waitingRun], {
      canRun: false,
      decidable: ["run-approval"],
    });
    const { container } = renderPanel();
    await openRun(container, approvalRun.id);
    const approve = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("[data-workflow-run-approve]");
      if (!button) throw new Error("approve button missing");
      return button;
    });
    expect(container.querySelector("[data-workflow-run-start]")).toBeNull();
    expect(container.querySelector("[data-workflow-run-cannot-decide]")).toBeNull();
    fireEvent.click(approve);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    fireEvent.click(runItem(container, "run-waiting"));
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-pause='wait']")).not.toBeNull(),
    );
    expect(container.querySelector("[data-workflow-run-continue]")).toBeNull();
  });

  it("cancels a run only after confirming, and shows who did it", async () => {
    const { renderPanel, cancel } = setup([waitingRun]);
    const { container } = renderPanel();
    await openRun(container, waitingRun.id);
    const button = await waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>("[data-workflow-run-cancel]");
      if (!found) throw new Error("cancel button missing");
      return found;
    });
    expect(container.querySelector("[data-workflow-run-started-by]")?.textContent).toContain(
      "Ada Lovelace",
    );
    fireEvent.click(button);
    expect(cancel).not.toHaveBeenCalled();
    const confirm = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>("[data-workflow-run-cancel-confirm]");
      if (!found) throw new Error("confirm missing");
      return found;
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-cancelled]")?.textContent).toContain(
        "Ada Lovelace",
      ),
    );
    expect(container.querySelector("[data-workflow-run-cancel]")).toBeNull();
  });

  it("offers to cancel everything queued once there is more than one", async () => {
    const queued = (id: string) => run({ id, status: "queued" });
    const { renderPanel, cancelQueued } = setup([queued("q1"), queued("q2")]);
    const { container } = renderPanel();
    const button = await waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>("[data-workflow-run-cancel-queued]");
      if (!found) throw new Error("bulk cancel missing");
      return found;
    });
    expect(button.textContent).toContain("Cancel 2 queued runs");
    fireEvent.click(button);
    fireEvent.click(
      await waitFor(() => {
        const found = document.querySelector<HTMLButtonElement>(
          "[data-workflow-run-cancel-confirm]",
        );
        if (!found) throw new Error("confirm missing");
        return found;
      }),
    );
    await waitFor(() => expect(cancelQueued).toHaveBeenCalledTimes(1));
  });

  it("loads older runs on request and adds them below the newest", async () => {
    const { renderPanel, list } = setup([completedRun]);
    list.mockImplementation(async (input: unknown) => {
      const { cursor } = input as { cursor?: string };
      return {
        runs: cursor ? [failedRun] : [completedRun],
        canRun: true,
        decidableRunIds: [],
        retryableRunIds: [],
        nextCursor: cursor ? null : "page-2",
        queuedCount: 0,
        actorNames: {},
      };
    });
    const { container } = renderPanel();
    const more = await waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>("[data-workflow-run-load-older]");
      if (!found) throw new Error("load older missing");
      return found;
    });
    fireEvent.click(more);
    await waitFor(() => expect(runItem(container, "run-failed")).toBeTruthy());
    expect(runItem(container, "run-completed")).toBeTruthy();
    expect(container.querySelector("[data-workflow-run-load-older]")).toBeNull();
  });

  it("hides cancelling from a viewer", async () => {
    const { renderPanel } = setup([waitingRun], { canRun: false });
    const { container } = renderPanel();
    await openRun(container, waitingRun.id);
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-readonly]")).not.toBeNull(),
    );
    expect(container.querySelector("[data-workflow-run-cancel]")).toBeNull();
    expect(container.querySelector("[data-workflow-run-cancel-queued]")).toBeNull();
  });

  it("opens the run a notification link names", async () => {
    const scrollIntoView = vi.fn();
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    window.location.hash = "#approval-run-approval";
    try {
      const { renderPanel } = setup([waitingRun, approvalRun]);
      const { container } = renderPanel();
      await waitFor(() =>
        expect(
          container.querySelector("[data-workflow-run-details]")?.getAttribute("data-run-id"),
        ).toBe("run-approval"),
      );
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    } finally {
      HTMLElement.prototype.scrollIntoView = previousScroll;
      window.location.hash = "";
    }
  });

  it("opens a decidable run for an older coalesced approval link", async () => {
    const previousScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    window.location.hash = "#approval";
    try {
      const { renderPanel } = setup([waitingRun, approvalRun]);
      const { container } = renderPanel();
      await waitFor(() =>
        expect(
          container.querySelector("[data-workflow-run-details]")?.getAttribute("data-run-id"),
        ).toBe("run-approval"),
      );
      await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled());
    } finally {
      HTMLElement.prototype.scrollIntoView = previousScroll;
      window.location.hash = "";
    }
  });

  it("clears the previous selection when opening a generic failure link", async () => {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    try {
      const { renderPanel } = setup([waitingRun, approvalRun]);
      const { container } = renderPanel();
      await openRun(container, waitingRun.id);
      expect(container.querySelector("[data-workflow-run-details]")).not.toBeNull();
      window.history.replaceState(null, "", "#failed");
      fireEvent(window, new HashChangeEvent("hashchange"));
      await waitFor(() =>
        expect(container.querySelector("[data-workflow-run-details]")).toBeNull(),
      );
    } finally {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  });

  it.each(["unmount", "switch notification"])(
    "stops legacy approval pagination on %s",
    async (action) => {
      window.history.replaceState(null, "", "#approval");
      try {
        const { list, renderPanel } = setup([]);
        const page = {
          runs: [],
          canRun: true,
          decidableRunIds: [],
          retryableRunIds: [],
          queuedCount: 0,
          actorNames: {},
          nextCursor: "page-2",
        };
        let finishSecondPage!: (page: ListWorkflowRunsOutput) => void;
        const secondPage = new Promise<ListWorkflowRunsOutput>((resolve) => {
          finishSecondPage = resolve;
        });
        list.mockResolvedValueOnce(page).mockReturnValueOnce(secondPage);
        const { unmount } = renderPanel();
        await waitFor(() =>
          expect(list).toHaveBeenCalledWith({
            nodeId: "workflow-1",
            limit: 20,
            cursor: "page-2",
          }),
        );
        if (action === "unmount") {
          unmount();
        } else {
          window.history.replaceState(null, "", "#failed");
          fireEvent(window, new HashChangeEvent("hashchange"));
        }
        await act(async () => finishSecondPage({ ...page, nextCursor: "page-3" }));
        expect(list).toHaveBeenCalledTimes(2);
      } finally {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    },
  );

  it("does not follow a delayed legacy approval after manual reset", async () => {
    window.history.replaceState(null, "", "#approval");
    try {
      const { list, renderPanel } = setup([]);
      const page = {
        runs: [],
        canRun: true,
        decidableRunIds: [],
        retryableRunIds: [],
        queuedCount: 0,
        actorNames: {},
        nextCursor: "page-2",
      };
      let finish!: (value: ListWorkflowRunsOutput) => void;
      const delayed = new Promise<ListWorkflowRunsOutput>((resolve) => {
        finish = resolve;
      });
      list.mockResolvedValueOnce(page).mockReturnValueOnce(delayed);
      const reset = createRef<() => void>();
      const { container } = renderPanel(false, reset);
      await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      act(() => reset.current?.());
      await act(async () =>
        finish({
          ...page,
          runs: [approvalRun],
          decidableRunIds: [approvalRun.id],
          nextCursor: null,
        }),
      );
      expect(container.querySelector("[data-workflow-run-details]")).toBeNull();
    } finally {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  });

  it("shows the server's reason when continuing fails", async () => {
    const { renderPanel, resume } = setup([waitingRun]);
    resume.mockRejectedValueOnce(new Error("This run is not waiting on a Wait step"));
    const { container } = renderPanel();
    await openRun(container, waitingRun.id);
    const continueButton = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("[data-workflow-run-continue]");
      if (!button) throw new Error("continue button missing");
      return button;
    });
    fireEvent.click(continueButton);
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-error]")?.textContent).toBe(
        "This run is not waiting on a Wait step",
      ),
    );
  });

  it("blocks Start on a payload that is not a JSON object, and sends a valid one", async () => {
    const { renderPanel, start } = setup([]);
    const { container } = renderPanel();
    await screen.findByText(messages.workflowRuns.empty);
    const startButton = container.querySelector<HTMLButtonElement>("[data-workflow-run-start]");
    const payload = container.querySelector<HTMLTextAreaElement>("[data-workflow-run-payload]");
    const recordId = container.querySelector<HTMLInputElement>("[data-workflow-run-record-id]");
    if (!startButton || !payload || !recordId) throw new Error("start form not rendered");

    fireEvent.change(payload, { target: { value: "[1, 2]" } });
    expect(container.querySelector("[data-workflow-run-payload-error]")?.textContent).toBe(
      messages.workflowRuns.payloadInvalid,
    );
    expect(startButton.disabled).toBe(true);
    fireEvent.click(startButton);
    fireEvent.submit(startButton.closest("form") as HTMLFormElement);
    expect(start).not.toHaveBeenCalled();

    fireEvent.change(payload, { target: { value: '{"score": 80}' } });
    fireEvent.change(recordId, { target: { value: "  rec-9  " } });
    expect(container.querySelector("[data-workflow-run-payload-error]")).toBeNull();
    expect(startButton.disabled).toBe(false);
    fireEvent.click(startButton);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]?.[0]).toEqual({
      nodeId: "workflow-1",
      recordId: "rec-9",
      payload: { score: 80 },
    });
    await waitFor(() => expect(runItem(container, "run-started").dataset.status).toBe("running"));
  });

  it("does not start while the canvas has unsaved changes", async () => {
    const { renderPanel, start } = setup([]);
    const { container } = renderPanel(true);
    await screen.findByText(messages.workflowRuns.empty);
    expect(screen.getByText(messages.workflowRuns.unsavedBlocked)).not.toBeNull();
    const startButton = container.querySelector<HTMLButtonElement>("[data-workflow-run-start]");
    expect(startButton?.disabled).toBe(true);
    fireEvent.submit(startButton?.closest("form") as HTMLFormElement);
    expect(start).not.toHaveBeenCalled();
  });

  it("clears the canvas highlight when it goes away", async () => {
    const { highlights, renderPanel } = setup([waitingRun]);
    const { container, unmount } = renderPanel();
    await openRun(container, waitingRun.id);
    expect(highlights.at(-1)?.get("wait")).toBe("paused");
    unmount();
    expect(highlights.at(-1)).toBeNull();
  });
});

describe("WorkflowRunsPanel retry", () => {
  it("offers Retry from this step on a failed run the server says can run again, and opens the new run", async () => {
    const { renderPanel, retry } = setup([failedRun], { retryable: [failedRun.id] });
    const { container } = renderPanel();
    await openRun(container, failedRun.id);
    const button = await waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>("[data-workflow-run-retry]");
      if (!found) throw new Error("retry button missing");
      return found;
    });
    expect(container.querySelector("[data-workflow-run-retry-box]")?.textContent).toContain(
      "A request this step already sent is sent again.",
    );
    fireEvent.click(button);
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(retry.mock.calls[0]?.[0]).toEqual({ runId: failedRun.id });
    // The new run is selected, labelled as a retry, and links back to the failed one.
    await waitFor(() =>
      expect(
        container.querySelector('[data-run-id="run-retried"][aria-pressed="true"]'),
      ).not.toBeNull(),
    );
    expect(runItem(container, "run-retried").textContent).toContain("Retry");
    expect(
      container.querySelector(`[data-workflow-run-retry-of="${failedRun.id}"]`),
    ).not.toBeNull();
    expect(container.querySelector("[data-workflow-run-retry]")).toBeNull();
  });

  it("shows no retry button when the server did not list the run as retryable", async () => {
    const { renderPanel } = setup([failedRun], { retryable: [] });
    const { container } = renderPanel();
    await openRun(container, failedRun.id);
    await waitFor(() =>
      expect(container.querySelector("[data-workflow-run-failure]")).not.toBeNull(),
    );
    expect(container.querySelector("[data-workflow-run-retry]")).toBeNull();
  });

  it("shows a viewer no retry button, and a retried run links to its retry", async () => {
    const retried = { ...failedRun, payload: { retriedAs: "run-later" } };
    const later = run({ id: "run-later", status: "completed", payload: { retryOf: failedRun.id } });
    const { renderPanel } = setup([later, retried], { canRun: false, retryable: [failedRun.id] });
    const { container } = renderPanel();
    await openRun(container, failedRun.id);
    await waitFor(() =>
      expect(container.querySelector('[data-workflow-run-retried-as="run-later"]')).not.toBeNull(),
    );
    expect(container.querySelector("[data-workflow-run-retry]")).toBeNull();
    fireEvent.click(
      container.querySelector('[data-workflow-run-retried-as="run-later"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-run-id="run-later"][aria-pressed="true"]'),
      ).not.toBeNull(),
    );
  });
});

describe("WorkflowRunsPanel agent steps", () => {
  const agentSteps = [
    { id: "trigger", label: "Every morning" },
    { id: "ask", label: "Ask Claude", agentSlug: "claude-acp", agentName: "Claude Code" },
  ];
  const conversationTabs = () =>
    useSidePanelStore
      .getState()
      .tabs.map((tab) => (tab.payload as { sessionId?: string } | undefined)?.sessionId);

  it("says what a paused agent step waits for, with its conversation one click away", async () => {
    const agentRun = run({
      id: "run-agent",
      status: "waiting",
      cursorNodeId: "ask",
      pause: {
        kind: "agent",
        nodeId: "ask",
        resumeAt: "2026-10-30T10:01:00.000Z",
        deadlineAt: "2026-10-30T10:30:00.000Z",
        agentSessionId: "session-waiting",
        agentWait: "permission",
      },
    });
    const { renderPanel } = setup([agentRun], { stepNames: agentSteps });
    const { container } = renderPanel();
    await waitFor(() =>
      expect(runItem(container, "run-agent").textContent).toContain(
        messages.schedules.waitPermission,
      ),
    );
    await openRun(container, "run-agent");
    const pause = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('[data-workflow-run-pause="agent"]');
      if (!element) throw new Error("agent pause not shown");
      return element;
    });
    expect(pause.dataset.agentWait).toBe("permission");
    expect(pause.textContent).toContain(messages.schedules.waitPermission);
    fireEvent.click(
      pause.querySelector('[data-workflow-run-open-conversation="session-waiting"]') as Element,
    );
    expect(conversationTabs()).toContain("session-waiting");
    expect(useSidePanelStore.getState().tabs.map((tab) => tab.title)).toContain("Claude Code");
  });

  it("opens the conversation of an agent step that failed, which the error says is kept", async () => {
    const failedRun = run({
      id: "run-agent-failed",
      status: "failed",
      cursorNodeId: "ask",
      error:
        'Agent step "Ask Claude" (ask) failed: the agent did not finish within 1 minutes. Its turn was stopped; the conversation is kept.',
      pause: {
        kind: "agent",
        nodeId: "ask",
        resumeAt: null,
        deadlineAt: "2026-10-30T10:01:00.000Z",
        agentSessionId: "session-late",
        agentWait: "reply",
      },
    });
    const { renderPanel } = setup([failedRun], { stepNames: agentSteps });
    const { container } = renderPanel();
    await openRun(container, "run-agent-failed");
    const open = await waitFor(() => {
      const element = container.querySelector(
        '[data-workflow-run-open-conversation="session-late"]',
      );
      if (!element) throw new Error("conversation link not shown");
      return element;
    });
    expect(container.querySelector('[data-workflow-run-pause="agent"]')).toBeNull();
    fireEvent.click(open);
    expect(conversationTabs()).toContain("session-late");
  });

  it("shows an agent step's answer collapsed, and opens the conversation it came from", async () => {
    const answer = Array.from(
      { length: 8 },
      (_, line) => `Lead ${line + 1}: follow up today.`,
    ).join("\n");
    const answered = run({
      id: "run-answered",
      outputs: {
        ask: {
          kind: "agent",
          capturedAt: "2026-10-30T10:05:00.000Z",
          record: null,
          data: {
            agentSlug: "claude-acp",
            agentSessionId: "session-done",
            reply: answer,
            executed: true,
          },
        },
      },
    });
    const { renderPanel } = setup([answered], { stepNames: agentSteps });
    const { container } = renderPanel();
    await openRun(container, "run-answered");
    const box = await waitFor(() => {
      const element = container.querySelector<HTMLElement>("[data-workflow-run-agent-answer]");
      if (!element) throw new Error("agent answer not shown");
      return element;
    });
    expect(box.textContent).toContain("Lead 8: follow up today.");
    const toggle = box.querySelector<HTMLElement>("[data-workflow-run-agent-answer-toggle]");
    expect(toggle?.textContent).toBe(messages.schedules.showMore);
    fireEvent.click(toggle as Element);
    expect(toggle?.textContent).toBe(messages.schedules.showLess);
    fireEvent.click(
      box.querySelector('[data-workflow-run-open-conversation="session-done"]') as Element,
    );
    expect(conversationTabs()).toContain("session-done");
  });
});
