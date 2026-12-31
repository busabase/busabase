// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import { createBusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AssetAttachmentRef, BaseFieldVO, RecordVO } from "busabase-contract/types";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { validateRecordFields } from "../../base/field-rules";
import { normalizeEditorFieldValue } from "../helpers/field";
import { DashboardOrpcProvider } from "../orpc-context";
import { DashboardVisitorProvider } from "../visitor-context";
import { RecordShareDialog } from "./record-share-dialog";
import { RecordDetailView, RecordEditorView } from "./record-views";

Object.assign(globalThis, { React });

const timestamp = "2026-08-26T08:00:00.000Z";
const record = {
  id: "rec_preview",
  baseId: "bas_customers",
  status: "active",
  createdBy: "user_preview",
  headCommitId: "cmt_preview",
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
      {
        id: "fld_name",
        slug: "name",
        name: "Name",
        type: "text",
        required: true,
        options: {},
      },
    ],
  },
  headCommit: {
    id: "cmt_preview",
    baseId: "bas_customers",
    targetType: "base",
    nodeId: "nod_customers",
    operationId: "opr_preview",
    parentCommitId: null,
    payload: { name: "Acme" },
    operation: "record_create",
    message: "Create customer",
    author: "user_preview",
    createdAt: timestamp,
  },
} as unknown as RecordVO;

const client = {
  listRecordChangeRequests: async () => [],
} as unknown as BusabaseDashboardApiClient;

const createRecordDetailOrpc = ({
  listNodes = async () => [],
  listLinks = async () => [],
  getSource = async () => record,
}: {
  listNodes?: () => Promise<unknown[]>;
  listLinks?: () => Promise<unknown[]>;
  getSource?: () => Promise<RecordVO>;
} = {}) =>
  createBusabaseQueryUtils(
    "http://localhost/api/rpc",
    {
      batch: false,
      fetch: async (request) => {
        const path = new URL(request.url).pathname.replace("/api/rpc/", "");
        const readers: Record<string, () => Promise<unknown>> = {
          "nodes/list": listNodes,
          "records/listLinks": listLinks,
          "records/get": getSource,
          "records/listChangeRequests": async () => [],
          "tasks/list": async () => ({ items: [], total: 0 }),
        };
        const read = readers[path];
        if (!read) throw new Error(`Unexpected record detail RPC: ${path}`);
        return new Response(JSON.stringify({ json: await read() }), {
          headers: { "content-type": "application/json" },
        });
      },
    },
    "record-detail-test",
  );

const useStaticLocation = (): [string, (path: string) => void] => [
  "/base/customers/rec_preview",
  () => undefined,
];

const renderRecord = (visitorKind: "anonymous" | "member") =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Router hook={useStaticLocation} searchHook={() => ""}>
        <CoreI18nProvider locale="en">
          <DashboardVisitorProvider visitorKind={visitorKind}>
            <RecordDetailView
              baseSlug="customers"
              client={client}
              record={record}
              records={[record]}
            />
          </DashboardVisitorProvider>
        </CoreI18nProvider>
      </Router>
    </QueryClientProvider>,
  );

afterEach(cleanup);

const scoreField: BaseFieldVO = {
  id: "score",
  baseId: record.baseId,
  slug: "score",
  name: "Score",
  type: "number",
  required: false,
  options: {},
  position: 1,
};

const recordWithScore = (score: number | null, required = false): RecordVO => ({
  ...record,
  base: { ...record.base, fields: [...record.base.fields, { ...scoreField, required }] },
  headCommit: { ...record.headCommit, payload: { name: "Acme", score } },
});

describe("Numeric editor values", () => {
  it.each([null, undefined, "", "   ", "\t\n"])("normalizes blank %j to null", (value) => {
    const normalized = normalizeEditorFieldValue(scoreField, value);
    expect(normalized).toBeNull();
    expect(validateRecordFields({ score: normalized }, [scoreField])).toEqual([]);
    expect(
      validateRecordFields({ score: normalized }, [{ ...scoreField, required: true }]),
    ).toEqual([expect.objectContaining({ slug: "score", message: "Score is required" })]);
  });

  it.each([
    [0, 0],
    ["0", 0],
    [" 0 ", 0],
    [-3, -3],
    ["-12.5", -12.5],
    ["2.75", 2.75],
    ["1e2", 100],
  ])("normalizes valid %j to %j", (value, expected) => {
    const normalized = normalizeEditorFieldValue(scoreField, value);
    expect(normalized).toBe(expected);
    expect(
      validateRecordFields({ score: normalized }, [{ ...scoreField, required: true }]),
    ).toEqual([]);
  });

  it.each(["invalid", "12px", "1e999", Number.NaN, Infinity, false, true, [1], {}])(
    "preserves invalid %j so optional fields cannot silently clear it",
    (value) => {
      const normalized = normalizeEditorFieldValue(scoreField, value);
      expect(normalized).toBe(value);
      for (const required of [false, true]) {
        expect(validateRecordFields({ score: normalized }, [{ ...scoreField, required }])).toEqual([
          expect.objectContaining({ slug: "score", message: "Score must be a number" }),
        ]);
      }
    },
  );
});

