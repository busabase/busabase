// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { FileFetchService } from "previewfile-core/client/file-fetch";
import * as svgPreview from "previewfile-core/client/svg-preview";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { AssetContentUrlProvider } from "../../assets/hooks/asset-content-url-context";
import { FilePreviewSurface } from "./file-preview-surface";
import { FileViewerSlotProvider, type HostFileViewer } from "./file-viewer-slot";
import {
  PreviewFullscreenButton,
  type PreviewFullscreenState,
  usePreviewFullscreen,
} from "./preview-fullscreen";
import { createPreviewFileHostViewer } from "./previewfile-host-viewer";

function Providers({ children }: { children: ReactNode }) {
  return <CoreI18nProvider locale="en">{children}</CoreI18nProvider>;
}

function UrlFullscreenHarness({ mimeType }: { mimeType: string }) {
  const fullscreenState = usePreviewFullscreen({ syncWithUrl: true });
  return (
    <Providers>
      <PreviewFullscreenButton
        fullscreenState={fullscreenState}
        label={coreMessagesByLocale.en.airapp.enterFullscreen}
      />
      <FilePreviewSurface
        fullscreenState={fullscreenState}
        mimeType={mimeType}
        name="preview-file"
        url="/preview-file"
      />
    </Providers>
  );
}

function LocalFullscreenHarness({ mimeType }: { mimeType: string }) {
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenState: PreviewFullscreenState = { fullscreen, setFullscreen };
  return (
    <Providers>
      <FilePreviewSurface
        fullscreenState={fullscreenState}
        mimeType={mimeType}
        name="pinned-file"
        showToolbar
        url="/pinned-file"
      />
    </Providers>
  );
}

