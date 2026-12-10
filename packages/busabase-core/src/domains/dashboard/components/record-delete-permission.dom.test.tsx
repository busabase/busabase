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
import { RecordDetailView } from "./record-views";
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
        options: { choices: [{ id: "open", name: "Open" }] },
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
  primarySelect?: boolean;
  archived?: boolean;
}) => {
  const client = {
    listRecordChangeRequests: vi.fn(async () => []),
    listComments: vi.fn(async () => []),
  };
  const location = memoryLocation({ path: "/base/deals/rec_deal" });
  const selectedRecord = options.primarySelect
    ? {
        ...record,
        base: {
          ...record.base,
          fields: [record.base.fields[1], record.base.fields[0]].filter(
            (item): item is BaseFieldVO => Boolean(item),
          ),
        },
      }
    : options.required
      ? {
          ...record,
          base: {
            ...record.base,
            fields: record.base.fields.map((item) =>
              item.slug === "status" ? { ...item, required: true } : item,
            ),
          },
        }
      : record;
  const displayedRecord = options.archived
    ? { ...selectedRecord, status: "archived" as const }
    : selectedRecord;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Router hook={location.hook} searchHook={location.searchHook}>
        <CoreI18nProvider locale="en">
          <DashboardVisitorProvider visitorKind="member">
            <SubmitPermissionProvider permissionLevel={options.workspaceLevel}>
              <RecordDetailView
                basePermissionLevel={options.basePermissionLevel}
                baseSlug="deals"
                client={client as unknown as BusabaseDashboardApiClient}
                onDeleteChangeRequest={options.onDeleteChangeRequest ?? (async () => undefined)}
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

const deleteItems = () => [
  screen.queryByRole("button", { name: "Delete change request" }),
  screen.queryByRole("button", { name: "Delete & merge" }),
];

describe("record page delete actions", () => {
  it.each(["write", "changeRequest"] as const)(
    "does not offer choice removal on archived records for %s access",
    (workspaceLevel) => {
      const update = vi.fn(async () => ({ materialized: true }));
      for (const primarySelect of [false, true]) {
        renderDetail({ workspaceLevel, primarySelect, archived: true, onUpdateRecordCell: update });
        expect(screen.queryByRole("button", { name: "Remove choice “Open”" })).toBeNull();
        expect(update).not.toHaveBeenCalled();
        cleanup();
      }
    },
  );
  it("offers removal on an optional primary single select for an authorized viewer", async () => {
    const update = vi.fn(async () => ({ materialized: true }));
    renderDetail({ workspaceLevel: "read", primarySelect: true, onUpdateRecordCell: update });
    expect(screen.queryByRole("button", { name: "Remove choice “Open”" })).toBeNull();
    cleanup();
    renderDetail({ workspaceLevel: "write", primarySelect: true, onUpdateRecordCell: update });
    fireEvent.click(screen.getByRole("button", { name: "Remove choice “Open”" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(expect.anything(), "status", "", {
        baseCommitId: "cmt_head",
        mergeImmediately: true,
      }),
    );
  });
  it("only lets an authorized viewer remove the single selection", async () => {
    const update = vi.fn(async () => ({ materialized: true }));
    renderDetail({ workspaceLevel: "read", onUpdateRecordCell: update });
    expect(screen.queryByRole("button", { name: "Remove choice “Open”" })).toBeNull();
    cleanup();
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update });
    fireEvent.click(screen.getByRole("button", { name: "Remove choice “Open”" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(record, "status", "", {
        baseCommitId: "cmt_head",
        mergeImmediately: true,
      }),
    );
  });

  it("submits a change request when the viewer cannot merge", async () => {
    const update = vi.fn(async () => ({ materialized: false }));
    renderDetail({ workspaceLevel: "changeRequest", onUpdateRecordCell: update });
    fireEvent.click(screen.getByRole("button", { name: "Remove choice “Open”" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(record, "status", "", {
        baseCommitId: "cmt_head",
        mergeImmediately: false,
      }),
    );
  });

  it("keeps required selections and reports pending or failed requests", async () => {
    const update = vi.fn(async () => ({ materialized: false }));
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update, required: true });
    expect(screen.queryByRole("button", { name: "Remove choice “Open”" })).toBeNull();
    cleanup();
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update });
    fireEvent.click(screen.getByRole("button", { name: "Remove choice “Open”" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    cleanup();
    renderDetail({
      workspaceLevel: "write",
      onUpdateRecordCell: async () => {
        throw new Error("Save failed");
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove choice “Open”" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Save failed"));
  });

  it("disables removal while a request is pending", async () => {
    let finish: (value: { materialized: boolean }) => void = () => {};
    const update = vi.fn(
      () =>
        new Promise<{ materialized: boolean }>((resolve) => {
          finish = resolve;
        }),
    );
    renderDetail({ workspaceLevel: "write", onUpdateRecordCell: update });
    const button = screen.getByRole("button", { name: "Remove choice “Open”" });
    fireEvent.click(button);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(update).toHaveBeenCalledTimes(1);
    finish({ materialized: true });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });
  it("are not offered to a read-only workspace viewer", () => {
    renderDetail({ workspaceLevel: "read" });
    expect(deleteItems()).toEqual([null, null]);
    // The menu itself (Activity) is still there.
    expect(screen.getByRole("button", { name: "Activity" })).toBeTruthy();
  });

  it("follow a read grant on the Base even for a workspace member", () => {
    renderDetail({ workspaceLevel: "write", basePermissionLevel: "read" });
    expect(deleteItems()).toEqual([null, null]);
  });

  it("are offered to a member who may propose changes on the Base", () => {
    renderDetail({ workspaceLevel: "read", basePermissionLevel: "changeRequest" });
    expect(deleteItems().every(Boolean)).toBe(true);
  });

  it("show the refusal when the server still says no", async () => {
    renderDetail({
      workspaceLevel: "write",
      onDeleteChangeRequest: async () => {
        throw Object.assign(new Error("Requires changeRequest access on this node"), {
          code: "FORBIDDEN",
        });
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete change request" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create delete request" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(String(toastError.mock.calls[0]?.[0])).toContain("changeRequest");
  });
});