describe("Record editor draft", () => {
  function editor(
    recordValue: RecordVO,
    submit = vi.fn().mockResolvedValue(undefined),
    onError = vi.fn(),
    props: Partial<React.ComponentProps<typeof RecordEditorView>> = {},
  ) {
    return (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Router hook={useStaticLocation} searchHook={() => ""}>
          <CoreI18nProvider locale="en">
            <RecordEditorView
              base={recordValue.base}
              client={client}
              mode="edit"
              record={recordValue}
              records={[recordValue]}
              onSubmitError={onError}
              onSubmitUpdate={submit}
              {...props}
            />
          </CoreI18nProvider>
        </Router>
      </QueryClientProvider>
    );
  }
  it.each([
    ["", null],
    ["0", 0],
    ["-12.5", -12.5],
  ])(
    "saves edited numeric input %j as %j without resending untouched fields",
    async (input, value) => {
      const submit = vi.fn().mockResolvedValue(undefined);
      render(editor(recordWithScore(80), submit));
      fireEvent.change(screen.getByLabelText("Score"), { target: { value: input } });
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      expect(submit.mock.calls[0]?.[1]).toEqual({ score: value });
    },
  );
  it("does not turn a cleared required number into zero to bypass validation", async () => {
    const submit = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    render(editor(recordWithScore(80, true), submit, onError));
    fireEvent.change(screen.getByLabelText("Score"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining("Score"));
    expect(submit).not.toHaveBeenCalled();
  });
  it("a background refresh does not erase a dirty draft, but another record resets it", () => {
    const view = render(editor(record));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft name" } });
    view.rerender(
      editor({ ...record, headCommit: { ...record.headCommit, payload: { name: "Server name" } } }),
    );
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Draft name");
    view.rerender(
      editor({
        ...record,
        id: "rec_other",
        headCommit: { ...record.headCommit, payload: { name: "Another record" } },
      }),
    );
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Another record");
  });
  it("failed saves preserve the draft and allow retry", async () => {
    const submit = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const onError = vi.fn();
    render(editor(record, submit, onError));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Keep me" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("offline"));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Keep me");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(submit.mock.calls[1]?.[1]).toEqual({ name: "Keep me" });
  });
  it("sends only edited fields so a refreshed untouched value cannot be overwritten", async () => {
    const submit = vi.fn().mockResolvedValue(undefined);
    const withScore = {
      ...record,
      base: {
        ...record.base,
        fields: [
          ...record.base.fields,
          {
            id: "score",
            slug: "score",
            name: "Score",
            type: "number",
            required: false,
            options: {},
            position: 1,
          },
        ],
      },
      headCommit: { ...record.headCommit, payload: { name: "Original", score: 80 } },
    } as RecordVO;
    const view = render(editor(withScore, submit));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft name" } });
    view.rerender(
      editor(
        {
          ...withScore,
          headCommitId: "cmt_refreshed",
          headCommit: { ...withScore.headCommit, payload: { name: "Original", score: 90 } },
        },
        submit,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[1]).toEqual({ name: "Draft name" });
    expect(submit.mock.calls[0]?.[0].headCommitId).toBe("cmt_preview");
  });
  it("uses the Base permission and prevents saving an unfinished attachment", async () => {
    const file = { ...scoreField, slug: "file", name: "File", type: "attachment" as const };
    const withFile = { ...record, base: { ...record.base, fields: [...record.base.fields, file] } };
    let finishUpload!: (asset: AssetAttachmentRef) => void;
    const upload = new Promise<AssetAttachmentRef>((resolve) => {
      finishUpload = resolve;
    });
    const onStateChange = vi.fn();
    const submit = vi.fn().mockResolvedValue(undefined);
    const view = render(
      editor(withFile, submit, vi.fn(), {
        onStateChange,
        onCancel: vi.fn(),
        onUploadAttachment: () => upload,
        permissionLevel: "changeRequest",
      }),
    );
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    const save = screen.getByRole("button", { name: "Submit for review" });
    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["demo"], "note.txt")] } });
    expect(onStateChange).toHaveBeenLastCalledWith({
      dirty: false,
      uploading: true,
      saving: false,
    });
    expect(save.hasAttribute("disabled")).toBe(true);
    const asset = {
      id: "ast_demo",
      assetId: "ast_demo",
      fileName: "note.txt",
      size: 4,
      url: "/api/assets/ast_demo/raw",
      mimeType: "text/plain",
    } as AssetAttachmentRef;
    finishUpload(asset);
    await waitFor(() =>
      expect(onStateChange).toHaveBeenLastCalledWith({
        dirty: true,
        uploading: false,
        saving: false,
      }),
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(withFile, { file: [asset] }, { mergeImmediately: false }),
    );
  });
  it("retains the edited value and reports a localized conflict on save", async () => {
    const error = Object.assign(new Error("stale write"), { code: "CONFLICT" });
    const submit = vi.fn().mockRejectedValue(error);
    const onError = vi.fn();
    render(editor(record, submit, onError));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "My draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("Merge conflict")),
    );
    expect(screen.getByDisplayValue("My draft")).toBeTruthy();
  });
  it("cancelling the discard prompt keeps the editor draft", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(editor(record));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Keep me" } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    expect(confirm).toHaveBeenCalledWith("Discard unsaved changes and leave this record?");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Keep me");
    confirm.mockRestore();
  });
});

