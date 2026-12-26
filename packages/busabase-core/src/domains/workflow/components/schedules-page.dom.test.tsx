// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import type { ListSchedulesOutput, ScheduleVO } from "busabase-contract/domains/workflow/schedules";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { SchedulesPage } from "./schedules-page";

const copy = coreMessagesByLocale.en.schedules;

const schedule = (overrides: Partial<ScheduleVO>): ScheduleVO => ({
  workflowNodeId: "wf-1",
  name: "Morning brief",
  parentNodeId: "folder-1",
  parentName: "Sales",
  triggerNodeId: "trigger",
  schedule: { unit: "days", every: 1, at: "09:00", weekday: 1, timezone: "UTC" },
  paused: false,
  nextRunAt: "2026-12-23T09:00:00.000Z",
  simple: true,
  action: null,
  saveResult: null,
  stepCount: 1,
  runsAs: { id: "user-1", name: "Ada Lovelace" },
  lastRun: null,
  canEdit: true,
  ...overrides,
});

const pausedAgent = schedule({
  workflowNodeId: "wf-paused",
  name: "Morning brief",
  paused: true,
  nextRunAt: null,
  action: {
    kind: "agent",
    agentSlug: "claude-acp",
    prompt: "Summarise yesterday's leads.",
    skillNodeId: "",
    skillFilePath: "",
    access: "read",
    timeoutMinutes: 30,
    session: "new",
    onPermission: "ask",
    keepInternal: true,
  },
});

const failedCode = schedule({
  workflowNodeId: "wf-failed",
  name: "Hourly sync",
  parentNodeId: null,
  parentName: null,
  schedule: { unit: "hours", every: 1, at: "09:00", weekday: 1, timezone: "UTC" },
  action: {
    kind: "function",
    code: "return 1",
    runIn: "sandbox",
    language: "python",
    packages: "",
    secrets: ["CRM_TOKEN"],
  },
  lastRun: {
    runId: "run-9",
    status: "failed",
    startedAt: "2026-12-22T08:00:00.000Z",
    updatedAt: "2026-12-22T08:00:05.000Z",
    error: `Function step "Sync" failed: ${"the CRM answered 401 Unauthorized. ".repeat(6)}`,
    agentWait: null,
  },
});

const canvasOnly = schedule({
  workflowNodeId: "wf-canvas",
  name: "Lead follow-up",
  simple: false,
  stepCount: 4,
  canEdit: false,
});

const catalog: AgentCatalogEntryVO[] = [
  {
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
  },
];

function setup(items: ScheduleVO[]) {
  let serverItems = items;
  const list = vi.fn(async (): Promise<ListSchedulesOutput> => ({ items: serverItems }));
  const resume = vi.fn(async (input: { nodeId: string }) => {
    const target = serverItems.find((item) => item.workflowNodeId === input.nodeId);
    if (!target) throw new Error("missing");
    const resumed = { ...target, paused: false, nextRunAt: "2026-12-23T09:00:00.000Z" };
    serverItems = serverItems.map((item) =>
      item.workflowNodeId === input.nodeId ? resumed : item,
    );
    return resumed;
  });
  const pause = vi.fn();
  const start = vi.fn(async (input: { nodeId: string }) => ({ id: "run-new", ...input }));
  const retry = vi.fn(async (input: { runId: string }) => ({ id: "run-retry", ...input }));
  const query = (path: string[], fn: (input: unknown) => unknown) => ({
    queryOptions: (options: { input?: unknown } = {}) => ({
      queryKey: [...path, options.input ?? null],
      queryFn: () => fn(options.input),
    }),
  });
  const orpc = {
    schedules: {
      key: () => ["schedules"],
      list: query(["schedules", "list"], list),
      pause: { mutationOptions: () => ({ mutationFn: pause }) },
      resume: { mutationOptions: () => ({ mutationFn: resume }) },
      create: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      update: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    },
    agents: { catalog: query(["agents", "catalog"], async () => catalog) },
    nodes: {
      list: query(["nodes", "list"], async () => []),
      get: query(["nodes", "get"], async () => null),
    },
    bases: { list: query(["bases", "list"], async () => []) },
    workflows: {
      start: { mutationOptions: () => ({ mutationFn: start }) },
      retry: { mutationOptions: () => ({ mutationFn: retry }) },
    },
  } as unknown as BusabaseQueryUtils;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Providers = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale="en">{children}</CoreI18nProvider>
    </QueryClientProvider>
  );
  const view = render(
    <Providers>
      <SchedulesPage orpc={orpc} />
    </Providers>,
  );
  const setServer = (next: ScheduleVO[]) => {
    serverItems = next;
  };
  return { ...view, client, list, pause, resume, retry, start, setServer };
}