beforeEach(() => {
  vi.spyOn(FileFetchService.getInstance(), "fetchAsArrayBuffer").mockResolvedValue(
    new ArrayBuffer(8),
  );
  vi.spyOn(svgPreview, "rasterizeSvgToPng").mockResolvedValue({
    blob: new Blob(["png-preview"], { type: "image/png" }),
    width: 320,
    height: 160,
  });
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => "blob:png-preview"),
      revokeObjectURL: vi.fn(),
    }),
  );
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FilePreviewSurface", () => {
  it.each([false, true])(
    "passes the %s Embed asset address through the actual host viewer slot",
    (embedded) => {
      const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
      const expected = embedded
        ? "/embed/emb_example/assets/ast_report/raw?token=link-secret"
        : "/api/dev/attachment/original/report.pptx";
      const file = (
        <FilePreviewSurface
          assetId="ast_report"
          fullscreenState={state}
          mimeType="application/vnd.openxmlformats-officedocument.presentationml.presentation"
          name="report.pptx"
          url="/api/dev/attachment/original/report.pptx"
        />
      );
      const hostViewer: HostFileViewer = {
        canRender: (file) => file.name === "report.pptx",
        render: (file) => (
          <div data-testid="office-viewer" data-url={file.url}>
            Report preview
          </div>
        ),
      };
      render(
        <Providers>
          <FileViewerSlotProvider value={hostViewer}>
            {embedded ? (
              <AssetContentUrlProvider
                value={(id) => `/embed/emb_example/assets/${id}/raw?token=link-secret`}
              >
                {file}
              </AssetContentUrlProvider>
            ) : (
              file
            )}
          </FileViewerSlotProvider>
        </Providers>,
      );
      expect(screen.getByTestId("office-viewer").getAttribute("data-url")).toBe(expected);
    },
  );

  it("uses the same Embed asset address for native image previews", () => {
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    render(
      <Providers>
        <AssetContentUrlProvider
          value={(id) => `/embed/emb_example/assets/${id}/raw?token=link-secret`}
        >
          <FilePreviewSurface
            assetId="ast_image"
            fullscreenState={state}
            mimeType="image/png"
            name="diagram.png"
            url="/api/dev/attachment/original/diagram.png"
          />
        </AssetContentUrlProvider>
      </Providers>,
    );
    expect(screen.getByRole("img").getAttribute("src")).toBe(
      "/embed/emb_example/assets/ast_image/raw?token=link-secret",
    );
  });

  it("fetches the capability-scoped Embed SVG address and displays only its PNG preview", async () => {
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    render(
      <Providers>
        <AssetContentUrlProvider
          value={(id) => `/embed/emb_example/assets/${id}/raw?token=link-secret`}
        >
          <FilePreviewSurface
            assetId="ast_svg"
            fullscreenState={state}
            mimeType="image/svg+xml"
            name="diagram.svg"
            url="/api/dev/attachment/original/diagram.svg"
          />
        </AssetContentUrlProvider>
      </Providers>,
    );

    const image = await screen.findByRole("img", { name: "diagram.svg" });
    expect(image.getAttribute("src")).toBe("blob:png-preview");
    expect(FileFetchService.getInstance().fetchAsArrayBuffer).toHaveBeenCalledExactlyOnceWith(
      "/embed/emb_example/assets/ast_svg/raw?token=link-secret",
      svgPreview.SVG_PREVIEW_MAX_BYTES,
    );
    expect(image.getAttribute("src")).not.toBe("/api/dev/attachment/original/diagram.svg");
  });

  it("replaces SVG loading with a PNG after rasterization completes", async () => {
    let resolvePreview!: (preview: svgPreview.SvgPreviewResult) => void;
    vi.mocked(svgPreview.rasterizeSvgToPng).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
    );
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    const { container } = render(
      <Providers>
        <FilePreviewSurface
          fullscreenState={state}
          mimeType="image/svg+xml"
          name="diagram.svg"
          url="/diagram.svg"
        />
      </Providers>,
    );

    await waitFor(() => expect(svgPreview.rasterizeSvgToPng).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-asset-preview="svg-loading"]')).not.toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    await act(async () =>
      resolvePreview({
        blob: new Blob(["png-preview"], { type: "image/png" }),
        width: 320,
        height: 160,
      }),
    );

    const image = await screen.findByRole("img", { name: "diagram.svg" });
    expect(image.getAttribute("src")).toBe("blob:png-preview");
    expect(image.getAttribute("src")).not.toBe("/diagram.svg");
    expect(container.querySelector('[data-asset-preview="svg-loading"]')).toBeNull();
  });

  it("offers the original download link when SVG rasterization fails without exposing a raw image", async () => {
    vi.mocked(svgPreview.rasterizeSvgToPng).mockRejectedValueOnce(
      new svgPreview.SvgPreviewError("decode-failed"),
    );
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    render(
      <Providers>
        <FilePreviewSurface
          fullscreenState={state}
          mimeType="image/svg+xml"
          name="broken.svg"
          url="/broken.svg"
        />
      </Providers>,
    );

    const download = await screen.findByRole("link", {
      name: coreMessagesByLocale.en.assets.openFile,
    });
    expect(download.getAttribute("href")).toBe("/broken.svg");
    expect(download.getAttribute("target")).toBe("_blank");
    expect(download.getAttribute("rel")).toBe("noreferrer");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it.each([
    ["image/svg+xml", "img"],
    ["video/mp4", "video"],
    ["application/pdf", "iframe"],
  ])("renders the %s native media branch", async (mimeType, selector) => {
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    const { container } = render(
      <Providers>
        <FilePreviewSurface
          fullscreenState={state}
          mimeType={mimeType}
          name="native-preview"
          url="/native-preview"
        />
      </Providers>,
    );

    if (mimeType === "image/svg+xml") {
      const image = await screen.findByRole("img", { name: "native-preview" });
      expect(image.getAttribute("src")).toBe("blob:png-preview");
      expect(image.getAttribute("src")).not.toBe("/native-preview");
    }
    expect(container.querySelector(selector)).not.toBeNull();
    expect(container.querySelector("[data-file-media-frame]")).not.toBeNull();
  });

  it("renders the inline PDF edge-to-edge without a viewport height cap", () => {
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    const { container } = render(
      <Providers>
        <FilePreviewSurface
          fullscreenState={state}
          mimeType="application/pdf"
          name="report.pdf"
          url="/report.pdf"
        />
      </Providers>,
    );

    const body = container.querySelector<HTMLElement>("[data-preview-fullscreen-body]");
    const frame = container.querySelector<HTMLElement>("[data-file-media-frame]");
    const pdf = container.querySelector<HTMLIFrameElement>('[data-asset-preview="pdf"]');

    expect(body?.classList.contains("p-0")).toBe(true);
    expect(body?.classList.contains("p-4")).toBe(false);
    expect(body?.classList.contains("md:p-6")).toBe(false);
    expect(frame?.classList.contains("h-full")).toBe(true);
    expect(frame?.classList.contains("min-h-0")).toBe(true);
    expect(frame?.classList.contains("w-full")).toBe(true);
    expect(frame?.classList.contains("rounded-md")).toBe(false);
    expect(frame?.classList.contains("border")).toBe(false);
    expect(frame?.classList.contains("max-w-5xl")).toBe(false);
    expect(pdf?.classList.contains("h-full")).toBe(true);
    expect(pdf?.classList.contains("max-h-full")).toBe(true);
    expect(pdf?.className).not.toContain("vh");
  });

  it.each([
    ["image/svg+xml", "img"],
    ["video/mp4", "video"],
  ])(
    "keeps inline %s media contained within the existing viewport cap",
    async (mimeType, selector) => {
      const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
      const { container } = render(
        <Providers>
          <FilePreviewSurface
            fullscreenState={state}
            mimeType={mimeType}
            name="contained-preview"
            url="/contained-preview"
          />
        </Providers>,
      );

      if (mimeType === "image/svg+xml") {
        const image = await screen.findByRole("img", { name: "contained-preview" });
        expect(image.getAttribute("src")).toBe("blob:png-preview");
        expect(image.getAttribute("src")).not.toBe("/contained-preview");
      }
      const body = container.querySelector<HTMLElement>("[data-preview-fullscreen-body]");
      const frame = container.querySelector<HTMLElement>("[data-file-media-frame]");
      const media = container.querySelector<HTMLElement>(selector);
      expect(body?.classList.contains("p-4")).toBe(true);
      expect(body?.classList.contains("md:p-6")).toBe(true);
      expect(frame?.classList.contains("min-h-[320px]")).toBe(true);
      expect(frame?.classList.contains("max-w-5xl")).toBe(true);
      expect(frame?.classList.contains("rounded-md")).toBe(true);
      expect(frame?.classList.contains("border")).toBe(true);
      expect(media?.classList.contains("max-h-[65vh]")).toBe(true);
      expect(media?.classList.contains("object-contain")).toBe(true);
    },
  );

  it("keeps the same main video and playback position through URL fullscreen", async () => {
    window.history.replaceState(null, "", "/dashboard/file?demo=node-types");
    const { container } = render(<UrlFullscreenHarness mimeType="video/mp4" />);
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    if (video) video.currentTime = 12.5;

    fireEvent.click(
      screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
    );

    await waitFor(() =>
      expect(container.querySelector('[data-file-fullscreen="true"]')).not.toBeNull(),
    );
    expect(container.querySelector("video")).toBe(video);
    expect((container.querySelector("video") as HTMLVideoElement).currentTime).toBe(12.5);
    expect(window.location.search).toContain("demo=node-types");
    expect(window.location.search).toContain("fullscreen=1");

    fireEvent.click(
      screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.exitFullscreen }),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-file-fullscreen="true"]')).toBeNull(),
    );
    expect(container.querySelector("video")).toBe(video);
    expect(window.location.search).toBe("?demo=node-types");
  });

  it("keeps Side Panel fullscreen local and preserves the current URL", async () => {
    window.history.replaceState(null, "", "/dashboard/home?demo=node-types");
    const { container } = render(<LocalFullscreenHarness mimeType="image/svg+xml" />);
    const image = await screen.findByRole("img", { name: "pinned-file" });
    expect(image.getAttribute("src")).toBe("blob:png-preview");
    expect(image.getAttribute("src")).not.toBe("/pinned-file");

    fireEvent.click(
      screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-file-fullscreen="true"]')).not.toBeNull(),
    );
    expect(container.querySelector("img")).toBe(image);
    expect(window.location.pathname).toBe("/dashboard/home");
    expect(window.location.search).toBe("?demo=node-types");

    fireEvent.click(
      screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.exitFullscreen }),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-file-fullscreen="true"]')).toBeNull(),
    );
    expect(container.querySelector("img")).toBe(image);
    expect(image.getAttribute("src")).toBe("blob:png-preview");
    expect(window.location.pathname).toBe("/dashboard/home");
    expect(window.location.search).toBe("?demo=node-types");
  });

  it.each([
    ["audio/mpeg", "audio"],
    ["application/zip", "a"],
  ])("does not offer fullscreen for %s", (mimeType, selector) => {
    const { container } = render(<LocalFullscreenHarness mimeType={mimeType} />);

    expect(container.querySelector(selector)).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
    ).toBeNull();
  });

  it("clears an unsupported deep-link fullscreen request", async () => {
    window.history.replaceState(null, "", "/dashboard/file?demo=node-types&fullscreen=1");
    const { container } = render(<UrlFullscreenHarness mimeType="audio/mpeg" />);

    await waitFor(() => expect(window.location.search).toBe("?demo=node-types"));
    expect(container.querySelector('[data-file-fullscreen="true"]')).toBeNull();
    expect(
      screen.queryByRole("button", { name: coreMessagesByLocale.en.airapp.exitFullscreen }),
    ).toBeNull();
  });
});