describe("Record source references", () => {
  const source = {
    ...record,
    id: "rec_source",
    baseId: "bas_deals",
    base: {
      ...record.base,
      id: "bas_deals",
      slug: "deals",
      name: "Deals",
      fields: [
        record.base.fields[0],
        { id: "fld_first", slug: "customer", name: "Customer", type: "relation", options: {} },
        { id: "fld_second", slug: "reviewer", name: "Reviewer", type: "relation", options: {} },
      ],
    },
    headCommit: { ...record.headCommit, payload: { name: "Launch deal" } },
  } as RecordVO;
  const target = {
    ...record,
    base: {
      ...record.base,
      fields: [
        ...record.base.fields,
        {
          id: "fld_inverse",
          slug: "deals",
          name: "Deals",
          type: "relation",
          options: { targetBaseId: source.baseId, reverseOfFieldId: "fld_first" },
        },
      ],
    },
  } as RecordVO;
  const inbound = ["fld_first", "fld_second"].map((fieldId) => ({
    id: `link_${fieldId}`,
    fieldId,
    fieldSlug: fieldId === "fld_first" ? "customer" : "reviewer",
    baseId: source.baseId,
    sourceRecordId: source.id,
    targetRecordId: target.id,
  }));

  function renderReferences(
    getSource = vi.fn(async () => source),
    listLinks = vi.fn(async () => inbound),
    currentSearch = "space=tnl_test",
  ) {
    const location = memoryLocation({
      path: `/base/customers/rec_preview?${currentSearch}`,
      record: true,
    });
    const orpc = createRecordDetailOrpc({ listLinks, getSource });
    const result = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DashboardOrpcProvider orpc={orpc}>
          <Router hook={location.hook} searchHook={location.searchHook}>
            <CoreI18nProvider locale="en">
              <DashboardVisitorProvider visitorKind="member">
                <RecordDetailView
                  baseSlug="customers"
                  client={client}
                  record={target}
                  records={[target]}
                />
              </DashboardVisitorProvider>
            </CoreI18nProvider>
          </Router>
        </DashboardOrpcProvider>
      </QueryClientProvider>,
    );
    return { ...result, getSource, listLinks, location };
  }

  it("does not carry the originating view into another Base's source record", async () => {
    const { location } = renderReferences(
      undefined,
      undefined,
      "space=tnl_test&demo=1&lang=en&view=review&fromView=board",
    );
    fireEvent.click(await screen.findByText("References to this record"));
    const link = await screen.findByRole("link", { name: "Go to source record: Launch deal" });
    const href = new URL(link.getAttribute("href") ?? "", "http://localhost");
    expect(href.pathname).toBe("/base/deals/rec_source");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      space: "tnl_test",
      demo: "1",
      lang: "en",
      view: "review",
    });
    fireEvent.click(link);
    expect(
      new URL(location.history.at(-1) ?? "", "http://localhost").searchParams.has("fromView"),
    ).toBe(false);
  });

  it("keeps the source view when a reference opens another record of the same Base", async () => {
    const sameBaseSource = { ...source, baseId: target.baseId, base: target.base };
    renderReferences(
      vi.fn(async () => sameBaseSource),
      undefined,
      "space=tnl_test&fromView=board",
    );
    fireEvent.click(await screen.findByText("References to this record"));
    const link = await screen.findByRole("link", { name: "Go to source record: Launch deal" });
    const href = new URL(link.getAttribute("href") ?? "", "http://localhost");
    expect(href.pathname).toBe("/base/customers/rec_source");
    expect(href.searchParams.get("fromView")).toBe("board");
    expect(href.searchParams.get("space")).toBe("tnl_test");
  });

  it("keeps references collapsed and only offers source navigation for the unpaired field", async () => {
    const { getSource, location } = renderReferences();
    const summary = await screen.findByText("References to this record");
    const details = summary.closest("details");
    if (!details) throw new Error("Expected a collapsed reference section");
    expect(details.open).toBe(false);
    expect(getSource).not.toHaveBeenCalled();
    fireEvent.click(summary);
    const link = await screen.findByRole("link", { name: "Go to source record: Launch deal" });
    expect(details.open).toBe(true);
    expect(within(details).getByText("Deals · Reviewer")).toBeTruthy();
    expect(within(details).queryByText("Deals · Customer")).toBeNull();
    expect(within(details).getByText(/These references are read-only here/)).toBeTruthy();
    expect(within(details).queryByRole("button")).toBeNull();
    expect(within(details).queryByRole("combobox")).toBeNull();
    expect(link.getAttribute("href")).toBe("/base/deals/rec_source?space=tnl_test");
    fireEvent.click(link);
    expect(location.history.at(-1)).toBe("/base/deals/rec_source?space=tnl_test");
  });

  it("keeps the reference section recoverable when fetching a source fails", async () => {
    const getSource = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(source);
    renderReferences(getSource);
    fireEvent.click(await screen.findByText("References to this record"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load the records that link here");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("link", { name: "Go to source record: Launch deal" }),
    ).toBeTruthy();
    expect(getSource).toHaveBeenCalledTimes(2);
  });

  it("can retry discovery without creating or editing a relation", async () => {
    const listLinks = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(inbound);
    const { getSource } = renderReferences(undefined, listLinks);
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("References to this record")).toBeTruthy();
    expect(listLinks).toHaveBeenCalledTimes(2);
    expect(getSource).not.toHaveBeenCalled();
  });
});

