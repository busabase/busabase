// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { TooltipProvider } from "kui/tooltip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import { AgentIntegrationProvider } from "../agent-integration-context";
import { type DashboardVisitorKind, DashboardVisitorProvider } from "../visitor-context";

const toastSuccess = vi.fn();
vi.mock("wouter", () => ({ useLocation: () => ["/", vi.fn()] }));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));

const { TopbarPagePrompts } = await import("./topbar-page-prompts");

const writeText = vi.fn(async (_text: string) => {});
const readTask = vi.fn();

const query = (key: string, queryFn: (...args: unknown[]) => unknown = async () => []) => ({
  queryOptions: (options?: { input?: unknown }) => ({
    queryKey: [key, options?.input ?? null],
    queryFn,
  }),
});
const orpc = {
  agents: {
    catalog: query("catalog"),
    connections: { list: query("connections") },
    sessions: { list: query("sessions"), create: { mutationOptions: () => ({}) } },
  },
  tasks: { get: query("task", readTask) },
  assets: { get: query("asset") },
  spaces: { person: query("person") },
} as unknown as BusabaseQueryUtils;

const show = (
  path: string,
  options: {
    locale?: CoreLocale;
    visitorKind?: DashboardVisitorKind;
    edition?: "cloud" | "desktop" | null;
    changeRequestTitle?: string;
    productName?: string;
    client?: QueryClient;
  } = {},
) => {
  const { locale = "en", visitorKind = "member", edition = "cloud" } = options;
  const client = options.client ?? new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale={locale} productName={options.productName}>
        <TooltipProvider>
          <DashboardVisitorProvider visitorKind={visitorKind}>
            <AgentIntegrationProvider
              agentIntegration={
                edition
                  ? { edition, promptOrigin: "https://busabase.example", targetSpaceId: "org1" }
                  : undefined
              }
            >
              <TopbarPagePrompts
                changeRequestTitle={options.changeRequestTitle}
                orpc={orpc}
                path={path}
              />
            </AgentIntegrationProvider>
          </DashboardVisitorProvider>
        </TooltipProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
};

const button = () => screen.queryByTestId("page-agent-prompts-button");
const openDialog = () => fireEvent.click(button() as HTMLElement);

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe("where the button is", () => {
  it.each(["/", "/home", "/inbox", "/inbox/crq1", "/tasks", "/tasks/personal", "/tasks/tsk1"])(
    "%s has it",
    (path) => {
      show(path);
      expect(button()).not.toBeNull();
    },
  );

  // These bring their own button; two of them would be worse than none.
  it.each(["/doc/nod1", "/base/nod1", "/base/nod1/rec1", "/base/nod1/viw1"])(
    "%s leaves it to the node",
    (path) => {
      show(path);
      expect(button()).toBeNull();
    },
  );

  it("stays away from the page that sets an agent up, and from unknown pages", () => {
    show("/agents/new");
    expect(button()).toBeNull();
    show("/nonsense");
    expect(button()).toBeNull();
  });

  it("is not offered to a visitor, nor where no address can be named", () => {
    show("/tasks", { visitorKind: "anonymous" });
    show("/tasks", { visitorKind: "embed" });
    show("/tasks", { edition: null });
    expect(button()).toBeNull();
  });
});

describe("what it copies", () => {
  it("calls the product what a white-label host calls it", async () => {
    show("/tasks", { productName: "VikaBase" });
    openDialog();
    expect((await screen.findAllByText(/"Tasks" page in VikaBase:/)).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("Busabase");
  });

  it("copies the page's address together with the chosen request", async () => {
    show("/tasks");
    openDialog();
    fireEvent.click((await screen.findAllByText("Plan my week"))[0] as HTMLElement);
    // The node dialog's introduction speaks of "this node".
    expect(screen.getByText(/It carries the address of this page/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Copy$/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls[0]?.[0] as string;
    expect(text.split("\n").slice(0, 3)).toEqual([
      'Follow this address to work on the "Tasks" page in Busabase:',
      "https://busabase.example/dashboard/org1/tasks.skill",
      "",
    ]);
    expect(text).toContain("what to do on which day this week");
  });

  it("names one task by the title the page has already loaded, and asks for nothing itself", async () => {
    const client = new QueryClient();
    client.setQueryData(["task", { taskId: "tsk1" }], { title: "Call the printer" });
    show("/tasks/tsk1", { client });
    openDialog();
    expect(
      (await screen.findAllByText(/the task "Call the printer" in Busabase/)).length,
    ).toBeGreaterThan(0);
    expect(readTask).not.toHaveBeenCalled();
  });

  it("points at this computer in the open-source edition", async () => {
    show("/inbox", { edition: "desktop", locale: "zh-CN" });
    openDialog();
    fireEvent.click(await screen.findByTestId("agent-prompts-copy-locator"));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]?.[0]).toBe(
      "照这个网址，处理 Busabase 的「收件箱」页面：\nhttps://busabase.example/dashboard/local/inbox.skill",
    );
  });

  it("copies the address with the keyboard shortcut and offers this page's own examples", async () => {
    show("/schedules");
    openDialog();
    await screen.findAllByText("Explain what runs");
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(window, { key: ".", code: "Period", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const { description } = toastSuccess.mock.calls[0]?.[1] as { description: React.ReactElement };
    expect((description.props as { examples: string[] }).examples).toEqual(["Explain what runs"]);
  });
});
