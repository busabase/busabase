// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { BaseFieldVO, BaseVO, RecordVO, ViewVO } from "busabase-contract/types";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Link, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { useLocalViewGrouping } from "../hooks/use-local-view-grouping";
import { SubmitPermissionProvider } from "./split-submit-button";

// The Base page's write affordances follow the viewer's NODE level on the Base
// (`bases.get` → `viewerPermissionLevel`), not just "anonymous or not". The
// header's topbar cluster is unrelated to this suite.
vi.mock("openlib/ui/dashboard", () => ({
  SPALink: (props: ComponentProps<typeof Link>) => <Link {...props} />,
  // The column menu builds Agent prompt links.
  useAddDemoParam: () => (href: string) => href,
}));
vi.mock("./node-actions-menu", () => ({ NodeActionsMenu: () => null }));
vi.mock("./node-agent-prompts-button", () => ({ NodeAgentPromptsButton: () => null }));
vi.mock("./node-pin-button", () => ({
  NodePinButton: () => null,
  nodeSidePanelTabId: () => "tab",
}));
vi.mock("../hooks/use-register-topbar-node-actions", () => ({
  useRegisterTopbarNodeActions: () => {},
}));
vi.mock("../hooks/use-register-topbar-node-info", () => ({
  useRegisterTopbarNodeInfo: () => {},
}));
// jsdom has no layout; the table scrolls the active tab into view on mount.
Element.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const { BaseDetailView } = await import("./base-views");

const titleField: BaseFieldVO = {
  id: "fld_title",
  baseId: "bas_tasks",
  slug: "title",
  name: "Title",
  type: "text",
  required: true,
  position: 0,
  options: {},
};
const makeBase = (viewerPermissionLevel?: ApiKeyPermissionLevel): BaseVO => ({
  id: "bas_tasks",
  nodeId: "nod_tasks",
  slug: "tasks",
  name: "Tasks",
  description: "",
  reviewPolicy: { kind: "single", requiredApprovals: 1 },
  createdAt: "2026-10-01T00:00:00Z",
  fields: [
    titleField,
    { ...titleField, id: "fld_notes", slug: "notes", name: "Notes", required: false, position: 1 },
  ],
  ...(viewerPermissionLevel ? { viewerPermissionLevel } : {}),
});
const view = (id: string, position: number): ViewVO => ({
  id,
  baseId: "bas_tasks",
  slug: id,
  name: id,
  description: "",
  type: "table",
  config: { filters: [], sorts: [] },
  status: "active",
  position,
  createdBy: "usr_test",
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
});
const views = [view("grid", 0), view("other", 1)];
const record = (base: BaseVO): RecordVO => ({
  id: "rec_one",
  baseId: base.id,
  headCommitId: "cmt_one",
  parentRecordId: null,
  parentCommitId: null,
  status: "active",
  createdBy: "usr_test",
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  base,
  headCommit: {
    id: "cmt_one",
    baseId: base.id,
    targetType: "base",
    nodeId: null,
    operationId: null,
    parentCommitId: null,
    payload: { title: "Launch" },
    operation: "record_create",
    message: "",
    author: "usr_test",
    createdAt: "2026-10-01T00:00:00Z",
  },
});

