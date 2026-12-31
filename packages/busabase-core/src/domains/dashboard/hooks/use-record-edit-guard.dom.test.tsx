// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { RecordUpdateChangeRequestResult } from "busabase-contract/api-client";
import { createBusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { RecordVO } from "busabase-contract/types";
import { Toaster, toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { CoreI18nProvider } from "../../../i18n";
import { SearchDialog } from "../components/search-dialog";
import { createKnownNodeCache } from "../helpers/known-node-cache";
import { useRecordActions } from "./use-record-actions";
import { useRecordEditGuard } from "./use-record-edit-guard";

function GuardedEditor({ cancel, navigate }: { cancel: () => void; navigate: () => void }) {
  const { confirmation, onStateChange, requestExit } = useRecordEditGuard({
    active: true,
    onCancel: cancel,
  });
  return (
    <>
      <div data-record-editor-fields>
        <input
          aria-label="Name"
          onChange={() => onStateChange({ dirty: true, saving: false, uploading: false })}
        />
      </div>
      <button type="button" onClick={() => requestExit(cancel)}>
        Cancel
      </button>
      <button
        type="button"
        onClick={() => onStateChange({ dirty: true, saving: true, uploading: false })}
      >
        Save
      </button>
      <button
        type="button"
        onClick={() => onStateChange({ dirty: false, saving: false, uploading: true })}
      >
        Upload
      </button>
      <a
        href="/base/other"
        onClick={(event) => {
          event.preventDefault();
          navigate();
        }}
      >
        Other Base
      </a>
      {confirmation}
    </>
  );
}

const openEditor = () => {
  const cancel = vi.fn();
  const navigate = vi.fn();
  render(
    <CoreI18nProvider locale="en">
      <GuardedEditor cancel={cancel} navigate={navigate} />
    </CoreI18nProvider>,
  );
  const input = screen.getByLabelText("Name") as HTMLInputElement;
  input.focus();
  const edit = () => fireEvent.change(input, { target: { value: "In progress" } });
  return { cancel, navigate, input, edit };
};

const openSearch = (navigate: (path: string) => void) => {
  const orpc = createBusabaseQueryUtils("http://localhost/api/rpc", {
    batch: false,
    fetch: async () => Response.json({ json: [] }),
  });
  const nodeCache = createKnownNodeCache("record-edit-search");
  nodeCache.merge([
    { id: "sales", type: "base", name: "Sales", slug: "sales", path: "/base/sales" },
  ]);
  const search = render(
    <QueryClientProvider client={new QueryClient()}>
      <Router hook={() => ["/base/crm/one/edit", navigate]} searchHook={() => "lang=en"}>
        <CoreI18nProvider locale="en">
          <SearchDialog nodeCache={nodeCache} onClose={() => search.unmount()} open orpc={orpc} />
        </CoreI18nProvider>
      </Router>
    </QueryClientProvider>,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "Sales" } });
  return input;
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const submitProposal = async () => {
  const navigate = vi.fn();
  render(<Toaster />);
  const client = new QueryClient();
  const orpc = createBusabaseQueryUtils("http://localhost/api/rpc");
  const { result } = renderHook(
    () =>
      useRecordActions({
        orpc,
        scope: "workspace",
        navigate,
        requestRecordUpdate: async () =>
          ({ id: "crq_first", materialized: false }) as RecordUpdateChangeRequestResult,
        refresh: vi.fn(),
        refreshChangeRequests: vi.fn(),
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <CoreI18nProvider locale="en">{children}</CoreI18nProvider>
        </QueryClientProvider>
      ),
    },
  );
  const record = { id: "rec_one", headCommitId: "cmt_one" } as RecordVO;
  await result.current.onSubmitUpdate(record, { name: "First draft" });
  return { navigate, view: await screen.findByRole("button", { name: "View request" }) };
};

describe("record edit exit guard", () => {
  it("opens the submitted request when there is no active draft", async () => {
    const { navigate, view } = await submitProposal();
    fireEvent.click(view);
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/inbox/crq_first");
  });

  it.each(["Upload", "Save"])(
    "blocks an earlier proposal toast during a later %s",
    async (name) => {
      const { navigate, view } = await submitProposal();
      const info = vi.spyOn(toast, "info");
      openEditor();
      fireEvent.click(screen.getByRole("button", { name }));
      fireEvent.click(view);
      expect(navigate).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("cancels cleanly, protects dirty Escape and restores input focus when editing continues", async () => {
    const { cancel, edit, input } = openEditor();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(cancel).toHaveBeenCalledTimes(1);
    edit();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    fireEvent.keyDown(input, { key: "Escape" });
    const keep = await screen.findByRole("button", { name: "Keep editing" });
    fireEvent.click(keep);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe("In progress");
    expect(cancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("resumes the requested link once after discard", async () => {
    const { edit, navigate, cancel } = openEditor();
    edit();
    fireEvent.click(screen.getByRole("link"));
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("keeps the draft after a quick search and opens the selected result once on discard", async () => {
    const { edit, input, navigate } = openEditor();
    edit();
    fireEvent.keyDown(openSearch(navigate), { key: "Enter" });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe("In progress");
    openSearch(navigate);
    fireEvent.click(screen.getByRole("option", { name: /Sales/ }));
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0]?.[0]).toBe("/base/sales?lang=en");
  });

  it.each(["Upload", "Save"])("blocks exit during %s", (name) => {
    const info = vi.spyOn(toast, "info");
    const { cancel, navigate } = openEditor();
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("link"));
    openSearch(navigate);
    fireEvent.click(screen.getByRole("button", { name: "Advanced search" }));
    expect(cancel).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("restores the current dialog on Back and replays Forward only on discard", async () => {
    const first = "/base/crm/grid?record=one";
    const second = "/base/crm/grid?record=two";
    const third = "/base/crm/grid?record=three";
    window.history.replaceState(null, "", first);
    window.history.pushState(null, "", second);
    window.history.pushState(null, "", third);
    window.history.back();
    await waitFor(() => expect(window.location.search).toBe("?record=two"));
    const length = window.history.length;
    const { edit, input } = openEditor();
    edit();
    window.history.back();
    const keep = await screen.findByRole("button", { name: "Keep editing" });
    await waitFor(() => expect(window.location.search).toBe("?record=two"));
    fireEvent.click(keep);
    expect(input.value).toBe("In progress");
    window.history.forward();
    const discard = await screen.findByRole("button", { name: "Discard changes" });
    await waitFor(() => expect(window.location.search).toBe("?record=two"));
    fireEvent.click(discard);
    await waitFor(() => expect(window.location.search).toBe("?record=three"));
    expect(window.history.length).toBe(length);
  });
});
