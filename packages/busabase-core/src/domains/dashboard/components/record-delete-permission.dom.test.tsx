// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { CoreI18nProvider } from "../../../i18n";
import { DashboardVisitorProvider } from "../visitor-context";
import { RecordDetailSurface } from "./record-detail-surface";
import { SubmitPermissionProvider } from "./split-submit-button";

// The record page's delete actions follow the viewer's level on the Base: the
// server refuses a read-only proposal, so the menu must not offer one — and a
// refusal that still happens must be shown, not swallowed.
const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: Object.assign(vi.fn(), { ...actual.toast, error: toastError, success: toastSuccess }),
  };
});

Object.assign(globalThis, { React });

const timestamp = "2026-11-01T09:00:00.000Z";
const field = (slug: string, name: string, position: number): BaseFieldVO => ({
  id: `fld_${slug}`,
  baseId: "bas_deals",
  slug,
  name,
  type: "text",
  required: false,
  options: {},
  position,
});
const record = {
  id: "rec_deal",
  baseId: "bas_deals",
  status: "active",
  createdBy: "usr_kelly",
  headCommitId: "cmt_head",
  parentRecordId: null,
  parentCommitId: null,
  archivedAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  base: {
    id: "bas_deals",
    nodeId: "nod_deals",
    slug: "deals",
    name: "Deals",
    description: "",
    reviewPolicy: { kind: "single", requiredApprovals: 1 },
    createdAt: timestamp,
    fields: [
      field("name", "Name", 0),
      {
        ...field("status", "Status", 1),
        type: "select",
        options: {
          choices: [
            { id: "open", name: "Open" },
            { id: "done", name: "Done" },
          ],
        },
      },
    ],
  },
  headCommit: {
    id: "cmt_head",
    baseId: "bas_deals",
    targetType: "base",
    nodeId: null,
    operationId: null,
    parentCommitId: null,
    payload: { name: "Acme", status: "open" },
    operation: "record_create",
    message: "Add Acme",
    author: "usr_kelly",
    createdAt: timestamp,
  },
} as unknown as RecordVO;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toastError.mockReset();
  toastSuccess.mockReset();
});

const renderDetail = (options: {
  basePermissionLevel?: ApiKeyPermissionLevel;
  workspaceLevel: ApiKeyPermissionLevel;
  onDeleteChangeRequest?: () => Promise<void>;
  onUpdateRecordCell?: (
    record: RecordVO,
    fieldSlug: string,
    value: unknown,
    options: { baseCommitId: string; mergeImmediately: boolean },
  ) => Promise<{ materialized: boolean }>;
  required?: boolean;
  multiple?: boolean;
  primarySelect?: boolean;
  archived?: boolean;
}) => {
  const client = {
    listRecordChangeRequests: vi.fn(async () => []),
    createDeleteChangeRequest: options.onDeleteChangeRequest,
    listComments: vi.fn(async () => []),
  };
  const location = memoryLocation({ path: "/base/deals/rec_deal" });
  const fields = [...record.base.fields];
  if (options.primarySelect) fields.reverse();
  const displayedRecord: RecordVO = {
    ...record,
    status: options.archived ? "archived" : "active",
    base: {
      ...record.base,
      fields: fields.map((item, position): BaseFieldVO => {
        if (item.slug !== "status") return { ...item, position };
        return {
          ...item,
          position,
          type: options.multiple ? "multiselect" : "select",
          required: Boolean(options.required),
        };
      }),
    },
    headCommit: {
      ...record.headCommit,
      payload: { ...record.headCommit.payload, status: options.multiple ? ["open"] : "open" },
    },
  };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Router hook={location.hook} searchHook={location.searchHook}>
        <CoreI18nProvider locale="en">
          <DashboardVisitorProvider visitorKind="member">
            <SubmitPermissionProvider permissionLevel={options.workspaceLevel}>
              <RecordDetailSurface
                basePermissionLevel={options.basePermissionLevel}
                baseSlug="deals"
                client={client as unknown as BusabaseDashboardApiClient}
                page={{
                  editing: false,
                  breadcrumbs: [],
                  renderToolbar: (toolbar) => toolbar,
                  onEdit: vi.fn(),
                  onRead: vi.fn(),
                }}
                onSubmitUpdate={vi.fn()}
                onArchived={vi.fn()}
                onDeleteSubmitted={vi.fn()}
                deletePending={false}
                onUpdateRecordCell={options.onUpdateRecordCell}
                record={displayedRecord}
                records={[displayedRecord]}
              />
            </SubmitPermissionProvider>
          </DashboardVisitorProvider>
        </CoreI18nProvider>
      </Router>
    </QueryClientProvider>,
  );
};

