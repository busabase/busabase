import { describe, expect, it } from "vitest";
import {
  isSvgPreviewTarget,
  previewCanvasSize,
  rasterizeSvgToPng,
  SVG_PREVIEW_MAX_BYTES,
  SvgPreviewError,
} from "./svg-preview";

describe("isSvgPreviewTarget", () => {
  it("matches the SVG MIME type", () => {
    expect(isSvgPreviewTarget("diagram", "image/svg+xml")).toBe(true);
    expect(isSvgPreviewTarget("diagram", "IMAGE/SVG+XML; charset=utf-8")).toBe(true);
  });

  it("matches the extension when Drive stored the upload as text", () => {
    expect(isSvgPreviewTarget("logo.svg", "text/plain")).toBe(true);
    expect(isSvgPreviewTarget("logo.SVGZ", undefined)).toBe(true);
  });

  it("leaves raster images alone", () => {
    expect(isSvgPreviewTarget("photo.png", "image/png")).toBe(false);
    expect(isSvgPreviewTarget("photo.jpg", "image/jpeg")).toBe(false);
    expect(isSvgPreviewTarget("notes.md", "text/markdown")).toBe(false);
  });
});

describe("rasterizeSvgToPng", () => {
  it("keeps small SVGs crisp within the maximum canvas size", () => {
    expect(previewCanvasSize(24, 24)).toEqual({ width: 1024, height: 1024 });
    expect(previewCanvasSize(320, 160)).toEqual({ width: 1024, height: 512 });
    expect(previewCanvasSize(100000, 10)).toEqual({ width: 4096, height: 1 });
  });

  it("refuses files above the preview budget", async () => {
    const tooLarge = new ArrayBuffer(SVG_PREVIEW_MAX_BYTES + 1);
    await expect(rasterizeSvgToPng(tooLarge)).rejects.toMatchObject({
      name: "SvgPreviewError",
      reason: "too-large",
    });
    await expect(rasterizeSvgToPng(tooLarge)).rejects.toBeInstanceOf(SvgPreviewError);
  });
});
