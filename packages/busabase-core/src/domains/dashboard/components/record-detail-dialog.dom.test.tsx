// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import {
  type BusabaseQueryUtils,
  createBusabaseQueryUtils,
} from "busabase-contract/api-client/react-query";
import type { RecordLayoutVO, RecordVO } from "busabase-contract/types";
import { useState } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import type { CoreLocale } from "../../../i18n/locales";
import { SourceViewProvider } from "../helpers/source-view-context";
import { DashboardVisitorProvider } from "../visitor-context";
import { RecordDetailSurface } from "./record-detail-surface";
import { RecordLayoutProvider } from "./record-layout";

vi.mock(
  "previewfile-core/client/embedded/lazy",
  () => import("../../../../tests/mocks/embedded-file-viewer"),
);

const timestamp = "2026-10-26T08:00:00.000Z";
const record = {
  id: "rec_dialog",
  baseId: "bas_customers",
  status: "active",
  createdBy: "usr_dialog",
  headCommitId: "cmt_dialog",
  createdAt: timestamp,
  updatedAt: timestamp,
  base: {
    id: "bas_customers",
    nodeId: "nod_customers",
    slug: "customers",
    name: "Customers",
    description: "",
    reviewPolicy: { kind: "single", requiredApprovals: 1 },
    createdAt: timestamp,
    fields: [
      { id: "fld_name", slug: "name", name: "Name", type: "text", options: {} },
      { id: "fld_notes", slug: "notes", name: "Notes", type: "text", options: {} },
    ],
  },
  headCommit: {
    id: "cmt_dialog",
    baseId: "bas_customers",
    targetType: "base",
    parentCommitId: null,
    payload: { name: "Acme follow-up", notes: "Read the same record details here" },
    operation: "record_create",
    author: "usr_dialog",
    createdAt: timestamp,
  },
} as unknown as RecordVO;

// Only the data responses are fixtures; the Dialog, detail body and SPA links
// exercise the actual components rather than replacement renderers.
const client = {
  listRecordChangeRequests: async () => [],
  listComments: async () => [],
} as unknown as BusabaseDashboardApiClient;

const triggers: HTMLButtonElement[] = [];

afterEach(async () => {
  cleanup();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const trigger of triggers.splice(0)) trigger.remove();
});

function renderDialog(
  locale: CoreLocale = "en",
  visitorKind: "member" | "anonymous" | "embed" = "member",
  state: {
    record?: RecordVO | null;
    records?: RecordVO[];
    layoutApi?: BusabaseQueryUtils;
    scope?: string;
    isLoading?: boolean;
    path?: string;
    sourceView?: string | null;
    onClose?: () => void;
    onArchived?: () => void;
    onRefresh?: () => Promise<void>;
    onSubmitted?: (id: string, changeRequestId: string) => Promise<void>;
    permission?: "read" | "changeRequest" | "write";
    deleteRecord?: BusabaseDashboardApiClient["createDeleteChangeRequest"];
  } = {},
) {
  const location = memoryLocation({
    path: state.path ?? "/base/customers/calendar?space=tnl_test",
    record: true,
  });
  const trigger = document.createElement("button");
  trigger.textContent = "Calendar card";
  document.body.appendChild(trigger);
  triggers.push(trigger);
  trigger.focus();

  function Preview() {
    const [open, setOpen] = useState(true);
    const [pending, setPending] = useState(false);
    const previewRecord = state.record === undefined ? record : state.record;
    const preview = (
      <RecordDetailSurface
        key={previewRecord?.id ?? "loading"}
        baseSlug="customers"
        client={
          state.deleteRecord ? { ...client, createDeleteChangeRequest: state.deleteRecord } : client
        }
        basePermissionLevel={state.permission}
        onArchived={state.onArchived ?? (() => setOpen(false))}
        onReverted={state.onRefresh}
        deletePending={pending}
        onSubmitUpdate={async () => undefined}
        onDeleteSubmitted={async (id, changeRequestId) => {
          setPending(true);
          await state.onSubmitted?.(id, changeRequestId);
        }}
        onClose={() => {
          state.onClose?.();
          setOpen(false);
        }}
        isLoading={state.isLoading}
        record={previewRecord}
        records={state.records ?? [record]}
        returnFocusTo={trigger}
      />
    );
    if (!open) return null;
    return state.sourceView === undefined ? (
      preview
    ) : (
      <SourceViewProvider slug={state.sourceView}>{preview}</SourceViewProvider>
    );
  }

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const show = () => (
    <QueryClientProvider client={queryClient}>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <CoreI18nProvider locale={locale}>
          <DashboardVisitorProvider visitorKind={visitorKind}>
            {state.layoutApi ? (
              <RecordLayoutProvider
                scope={state.scope ?? "test:user"}
                baseId={record.baseId}
                orpc={state.layoutApi}
              >
                <Preview />
              </RecordLayoutProvider>
            ) : (
              <Preview />
            )}
          </DashboardVisitorProvider>
        </CoreI18nProvider>
      </Router>
    </QueryClientProvider>
  );
  const view = render(show());
  return { location, trigger, unmount: view.unmount, rerender: () => view.rerender(show()) };
}