const row = (container: HTMLElement, workflowNodeId: string) => {
  const element = container.querySelector<HTMLElement>(`[data-schedule-row="${workflowNodeId}"]`);
  if (!element) throw new Error(`row ${workflowNodeId} not rendered`);
  return element;
};

afterEach(() => {
  cleanup();
});

describe("SchedulesPage", () => {
  it("shows a paused agent schedule as paused, with Resume instead of Pause", async () => {
    const { container, resume } = setup([pausedAgent, failedCode, canvasOnly]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());

    const paused = row(container, "wf-paused");
    expect(paused.dataset.paused).toBe("true");
    expect(within(paused).getByText("Morning brief")).toBeTruthy();
    expect(paused.querySelector("[data-schedule-when]")?.textContent).toContain(
      "Every day at 09:00",
    );
    expect(paused.querySelector("[data-schedule-when]")?.textContent).toContain("UTC");
    expect(paused.querySelector("[data-schedule-next]")?.textContent).toBe(copy.paused);
    // The agent's name comes from the catalog once it loads.
    await waitFor(() =>
      expect(paused.querySelector("[data-schedule-what]")?.textContent).toBe("Agent Claude Code"),
    );
    expect(
      paused.querySelector("[data-last-run-status]")?.getAttribute("data-last-run-status"),
    ).toBe("none");
    expect(paused.querySelector('[data-schedule-action="pause"]')).toBeNull();
    expect(paused.querySelector('[data-schedule-action="retry"]')).toBeNull();
    expect(paused.querySelector("[data-schedule-runs-as]")?.textContent).toBe("Ada Lovelace");

    fireEvent.click(
      paused.querySelector<HTMLElement>('[data-schedule-action="resume"]') as Element,
    );
    await waitFor(() => expect(resume).toHaveBeenCalled());
    expect(resume.mock.calls[0]?.[0]).toEqual({ nodeId: "wf-paused" });
    await waitFor(() => expect(row(container, "wf-paused").dataset.paused).toBe("false"));
  });

  it("shows a failed run's error, truncated until expanded, and retries the failed step", async () => {
    const { container, retry } = setup([pausedAgent, failedCode, canvasOnly]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());

    const failed = row(container, "wf-failed");
    expect(failed.dataset.paused).toBe("false");
    expect(failed.querySelector("[data-schedule-when]")?.textContent).toBe("Every hour");
    expect(failed.querySelector("[data-schedule-what]")?.textContent).toBe("Run code (Python)");
    expect(failed.textContent).toContain(copy.rootFolder);
    const last = failed.querySelector<HTMLElement>("[data-last-run-status]");
    expect(last?.dataset.lastRunStatus).toBe("failed");
    const fullError = failedCode.lastRun?.error ?? "";
    expect(last?.textContent).toContain(copy.lastFailed);
    expect(last?.textContent).not.toContain(fullError);
    fireEvent.click(failed.querySelector("[data-last-run-error-toggle]") as Element);
    expect(failed.querySelector("[data-last-run-status]")?.textContent).toContain(fullError);

    const retryButton = failed.querySelector<HTMLElement>('[data-schedule-action="retry"]');
    expect(retryButton?.getAttribute("title")).toBe(copy.retryRunHint);
    fireEvent.click(retryButton as Element);
    await waitFor(() => expect(retry).toHaveBeenCalled());
    expect(retry.mock.calls[0]?.[0]).toEqual({ runId: "run-9" });
    await waitFor(() =>
      expect(failed.querySelector("[data-schedule-notice]")?.textContent).toBe(copy.retryStarted),
    );
  });

  it("says a run started until it finishes, then links to it", async () => {
    const daily = schedule({ workflowNodeId: "wf-daily", name: "Daily brief" });
    const lastRun = (status: "running" | "completed") => ({
      runId: "run-new",
      status,
      startedAt: "2026-12-22T09:00:00.000Z",
      updatedAt: "2026-12-22T09:01:00.000Z",
      error: null,
      agentWait: null,
    });
    const { container, client, start, setServer } = setup([daily]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());

    setServer([{ ...daily, lastRun: lastRun("running") }]);
    fireEvent.click(
      row(container, "wf-daily").querySelector('[data-schedule-action="run-now"]') as Element,
    );
    await waitFor(() => expect(start).toHaveBeenCalled());
    await waitFor(() =>
      expect(row(container, "wf-daily").querySelector("[data-schedule-notice]")?.textContent).toBe(
        copy.runStarted,
      ),
    );

    setServer([{ ...daily, lastRun: lastRun("completed") }]);
    await client.invalidateQueries();
    await waitFor(() =>
      expect(
        row(container, "wf-daily")
          .querySelector("[data-last-run-status]")
          ?.getAttribute("data-last-run-status"),
      ).toBe("completed"),
    );
    const finished = row(container, "wf-daily");
    expect(finished.querySelector("[data-schedule-notice]")).toBeNull();
    expect(
      finished.querySelector("[data-schedule-open-run]")?.getAttribute("data-schedule-open-run"),
    ).toBe("run-new");
  });

  it("describes a schedule extended on its canvas by its steps, without actions for a reader", async () => {
    const { container } = setup([canvasOnly]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());
    const canvas = row(container, "wf-canvas");
    expect(canvas.querySelector("[data-schedule-what]")?.textContent).toBe("Workflow · 4 steps");
    expect(canvas.querySelector("[data-schedule-action]")).toBeNull();
  });

  it("opens a schedule extended on its canvas ready to edit, not on its Runs tab", async () => {
    window.history.replaceState(null, "", "/schedules");
    const { container } = setup([{ ...canvasOnly, canEdit: true }]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());
    const open = row(container, "wf-canvas").querySelector('[data-schedule-action="open-canvas"]');
    fireEvent.click(open as Element);
    await waitFor(() => expect(window.location.pathname).toBe("/workflow/wf-canvas"));
    expect(window.location.hash).toBe("");
  });

  it("opens a one-step schedule's form from its name, and its canvas from there", async () => {
    window.history.replaceState(null, "", "/schedules");
    const { container } = setup([
      schedule({
        workflowNodeId: "wf-simple",
        name: "Sync CRM",
        action: {
          kind: "function",
          code: "return 1",
          runIn: "server",
          language: "javascript",
          packages: "",
          secrets: [],
        },
      }),
    ]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());
    fireEvent.click(
      row(container, "wf-simple").querySelector("[data-schedule-name-link]") as Element,
    );
    // The dialog renders in a portal, outside the test container.
    const find = <T extends HTMLElement>(selector: string) => {
      const element = document.querySelector<T>(selector);
      if (!element) throw new Error(`${selector} not rendered`);
      return element;
    };
    expect(find<HTMLInputElement>("[data-schedule-name]").value).toBe("Sync CRM");
    expect(window.location.pathname).toBe("/schedules");

    // Typed changes are not dropped on the way to the canvas.
    const toCanvas = () => find<HTMLButtonElement>("[data-schedule-open-canvas]");
    fireEvent.change(find("[data-schedule-name]"), { target: { value: "Sync CRM 2" } });
    expect(toCanvas().disabled).toBe(true);
    fireEvent.change(find("[data-schedule-name]"), { target: { value: "Sync CRM" } });
    expect(toCanvas().disabled).toBe(false);
    fireEvent.click(toCanvas());
    await waitFor(() => expect(window.location.pathname).toBe("/workflow/wf-simple"));
    expect(document.querySelector("[data-schedule-form]")).toBeNull();
  });

  it("links a reader's schedule name to its canvas, since the form is for editing", async () => {
    const { container } = setup([schedule({ workflowNodeId: "wf-read", canEdit: false })]);
    await waitFor(() => expect(container.querySelector("[data-schedules-table]")).not.toBeNull());
    expect(
      row(container, "wf-read").querySelector("[data-schedule-name-link]")?.getAttribute("href"),
    ).toContain("/workflow/wf-read");
  });

  it("explains the page and offers New schedule when there are none", async () => {
    const { container } = setup([]);
    await waitFor(() => expect(container.querySelector("[data-schedules-empty]")).not.toBeNull());
    expect(container.textContent).toContain(copy.emptyBody);
    expect(container.querySelector("[data-schedules-new]")).not.toBeNull();
    // The longer help stays one line until opened.
    expect(container.querySelector("[data-schedules-help]")).toBeNull();
    fireEvent.click(container.querySelector("[data-schedules-help-toggle]") as Element);
    expect(container.querySelector("[data-schedules-help]")?.textContent).toBe(copy.helpBody);
  });
});
