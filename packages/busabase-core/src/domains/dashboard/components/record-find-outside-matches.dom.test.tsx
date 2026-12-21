// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BaseFieldVO, BaseVO, RecordVO, ViewConfigVO, ViewVO } from "busabase-contract/types";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import type { RecordFindControl } from "../hooks/use-record-find";
import { SubmitPermissionProvider } from "./split-submit-button";

// A find that comes back empty in a view looks once more across the whole
// Base, so a record created elsewhere (often by an agent) is not taken for gone.

vi.mock("wouter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wouter")>()),
  useSearch: () => "space=shop",
  useLocation: () => ["/base/articles/live", vi.fn()],
}));
vi.mock("openlib/ui/dashboard", () => ({
  useAddDemoParam: () => (href: string) => href,
  SPALink: ({ children, ...props }: { children: ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ scrollMargin }: { scrollMargin: number }) => ({
    getTotalSize: () => 0,
    getVirtualItems: () => [],
    options: { scrollMargin },
  }),
}));

const { BusaBaseTable } = await import("./base-table");
const { BusaBaseGantt } = await import("./base-gantt");
// jsdom has no layout; the view tabs reveal the active tab on mount.
Element.prototype.scrollIntoView ??= () => {};

const timestamp = "2026-12-21T00:00:00Z";
const field = (
  slug: string,
  type: BaseFieldVO["type"],
  position: number,
  options: BaseFieldVO["options"] = {},
): BaseFieldVO => ({
  id: `fld_${slug}`,
  baseId: "bas_articles",
  slug,
  name: slug,
  type,
  required: false,
  position,
  options,
});
const base: BaseVO = {
  id: "bas_articles",
  nodeId: "nod_articles",
  slug: "articles",
  name: "Articles",
  description: "",
  reviewPolicy: { kind: "single", requiredApprovals: 1 },
  createdAt: timestamp,
  fields: [
    field("title", "text", 0),
    field("status", "select", 1, {
      choices: [
        { id: "opt_draft", name: "Draft" },
        { id: "opt_published", name: "Published" },
      ],
    }),
    field("start", "date", 2),
    field("end", "date", 3),
  ],
};
const view = (type: ViewVO["type"], config: Partial<ViewConfigVO> = {}): ViewVO => ({
  id: `viw_${type}`,
  baseId: base.id,
  slug: `live-${type}`,
  name: "Live",
  description: "",
  type,
  config: {
    filters: [{ fieldSlug: "status", operator: "equals", value: "opt_published" }],
    sorts: [],
    ...config,
  },
  status: "active",
  position: 0,
  createdBy: "usr_kelly",
  archivedAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
});
const record = (index: number, title = `Agent draft ${index}`): RecordVO => ({
  id: `rec_${index}`,
  baseId: base.id,
  headCommitId: `cmt_${index}`,
  parentRecordId: null,
  parentCommitId: null,
  status: "active",
  createdBy: "usr_agent",
  archivedAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  base,
  headCommit: {
    id: `cmt_${index}`,
    baseId: base.id,
    targetType: "base",
    nodeId: null,
    operationId: null,
    parentCommitId: null,
    payload: { title, status: "opt_draft", start: "2026-12-01", end: "2026-12-02" },
    operation: "record_create",
    message: "",
    author: "usr_agent",
    createdAt: timestamp,
  },
});

type PageInput = Parameters<BusabaseDashboardApiClient["listRecordsPage"]>[0];
type PageOutput = Awaited<ReturnType<BusabaseDashboardApiClient["listRecordsPage"]>>;
const pageOf = (input: PageInput, rows: RecordVO[], total = rows.length): PageOutput => ({
  records: rows.slice(0, input.pageSize ?? rows.length),
  total,
  totalPages: total ? Math.ceil(total / (input.pageSize ?? 50)) : 0,
  page: input.page ?? 1,
});
/** Nothing matches inside the view; `outside` matches across the Base. */
const makeClient = (outside: RecordVO[]) => {
  const listRecordsPage = vi.fn(async (input: PageInput): Promise<PageOutput> => {
    if (input.viewId) {
      // A timeline's mode probe (no find) sees a small view; every find in the view is empty.
      return input.find ? pageOf(input, []) : pageOf(input, [record(99)], 1);
    }
    return pageOf(input, outside);
  });
  return {
    client: { listRecordsPage } as unknown as BusabaseDashboardApiClient,
    listRecordsPage,
  };
};
const outsideCalls = (listRecordsPage: ReturnType<typeof makeClient>["listRecordsPage"]) =>
  listRecordsPage.mock.calls.filter(([input]) => !input.viewId);

const committedFind = (query = "agent", overrides: Partial<RecordFindControl> = {}) =>
  ({
    input: { query },
    query,
    fieldId: "",
    hasQuery: true,
    isPending: false,
    isFetching: false,
    setQuery: vi.fn(),
    setFieldId: vi.fn(),
    startComposition: vi.fn(),
    endComposition: vi.fn(),
    clear: vi.fn(),
    ...overrides,
  }) satisfies RecordFindControl;

