import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../file-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../file-fetch")>()),
  FileFetchService: { getInstance: vi.fn() },
}));
vi.mock("./svg-preview", async () => {
  const actual = await vi.importActual<typeof import("./svg-preview")>("./svg-preview");
  return { ...actual, rasterizeSvgToPng: vi.fn() };
});

import { FileFetchService, FileSizeLimitError } from "../file-fetch";
import { rasterizeSvgToPng, SVG_PREVIEW_MAX_BYTES, SvgPreviewError } from "./svg-preview";
import { useSvgPngPreview } from "./use-svg-png-preview";

const fetchAsArrayBuffer = vi.fn();
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const pngPreview = {
  blob: new Blob(["png"], { type: "image/png" }),
  width: 320,
  height: 160,
};

describe("useSvgPngPreview", () => {
  beforeEach(() => {
    vi.mocked(FileFetchService.getInstance).mockReturnValue({
      fetchAsArrayBuffer,
    } as unknown as FileFetchService);
    vi.mocked(rasterizeSvgToPng).mockResolvedValue(pngPreview);
    fetchAsArrayBuffer.mockResolvedValue(new ArrayBuffer(8));
    createObjectURL.mockReturnValue("blob:png-preview");
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("exposes a PNG object URL and original dimensions once the SVG is rasterized", async () => {
    const { result } = renderHook(() => useSvgPngPreview("/api/attachment/logo.svg"));

    await waitFor(() => expect(result.current.pngUrl).toBe("blob:png-preview"));
    expect(result.current.width).toBe(320);
    expect(result.current.height).toBe(160);
    expect(result.current.failure).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(fetchAsArrayBuffer).toHaveBeenCalledWith(
      "/api/attachment/logo.svg",
      SVG_PREVIEW_MAX_BYTES,
    );
  });

  it("reports a failure instead of falling back to the SVG itself", async () => {
    vi.mocked(rasterizeSvgToPng).mockRejectedValue(new SvgPreviewError("decode-failed"));

    const { result } = renderHook(() => useSvgPngPreview("/api/attachment/logo.svg"));

    await waitFor(() => expect(result.current.failure).toBe("decode-failed"));
    expect(result.current.pngUrl).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("does not fetch when there is nothing to preview", () => {
    const { result } = renderHook(() => useSvgPngPreview(""));
    expect(result.current.loading).toBe(false);
    expect(fetchAsArrayBuffer).not.toHaveBeenCalled();
  });

  it("refuses a known oversized file before fetching it", () => {
    const { result } = renderHook(() => useSvgPngPreview("/large.svg", SVG_PREVIEW_MAX_BYTES + 1));
    expect(result.current).toMatchObject({
      pngUrl: null,
      loading: false,
      failure: "too-large",
    });
    expect(fetchAsArrayBuffer).not.toHaveBeenCalled();
  });

  it("maps fetch failures to a settled error state", async () => {
    fetchAsArrayBuffer.mockRejectedValueOnce(new Error("network"));
    const { result } = renderHook(() => useSvgPngPreview("/failure.svg"));
    await waitFor(() => expect(result.current.failure).toBe("decode-failed"));
    expect(result.current.pngUrl).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(rasterizeSvgToPng).not.toHaveBeenCalled();
  });

  it("rejects an oversized response even when the advertised size is missing or too small", async () => {
    fetchAsArrayBuffer.mockRejectedValueOnce(
      new FileSizeLimitError(SVG_PREVIEW_MAX_BYTES, SVG_PREVIEW_MAX_BYTES + 1),
    );
    const { result } = renderHook(() => useSvgPngPreview("/unknown-size.svg", 12));
    await waitFor(() => expect(result.current.failure).toBe("too-large"));
    expect(result.current.pngUrl).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(rasterizeSvgToPng).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("revokes the PNG when changing files and on unmount", async () => {
    createObjectURL.mockReturnValueOnce("blob:a").mockReturnValueOnce("blob:b");
    const { result, rerender, unmount } = renderHook(({ url }) => useSvgPngPreview(url), {
      initialProps: { url: "/a.svg" },
    });
    await waitFor(() => expect(result.current.pngUrl).toBe("blob:a"));
    rerender({ url: "/b.svg" });
    expect(result.current.pngUrl).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:a");
    await waitFor(() => expect(result.current.pngUrl).toBe("blob:b"));
    unmount();
    expect(revokeObjectURL.mock.calls).toEqual([["blob:a"], ["blob:b"]]);
  });

  it("ignores a slow fetch after switching to a cached file", async () => {
    let resolveA!: (value: ArrayBuffer) => void;
    const fetchA = new Promise<ArrayBuffer>((resolve) => {
      resolveA = resolve;
    });
    const bytesB = new ArrayBuffer(16);
    fetchAsArrayBuffer.mockImplementation((url: string) =>
      url === "/a.svg" ? fetchA : Promise.resolve(bytesB),
    );
    const { result, rerender } = renderHook(({ url }) => useSvgPngPreview(url), {
      initialProps: { url: "/a.svg" },
    });
    rerender({ url: "/b.svg" });
    await waitFor(() => expect(result.current.pngUrl).toBe("blob:png-preview"));
    await act(async () => resolveA(new ArrayBuffer(8)));
    expect(result.current.pngUrl).toBe("blob:png-preview");
    expect(vi.mocked(rasterizeSvgToPng).mock.calls).toEqual([[bytesB]]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("ignores rasterization completed after switching files", async () => {
    let resolveA!: (value: typeof pngPreview) => void;
    vi.mocked(rasterizeSvgToPng).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveA = resolve;
        }),
    );
    const { result, rerender } = renderHook(({ url }) => useSvgPngPreview(url), {
      initialProps: { url: "/a.svg" },
    });
    await waitFor(() => expect(rasterizeSvgToPng).toHaveBeenCalledTimes(1));
    rerender({ url: "/b.svg" });
    await waitFor(() => expect(result.current.pngUrl).toBe("blob:png-preview"));
    await act(async () => resolveA(pngPreview));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(result.current.pngUrl).toBe("blob:png-preview");
  });
});
