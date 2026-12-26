// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import type { CreateScheduleInput } from "busabase-contract/domains/workflow/schedules";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { defaultScheduleDraft, type ScheduleFormDraft } from "../utils/schedule-view";
import { ScheduleFormDialog } from "./schedule-form";

const copy = coreMessagesByLocale.en.schedules;

const entry = (overrides: Partial<AgentCatalogEntryVO>): AgentCatalogEntryVO => ({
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
  ...overrides,
});

const catalog: AgentCatalogEntryVO[] = [
  entry({}),
  entry({
    slug: "codex-acp",
    name: "Codex",
    available: false,
    unavailableReason: "Not installed on this computer",
  }),
];

function setup(initialDraft: ScheduleFormDraft) {
  const create = vi.fn(async (input: CreateScheduleInput) => ({ workflowNodeId: "wf-new", input }));
  const onOpenChange = vi.fn();
  const listNodes = vi.fn(async (input: unknown) =>
    (input as { types?: string[] } | undefined)?.types?.includes("folder")
      ? [{ id: "folder-1", name: "Sales", parentId: null, type: "folder" }]
      : [],
  );
  const query = (path: string[], fn: (input: unknown) => unknown) => ({
    queryOptions: (options: { input?: unknown } = {}) => ({
      queryKey: [...path, options.input ?? null],
      queryFn: () => fn(options.input),
    }),
  });
  const orpc = {
    schedules: {
      key: () => ["schedules"],
      create: { mutationOptions: () => ({ mutationFn: create }) },
      update: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    },
    agents: { catalog: query(["agents", "catalog"], async () => catalog) },
    nodes: {
      key: () => ["nodes"],
      list: query(["nodes", "list"], listNodes),
      get: query(["nodes", "get"], async () => null),
    },
    bases: { list: query(["bases", "list"], async () => []) },
  } as unknown as BusabaseQueryUtils;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Providers = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale="en">{children}</CoreI18nProvider>
    </QueryClientProvider>
  );
  render(
    <Providers>
      <ScheduleFormDialog
        initialDraft={initialDraft}
        onOpenCanvas={vi.fn()}
        onOpenChange={onOpenChange}
        open
        orpc={orpc}
        schedule={null}
      />
    </Providers>,
  );
  return { create, listNodes, onOpenChange };
}

// The dialog renders in a portal, outside the test container.
const find = <T extends Element = HTMLElement>(selector: string): T => {
  const element = document.body.querySelector<T>(selector);
  if (!element) throw new Error(`${selector} not rendered`);
  return element;
};

afterEach(() => {
  cleanup();
});