describe("record layout selection", () => {
  const sales: RecordLayoutVO = {
    id: "layout_sales",
    baseId: record.baseId,
    name: "Sales",
    description: "",
    createdAt: timestamp,
    updatedAt: timestamp,
    createdBy: record.createdBy,
    archivedAt: null,
    status: "active",
    config: {
      pinnedFieldIds: ["fld_notes"],
      hideEmptyFields: true,
      sections: [],
    },
  };
  const billing: RecordLayoutVO = {
    ...sales,
    id: "layout_billing",
    name: "Billing",
    config: {
      pinnedFieldIds: [],
      hideEmptyFields: true,
      sections: [
        { title: "Deleted fields", collapsed: false, fieldIds: ["old_field"] },
        { title: "Payment notes", collapsed: true, fieldIds: ["fld_notes"] },
        { title: "Other fields", collapsed: false, fieldIds: ["fld_office", "fld_region"] },
      ],
    },
  };
  const methods: string[] = [];
  const layoutApi = createBusabaseQueryUtils("http://localhost/api/rpc", {
    batch: false,
    fetch: async (request) => {
      const method = new URL(request.url).pathname.replace("/api/rpc/", "");
      methods.push(method);
      const json = method === "bases/listRecordLayouts" ? [sales, billing] : billing;
      return Response.json({ json });
    },
  });
  const path = "/base/customers/calendar?space=tnl_test&record=rec_dialog";
  afterEach(() => {
    localStorage.clear();
    methods.length = 0;
  });

  it("opens the layout design prompt from Default before any layout exists", async () => {
    const empty = createBusabaseQueryUtils("http://localhost/api/rpc", {
      batch: false,
      fetch: async () => Response.json({ json: [] }),
    });
    const { location } = renderDialog("en", "member", { path, layoutApi: empty });
    const copy = coreMessagesByLocale.en.recordView;
    const picker = await screen.findByTestId("record-layout-picker");
    await waitFor(() => expect(picker.getAttribute("aria-label")).toContain(copy.layoutDefault));
    fireEvent.pointerDown(picker, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const selected = await screen.findByRole("menuitemradio", { name: copy.layoutDefault });
    expect(selected.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText(copy.layoutDesign));
    const prompt = await screen.findByText(/record_layout_change_request/);
    expect(prompt.textContent).toContain(copy.layoutPrompt);
    expect(screen.getByTestId("agent-prompts-locator-card").textContent).toContain(
      record.base.nodeId,
    );
    expect(location.history).toEqual([path]);
  });

  it("keeps a manual choice across records, with link overrides scoped to one visit", async () => {
    const manual = renderDialog("en", "member", { path, layoutApi });
    fireEvent.pointerDown(await screen.findByTestId("record-layout-picker"), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Sales" }));
    await waitFor(() =>
      expect(document.querySelector("[data-record-pinned]")?.textContent).toContain("Notes"),
    );
    expect(manual.location.history).toEqual([`${path}&layout=layout_sales`]);
    expect(methods).toEqual(["bases/listRecordLayouts"]);
    manual.unmount();

    const linked = renderDialog("en", "member", {
      path: `${path}&layout=layout_billing`,
      layoutApi,
    });
    const group = await screen.findByRole("button", { name: /Payment notes\s*1/ });
    expect(screen.queryByText("Deleted fields")).toBeNull();
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Read the same record details here")).toBeNull();
    fireEvent.click(group);
    expect(screen.getByText("Read the same record details here")).toBeTruthy();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    fireEvent.click(screen.getByTestId("record-share"));
    const share = await screen.findByTestId("record-share-dialog");
    fireEvent.click(within(share).getByRole("button", { name: "Copy link" }));
    fireEvent.click(within(share).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByTestId("record-share-dialog")).toBeNull());
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/base/nod_customers/rec_dialog?layout=layout_billing`,
    );
    expect(screen.getByRole("link", { name: "Open full page" }).getAttribute("href")).toContain(
      "layout=layout_billing",
    );
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    linked.unmount();

    const second = renderDialog("en", "member", {
      record: { ...record, id: "rec_other" },
      layoutApi,
      path: "/base/customers/another?record=rec_other",
    });
    await waitFor(() =>
      expect(document.querySelector("[data-record-pinned]")?.textContent).toContain("Notes"),
    );
    second.unmount();

    renderDialog("en", "member", { layoutApi, scope: "test:other-user" });
    expect(
      (await screen.findByTestId("record-layout-picker")).getAttribute("aria-label"),
    ).toContain("Default");
    expect(document.querySelector("[data-record-pinned]")).toBeNull();
  });

  it.each([
    { locale: "zh-CN", type: "text", value: "A023", title: "A023", empty: false },
    { locale: "zh-CN", type: "text", value: "   ", title: "-", empty: true },
    { locale: "zh-CN", type: "number", value: 0, title: "0", empty: false },
    { locale: "en", type: "checkbox", value: null, title: "-", empty: true },
    { locale: "en", type: "text", value: "-", title: "-", empty: false },
  ] as const)("labels the $type heading for $value", ({ locale, type, value, title, empty }) => {
    const [name, notes] = record.base.fields;
    if (!name || !notes) throw new Error("Expected both customer fields");
    const primary = {
      ...name,
      type,
      position: 0,
      name: { en: "Customer ID", "zh-CN": "客户编号" },
    };
    renderDialog(locale, "member", {
      record: {
        ...record,
        base: { ...record.base, fields: [{ ...notes, position: 1 }, primary] },
        headCommit: { ...record.headCommit, payload: { name: value } },
      },
    });

    const label = primary.name[locale];
    const heading = screen.getByRole("heading", { level: 1, name: title, description: label });
    expect(heading.parentElement?.previousElementSibling?.textContent).toBe(label);
    expect(heading.classList.contains("text-muted-foreground")).toBe(empty);
    expect(heading.className).toContain(empty ? "font-normal" : "font-semibold");
    expect(document.querySelector('[data-record-field-slug="name"]')).toBeNull();
  });

  it("separates ordinary field labels from their values", async () => {
    const dialog = renderDialog();

    await waitFor(() => {
      expect(document.querySelector('[data-record-field-slug="notes"]')).toBeTruthy();
    });
    const row = document.querySelector('[data-record-field-slug="notes"]');
    if (!(row instanceof HTMLElement)) throw new Error("Expected the notes field row");
    const label = row.firstElementChild;
    const value = row.lastElementChild;

    expect(label?.className).toContain("text-xs");
    expect(label?.className).toContain("font-normal");
    expect(label?.className).toContain("items-center");
    expect(value?.className).toContain("font-normal");
    expect(value?.className).toContain("text-foreground");
    expect(row.className).toContain("items-center");
    expect(row.className).toContain("hover:bg-muted/25");
    expect(label?.querySelector('[data-testid="cell-agent-prompts-notes"]')?.className).toContain(
      "size-4",
    );

    dialog.unmount();
  });

  it("keeps blanks inline and scopes bulk expansion and reset to the current record", async () => {
    const note = record.base.fields[1];
    if (!note) throw new Error("Expected a notes field");
    const extraFields = ["office", "region", "phone"].map((slug, index) => ({
      ...note,
      id: `fld_${slug}`,
      slug,
      name: slug,
      position: index + 2,
    }));
    const state = {
      path: `${path}&layout=layout_billing`,
      layoutApi,
      record: {
        ...record,
        base: { ...record.base, fields: [...record.base.fields, ...extraFields] },
      },
    };
    const dialog = renderDialog("en", "member", state);
    const copy = coreMessagesByLocale.en.recordView;
    const choose = async (name: string) => {
      fireEvent.pointerDown(screen.getByTestId("record-layout-picker"), {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      });
      fireEvent.click(await screen.findByRole("menuitem", { name }));
    };
    const notes = await screen.findByRole("button", { name: /Payment notes\s*1/ });
    const other = screen.getByRole("button", { name: "Other fields" });
    expect(screen.getByText("office")).toBeTruthy();
    expect(screen.getByText("region")).toBeTruthy();
    expect(screen.queryByText("Empty fields")).toBeNull();
    await choose(copy.layoutExpandAll);
    expect(notes.getAttribute("aria-expanded")).toBe("true");
    expect(notes.textContent).toBe("Payment notes");
    fireEvent.click(other);
    expect(other.getAttribute("aria-expanded")).toBe("false");
    expect(notes.getAttribute("aria-expanded")).toBe("true");
    await choose(copy.layoutCollapseAll);
    expect(notes.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: /Other fields\s*2/ })).toBe(other);
    expect(screen.getByText("phone")).toBeTruthy();
    await choose(copy.layoutResetGroups);
    expect(notes.getAttribute("aria-expanded")).toBe("false");
    expect(other.getAttribute("aria-expanded")).toBe("true");
    await choose(copy.layoutExpandAll);
    state.record = { ...state.record, id: "rec_next" };
    dialog.rerender();
    expect(await screen.findByRole("button", { name: /Payment notes\s*1/ })).toBeTruthy();
  });

  it("renders only the linked public layout and ignores layout parameters in embeds", async () => {
    const shared = { layoutApi, path: `${path}&layout=layout_billing` };
    const guest = renderDialog("en", "anonymous", shared);
    expect(await screen.findByRole("button", { name: /Payment notes\s*1/ })).toBeTruthy();
    expect(methods).toEqual(["bases/getRecordLayout"]);
    expect(screen.queryByTestId("record-layout-picker")).toBeNull();
    guest.unmount();
    methods.length = 0;

    renderDialog("en", "embed", shared);
    expect(screen.queryByTestId("record-layout-picker")).toBeNull();
    expect(screen.getByText("Read the same record details here")).toBeTruthy();
    expect(screen.queryByText("Payment notes")).toBeNull();
    expect(methods).toEqual([]);
  });

  it("opens the default layout with feedback when the link names an archived layout", async () => {
    renderDialog("en", "member", { layoutApi, path: `${path}&layout=gone` });
    expect(await screen.findByText(coreMessagesByLocale.en.recordView.layoutMissing)).toBeTruthy();
    expect(screen.getByText("Read the same record details here")).toBeTruthy();
  });
});

const simulateRecordAnimation = () => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  const getStyles = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudoElement) => {
    const styles = getStyles(element, pseudoElement);
    if (element.getAttribute("data-testid") === "record-detail-dialog") {
      Object.defineProperty(styles, "animationName", {
        configurable: true,
        get: () =>
          element.getAttribute("data-state") === "closed"
            ? "busabase-dialog-out"
            : "busabase-dialog-in",
      });
    }
    return styles;
  });
};

const finishRecordAnimation = (dialog: HTMLElement) => {
  const event = new Event("animationend", { bubbles: true });
  Object.defineProperty(event, "animationName", { value: "busabase-dialog-out" });
  fireEvent(dialog, event);
};

describe("record detail dialog", () => {
  it("preserves the URL source on record links when no view provider is mounted", () => {
    renderDialog("en", "member", {
      path: "/base/customers/calendar?space=tnl_test&fromView=calendar",
    });
    const link = screen.getByRole("link", { name: "Open full page" });
    expect(
      new URL(link.getAttribute("href") ?? "", "http://localhost").searchParams.get("fromView"),
    ).toBe("calendar");
  });

  it("honors an explicit no-source provider instead of inheriting another Base's URL source", () => {
    renderDialog("en", "member", {
      path: "/base/other/board?space=tnl_test&demo=1&view=review&fromView=board",
      sourceView: null,
    });
    const link = screen.getByRole("link", { name: "Open full page" });
    const href = new URL(link.getAttribute("href") ?? "", "http://localhost");
    expect(href.pathname).toBe("/base/customers/rec_dialog");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      space: "tnl_test",
      demo: "1",
      view: "review",
    });
  });

  it.each(["relation", "lookup"] as const)(
    "shows all 21 %s values and opens all 22 from a list icon",
    (kind) => {
      const linked = Array.from(
        { length: 22 },
        (_, index): RecordVO => ({
          ...record,
          id: `rec_many_${index}`,
          headCommit: { ...record.headCommit, payload: { name: `Customer ${index + 1}` } },
        }),
      );
      const makeRecord = (count: number): RecordVO => {
        const field = {
          ...record.base.fields[0],
          id: "fld_many",
          slug: "many",
          name: "Many values",
          type: kind,
          options:
            kind === "lookup"
              ? {
                  lookup: {
                    relationFieldSlug: "customers",
                    targetFieldSlug: "name",
                    rollup: "values" as const,
                  },
                }
              : {},
        };
        return {
          ...record,
          base: { ...record.base, fields: [...record.base.fields, field] },
          headCommit: {
            ...record.headCommit,
            payload: {
              ...record.headCommit.payload,
              many: kind === "relation" ? linked.slice(0, count).map((item) => item.id) : [],
            },
          },
          ...(kind === "lookup"
            ? {
                computedFields: {
                  many: {
                    status: "ready",
                    value: linked.slice(0, count).map((item) => item.headCommit.payload.name),
                    targetField: record.base.fields[0],
                    sources: [],
                    dependencyVersion: "v1",
                  },
                },
              }
            : {}),
        } as RecordVO;
      };
      renderDialog("en", "member", { record: makeRecord(21), records: linked });
      expect(screen.queryByTestId("record-collection-count-many")).toBeNull();
      expect(document.querySelector('[data-record-field-slug="many"]')?.textContent).toContain(
        "Customer 21",
      );
      cleanup();
      renderDialog("en", "member", { record: makeRecord(22), records: linked });
      const count = screen.getByTestId("record-collection-count-many");
      expect(count.getAttribute("aria-label")).toContain("22");
      expect(count.textContent).toBe("");
      expect(count.parentElement?.textContent).toContain("Customer 20");
      expect(screen.queryByTestId("lookup-sources-many")).toBeNull();
      expect(document.querySelector('[data-record-field-slug="many"]')?.textContent).toContain(
        "Customer 20",
      );
      expect(document.querySelector('[data-record-field-slug="many"]')?.textContent).not.toContain(
        "Customer 21",
      );
      fireEvent.click(count);
      const dialog = screen.getByTestId("record-collection-dialog");
      expect(dialog.textContent).toContain("Customer 22");
      expect(dialog.textContent).toContain("Customer 1");
      if (kind === "lookup") {
        expect(within(dialog).getByTestId("lookup-sources-many")).toBeTruthy();
      }
    },
  );

  it.each(["sum", "values"] as const)(
    "keeps lookup provenance reachable for a small %s result",
    (rollup) => {
      const targetField = {
        ...record.base.fields[0],
        type: "number" as const,
        slug: "fee",
        name: "Fee",
      };
      const field = {
        ...record.base.fields[0],
        slug: "course_fees",
        name: "Course fees",
        type: "lookup" as const,
        options: {
          lookup: { relationFieldSlug: "courses", targetFieldSlug: "fee", rollup },
        },
      };
      renderDialog("en", "member", {
        record: {
          ...record,
          base: { ...record.base, fields: [record.base.fields[0], field] },
          computedFields: {
            course_fees: {
              status: "ready",
              value: rollup === "sum" ? 30 : [10, 20],
              targetField,
              sourceBaseId: "bas_courses",
              sourceBaseSlug: "courses",
              sources: [
                {
                  recordId: "rec_biology",
                  title: "Biology",
                  value: 10,
                  headCommitId: "cmt_biology",
                },
                { recordId: "rec_math", title: "Math", value: 20, headCommitId: "cmt_math" },
              ],
              dependencyVersion: "v1",
            },
          },
        },
      });
      expect(screen.queryByTestId("record-collection-count-course_fees")).toBeNull();
      fireEvent.click(screen.getByTestId("lookup-sources-course_fees"));
      const dialog = screen.getByTestId("lookup-source-dialog");
      const biology = within(dialog).getByRole("link", { name: "Biology" });
      expect(biology.getAttribute("href")).toContain("/base/courses/rec_biology");
      expect(within(dialog).getByRole("link", { name: "Math" })).toBeTruthy();
      expect(dialog.textContent).toContain("10");
      expect(dialog.textContent).toContain("20");
    },
  );

  it("keeps unavailable lookup feedback instead of showing a stale count", () => {
    const field = { ...record.base.fields[0], slug: "unavailable", type: "lookup", options: {} };
    renderDialog("en", "member", {
      record: {
        ...record,
        base: { ...record.base, fields: [record.base.fields[0], field] },
        computedFields: {
          unavailable: {
            status: "inaccessible",
            value: Array.from({ length: 21 }, () => "Hidden"),
            sources: [],
            dependencyVersion: "v1",
          },
        },
      } as RecordVO,
    });
    expect(screen.queryByTestId("record-collection-count-unavailable")).toBeNull();
    expect(screen.queryByText("Hidden")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Source unavailable or access denied");
  });

  it("keeps every linked record readable in a wrapping detail field", () => {
    const linkedRecords = Array.from(
      { length: 19 },
      (_, index): RecordVO => ({
        ...record,
        id: `rec_related_${index}`,
        headCommit: { ...record.headCommit, payload: { name: `Customer ${index + 1}` } },
      }),
    );
    renderDialog("en", "member", {
      records: linkedRecords,
      record: {
        ...record,
        base: {
          ...record.base,
          fields: [
            ...record.base.fields,
            {
              id: "fld_related",
              baseId: record.baseId,
              required: false,
              position: 2,
              slug: "related",
              name: "Related",
              type: "relation",
              options: { targetBaseId: record.baseId, multiple: true },
            },
          ],
        },
        headCommit: {
          ...record.headCommit,
          payload: {
            ...record.headCommit.payload,
            related: linkedRecords.map((linked) => linked.id),
          },
        },
      },
    });
    const section = screen
      .getByTestId("record-detail-dialog")
      .querySelector('[data-record-field-slug="related"]') as HTMLElement;
    for (const linked of linkedRecords) {
      expect(
        within(section).getByRole("link", { name: linked.headCommit.payload.name as string }),
      ).toBeTruthy();
    }
    const chip = within(section).getByRole("link", { name: "Customer 19" });
    const list = chip.parentElement as HTMLElement;
    expect(list.classList.contains("flex-wrap")).toBe(true);
    expect(list.classList.contains("inline")).toBe(false);
    expect(list.parentElement?.classList.contains("truncate")).toBe(false);
  });

  it("searches all 42 attachments, expands and collapses in place, and previews the final file", () => {
    const files = Array.from({ length: 42 }, (_, index) => ({
      id: `att_${index}`,
      fileName: `attachment-${index}.pdf`,
      url: `https://example.com/attachment-${index}.pdf`,
      mimeType: "application/pdf",
      size: 10,
    }));
    renderDialog("en", "member", {
      record: {
        ...record,
        base: {
          ...record.base,
          fields: [
            ...record.base.fields,
            {
              id: "fld_files",
              baseId: record.baseId,
              slug: "files",
              name: "Files",
              type: "attachment",
              options: {},
              required: false,
              position: 2,
            },
          ],
        },
        headCommit: { ...record.headCommit, payload: { ...record.headCommit.payload, files } },
      },
    });
    const detail = screen.getByTestId("record-detail-dialog");
    const browser = detail.querySelector("[data-attachment-preview]") as HTMLElement;
    expect(browser.querySelectorAll("[data-attachment-detail-item]")).toHaveLength(6);
    const search = within(browser).getByRole("searchbox");
    fireEvent.change(search, { target: { value: "MENT-41" } });
    expect(browser.querySelectorAll("[data-attachment-detail-item]")).toHaveLength(1);
    expect(within(browser).getByRole("link", { name: "attachment-41.pdf" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(within(browser).getByRole("button", { name: "Show all 42 files" }));
    expect(browser.querySelectorAll("[data-attachment-detail-item]")).toHaveLength(42);
    const collapse = within(browser).getAllByRole("button", { name: "Collapse" });
    expect(collapse).toHaveLength(2);
    const bottom = collapse[1];
    if (!bottom) throw new Error("Expected a second collapse control below the file list");
    fireEvent.click(bottom);
    expect(browser.querySelectorAll("[data-attachment-detail-item]")).toHaveLength(6);
    fireEvent.change(search, { target: { value: "41" } });
    fireEvent.click(within(browser).getByRole("link", { name: "attachment-41.pdf" }));
    const preview = screen.getByTestId("attachment-preview-dialog");
    expect(within(preview).getByRole("heading", { name: files[41]?.fileName })).toBeTruthy();
    expect(within(preview).getByTestId("embedded-file-preview").getAttribute("data-url")).toBe(
      files[41]?.url,
    );
    expect(preview.querySelector('[data-previewfile-type="pdf"]')).toBeTruthy();
  });

  const driveFile = (id: string, path?: string) => ({
    id,
    fileName: (path ?? id).split("/").at(-1),
    url: `https://example.com/${id}`,
    mimeType: "application/pdf",
    size: 10,
    ...(path ? { path } : {}),
  });
  const withDrive = (docs: unknown): RecordVO => ({
    ...record,
    base: {
      ...record.base,
      fields: [
        ...record.base.fields,
        {
          id: "fld_docs",
          baseId: record.baseId,
          slug: "docs",
          name: "Documents",
          type: "drive",
          options: {},
          required: false,
          position: 2,
        },
      ],
    },
    headCommit: { ...record.headCommit, payload: { ...record.headCommit.payload, docs } },
  });
  const driveSection = () =>
    screen
      .getByTestId("record-detail-dialog")
      .querySelector('[data-record-field-slug="docs"]') as HTMLElement;
  /** A tree row as the reader sees it: a folder's name with its file count in brackets. */
  const treeRowText = (item: HTMLElement) => {
    const count = item.querySelector("[data-folder-file-count]")?.textContent;
    const text = item.textContent ?? "";
    return count ? `${text.slice(0, text.length - count.length)} (${count})` : text;
  };

  it("shows a drive field as a read-only folder tree and opens a file from it", () => {
    const file = driveFile;
    renderDialog("en", "member", {
      record: withDrive([
        file("ast_main", "contracts/2026/main.pdf"),
        file("ast_quote", "contracts/quote.pdf"),
        // A ref with no path sits at the root under its file name.
        file("readme.pdf"),
      ]),
    });
    const section = driveSection();
    // A few files: the label with the count, every folder open, no search box.
    expect(within(section).getByText("· 3")).toBeTruthy();
    expect(within(section).queryByRole("searchbox")).toBeNull();
    const tree = within(section).getByRole("tree");
    expect(within(tree).getAllByRole("treeitem").map(treeRowText)).toEqual([
      "contracts (2)",
      "2026 (1)",
      "main.pdf",
      "quote.pdf",
      "readme.pdf",
    ]);
    // Read-only: no rename or remove, only download.
    expect(within(tree).queryByRole("button", { name: "Actions for folder contracts" })).toBeNull();
    fireEvent.pointerDown(within(tree).getByRole("button", { name: "Actions for main.pdf" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Download file",
    ]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    fireEvent.click(within(tree).getByRole("treeitem", { name: "quote.pdf" }));
    const preview = screen.getByTestId("drive-file-preview-dialog");
    expect(within(preview).getByRole("heading", { name: "quote.pdf" })).toBeTruthy();
    expect(within(preview).getByRole("link", { name: "Download file" })).toBeTruthy();
    expect(within(preview).getByTestId("embedded-file-preview").getAttribute("data-url")).toBe(
      "https://example.com/ast_quote",
    );
  });

  it("folds a drive cell of many files like the attachment field: count, search, closed folders", () => {
    const files = [
      driveFile("ast_c1", "Client/proposal-v2.pdf"),
      driveFile("ast_c2", "Client/quote.pdf"),
      driveFile("ast_c3", "Client/contract.pdf"),
      driveFile("ast_o1", "Old versions/proposal-v1.pdf"),
      driveFile("ast_o2", "Old versions/2025/proposal-v0.pdf"),
      driveFile("ast_o3", "Old versions/2025/quote-v0.pdf"),
      driveFile("ast_o4", "Old versions/notes-v1.pdf"),
      driveFile("readme.pdf"),
    ];
    renderDialog("en", "member", { record: withDrive(files) });
    const section = driveSection();
    expect(within(section).getByText("· 8")).toBeTruthy();
    const tree = within(section).getByRole("tree");
    // Past six files the folders start closed, each saying how much it holds,
    // so the record's other fields stay within reach.
    expect(within(tree).getAllByRole("treeitem").map(treeRowText)).toEqual([
      "Client (3)",
      "Old versions (4)",
      "readme.pdf",
    ]);

    // Search goes through every folder, opens the ones holding a match, and
    // counts only the matches.
    const search = within(section).getByRole("searchbox");
    fireEvent.change(search, { target: { value: "proposal" } });
    expect(within(tree).getAllByRole("treeitem").map(treeRowText)).toEqual([
      "Client (1)",
      "proposal-v2.pdf",
      "Old versions (2)",
      "2025 (1)",
      "proposal-v0.pdf",
      "proposal-v1.pdf",
    ]);
    // A match opens in the preview with every file of the cell beside it.
    fireEvent.click(within(tree).getByRole("treeitem", { name: "proposal-v0.pdf" }));
    const preview = screen.getByTestId("drive-file-preview-dialog");
    expect(within(preview).getByRole("heading", { name: "proposal-v0.pdf" })).toBeTruthy();
    expect(within(preview).getByText(/\/ 8/)).toBeTruthy();
    fireEvent.keyDown(preview, { key: "Escape" });

    fireEvent.change(search, { target: { value: "missing" } });
    expect(within(section).getByRole("status").textContent).toBe(
      coreMessagesByLocale.en.search.noMatchesTitle,
    );
    expect(within(section).queryByRole("tree")).toBeNull();

    // Clearing the search returns to the reader's own folding; a folder opens on click.
    fireEvent.change(search, { target: { value: "" } });
    const folded = within(section).getByRole("tree");
    fireEvent.click(within(folded).getByRole("treeitem", { name: "Client" }));
    expect(within(folded).getAllByRole("treeitem").map(treeRowText)).toEqual([
      "Client (3)",
      "contract.pdf",
      "proposal-v2.pdf",
      "quote.pdf",
      "Old versions (4)",
      "readme.pdf",
    ]);
  });

  it("reopens matches when repeating a search and preserves the unfiltered tree", () => {
    const docs = [
      driveFile("latest", "Client/proposal.pdf"),
      driveFile("draft", "Archive/proposal.pdf"),
      ...Array.from({ length: 5 }, (_, index) => driveFile(`file-${index}.txt`)),
    ];
    renderDialog("en", "member", { record: withDrive(docs) });
    const section = within(driveSection());
    const search = section.getByRole("searchbox");
    const toggle = (name: string) => fireEvent.click(section.getByRole("treeitem", { name }));
    const query = (value: string) => fireEvent.change(search, { target: { value } });

    toggle("Archive");
    query("proposal");
    toggle("Client");
    expect(section.getAllByText("proposal.pdf")).toHaveLength(1);
    query("");
    expect(section.getByRole("treeitem", { name: "Archive" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(section.getByRole("treeitem", { name: "Client" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    query("proposal");
    expect(section.getAllByText("proposal.pdf")).toHaveLength(2);
  });

  it("shows the empty drive placeholder in place without an extra group", () => {
    renderDialog("en", "member", {
      record: {
        ...record,
        base: {
          ...record.base,
          fields: [
            ...record.base.fields,
            {
              id: "fld_docs",
              baseId: record.baseId,
              slug: "docs",
              name: "Documents",
              type: "drive",
              options: {},
              required: false,
              position: 2,
            },
          ],
        },
      } as RecordVO,
    });
    expect(screen.queryByText("Empty fields")).toBeNull();
    const section = screen
      .getByTestId("record-detail-dialog")
      .querySelector('[data-record-field-slug="docs"]') as HTMLElement;
    expect(within(section).queryByRole("tree")).toBeNull();
    expect(within(section).getByText("-")).toBeTruthy();
  });

  it("shows a loading state, not a not-found message, until the full record arrives", () => {
    renderDialog("en", "member", { record: null, isLoading: true });
    const dialog = screen.getByTestId("record-detail-dialog");
    expect(within(dialog).queryByText(coreMessagesByLocale.en.recordView.recordNotFoundTitle)).toBe(
      null,
    );
    expect(dialog.querySelector("[aria-hidden]")).not.toBeNull();
  });

  it("still reports not found once loading has settled without a record", () => {
    renderDialog("en", "member", { record: null, isLoading: false });
    expect(
      within(screen.getByTestId("record-detail-dialog")).getByText(
        coreMessagesByLocale.en.recordView.recordNotFoundTitle,
      ),
    ).toBeTruthy();
  });

  it.each(["en", "zh-CN"] as const)(
    "shows a visible localized full-page link and the shared detail content in %s",
    (locale) => {
      const { location } = renderDialog(locale);
      const dialog = screen.getByRole("dialog", { name: "Acme follow-up" });
      const label = coreMessagesByLocale[locale].recordView.openFullPage;
      const fullPage = within(dialog).getByRole("link", { name: label });
      expect(fullPage.textContent).toBe("");
      expect(fullPage.getAttribute("href")).toBe("/base/customers/rec_dialog?space=tnl_test");
      expect(within(dialog).getByText("Read the same record details here")).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: coreMessagesByLocale[locale].recordView.edit }),
      ).toBeTruthy();

      fireEvent.click(fullPage);
      expect(location.history.at(-1)).toBe("/base/customers/rec_dialog?space=tnl_test");
    },
  );

  it("keeps the full-page link for anonymous readers and hides Edit", () => {
    renderDialog("en", "anonymous");
    const dialog = screen.getByRole("dialog", { name: "Acme follow-up" });
    expect(within(dialog).getByRole("link", { name: "Open full page" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(within(dialog).getByText("Read the same record details here")).toBeTruthy();
  });

  it.each(["en", "zh-CN"] as const)(
    "copies the record address only inside Share in %s",
    async (locale) => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      renderDialog(locale, "member", {
        path: "/base/customers/calendar?space=tnl_test&record=rec_dialog",
      });
      const dialog = screen.getByRole("dialog", { name: "Acme follow-up" });
      const label = coreMessagesByLocale[locale].share.copyLink;
      expect(within(dialog).queryByRole("button", { name: label })).toBeNull();
      const share = within(dialog).getByRole("button", {
        name: coreMessagesByLocale[locale].share.title,
      });
      expect(share.textContent).toBe("");
      fireEvent.click(share);
      const shareDialog = await screen.findByTestId("record-share-dialog");
      fireEvent.click(within(shareDialog).getByRole("button", { name: label }));
      fireEvent.keyDown(shareDialog, { key: "Escape" });
      await waitFor(() => expect(document.activeElement).toBe(share));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          `${window.location.origin}/base/nod_customers/rec_dialog?layout=default`,
        ),
      );
      // The dialog's own `?record=` stays on the view; the full page drops it.
      expect(
        within(dialog)
          .getByRole("link", { name: coreMessagesByLocale[locale].recordView.openFullPage })
          .getAttribute("href"),
      ).toBe("/base/customers/rec_dialog?space=tnl_test");
    },
  );

  const openActions = async () => {
    fireEvent.pointerDown(screen.getByTestId("record-more"), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    return screen.findByRole("menu");
  };

  it("offers activity alone to readers and no sharing or menu to anonymous visitors", async () => {
    const preview = renderDialog("en", "member", { permission: "read" });
    const menu = await openActions();
    expect(within(menu).getByText("View activity")).toBeTruthy();
    expect(within(menu).queryByTestId("record-delete")).toBeNull();
    preview.unmount();
    renderDialog("en", "anonymous");
    expect(screen.queryByTestId("record-share")).toBeNull();
    expect(screen.queryByTestId("record-more")).toBeNull();
  });

  it("archives with one implicit-mode request and refreshes only after success", async () => {
    const onArchived = vi.fn();
    const onRefresh = vi.fn(async () => {});
    const deleteRecord = vi
      .fn<BusabaseDashboardApiClient["createDeleteChangeRequest"]>()
      .mockResolvedValue({ ...record, materialized: true });
    renderDialog("en", "member", { permission: "write", deleteRecord, onArchived, onRefresh });
    fireEvent.click(within(await openActions()).getByText("Delete record"));
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(deleteRecord.mock.calls).toEqual([[record.id]]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a submitted record in the dialog and prevents duplicate requests", async () => {
    const onArchived = vi.fn();
    const success = vi.spyOn(toast, "success");
    const onSubmitted = vi.fn(async () => undefined);
    const onRefresh = vi.fn(async () => undefined);
    const deleteRecord = vi
      .fn<BusabaseDashboardApiClient["createDeleteChangeRequest"]>()
      .mockResolvedValue({ id: "cr_pending", materialized: false } as Awaited<
        ReturnType<BusabaseDashboardApiClient["createDeleteChangeRequest"]>
      >);
    const { location } = renderDialog("en", "member", {
      permission: "changeRequest",
      onSubmitted,
      onRefresh,
      deleteRecord,
      onArchived,
    });
    fireEvent.click(within(await openActions()).getByText("Delete record"));
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith(coreMessagesByLocale.en.recordView.deletePendingReview, {
        position: "bottom-center",
      }),
    );
    const item = within(await openActions()).getByTestId("record-delete");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(deleteRecord.mock.calls).toEqual([[record.id]]);
    expect(onArchived).not.toHaveBeenCalled();
    expect(onSubmitted).toHaveBeenCalledWith(record.id, "cr_pending");
    expect(onRefresh).not.toHaveBeenCalled();
    expect(location.history).toHaveLength(1);
  });

  it("keeps the preview open and allows retry after permission denial", async () => {
    const failure = vi.spyOn(toast, "error");
    const deleteRecord = vi
      .fn<BusabaseDashboardApiClient["createDeleteChangeRequest"]>()
      .mockRejectedValue({ status: 403 });
    renderDialog("en", "member", { permission: "write", deleteRecord });
    fireEvent.click(within(await openActions()).getByText("Delete record"));
    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith(coreMessagesByLocale.en.recordView.deleteDenied),
    );
    expect(
      within(await openActions())
        .getByTestId("record-delete")
        .hasAttribute("data-disabled"),
    ).toBe(false);
  });

  it.each(["button", "Escape"])(
    "closes through %s and returns focus to the calendar card",
    async (method) => {
      const { trigger, location } = renderDialog();
      const dialog = screen.getByRole("dialog", { name: "Acme follow-up" });
      if (method === "button") {
        fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      } else {
        fireEvent.keyDown(document, { key: "Escape" });
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(location.history).toEqual(["/base/customers/calendar?space=tnl_test"]);
    },
  );

  it("waits for the record exit before notifying the parent and restoring focus", async () => {
    simulateRecordAnimation();
    const onClose = vi.fn();
    const { trigger } = renderDialog("en", "member", { onClose });
    const dialog = screen.getByTestId("record-detail-dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(dialog.isConnected).toBe(true);
    expect(dialog.getAttribute("data-state")).toBe("closed");
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(trigger);

    finishRecordAnimation(dialog);

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("record-detail-dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("notifies once without an animation event when motion is disabled", async () => {
    const onClose = vi.fn();
    const { trigger } = renderDialog("en", "member", { onClose });
    const dialog = screen.getByTestId("record-detail-dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(dialog.isConnected).toBe(false);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(trigger);
  });

  it.each(["open", "closing", "closed"] as const)(
    "does not notify after external unmount while %s",
    async (phase) => {
      simulateRecordAnimation();
      const onClose = vi.fn();
      const { unmount } = renderDialog("en", "member", { onClose });
      const dialog = screen.getByTestId("record-detail-dialog");
      if (phase !== "open") fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      if (phase === "closed") finishRecordAnimation(dialog);

      unmount();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it.each(["open", "closing", "closed"] as const)(
    "keeps the next record open after a key switch while %s",
    async (phase) => {
      simulateRecordAnimation();
      const onClose = vi.fn();
      const state = { record, onClose };
      const { rerender } = renderDialog("en", "member", state);
      const firstDialog = screen.getByTestId("record-detail-dialog");
      if (phase !== "open")
        fireEvent.click(within(firstDialog).getByRole("button", { name: "Close" }));
      if (phase === "closed") finishRecordAnimation(firstDialog);
      state.record = {
        ...record,
        id: "rec_next",
        headCommit: { ...record.headCommit, payload: { name: "Next customer" } },
      };

      rerender();
      const nextDialog = screen.getByRole("dialog", { name: "Next customer" });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(firstDialog.isConnected).toBe(false);
      expect(nextDialog.getAttribute("data-state")).toBe("open");
      expect(nextDialog.contains(document.activeElement)).toBe(true);
      expect(onClose).not.toHaveBeenCalled();
    },
  );
});