function renderTable(
  client: BusabaseDashboardApiClient,
  props: Partial<ComponentProps<typeof BusaBaseTable>> & { activeView: ViewVO },
  locale: CoreLocale = "en",
) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale={locale}>
        <SubmitPermissionProvider permissionLevel="write">
          <BusaBaseTable
            base={base}
            client={client}
            onCreateView={vi.fn()}
            onDeleteView={vi.fn()}
            onUpdateView={vi.fn()}
            records={[]}
            scrollElementRef={{ current: null }}
            views={[props.activeView]}
            {...props}
          />
        </SubmitPermissionProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe("empty find in a view, with matches elsewhere in the table", () => {
  it("table: counts them and links up to five records back with this view as their source", async () => {
    const { client, listRecordsPage } = makeClient(
      Array.from({ length: 7 }, (_, index) => record(index + 1)),
    );
    const table = view("table");
    renderTable(client, { activeView: table, recordFind: committedFind() });

    const outside = await screen.findByTestId("record-find-outside-view");
    expect(screen.getByTestId("base-record-find-empty").textContent).toContain(
      "No matching records in this view.",
    );
    expect(outside.textContent).toContain(
      "7 matching records in this table aren't shown in this view:",
    );
    const links = within(outside).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Agent draft 1",
      "Agent draft 2",
      "Agent draft 3",
      "Agent draft 4",
      "Agent draft 5",
    ]);
    expect(links[0]?.getAttribute("href")).toBe(
      "/base/articles/rec_1?space=shop&fromView=live-table",
    );
    expect(within(outside).getByTestId("record-find-outside-more").textContent).toBe("and 2 more");
    // One read of the same find over the whole Base: no view, five records.
    expect(outsideCalls(listRecordsPage).map(([input]) => input)).toEqual([
      { baseId: base.id, find: { query: "agent" }, listMode: "table", page: 1, pageSize: 5 },
    ]);
  });

  it("table: says nothing more when the whole table has no match either", async () => {
    const { client, listRecordsPage } = makeClient([]);
    renderTable(client, { activeView: view("table"), recordFind: committedFind() });
    await screen.findByTestId("base-record-find-empty");
    await waitFor(() => expect(outsideCalls(listRecordsPage)).toHaveLength(1));
    // Let the empty answer land before checking nothing was drawn for it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId("record-find-outside-view")).toBeNull();
  });

  it("does not look outside while the find is still being typed, or without a find", async () => {
    const { client, listRecordsPage } = makeClient([record(1)]);
    const result = renderTable(client, {
      activeView: view("table"),
      recordFind: committedFind("agent", { isPending: true }),
    });
    result.unmount();
    renderTable(client, {
      activeView: view("table"),
      recordFind: committedFind("", { hasQuery: false, input: undefined }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(outsideCalls(listRecordsPage)).toHaveLength(0);
    expect(screen.queryByTestId("record-find-outside-view")).toBeNull();
  });

  it("gallery: shows the single match in Chinese", async () => {
    const { client } = makeClient([record(1, "智能体写的草稿")]);
    renderTable(client, { activeView: view("gallery"), recordFind: committedFind() }, "zh-CN");
    const outside = await screen.findByTestId("record-find-outside-view");
    expect(outside.textContent).toContain("整张表里有 1 条匹配的记录没有显示在这个视图中：");
    expect(within(outside).getByRole("link", { name: "智能体写的草稿" }).getAttribute("href")).toBe(
      "/base/articles/rec_1?space=shop&fromView=live-gallery",
    );
    expect(within(outside).queryByTestId("record-find-outside-more")).toBeNull();
  });

  it("kanban: lists them once for the whole board, not per column", async () => {
    const { client, listRecordsPage } = makeClient([record(1), record(2)]);
    renderTable(client, {
      activeView: view("kanban", { stackByFieldSlug: "status" }),
      recordFind: committedFind(),
    });
    const outside = await screen.findByTestId("record-find-outside-view");
    expect(outside.textContent).toContain(
      "2 matching records in this table aren't shown in this view:",
    );
    expect(screen.getAllByTestId("record-find-outside-view")).toHaveLength(1);
    expect(within(outside).getAllByRole("link")).toHaveLength(2);
    expect(outsideCalls(listRecordsPage)).toHaveLength(1);
  });

  it("timeline: looks outside for a whole-view find", async () => {
    const { client } = makeClient([record(1)]);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <CoreI18nProvider locale="en">
          <SubmitPermissionProvider permissionLevel="write">
            <BusaBaseGantt
              activeView={view("gantt", { startFieldSlug: "start", endFieldSlug: "end" })}
              base={base}
              client={client}
              fields={base.fields}
              recordFind={committedFind()}
            />
          </SubmitPermissionProvider>
        </CoreI18nProvider>
      </QueryClientProvider>,
    );
    const outside = await screen.findByTestId("record-find-outside-view");
    expect(outside.textContent).toContain(
      "1 matching record in this table isn't shown in this view:",
    );
  });
});