const renderDetail = (options: {
  viewerPermissionLevel?: ApiKeyPermissionLevel;
  workspaceLevel?: ApiKeyPermissionLevel;
}) => {
  const base = makeBase(options.viewerPermissionLevel);
  const location = memoryLocation({ path: "/base/tasks/grid" });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (children: ReactNode) =>
    options.workspaceLevel ? (
      <SubmitPermissionProvider permissionLevel={options.workspaceLevel}>
        {children}
      </SubmitPermissionProvider>
    ) : (
      children
    );
  return render(
    <QueryClientProvider client={queryClient}>
      <CoreI18nProvider locale="en">
        <Router hook={location.hook}>
          {wrap(
            <BaseDetailView
              activeView={views[0]}
              base={base}
              client={{} as BusabaseDashboardApiClient}
              onCreateView={vi.fn()}
              onDeleteRecords={vi.fn(async () => ({ ok: 0, failed: 0 }))}
              onDeleteView={vi.fn()}
              onImportRecords={vi.fn()}
              onReorderView={vi.fn()}
              onUpdateView={vi.fn()}
              orpc={{} as BusabaseQueryUtils}
              records={[record(base)]}
              views={views}
            />,
          )}
        </Router>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
};

const newRecordLink = () => screen.queryByRole("link", { name: "New record" });
const sortableTabs = () =>
  screen.getAllByRole("link").filter((link) => link.getAttribute("aria-roledescription") !== null);

afterEach(() => cleanup());

describe("Base page affordances follow the viewer's node level", () => {
  it("hides every write affordance from a read grant, even inside a manage workspace", () => {
    renderDetail({ viewerPermissionLevel: "read", workspaceLevel: "manage" });
    expect(screen.getByText("Launch")).toBeTruthy();
    expect(newRecordLink()).toBeNull();
    expect(screen.queryByTestId("import-records")).toBeNull();
    expect(screen.queryByTestId("base-new-view-button")).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    // Edit/Delete view are the menu's only items here, so the menu goes too.
    expect(screen.queryByTestId("active-view-actions")).toBeNull();
    expect(sortableTabs()).toHaveLength(0);
  });

  it("lets a changeRequest grant propose, but not reorder the shared view tabs", () => {
    renderDetail({ viewerPermissionLevel: "changeRequest" });
    expect(newRecordLink()).toBeTruthy();
    expect(screen.getByTestId("import-records")).toBeTruthy();
    expect(screen.getByTestId("base-new-view-button")).toBeTruthy();
    expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);
    expect(screen.getByTestId("delete-view-menu-item")).toBeTruthy();
    expect(sortableTabs()).toHaveLength(0);
  });

  it("lets a write grant reorder view tabs", () => {
    renderDetail({ viewerPermissionLevel: "write", workspaceLevel: "read" });
    expect(newRecordLink()).toBeTruthy();
    expect(sortableTabs().length).toBeGreaterThan(0);
  });

  it("keeps a read grant off the column layout controls, but lets the column menu open", () => {
    renderDetail({ viewerPermissionLevel: "read", workspaceLevel: "manage" });
    const disabled = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement).disabled;
    expect(disabled("field-drag-handle-notes")).toBe(true);
    expect(disabled("field-resize-handle-notes")).toBe(true);
    // The menu still opens (agent prompts, filter/sort editors only read).
    expect(disabled("field-header-actions-notes")).toBe(false);
    fireEvent.click(screen.getByTestId("field-header-actions-notes"));
    expect((screen.getByRole("button", { name: "Hide field" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("lets a changeRequest grant change the column layout", () => {
    renderDetail({ viewerPermissionLevel: "changeRequest" });
    expect((screen.getByTestId("field-drag-handle-notes") as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((screen.getByTestId("field-resize-handle-notes") as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByTestId("field-header-actions-notes"));
    expect((screen.getByRole("button", { name: "Hide field" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("falls back to the workspace level when the Base carries no viewer level", () => {
    renderDetail({ workspaceLevel: "read" });
    expect(newRecordLink()).toBeNull();
    cleanup();
    renderDetail({});
    expect(newRecordLink()).toBeTruthy();
    expect(sortableTabs().length).toBeGreaterThan(0);
  });
});

describe("read-only temporary grouping", () => {
  it("allows anonymous local grouping even when the permission context grants writes", () => {
    const saved = view("grid", 0);
    const { result, rerender } = renderHook(
      ({ anonymous, baseId }) => useLocalViewGrouping(saved, baseId, "manage", anonymous),
      { initialProps: { anonymous: true, baseId: "bas_tasks" as string | undefined } },
    );
    expect(result.current.canGroupLocally).toBe(true);
    act(() => result.current.setGrouping([{ fieldSlug: "done", direction: "asc" }]));
    expect(result.current.effectiveView?.config.groupBy).toEqual([
      { fieldSlug: "done", direction: "asc" },
    ]);
    rerender({ anonymous: false, baseId: "bas_tasks" });
    expect(result.current.canGroupLocally).toBe(false);
    expect(result.current.effectiveView).toBe(saved);
    rerender({ anonymous: true, baseId: undefined });
    expect(result.current.canGroupLocally).toBe(false);
  });
  it("restores the saved view when switching views or gaining write access", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const location = memoryLocation({ path: "/base/tasks/grid" });
    const onUpdateView = vi.fn();
    const client = {
      groupRecords: vi.fn(async () => ({ groups: [], total: 0 })),
      listRecordsPage: vi.fn(async () => ({ records: [], total: 0, page: 1, totalPages: 0 })),
    } as unknown as BusabaseDashboardApiClient;
    const Detail = ({
      activeView,
      permission,
    }: {
      activeView: ViewVO;
      permission: ApiKeyPermissionLevel;
    }) => {
      const { effectiveView, setGrouping } = useLocalViewGrouping(
        activeView,
        "bas_tasks",
        permission,
      );
      const base = makeBase(permission);
      base.fields.push({
        ...titleField,
        id: "fld_done",
        slug: "done",
        name: "Done",
        type: "checkbox",
        required: false,
        position: 2,
      });
      return (
        <QueryClientProvider client={queryClient}>
          <CoreI18nProvider locale="en">
            <Router hook={location.hook}>
              <BaseDetailView
                activeView={effectiveView}
                onLocalGroupingChange={setGrouping}
                base={base}
                client={client}
                onCreateView={vi.fn()}
                onDeleteView={vi.fn()}
                onUpdateView={onUpdateView}
                orpc={{} as BusabaseQueryUtils}
                records={[record(base)]}
                views={views}
              />
            </Router>
          </CoreI18nProvider>
        </QueryClientProvider>
      );
    };
    const makePage = (activeView: ViewVO, permission: ApiKeyPermissionLevel) => (
      <Detail activeView={activeView} permission={permission} />
    );
    const firstView = view("grid", 0);
    const secondView = view("other", 1);
    const rendered = render(makePage(firstView, "read"));
    const groupLocally = async () => {
      fireEvent.click(screen.getByTestId("group-control"));
      fireEvent.click(screen.getByTestId("group-option-done"));
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
      await waitFor(() =>
        expect(screen.getByTestId("group-control").getAttribute("data-grouped")).toBe("true"),
      );
      expect(onUpdateView).not.toHaveBeenCalled();
    };
    await groupLocally();
    rendered.rerender(makePage(secondView, "read"));
    expect(screen.getByTestId("group-control").getAttribute("data-grouped")).toBeNull();
    rendered.rerender(makePage(firstView, "read"));
    expect(screen.getByTestId("group-control").getAttribute("data-grouped")).toBeNull();
    await groupLocally();
    rendered.rerender(makePage(firstView, "write"));
    expect(screen.getByTestId("group-control").getAttribute("data-grouped")).toBeNull();
    rendered.rerender(makePage(firstView, "read"));
    expect(screen.getByTestId("group-control").getAttribute("data-grouped")).toBeNull();
    expect(onUpdateView).not.toHaveBeenCalled();
  });
});