describe("FilePreviewSurface with a host file viewer", () => {
  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const spreadsheetViewer: HostFileViewer = {
    canRender: (file) => file.name.endsWith(".xlsx") || file.name.endsWith(".pdf"),
    render: (file) => <div data-testid="host-viewer">{`${file.name}|${file.url}`}</div>,
  };

  it.each([
    { mimeType: "application/pdf", syncWithUrl: false },
    { mimeType: "application/pdf", syncWithUrl: true },
    { mimeType: XLSX_MIME, syncWithUrl: false },
    { mimeType: XLSX_MIME, syncWithUrl: true },
  ])(
    "preserves the $mimeType viewer and its options through fullscreen (URL sync: $syncWithUrl)",
    async ({ mimeType, syncWithUrl }) => {
      const renderViewer = vi.fn<HostFileViewer["render"]>(() => (
        <input aria-label="Reading page" defaultValue="7" />
      ));
      const viewer: HostFileViewer = { canRender: () => true, render: renderViewer };
      const { container } = render(
        <FileViewerSlotProvider value={viewer}>
          {syncWithUrl ? (
            <UrlFullscreenHarness mimeType={mimeType} />
          ) : (
            <LocalFullscreenHarness mimeType={mimeType} />
          )}
        </FileViewerSlotProvider>,
      );
      const options =
        mimeType === "application/pdf"
          ? { fitToContainer: true, pdfScrollMode: "continuous" }
          : undefined;
      const page = screen.getByRole("textbox", { name: "Reading page" });
      expect(renderViewer).toHaveBeenLastCalledWith(expect.anything(), options);
      fireEvent.change(page, { target: { value: "24" } });

      fireEvent.click(
        screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
      );
      await waitFor(() =>
        expect(container.querySelector('[data-file-fullscreen="true"]')).not.toBeNull(),
      );
      expect(screen.getByRole("textbox", { name: "Reading page" })).toBe(page);
      expect((page as HTMLInputElement).value).toBe("24");
      expect(renderViewer).toHaveBeenLastCalledWith(expect.anything(), options);

      fireEvent.click(
        screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.exitFullscreen }),
      );
      await waitFor(() =>
        expect(container.querySelector('[data-file-fullscreen="true"]')).toBeNull(),
      );
      expect(screen.getByRole("textbox", { name: "Reading page" })).toBe(page);
      expect((page as HTMLInputElement).value).toBe("24");
      expect(renderViewer).toHaveBeenLastCalledWith(expect.anything(), options);
    },
  );

  function renderSurface(
    file: { mimeType: string; name: string },
    viewer: HostFileViewer | null = spreadsheetViewer,
  ) {
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    const surface = (
      <FilePreviewSurface
        fullscreenState={state}
        mimeType={file.mimeType}
        name={file.name}
        showToolbar
        url="/agency.bin"
      />
    );
    return render(
      <Providers>
        {viewer ? (
          <FileViewerSlotProvider value={viewer}>{surface}</FileViewerSlotProvider>
        ) : (
          surface
        )}
      </Providers>,
    );
  }

  it("hands a format the built-in preview cannot show to the host, edge-to-edge and fullscreen-able", () => {
    const { container } = renderSurface({ mimeType: XLSX_MIME, name: "agency.xlsx" });

    expect(screen.getByTestId("host-viewer").textContent).toBe("agency.xlsx|/agency.bin");
    expect(screen.queryByText(coreMessagesByLocale.en.assets.openFile)).toBeNull();
    const body = container.querySelector<HTMLElement>("[data-preview-fullscreen-body]");
    const frame = container.querySelector<HTMLElement>("[data-file-media-frame]");
    expect(body?.classList.contains("p-0")).toBe(true);
    expect(frame?.classList.contains("max-w-5xl")).toBe(false);
    expect(container.querySelector('[data-asset-preview="host"]')).not.toBeNull();
    expect(
      screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
    ).toBeTruthy();
  });

  it("lets the host take a PDF it claims", () => {
    const { container } = renderSurface({ mimeType: "application/pdf", name: "report.pdf" });

    expect(screen.getByTestId("host-viewer").textContent).toBe("report.pdf|/agency.bin");
    expect(container.querySelector('[data-asset-preview="pdf"]')).toBeNull();
  });

  it("keeps the built-in preview for a format the browser renders and the host declines", () => {
    const { container } = renderSurface(
      { mimeType: "application/pdf", name: "report.pdf" },
      {
        canRender: (file) => file.name.endsWith(".xlsx"),
        render: () => <div data-testid="host-viewer" />,
      },
    );

    expect(container.querySelector('[data-asset-preview="pdf"]')).not.toBeNull();
    expect(screen.queryByTestId("host-viewer")).toBeNull();
  });

  it("falls back to the open-file link for a format the host declines", () => {
    renderSurface({ mimeType: "application/zip", name: "bundle.zip" });

    expect(screen.queryByTestId("host-viewer")).toBeNull();
    expect(screen.getByText(coreMessagesByLocale.en.assets.openFile)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
    ).toBeNull();
  });

  it("keeps the open-file link when no host registered a viewer (open-source build)", () => {
    renderSurface({ mimeType: XLSX_MIME, name: "agency.xlsx" }, null);

    expect(screen.getByText(coreMessagesByLocale.en.assets.openFile)).toBeTruthy();
  });
});