describe("ScheduleFormDialog", () => {
  it("builds the schedules.create input for an agent schedule", async () => {
    const draft: ScheduleFormDraft = {
      ...defaultScheduleDraft("folder-1"),
      schedule: { unit: "days", every: 1, at: "09:00", weekday: 1, timezone: "Asia/Shanghai" },
    };
    const { create, onOpenChange } = setup(draft);

    // Nothing filled in yet: saving says what is missing and sends nothing.
    fireEvent.click(find("[data-schedule-save]"));
    expect(find("[data-schedule-form-problem]").textContent).toBe(copy.nameRequired);
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(find("[data-schedule-name]"), { target: { value: "  Morning brief " } });
    await waitFor(() =>
      expect(
        find("[data-schedule-folder]").querySelector('option[value="folder-1"]'),
      ).not.toBeNull(),
    );
    expect(find<HTMLSelectElement>("[data-schedule-folder]").value).toBe("folder-1");

    const agentSelect = find<HTMLSelectElement>("[data-workflow-agent-slug]");
    await waitFor(() =>
      expect(agentSelect.querySelector('option[value="claude-acp"]')).not.toBeNull(),
    );
    // An agent that cannot run is listed, disabled, with its reason.
    const codex = agentSelect.querySelector<HTMLOptionElement>('option[value="codex-acp"]');
    expect(codex?.disabled).toBe(true);
    // Short in the list, so the select stays as wide as the dialog; the reason is its tooltip.
    expect(codex?.textContent).toBe("Codex: not available");
    expect(codex?.getAttribute("title")).toBe("Not installed on this computer");

    fireEvent.change(agentSelect, { target: { value: "claude-acp" } });
    // A local agent needs its person's computer to be online.
    expect(find("[data-workflow-agent-needs-computer]").textContent).toContain(
      copy.agentNeedsComputer,
    );
    fireEvent.change(find("[data-workflow-agent-prompt]"), {
      target: { value: " Summarise yesterday's leads. " },
    });
    fireEvent.click(find('[data-workflow-agent="access"] input[value="read"]'));
    fireEvent.click(find('[data-workflow-agent="session"] input[value="continue"]'));
    fireEvent.click(find('[data-workflow-agent="on-permission"] input[value="decline"]'));
    fireEvent.change(find("[data-workflow-agent-timeout]"), { target: { value: "45" } });

    fireEvent.click(find("[data-schedule-save]"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toEqual({
      name: "Morning brief",
      parentNodeId: "folder-1",
      schedule: { unit: "days", every: 1, at: "09:00", weekday: 1, timezone: "Asia/Shanghai" },
      action: {
        kind: "agent",
        agentSlug: "claude-acp",
        prompt: "Summarise yesterday's leads.",
        skillNodeId: "",
        skillFilePath: "",
        access: "read",
        timeoutMinutes: 45,
        session: "continue",
        onPermission: "decline",
        keepInternal: true,
      },
      // The steps the server adds are named in the reader's language.
      stepLabels: { trigger: "Schedule", save: "Save the result", end: "End" },
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("refreshes the node lists once saved, so the sidebar shows the new workflow", async () => {
    const { create, listNodes } = setup({
      ...defaultScheduleDraft(""),
      name: "Sync CRM",
      kind: "webhook",
      url: "https://example.com/hook",
    });
    await waitFor(() => expect(listNodes).toHaveBeenCalledTimes(1));
    fireEvent.click(find("[data-schedule-save]"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listNodes).toHaveBeenCalledTimes(2));
  });

  it("builds a Run code schedule with the Vault secret names it reads", async () => {
    const draft: ScheduleFormDraft = {
      ...defaultScheduleDraft(""),
      schedule: { unit: "hours", every: 2, at: "09:00", weekday: 1, timezone: "UTC" },
    };
    const { create } = setup(draft);

    fireEvent.change(find("[data-schedule-name]"), { target: { value: "Sync CRM" } });
    fireEvent.click(find('[data-schedule-kind-option="function"]'));
    fireEvent.change(find("[data-workflow-function-code]"), { target: { value: "return 1;" } });
    fireEvent.change(find("[data-workflow-secret-input]"), { target: { value: "crm_token" } });
    fireEvent.click(find("[data-workflow-secret-add]"));
    expect(find("[data-workflow-secret-name]").textContent).toContain("CRM_TOKEN");
    // Saved names only: the values stay in the Vault.
    expect(find("[data-workflow-secret-names]").textContent).toContain(copy.secretsHint);

    fireEvent.click(find("[data-schedule-save]"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toEqual({
      name: "Sync CRM",
      schedule: { unit: "hours", every: 2, at: "09:00", weekday: 1, timezone: "UTC" },
      action: {
        kind: "function",
        code: "return 1;",
        runIn: "server",
        language: "javascript",
        packages: "",
        secrets: ["CRM_TOKEN"],
      },
      stepLabels: { trigger: "Schedule", save: "Save the result", end: "End" },
    });
  });

  it("refuses a URL that is not a full address before sending anything", () => {
    const { create } = setup({ ...defaultScheduleDraft(""), name: "Ping" });
    fireEvent.click(find('[data-schedule-kind-option="webhook"]'));
    fireEvent.change(find("[data-workflow-webhook-url]"), {
      target: { value: "example.com/hook" },
    });
    fireEvent.click(find("[data-schedule-save]"));
    expect(find("[data-schedule-form-problem]").textContent).toBe(copy.urlInvalid);
    expect(create).not.toHaveBeenCalled();
  });
});