const openMenu = async () => {
  fireEvent.pointerDown(screen.getByTestId("record-more"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  return within(await screen.findByRole("menu"));
};

const statusPicker = () => screen.getByRole("button", { name: "Status" });
const clearSelection = () => screen.queryByRole("button", { name: "Clear selection" });
const chooseDone = () => {
  fireEvent.click(statusPicker());
  fireEvent.click(screen.getByRole("option", { name: "Done" }));
};

describe("record detail choice permissions", () => {
  it.each([false, true])(
    "keeps read-only and archived choices static (primary: %s)",
    (primarySelect) => {
      const update = vi.fn(async () => ({ materialized: true }));
      for (const access of [
        { workspaceLevel: "read" },
        { workspaceLevel: "write", basePermissionLevel: "read" },
        { workspaceLevel: "write", archived: true },
        { workspaceLevel: "changeRequest", archived: true },
      ] as const) {
        renderDetail({ ...access, primarySelect, onUpdateRecordCell: update });
        expect(screen.queryByRole("button", { name: "Status" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Remove choice “Open”" })).toBeNull();
        cleanup();
      }
      expect(update).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "only clears from inside the picker (primary: %s)",
    async (primarySelect) => {
      const update = vi.fn(async () => ({ materialized: true }));
      renderDetail({ workspaceLevel: "write", primarySelect, onUpdateRecordCell: update });
      expect(screen.queryByRole("button", { name: "Remove choice “Open”" })).toBeNull();
      expect(clearSelection()).toBeNull();
      fireEvent.click(statusPicker());
      fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(expect.anything(), "status", "", {
          baseCommitId: "cmt_head",
          mergeImmediately: true,
        }),
      );
      expect(screen.queryByRole("listbox")).toBeNull();
    },
  );

  it("changes a required value in one request without offering clear", async () => {
    const update = vi.fn(async () => ({ materialized: true }));
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update, required: true });
    fireEvent.click(statusPicker());
    expect(clearSelection()).toBeNull();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Done" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(expect.anything(), "status", "done", {
      baseCommitId: "cmt_head",
      mergeImmediately: true,
    });
  });

  it("keeps the original value after proposing a change", async () => {
    const update = vi.fn(async () => ({ materialized: false }));
    renderDetail({ workspaceLevel: "changeRequest", onUpdateRecordCell: update });
    chooseDone();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith(record, "status", "done", {
      baseCommitId: "cmt_head",
      mergeImmediately: false,
    });
    expect(statusPicker().textContent).toContain("Open");
  });

  it("discards a multiselect draft on Escape and submits once on close", async () => {
    const update = vi.fn(async () => ({ materialized: true }));
    renderDetail({ workspaceLevel: "write", multiple: true, onUpdateRecordCell: update });
    chooseDone();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(statusPicker());
    expect(screen.getByRole("option", { name: "Done" }).getAttribute("aria-selected")).toBe(
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove Open" }));
    fireEvent.click(screen.getByRole("option", { name: "Done" }));
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(statusPicker());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(expect.anything(), "status", ["done"], {
      baseCommitId: "cmt_head",
      mergeImmediately: true,
    });
  });

  it.each(["desktop", "mobile"])(
    "submits a multiselect draft once with the only Done button on %s",
    async (device) => {
      vi.stubGlobal("matchMedia", () => ({
        matches: device === "mobile",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      const update = vi.fn(async () => ({ materialized: true }));
      renderDetail({ workspaceLevel: "write", multiple: true, onUpdateRecordCell: update });
      chooseDone();
      expect(update).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(expect.anything(), "status", ["open", "done"], {
        baseCommitId: "cmt_head",
        mergeImmediately: true,
      });
    },
  );

  it("names the heading from the visible draft, placeholder and restored selection", () => {
    const update = vi.fn(async () => ({ materialized: true }));
    renderDetail({
      workspaceLevel: "write",
      multiple: true,
      primarySelect: true,
      onUpdateRecordCell: update,
    });
    chooseDone();
    expect(screen.getByRole("heading", { level: 1, name: "Open, Done" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.getByRole("heading", { level: 1, name: "Select options…" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("heading", { level: 1, name: "Open" })).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps the last required tag in a multiselect title", () => {
    const update = vi.fn(async () => ({ materialized: true }));
    renderDetail({
      workspaceLevel: "write",
      multiple: true,
      primarySelect: true,
      required: true,
      onUpdateRecordCell: update,
    });
    expect(screen.getByRole("heading", { level: 1, name: "Open" })).toBeTruthy();
    fireEvent.click(statusPicker());
    expect(clearSelection()).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Open" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Open" }));
    fireEvent.click(statusPicker());
    expect(update).not.toHaveBeenCalled();
    expect(statusPicker().textContent).toContain("Open");
  });

  it("uses the saved version for another edit before the record refreshes", async () => {
    const update = vi.fn(async () => ({ materialized: true, headCommitId: "cmt_new" }));
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update });
    chooseDone();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    fireEvent.click(statusPicker());
    fireEvent.click(screen.getByRole("option", { name: "Open" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenLastCalledWith(record, "status", "open", {
      baseCommitId: "cmt_new",
      mergeImmediately: true,
    });
  });

  it("allows retrying after a failed save", async () => {
    const update = vi
      .fn(async () => ({ materialized: true }))
      .mockRejectedValueOnce(new Error("Save failed"));
    renderDetail({ workspaceLevel: "write", primarySelect: true, onUpdateRecordCell: update });
    chooseDone();
    expect(screen.getByRole("heading", { level: 1, name: "Done" })).toBeTruthy();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Save failed"));
    expect(screen.getByRole("heading", { level: 1, name: "Open" })).toBeTruthy();
    chooseDone();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(screen.getByRole("heading", { level: 1, name: "Done" })).toBeTruthy();
  });

  it("disables the picker while a request is pending", async () => {
    let finish: (value: { materialized: boolean }) => void = () => {};
    const update = vi.fn(
      () =>
        new Promise<{ materialized: boolean }>((resolve) => {
          finish = resolve;
        }),
    );
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update });
    chooseDone();
    expect((statusPicker() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(statusPicker());
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(update).toHaveBeenCalledTimes(1);
    finish({ materialized: true });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });
});

describe("record page delete actions", () => {
  it.each([
    { workspaceLevel: "read" },
    { workspaceLevel: "write", basePermissionLevel: "read" },
  ] as const)("honors read access for $workspaceLevel", async (options) => {
    renderDetail(options);
    const menu = await openMenu();
    expect(menu.queryByTestId("record-delete")).toBeNull();
    expect(menu.getByText("View activity")).toBeTruthy();
    expect(screen.queryByTestId("record-edit")).toBeNull();
  });

  it("offers a single action with a proposal grant on the Base", async () => {
    renderDetail({ workspaceLevel: "read", basePermissionLevel: "changeRequest" });
    expect((await openMenu()).getAllByText("Delete record")).toHaveLength(1);
    expect(screen.getByTestId("record-edit")).toBeTruthy();
  });

  it("shows the refusal when the server still says no", async () => {
    renderDetail({
      workspaceLevel: "write",
      onDeleteChangeRequest: async () => {
        throw Object.assign(new Error("Requires changeRequest access on this node"), {
          code: "FORBIDDEN",
        });
      },
    });
    fireEvent.click((await openMenu()).getByTestId("record-delete"));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError.mock.calls[0]?.[0]).toContain("permission to delete");
  });
});
