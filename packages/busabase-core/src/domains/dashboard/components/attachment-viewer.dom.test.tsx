// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FileFetchService } from "previewfile-core/client/file-fetch";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { AttachmentPreviewDialog, type AttachmentPreviewEntry } from "./attachment-preview-dialog";
import { AttachmentViewer } from "./attachment-viewer";

const state = vi.hoisted(() => ({ failure: "render" as "render" | "chunk" | null }));

vi.mock("previewfile-core/client/embedded/lazy", async () => {
  const { lazy, Suspense } = await import("react");
  // This rejection stays cached, just like a failed next/dynamic import.
  const RejectedViewer = lazy(async () => {
    throw new Error("ChunkLoadError: https://example.com/viewer.js?token=preview-secret");
  });
  return {
    LazyEmbeddedFileViewer: ({ fileName }: { fileName: string }) => {
      if (fileName === "first.pdf" && state.failure === "render")
        throw new Error("Renderer crashed: preview-secret");
      if (fileName === "first.pdf" && state.failure === "chunk")
        return (
          <Suspense fallback={<span>Loading preview</span>}>
            <RejectedViewer />
          </Suspense>
        );
      return <div data-testid="loaded-attachment">{fileName}</div>;
    },
  };
});

const entries: AttachmentPreviewEntry[] = ["first.pdf", "second.pdf"].map((fileName) => ({
  key: fileName,
  item: {
    id: fileName,
    fileName,
    mimeType: "application/pdf",
    size: 100,
    url: `/${fileName}`,
  },
  url: `/${fileName}`,
}));

const PreviewStory = () => {
  const [open, setOpen] = useState(true);
  const [selectedKey, setSelectedKey] = useState("first.pdf");
  const [draft, setDraft] = useState("Unsaved workspace draft");
  return (
    <CoreI18nProvider locale="en">
      <h1>Record details</h1>
      <input
        aria-label="Workspace draft"
        onChange={(event) => setDraft(event.target.value)}
        value={draft}
      />
      <button onClick={() => setOpen(true)} type="button">
        Open preview
      </button>
      <AttachmentPreviewDialog
        entries={entries}
        onOpenChange={setOpen}
        onSelect={setSelectedKey}
        open={open}
        selectedKey={selectedKey}
      />
    </CoreI18nProvider>
  );
};

beforeEach(() => {
  state.failure = "render";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("attachment preview error isolation", () => {
  it("keeps a render failure inside the preview with its file actions and close control", () => {
    render(<PreviewStory />);
    const dialog = screen.getByTestId("attachment-preview-dialog");
    const fallback = screen.getByRole("alert");
    expect(fallback.textContent).toContain("Preview is unavailable");
    expect(fallback.textContent).not.toContain("preview-secret");
    expect(within(dialog).getByRole("link", { name: "Download file" }).getAttribute("href")).toBe(
      "/first.pdf",
    );
    expect(within(dialog).getByRole("link", { name: "Open in new tab" })).toBeTruthy();
    expect((screen.getByLabelText("Workspace draft") as HTMLInputElement).value).toBe(
      "Unsaved workspace draft",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("attachment-preview-dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "Record details" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Workspace draft"), {
      target: { value: "Still editable" },
    });
    expect((screen.getByLabelText("Workspace draft") as HTMLInputElement).value).toBe(
      "Still editable",
    );
  });

  it("recovers a transient render failure locally without losing the workspace draft", () => {
    const clearUrl = vi.spyOn(FileFetchService.getInstance(), "clearUrl");
    render(<PreviewStory />);
    const fallback = screen.getByRole("alert");
    state.failure = null;
    fireEvent.click(within(fallback).getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("loaded-attachment").textContent).toBe("first.pdf");
    expect(clearUrl).toHaveBeenCalledWith("/first.pdf");
    expect((screen.getByLabelText("Workspace draft") as HTMLInputElement).value).toBe(
      "Unsaved workspace draft",
    );
  });

  it("lets the existing toolbar retry recover the same failed preview", () => {
    render(<PreviewStory />);
    state.failure = null;
    const dialog = screen.getByTestId("attachment-preview-dialog");
    const toolbar = within(dialog).getByRole("heading", { name: "first.pdf" }).closest("header");
    if (!toolbar) throw new Error("Missing preview toolbar");
    fireEvent.click(within(toolbar).getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("loaded-attachment").textContent).toBe("first.pdf");
  });

  it("resets a failed preview when switching files and when closing and reopening", () => {
    render(<PreviewStory />);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "second.pdf" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("loaded-attachment").textContent).toBe("second.pdf");

    fireEvent.click(screen.getByRole("button", { name: "first.pdf" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    state.failure = null;
    fireEvent.click(screen.getByRole("button", { name: "Open preview" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("loaded-attachment").textContent).toBe("first.pdf");
  });

  it("catches a rejected outer lazy import and keeps an explicit refresh available after retry", async () => {
    state.failure = "chunk";
    render(<PreviewStory />);
    const fallback = await screen.findByRole("alert");
    expect(fallback.textContent).not.toContain("preview-secret");
    fireEvent.click(within(fallback).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(
      within(screen.getByRole("alert")).getByRole("button", { name: "Refresh page" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "second.pdf" }));
    expect(screen.getByTestId("loaded-attachment").textContent).toBe("second.pdf");
  });

  it("refreshes only after the user explicitly chooses it", () => {
    render(<PreviewStory />);
    const reload = vi.fn();
    const browserWindow = window;
    vi.stubGlobal(
      "window",
      new Proxy(browserWindow, {
        get: (target, key) => (key === "location" ? { reload } : Reflect.get(target, key, target)),
      }),
    );
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "Refresh page" }),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("resets by file identity outside the dialog as well", () => {
    const first = { name: "first.pdf", mimeType: "application/pdf", url: "/first.pdf" };
    const result = render(
      <CoreI18nProvider locale="en">
        <AttachmentViewer file={first} />
      </CoreI18nProvider>,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    result.rerender(
      <CoreI18nProvider locale="en">
        <AttachmentViewer file={{ ...first, name: "second.pdf", url: "/second.pdf" }} />
      </CoreI18nProvider>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("loaded-attachment").textContent).toBe("second.pdf");
  });
});
