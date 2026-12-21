// @vitest-environment jsdom

import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BaseFieldVO, BaseVO, RecordVO, ViewConfigVO, ViewVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { GRID_GROUP_PAGE_SIZE } from "../hooks/use-grouped-grid-data";
import { SubmitPermissionProvider } from "./split-submit-button";

vi.mock("wouter", async (original) => ({
  ...(await original<typeof import("wouter")>()),
  useSearch: () => "",
  useLocation: () => ["/base/deals/grid", vi.fn()],
}));
vi.mock("openlib/ui/dashboard", () => ({
  useAddDemoParam: () => (href: string) => href,
  SPALink: ({ children, ...props }: { children: ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
const { BusaBaseTable } = await import("./base-table");

const field = (slug: string, type: BaseFieldVO["type"], position: number, options = {}) =>
  ({
    id: `fld_${slug}`,
    baseId: "base",
    slug,
    name: slug[0]?.toUpperCase() + slug.slice(1),
    type,
    position,
    required: false,
    options,
  }) as BaseFieldVO;

const base: BaseVO = {
  id: "base",
  nodeId: "node",
  slug: "deals",
  name: "Deals",
  description: "",
  reviewPolicy: { kind: "single", requiredApprovals: 1 },
  createdAt: "2026-11-25T00:00:00Z",
  fields: [
    field("title", "text", 0),
    field("stage", "select", 1, {
      choices: [
        { id: "c_lead", name: "Lead", color: "cyan" },
        { id: "c_won", name: "Won", color: "emerald" },
        { id: "c_lost", name: "Lost", color: "rose" },
      ],
    }),
    field("amount", "number", 2),
    field("done", "checkbox", 3),
  ],
};
const record = (id: string, payload: Record<string, unknown>): RecordVO => ({
  id,
  baseId: base.id,
  headCommitId: `cmt_${id}`,
  parentRecordId: null,
  parentCommitId: null,
  status: "active",
  createdBy: "owner",
  archivedAt: null,
  createdAt: base.createdAt,
  updatedAt: base.createdAt,
  base,
  headCommit: {
    id: `cmt_${id}`,
    baseId: base.id,
    targetType: "base",
    nodeId: null,
    operationId: null,
    parentCommitId: null,
    payload,
    operation: "record_create",
    message: "",
    author: "owner",
    createdAt: base.createdAt,
  },
});
const view = (config: Partial<ViewConfigVO> = {}): ViewVO => ({
  id: "view",
  baseId: base.id,
  slug: "grid",
  name: "Grid",
  description: "",
  type: "table",
  config: { filters: [], sorts: [], ...config },
  status: "active",
  position: 0,
  createdBy: "owner",
  archivedAt: null,
  createdAt: base.createdAt,
  updatedAt: base.createdAt,
});

// The server's records, bucketed the way the group filters select them.
const rowsByGroup: Record<string, RecordVO[]> = {
  c_lead: Array.from({ length: 60 }, (_, index) =>
    record(`lead-${index}`, { title: `Lead ${index}`, stage: "c_lead", amount: 1 }),
  ),
  c_won: [
    record("won-1", { title: "Won 1", stage: "c_won", amount: 10 }),
    record("won-2", { title: "Won 2", stage: "c_won", amount: 20 }),
  ],
  __empty__: [record("none-1", { title: "Unsorted" })],
};

const groupRecords = vi.fn();
const listRecordsPage = vi.fn();
const client = { groupRecords, listRecordsPage } as unknown as BusabaseDashboardApiClient;

const groupKeyOf = (filter: { operator: string; value?: unknown }) =>
  filter.operator === "is_empty" ? "__empty__" : String(filter.value);

beforeEach(() => {
  groupRecords.mockReset();
  listRecordsPage.mockReset();
  groupRecords.mockImplementation(async (params: { fieldSlug?: string }) =>
    params.fieldSlug
      ? {
          // Deliberately unordered: display order comes from the field's choices.
          groups: [
            { value: "c_won", count: 2, aggregates: { "sum:amount": 30 } },
            { value: null, count: 1, aggregates: { "sum:amount": null } },
            { value: "c_lead", count: 60, aggregates: { "sum:amount": 60 } },
          ],
          total: 63,
        }
      : { groups: [{ value: null, count: 63, aggregates: { "sum:amount": 90 } }], total: 63 },
  );
  listRecordsPage.mockImplementation(
    async (params: {
      filters: Array<{ operator: string; value?: unknown }>;
      page: number;
      pageSize: number;
      totalLimit: number;
    }) => {
      const all = rowsByGroup[groupKeyOf(params.filters[0] ?? { operator: "" })] ?? [];
      const total = Math.min(all.length, params.totalLimit);
      return {
        records: all.slice((params.page - 1) * params.pageSize, params.page * params.pageSize),
        total,
        totalPages: Math.ceil(total / params.pageSize),
        page: params.page,
        totalCapped: all.length > params.totalLimit,
      };
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
    writable: true,
  });
});
afterEach(cleanup);

const renderTable = ({
  config = { groupBy: [{ fieldSlug: "stage", fieldId: "fld_stage", direction: "asc" }] },
  level = "write",
  records = [] as RecordVO[],
  onUpdateView = vi.fn().mockResolvedValue(undefined),
  find,
  container,
}: {
  config?: Partial<ViewConfigVO>;
  level?: ApiKeyPermissionLevel;
  records?: RecordVO[];
  onUpdateView?: ReturnType<typeof vi.fn>;
  find?: { query: string; fieldId?: string };
  container?: HTMLElement;
} = {}) => {
  const onLocalGroupingChange = vi.fn();
  const activeView = view(config);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  return {
    onUpdateView,
    onLocalGroupingChange,
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <CoreI18nProvider locale="en">
          <SubmitPermissionProvider permissionLevel={level}>
            <BusaBaseTable
              activeView={activeView}
              base={base}
              client={client}
              onCreateView={vi.fn()}
              onDeleteView={vi.fn()}
              onUpdateView={onUpdateView as never}
              onLocalGroupingChange={onLocalGroupingChange}
              records={records}
              recordFind={
                find
                  ? ({
                      input: find,
                      query: find.query,
                      fieldId: find.fieldId ?? "",
                      hasQuery: true,
                      isPending: false,
                      isFetching: false,
                      setQuery: vi.fn(),
                      setFieldId: vi.fn(),
                      startComposition: vi.fn(),
                      endComposition: vi.fn(),
                      clear: vi.fn(),
                    } as never)
                  : undefined
              }
              scrollElementRef={{ current: null }}
              views={[activeView]}
            />
          </SubmitPermissionProvider>
        </CoreI18nProvider>
      </QueryClientProvider>,
      container ? { container } : undefined,
    ),
  };
};

const headers = () =>
  screen.queryAllByTestId("grid-group-header").map((header) => ({
    id: header.getAttribute("data-group-id"),
    count: within(header).getByTestId("grid-group-count").textContent,
  }));
const rowIds = () =>
  [...document.querySelectorAll("[data-record-id]")].map((row) =>
    row.getAttribute("data-record-id"),
  );

// A failed group read retries three times (`retryRecordRead`) before the footer
// offers Retry. Under coverage instrumentation on a CI runner that takes longer
// than findBy's 1s default, so these waits allow more.
const retryFooterWait = { timeout: 5000 };

describe("grouped table", () => {
  it("loads a group's rows when its header enters view", async () => {
    const observers = new Map<Element, IntersectionObserverCallback>();
    const roots: Array<Element | Document | null | undefined> = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          private callback: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          roots.push(options?.root);
        }
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        disconnect = disconnect;
      },
    );
    try {
      // The real grid scrolls inside `[data-base-detail-scroll]`; a root-less
      // observer would ignore `rootMargin` for headers clipped by that container.
      const scroller = document.createElement("div");
      scroller.setAttribute("data-base-detail-scroll", "");
      document.body.append(scroller);
      renderTable({ container: scroller });
      await waitFor(() => expect(headers()).toHaveLength(3));
      expect(listRecordsPage).not.toHaveBeenCalled();
      expect(screen.queryAllByTestId("grid-group-footer")).toHaveLength(0);
      const won = screen
        .getAllByTestId("grid-group-header")
        .find((header) => header.getAttribute("data-group-id") === "c_won");
      if (!won) throw new Error("Won group header missing");
      await waitFor(() => expect(observers.has(won)).toBe(true));
      const callback = observers.get(won);
      if (!callback) throw new Error("Won group observer missing");
      callback(
        [{ isIntersecting: true, target: won } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      expect(disconnect).toHaveBeenCalled();
      await waitFor(() => expect(rowIds()).toContain("won-1"));
      expect(listRecordsPage).toHaveBeenCalledTimes(1);
      const firstCall = listRecordsPage.mock.calls[0];
      if (!firstCall) throw new Error("Group page request missing");
      expect(groupKeyOf(firstCall[0].filters[0])).toBe("c_won");
      expect(roots.length).toBeGreaterThan(0);
      expect(roots.every((root) => root === scroller)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      document.querySelector("[data-base-detail-scroll]")?.remove();
    }
  });
  it("loads a collapsed group's rows once it is expanded", async () => {
    const observers = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        disconnect = vi.fn();
      },
    );
    try {
      renderTable();
      await waitFor(() => expect(headers()).toHaveLength(3));
      const won = () =>
        screen
          .getAllByTestId("grid-group-header")
          .find((header) => header.getAttribute("data-group-id") === "c_won") as HTMLElement;
      // Collapse the still-idle group, then expand it: it was never scrolled to.
      fireEvent.click(within(won()).getByTestId("grid-group-toggle"));
      expect(within(won()).getByTestId("grid-group-toggle").getAttribute("aria-expanded")).toBe(
        "false",
      );
      fireEvent.click(within(won()).getByTestId("grid-group-toggle"));
      expect(listRecordsPage).not.toHaveBeenCalled();
      // Expanding re-observes the header; entering view then fetches it.
      await waitFor(() => expect(observers.has(won())).toBe(true));
      observers.get(won())?.(
        [{ isIntersecting: true, target: won() } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      await waitFor(() => expect(rowIds()).toContain("won-1"));
      expect(listRecordsPage).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("does not refetch visited groups when the window regains focus", async () => {
    renderTable();
    await waitFor(() => expect(headers()).toHaveLength(3));
    // jsdom has no IntersectionObserver, so every group activates and loads.
    await waitFor(() => expect(listRecordsPage.mock.calls.length).toBeGreaterThanOrEqual(3));
    const loaded = listRecordsPage.mock.calls.length;
    // Page queries are stale as soon as they resolve (default staleTime 0), the
    // case a host without a global focus override would refetch on focus. jsdom
    // does not translate raw DOM events, so drive react-query's focus manager.
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listRecordsPage).toHaveBeenCalledTimes(loaded);
  });
  it("renders headers in choice order with exact counts, the empty group last", async () => {
    renderTable({
      config: {
        groupBy: [{ fieldSlug: "stage", direction: "asc" }],
        fieldSummaries: { amount: "sum" },
      },
    });
    await waitFor(() => expect(headers()).toHaveLength(3));
    expect(headers()).toEqual([
      { id: "c_lead", count: "60" },
      { id: "c_won", count: "2" },
      { id: "__empty__", count: "1" },
    ]);
    expect(groupRecords).toHaveBeenCalledWith({
      baseId: "base",
      viewId: "view",
      fieldSlug: "stage",
      aggregates: [{ fn: "sum", fieldSlug: "amount" }],
    });
    // Each group pages its own rows with the view and a filter selecting it.
    await waitFor(() => expect(rowIds()).toContain("none-1"));
    expect(listRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        baseId: "base",
        viewId: "view",
        filters: [{ fieldSlug: "stage", fieldType: "select", operator: "equals", value: "c_won" }],
        page: 1,
        pageSize: GRID_GROUP_PAGE_SIZE,
      }),
    );
    expect(rowIds().slice(-3)).toEqual(["won-1", "won-2", "none-1"]);
    // Per-group summaries sit under their column in the header row.
    const wonHeader = screen
      .getAllByTestId("grid-group-header")
      .find((header) => header.getAttribute("data-group-id") === "c_won") as HTMLElement;
    expect(
      wonHeader
        .querySelector('[data-summary-field="amount"] [data-summary-value]')
        ?.getAttribute("data-summary-value"),
    ).toBe("30");
    // The footer's whole-view total is a second, ungrouped call.
    await waitFor(() =>
      expect(
        screen
          .getByTestId("grid-summary-footer")
          .querySelector('[data-summary-field="amount"] [data-summary-value]')
          ?.getAttribute("data-summary-value"),
      ).toBe("90"),
    );
    // The toolbar and the footer both count the whole grouped view.
    expect(screen.getAllByText("63 records")).toHaveLength(2);
    expect(screen.getByTestId("grid-summary-count").textContent).toBe("63 records");
  });

  it("keeps grouped rows when per-group summaries fail", async () => {
    groupRecords.mockImplementation(
      async (params: { fieldSlug?: string; aggregates?: unknown[] }) => {
        if (params.fieldSlug && params.aggregates) throw new Error("summary timeout");
        return params.fieldSlug
          ? {
              groups: [
                { value: "c_won", count: 2 },
                { value: null, count: 1 },
                { value: "c_lead", count: 60 },
              ],
              total: 63,
            }
          : { groups: [{ value: null, count: 63, aggregates: { "sum:amount": 90 } }], total: 63 };
      },
    );
    renderTable({
      config: {
        groupBy: [{ fieldSlug: "stage", direction: "asc" }],
        fieldSummaries: { amount: "sum" },
      },
    });

    await waitFor(() => expect(headers()).toHaveLength(3));
    await waitFor(() => expect(rowIds()).toContain("won-1"));
    const wonHeader = screen
      .getAllByTestId("grid-group-header")
      .find((header) => header.getAttribute("data-group-id") === "c_won") as HTMLElement;
    expect(wonHeader.querySelector('[data-summary-fn="sum"]')?.textContent).toContain("—");
    expect(screen.queryByTestId("grid-groups-error")).toBeNull();
  });

  it("reverses choice order for desc, keeping the empty group last", async () => {
    renderTable({ config: { groupBy: [{ fieldSlug: "stage", direction: "desc" }] } });
    await waitFor(() => expect(headers()).toHaveLength(3));
    expect(headers().map((header) => header.id)).toEqual(["c_won", "c_lead", "__empty__"]);
  });

  it("collapses a group without fetching its rows, and expands it again", async () => {
    renderTable();
    await waitFor(() => expect(rowIds()).toContain("won-2"));
    const won = () =>
      screen
        .getAllByTestId("grid-group-header")
        .find((header) => header.getAttribute("data-group-id") === "c_won") as HTMLElement;
    const toggle = within(won()).getByTestId("grid-group-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(rowIds()).not.toContain("won-1"));
    expect(rowIds()).toContain("none-1");
    expect(within(won()).getByTestId("grid-group-toggle").getAttribute("aria-expanded")).toBe(
      "false",
    );
    // The header and its exact count stay.
    expect(within(won()).getByTestId("grid-group-count").textContent).toBe("2");
    fireEvent.click(within(won()).getByTestId("grid-group-toggle"));
    await waitFor(() => expect(rowIds()).toContain("won-1"));
  });

  it("fetches no rows for a collapsed group, even when records refresh", async () => {
    const { queryClient } = renderTable();
    await waitFor(() => expect(rowIds()).toContain("none-1"));
    const lead = screen
      .getAllByTestId("grid-group-header")
      .find((header) => header.getAttribute("data-group-id") === "c_lead") as HTMLElement;
    fireEvent.click(within(lead).getByTestId("grid-group-toggle"));
    await waitFor(() => expect(rowIds()).not.toContain("lead-0"));
    expect(screen.queryByTestId("grid-group-load-more")).toBeNull();
    const isLeadRequest = (call: unknown[]) =>
      (call[0] as { filters: Array<{ value?: unknown }> }).filters[0]?.value === "c_lead";
    const leadCallsBefore = listRecordsPage.mock.calls.filter(isLeadRequest).length;
    const callsBefore = listRecordsPage.mock.calls.length;
    // A refresh refetches every mounted row query; the collapsed group has none.
    await queryClient.invalidateQueries({ queryKey: ["busabase"] });
    await waitFor(() => expect(listRecordsPage.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(listRecordsPage.mock.calls.filter(isLeadRequest).length).toBe(leadCallsBefore);
    expect(rowIds()).toContain("won-1");
  });

  it("loads the next page of one group with Load more", async () => {
    renderTable();
    await waitFor(() => expect(rowIds()).toContain("lead-49"));
    expect(rowIds()).not.toContain("lead-50");
    const loadMore = screen.getByTestId("grid-group-load-more");
    expect(loadMore.textContent).toBe("Load 10 more");
    fireEvent.click(loadMore);
    await waitFor(() => expect(rowIds()).toContain("lead-59"));
    expect(listRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [{ fieldSlug: "stage", fieldType: "select", operator: "equals", value: "c_lead" }],
        page: 2,
      }),
    );
    expect(screen.queryByTestId("grid-group-load-more")).toBeNull();
    // Lead rows still come before Won rows: groups never interleave.
    expect(rowIds().indexOf("lead-59")).toBeLessThan(rowIds().indexOf("won-1"));
  });

  it("keeps loaded rows and retries a failed second page of a group", async () => {
    const readPage = listRecordsPage.getMockImplementation();
    if (!readPage) throw new Error("Expected the page fixture");
    let failSecondPage = true;
    listRecordsPage.mockImplementation(async (input) => {
      if (input.page === 2 && failSecondPage) throw new Error("Connection interrupted");
      return readPage(input);
    });
    renderTable();
    await waitFor(() => expect(rowIds()).toContain("lead-49"));
    fireEvent.click(screen.getByTestId("grid-group-load-more"));
    const retry = await screen.findByRole("button", { name: "Retry" }, retryFooterWait);
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(50);
    expect(rowIds()).toContain("won-1");
    expect(rowIds()).not.toContain("lead-50");
    expect(screen.getByRole("alert").textContent).toContain("Could not load");

    failSecondPage = false;
    fireEvent.click(retry);
    await waitFor(() => expect(rowIds()).toContain("lead-59"));
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(60);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByTestId("grid-group-load-more")).toBeNull();
  });

  it("retains cached pages and offers retry when refreshing a later page fails", async () => {
    const readPage = listRecordsPage.getMockImplementation();
    if (!readPage) throw new Error("Expected the page fixture");
    let failSecondPage = false;
    listRecordsPage.mockImplementation(async (input) => {
      if (input.page === 2 && failSecondPage) throw new Error("Connection interrupted");
      return readPage(input);
    });
    const { queryClient } = renderTable();
    await waitFor(() => expect(rowIds()).toContain("lead-49"));
    fireEvent.click(screen.getByTestId("grid-group-load-more"));
    await waitFor(() => expect(rowIds()).toContain("lead-59"));

    failSecondPage = true;
    await queryClient.invalidateQueries({ queryKey: ["busabase"] });
    const retry = await screen.findByRole("button", { name: "Retry" }, retryFooterWait);
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(60);
    failSecondPage = false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(60);
  });

  it("retains the cached first page and retries after a background refresh fails", async () => {
    const readPage = listRecordsPage.getMockImplementation();
    if (!readPage) throw new Error("Expected the page fixture");
    let failFirstPage = false;
    listRecordsPage.mockImplementation(async (input) => {
      if (input.page === 1 && failFirstPage) throw new Error("Connection interrupted");
      return readPage(input);
    });
    const { queryClient } = renderTable();
    await waitFor(() => expect(rowIds()).toContain("lead-49"));
    expect(rowIds()).not.toContain("lead-50");

    failFirstPage = true;
    await queryClient.invalidateQueries({ queryKey: ["busabase"] });
    const lead = screen
      .getAllByTestId("grid-group-footer")
      .find((footer) => footer.getAttribute("data-group-id") === "c_lead");
    if (!lead) throw new Error("Expected the Lead group's retry footer");
    const retry = await within(lead).findByRole("button", { name: "Retry" }, retryFooterWait);
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(50);
    expect(rowIds()).toContain("won-1");

    failFirstPage = false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(50);
    fireEvent.click(screen.getByTestId("grid-group-load-more"));
    await waitFor(() => expect(rowIds()).toContain("lead-59"));
    expect(rowIds().filter((id) => id?.startsWith("lead-"))).toHaveLength(60);
  });

  it("moves an edited record to its new group when record queries are invalidated", async () => {
    const { queryClient } = renderTable();
    await waitFor(() => expect(rowIds()).toContain("won-1"));
    // The edit lands server-side: won-1 is now a lead. The dashboard's refresh
    // invalidates the records.listPage prefix, which these queries live under.
    const moved = record("won-1", { title: "Won 1", stage: "c_lead", amount: 10 });
    const original = { lead: rowsByGroup.c_lead, won: rowsByGroup.c_won };
    rowsByGroup.c_lead = [moved, ...(original.lead ?? [])];
    rowsByGroup.c_won = (original.won ?? []).filter((row) => row.id !== "won-1");
    groupRecords.mockImplementation(async () => ({
      groups: [
        { value: "c_won", count: 1 },
        { value: null, count: 1 },
        { value: "c_lead", count: 61 },
      ],
      total: 63,
    }));
    try {
      await queryClient.invalidateQueries({ queryKey: ["busabase"] });
      await waitFor(() =>
        expect(headers()).toEqual([
          { id: "c_lead", count: "61" },
          { id: "c_won", count: "1" },
          { id: "__empty__", count: "1" },
        ]),
      );
      await waitFor(() => expect(rowIds().indexOf("won-1")).toBe(0));
      expect(rowIds().indexOf("won-2")).toBeGreaterThan(rowIds().indexOf("lead-48"));
    } finally {
      rowsByGroup.c_lead = original.lead;
      rowsByGroup.c_won = original.won;
    }
  });

  it("scopes counts, summaries and every group's rows to the active find", async () => {
    const find = { query: "lead", fieldId: "fld_title" };
    renderTable({
      config: {
        groupBy: [{ fieldSlug: "stage", direction: "asc" }],
        fieldSummaries: { amount: "sum" },
      },
      find,
    });
    await waitFor(() => expect(rowIds()).toContain("none-1"));
    expect(groupRecords).toHaveBeenCalledWith(
      expect.objectContaining({ fieldSlug: "stage", find }),
    );
    // The footer's whole-view call carries the same find.
    await waitFor(() =>
      expect(groupRecords).toHaveBeenCalledWith(
        expect.not.objectContaining({ fieldSlug: expect.anything() }),
      ),
    );
    for (const [params] of groupRecords.mock.calls) expect(params).toMatchObject({ find });
    expect(listRecordsPage.mock.calls.length).toBeGreaterThan(0);
    for (const [params] of listRecordsPage.mock.calls) expect(params).toMatchObject({ find });
  });

  it("ignores the page query's rows while grouped", async () => {
    renderTable({ records: [record("page-row", { title: "From the page query" })] });
    await waitFor(() => expect(headers()).toHaveLength(3));
    expect(rowIds()).not.toContain("page-row");
  });

  it.each([
    ["a deleted field", { groupBy: [{ fieldSlug: "gone", direction: "asc" as const }] }],
    ["a non-groupable field", { groupBy: [{ fieldSlug: "amount", direction: "asc" as const }] }],
    [
      "a stale field id",
      { groupBy: [{ fieldSlug: "stage", fieldId: "fld_deleted", direction: "asc" as const }] },
    ],
  ])("falls back to the ungrouped grid for %s", async (_label, config) => {
    renderTable({ config, records: [record("page-row", { title: "From the page query" })] });
    expect(rowIds()).toEqual(["page-row"]);
    expect(screen.queryByTestId("grid-group-header")).toBeNull();
    expect(groupRecords).not.toHaveBeenCalled();
    expect(listRecordsPage).not.toHaveBeenCalled();
  });

  it("groups by a checkbox, unchecked first", async () => {
    groupRecords.mockResolvedValue({
      groups: [
        { value: "true", count: 1 },
        { value: "false", count: 2 },
      ],
      total: 3,
    });
    listRecordsPage.mockResolvedValue({ records: [], total: 0, totalPages: 0, page: 1 });
    renderTable({ config: { groupBy: [{ fieldSlug: "done", direction: "asc" }] } });
    await waitFor(() => expect(headers()).toHaveLength(2));
    expect(headers().map((header) => header.id)).toEqual(["false", "true"]);
    expect(screen.getByText("Unchecked")).toBeTruthy();
    await waitFor(() =>
      expect(listRecordsPage).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: [{ fieldSlug: "done", fieldType: "checkbox", operator: "is_false" }],
        }),
      ),
    );
  });
});

describe("group control", () => {
  it("lists only select and checkbox fields and saves one level in place", async () => {
    const { onUpdateView } = renderTable({ config: {} });
    fireEvent.click(screen.getByTestId("group-control"));
    expect(screen.getByTestId("group-option-none")).toBeTruthy();
    expect(screen.getByTestId("group-option-stage")).toBeTruthy();
    expect(screen.getByTestId("group-option-done")).toBeTruthy();
    expect(screen.queryByTestId("group-option-title")).toBeNull();
    expect(screen.queryByTestId("group-option-amount")).toBeNull();
    fireEvent.click(screen.getByTestId("group-option-stage"));
    fireEvent.click(screen.getByTestId("group-order-desc"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(onUpdateView).toHaveBeenCalledWith(
        expect.objectContaining({ id: "view" }),
        { config: { groupBy: [{ fieldSlug: "stage", fieldId: "fld_stage", direction: "desc" }] } },
        { mergeImmediately: true, preserveLocation: true },
      ),
    );
  });

  it("clears saved grouping and lets read-only viewers group locally", async () => {
    const { onUpdateView } = renderTable();
    fireEvent.click(screen.getByTestId("group-control"));
    expect((screen.getByTestId("group-option-stage") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId("group-option-none"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(onUpdateView).toHaveBeenCalledWith(
        expect.anything(),
        { config: { groupBy: [] } },
        { mergeImmediately: true, preserveLocation: true },
      ),
    );
    cleanup();
    const readonly = renderTable({ level: "read" });
    fireEvent.click(screen.getByTestId("group-control"));
    fireEvent.click(screen.getByTestId("group-option-none"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(readonly.onLocalGroupingChange).toHaveBeenCalledWith([]));
    expect(readonly.onUpdateView).not.toHaveBeenCalled();
  });
});