const renderRecordShare = (publicState: "private" | "public" | "inherited") => {
  const baseNode = {
    id: record.base.nodeId,
    children: [],
    shared: publicState === "public",
    sharedViaAncestor: publicState === "inherited",
  };
  const orpc = createRecordDetailOrpc({ listNodes: async () => [baseNode] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DashboardOrpcProvider orpc={orpc}>
        <Router hook={useStaticLocation} searchHook={() => ""}>
          <CoreI18nProvider locale="en">
            <DashboardVisitorProvider visitorKind="member">
              <RecordShareDialog record={record} onClose={() => undefined} />
            </DashboardVisitorProvider>
          </CoreI18nProvider>
        </Router>
      </DashboardOrpcProvider>
    </QueryClientProvider>,
  );
};

describe("Record detail layout", () => {
  it("lets anonymous embed content fill the available width", () => {
    const markup = renderRecord("anonymous");

    expect(markup).toContain('class="min-w-0 w-full"');
    expect(markup).not.toContain("max-w-[960px]");
    expect(markup).not.toContain("lg:grid-cols-[minmax(0,1fr)_auto]");
  });

  it("preserves the constrained dashboard layout for members", () => {
    const markup = renderRecord("member");

    expect(markup).toContain("max-w-[960px]");
    expect(markup).toContain("lg:grid-cols-[minmax(0,1fr)_auto]");
  });
});

describe("Record sharing", () => {
  it("keeps the internal link copyable without offering a QR before public sharing is active", async () => {
    renderRecordShare("private");
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "QR code" })).toBeNull());
  });

  it.each(["public", "inherited"] as const)(
    "offers the record QR when its Base is %s",
    async (publicState) => {
      renderRecordShare(publicState);
      expect(await screen.findByRole("button", { name: "QR code" })).toBeTruthy();
    },
  );
});