describe("FilePreviewSurface text File nodes", () => {
  /** `orpc` whose `assets.readTextLines` answers with `lines` (or rejects). */
  const textOrpc = (read: { lines: string[]; totalLines?: number } | Error) =>
    ({
      assets: {
        readTextLines: {
          queryOptions: (options: { input: unknown }) => ({
            queryKey: ["assets", "readTextLines", options.input],
            queryFn: async () => {
              if (read instanceof Error) throw read;
              return {
                lines: read.lines,
                startLine: 1,
                endLine: 2000,
                totalLines: read.totalLines ?? read.lines.length,
                truncated: false,
              };
            },
          }),
        },
      },
    }) as unknown as BusabaseQueryUtils;

  const renderText = (
    file: { name: string; mimeType: string; size?: number; showToolbar?: boolean },
    read: Parameters<typeof textOrpc>[0],
    viewer: HostFileViewer | null = null,
  ) => {
    const state: PreviewFullscreenState = { fullscreen: false, setFullscreen: () => undefined };
    const surface = (
      <FilePreviewSurface
        fullscreenState={state}
        mimeType={file.mimeType}
        name={file.name}
        showToolbar={file.showToolbar}
        textSource={{
          orpc: textOrpc(read),
          asset: {
            id: "ast_1",
            name: file.name,
            mimeType: file.mimeType,
            contentKind: "text",
            textStatus: "present",
            size: file.size ?? 64,
          },
        }}
        url="/file.bin"
      />
    );
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Providers>
          {viewer ? (
            <FileViewerSlotProvider value={viewer}>{surface}</FileViewerSlotProvider>
          ) : (
            surface
          )}
        </Providers>
      </QueryClientProvider>,
    );
  };

  it("previews a text/plain SVG File node as PNG and offers fullscreen", async () => {
    const { container } = renderText(
      { name: "diagram.svg", mimeType: "text/plain", showToolbar: true },
      new Error("SVG must not use the text reader"),
    );
    const image = await screen.findByRole("img", { name: "diagram.svg" });
    expect(image.getAttribute("src")).toBe("blob:png-preview");
    expect(container.querySelector("[data-file-text-preview]")).toBeNull();
    expect(
      screen.getByRole("button", { name: coreMessagesByLocale.en.airapp.enterFullscreen }),
    ).toBeTruthy();
  });

  it("rejects an oversized SVG File node using its asset size before fetching", async () => {
    renderText(
      {
        name: "large.svg",
        mimeType: "text/plain",
        size: svgPreview.SVG_PREVIEW_MAX_BYTES + 1,
      },
      new Error("SVG must not use the text reader"),
    );
    const download = await screen.findByRole("link", {
      name: coreMessagesByLocale.en.assets.openFile,
    });
    expect(download.getAttribute("href")).toBe("/file.bin");
    expect(FileFetchService.getInstance().fetchAsArrayBuffer).not.toHaveBeenCalled();
    expect(svgPreview.rasterizeSvgToPng).not.toHaveBeenCalled();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("renders a Markdown file the way a Drive does", async () => {
    const { container } = renderText(
      { name: "notes.md", mimeType: "text/markdown" },
      {
        lines: ["# Launch notes", "", "- Northwind pilot"],
      },
    );

    expect(await screen.findByRole("heading", { name: "Launch notes" })).toBeTruthy();
    expect(container.querySelector('[data-file-text-preview="markdown"]')).not.toBeNull();
    expect(screen.queryByText(coreMessagesByLocale.en.assets.openFile)).toBeNull();
  });

  it("renders code with line numbers", async () => {
    const { container } = renderText(
      { name: "main.py", mimeType: "text/x-python" },
      {
        lines: ["def greet(name):", '    return f"hello {name}"'],
      },
    );

    await waitFor(() =>
      expect(container.querySelector('[data-file-text-preview="code"]')).not.toBeNull(),
    );
    expect(container.textContent).toContain("def greet(name):");
  });

  it("keeps the File node's server-backed text surface when Cloud registers the shared viewer", async () => {
    const { container } = renderText(
      { name: "notes.md", mimeType: "text/markdown" },
      { lines: ["# Complete File node source", "", "Preserve the inline reader"] },
      createPreviewFileHostViewer({ locale: "en", officeConversion: true }),
    );
    expect(await screen.findByRole("heading", { name: "Complete File node source" })).toBeTruthy();
    expect(container.querySelector('[data-file-text-preview="markdown"]')).toBeTruthy();
    expect(container.querySelector('[data-asset-preview="host"]')).toBeNull();
  });

  it("lets a host viewer that claims the file go first", () => {
    renderText(
      { name: "export.csv", mimeType: "text/csv" },
      { lines: ["a,b"] },
      {
        canRender: (file) => file.name.endsWith(".csv"),
        render: () => <div data-testid="host-viewer" />,
      },
    );

    expect(screen.getByTestId("host-viewer")).toBeTruthy();
  });

  it.each([
    ["too many lines", { lines: ["a", "b"], totalLines: 5000 }],
    ["not UTF-8", { lines: ["\uFFFD\uFFFD"] }],
    ["a failed read", new Error("forbidden")],
  ])("keeps the open-file link for %s", async (_label, read) => {
    renderText({ name: "notes.md", mimeType: "text/markdown" }, read);

    expect(await screen.findByText(coreMessagesByLocale.en.assets.openFile)).toBeTruthy();
  });
});
