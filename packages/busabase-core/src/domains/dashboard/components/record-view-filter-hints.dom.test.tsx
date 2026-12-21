// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BaseFieldVO, BaseVO, RecordVO, ViewVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import { filterEvaluableRecordsByViewFilters } from "../../base/utils/view-records";
import { AgentIntegrationProvider } from "../agent-integration-context";
import { DashboardVisitorProvider } from "../visitor-context";
import { RecordDetailView, RecordEditorView } from "./record-views";
import { SubmitPermissionProvider } from "./split-submit-button";

// A record created from — or opened from — a filtered view must not silently
// vanish from it: the new-record form inherits the view's filter values, and
// the record page says when the record is not in the view it came from.

Object.assign(globalThis, { React });

const timestamp = "2026-12-21T09:00:00.000Z";
const field = (
  slug: string,
  name: string,
  type: BaseFieldVO["type"],
  position: number,
  options: BaseFieldVO["options"] = {},
): BaseFieldVO => ({
  id: `fld_${slug}`,
  baseId: "bas_articles",
  slug,
  name,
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
    field("title", "Title", "text", 0),
    field("status", "Status", "select", 1, {
      choices: [
        { id: "opt_draft", name: "Draft" },
        { id: "opt_published", name: "Published" },
      ],
    }),
    field("featured", "Featured", "checkbox", 2),
    field("published-on", "Published on", "date", 3),
  ],
};

const view = (overrides: Partial<ViewVO> = {}): ViewVO => ({
  id: "viw_live",
  baseId: base.id,
  slug: "live",
  name: "Live articles",
  description: "",
  type: "table",
  config: {
    // The filter editor's default for a choice field: `contains` a picked choice.
    filters: [
      { fieldId: "fld_status", fieldSlug: "status", operator: "contains", value: "opt_published" },
      { fieldId: "fld_featured", fieldSlug: "featured", operator: "is_true" },
      // Dates are never inherited.
      { fieldId: "fld_published-on", fieldSlug: "published-on", operator: "not_empty" },
    ],
    sorts: [],
  },
  status: "active",
  position: 0,
  createdBy: "usr_kelly",
  archivedAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  ...overrides,
});

const record = (payload: Record<string, unknown>): RecordVO =>
  ({
    id: "rec_launch",
    baseId: base.id,
    status: "active",
    createdBy: "usr_kelly",
    headCommitId: "cmt_head",
    parentRecordId: null,
    parentCommitId: null,
    archivedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    base,
    headCommit: {
      id: "cmt_head",
      baseId: base.id,
      targetType: "base",
      nodeId: null,
      operationId: null,
      parentCommitId: null,
      payload,
      operation: "record_create",
      message: "",
      author: "usr_kelly",
      createdAt: timestamp,
    },
  }) as unknown as RecordVO;

afterEach(() => {
  cleanup();
});

function Providers({
  children,
  locale,
  path,
}: {
  children: ReactNode;
  locale: CoreLocale;
  path: string;
}) {
  // Kept across rerenders, so a rerender updates the page instead of remounting it.
  const [location] = React.useState(() => memoryLocation({ path }));
  const [queryClient] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <CoreI18nProvider locale={locale}>
          <AgentIntegrationProvider
            agentIntegration={{ edition: "cloud", targetSpaceId: "org_test" }}
          >
            <DashboardVisitorProvider visitorKind="member">
              <SubmitPermissionProvider permissionLevel="write">
                {children}
              </SubmitPermissionProvider>
            </DashboardVisitorProvider>
          </AgentIntegrationProvider>
        </CoreI18nProvider>
      </Router>
    </QueryClientProvider>
  );
}

function openNewRecord(sourceView: ViewVO | null, locale: CoreLocale = "en") {
  const submit = vi.fn(
    async (_base: BaseVO, _fields: Record<string, unknown>, _options?: unknown) => {},
  );
  const editor = (current: ViewVO | null) => (
    <Providers locale={locale} path="/base/articles/new?fromView=live">
      <RecordEditorView
        base={base}
        client={{} as BusabaseDashboardApiClient}
        mode="new"
        onSubmitCreate={submit}
        onSubmitError={vi.fn()}
        record={null}
        records={[]}
        sourceView={current}
      />
    </Providers>
  );
  const result = render(editor(sourceView));
  return {
    ...result,
    submit,
    rerenderWith: (next: ViewVO | null) => result.rerender(editor(next)),
  };
}

const submittedFields = async (submit: ReturnType<typeof openNewRecord>["submit"]) => {
  fireEvent.click(screen.getByRole("button", { name: "Submit Now" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  return submit.mock.calls[0]?.[1] ?? {};
};

describe("new record from a filtered view", () => {
  it("starts with the view's filter values and says where they came from", async () => {
    const live = view();
    const { submit } = openNewRecord(live);

    expect(screen.getByTestId("record-prefill-hint").textContent).toBe(
      "Prefilled from the filters of view “Live articles”: Status, Featured",
    );
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Launch notes" } });

    const fields = await submittedFields(submit);
    expect(fields).toMatchObject({
      title: "Launch notes",
      status: "opt_published",
      featured: true,
    });
    // What the form actually sends passes the inherited conditions under the
    // view's own matcher (the date condition is the person's to fill).
    const inherited = live.config.filters.slice(0, 2);
    expect(
      filterEvaluableRecordsByViewFilters(
        [{ id: "rec_new", updatedAt: timestamp, fields }],
        base.fields,
        inherited,
      ),
    ).toHaveLength(1);
  });

  it("lets the person change a prefilled value", async () => {
    const { submit } = openNewRecord(view());
    fireEvent.click(screen.getByRole("checkbox"));
    const fields = await submittedFields(submit);
    expect(fields).toMatchObject({ status: "opt_published", featured: false });
  });

  it("applies the prefill when the view arrives after the form opened", async () => {
    const { submit, rerenderWith } = openNewRecord(null);
    expect(screen.queryByTestId("record-prefill-hint")).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
    rerenderWith(view());
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true));
    expect(screen.getByTestId("record-prefill-hint")).toBeTruthy();
    expect(await submittedFields(submit)).toMatchObject({ status: "opt_published" });
  });

  it("prefills nothing and shows no hint for an OR view or a view without filters", async () => {
    const or = view({ config: { ...view().config, filterConjunction: "or" } });
    const { submit } = openNewRecord(or);
    expect(screen.queryByTestId("record-prefill-hint")).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
    const fields = await submittedFields(submit);
    expect(fields.status).toBe("");
    cleanup();

    openNewRecord(view({ config: { filters: [], sorts: [] } }));
    expect(screen.queryByTestId("record-prefill-hint")).toBeNull();
  });

  it("names the view and fields in Chinese", () => {
    openNewRecord(view(), "zh-CN");
    expect(screen.getByTestId("record-prefill-hint").textContent).toBe(
      "已按视图「Live articles」的筛选条件预填：Status、Featured",
    );
  });
});

function openRecord(
  shown: RecordVO,
  sourceView: ViewVO | null | undefined,
  locale: CoreLocale = "en",
) {
  const client = {
    listRecordChangeRequests: vi.fn(async () => []),
    listComments: vi.fn(async () => []),
  } as unknown as BusabaseDashboardApiClient;
  const page = (current: RecordVO) => (
    <Providers locale={locale} path="/base/articles/rec_launch?fromView=live">
      <RecordDetailView
        baseSlug="articles"
        client={client}
        onDeleteChangeRequest={async () => undefined}
        record={current}
        records={[current]}
        sourceView={sourceView}
      />
    </Providers>
  );
  const result = render(page(shown));
  return { ...result, rerenderRecord: (next: RecordVO) => result.rerender(page(next)) };
}

const matching = {
  title: "Launch",
  status: "opt_published",
  featured: true,
  "published-on": "2026-12-21",
};

describe("record page opened from a view", () => {
  it("says the record is not in its source view when it fails the view's filters", () => {
    openRecord(record({ ...matching, status: "opt_draft" }), view());
    expect(screen.getByTestId("record-not-in-source-view").textContent).toBe(
      "This record isn't in view “Live articles” — it doesn't match the view's filters, so you won't see it there.",
    );
  });

  it("stays quiet when the record matches, or when there is no filtered source view", () => {
    openRecord(record(matching), view());
    expect(screen.queryByTestId("record-not-in-source-view")).toBeNull();
    cleanup();
    openRecord(record({ title: "Draft" }), null);
    expect(screen.queryByTestId("record-not-in-source-view")).toBeNull();
    cleanup();
    openRecord(record({ title: "Draft" }), view({ config: { filters: [], sorts: [] } }));
    expect(screen.queryByTestId("record-not-in-source-view")).toBeNull();
    cleanup();
    // A view of another Base says nothing about this record.
    openRecord(record({ title: "Draft" }), view({ baseId: "bas_other" }));
    expect(screen.queryByTestId("record-not-in-source-view")).toBeNull();
  });

  it("follows an edit that moves the record out of the view", () => {
    const { rerenderRecord } = openRecord(record(matching), view());
    expect(screen.queryByTestId("record-not-in-source-view")).toBeNull();
    rerenderRecord(record({ ...matching, featured: false }));
    expect(screen.getByTestId("record-not-in-source-view")).toBeTruthy();
  });

  it("explains it in Chinese", () => {
    openRecord(record({ title: "Draft" }), view(), "zh-CN");
    expect(screen.getByTestId("record-not-in-source-view").textContent).toBe(
      "这条记录不在视图「Live articles」里：它不符合该视图的筛选条件，所以回到该视图时看不到它。",
    );
  });
});
