import { describe, expect, it } from "vitest";
import { canShowImageThumbnail } from "./file-thumbnail";

const file = (fileName: string, mimeType: string) => ({ fileName, mimeType });

describe("canShowImageThumbnail", () => {
  it("draws an image that can be fetched as its own picture", () => {
    expect(canShowImageThumbnail(file("site.png", "image/png"), "/api/storage/a")).toBe(true);
    expect(canShowImageThumbnail(file("photo.jpg", "image/jpeg"), "https://x.test/a.jpg")).toBe(
      true,
    );
    expect(canShowImageThumbnail(file("poster.webp", "image/webp"), "/api/storage/b")).toBe(true);
  });

  it("falls back to an icon when the bytes cannot be fetched safely", () => {
    expect(canShowImageThumbnail(file("site.png", "image/png"), null)).toBe(false);
    expect(canShowImageThumbnail(file("site.png", "image/png"), undefined)).toBe(false);
    expect(canShowImageThumbnail(file("site.png", "image/png"), "")).toBe(false);
  });

  it("keeps documents and archives as icons", () => {
    expect(canShowImageThumbnail(file("contract.pdf", "application/pdf"), "/api/storage/c")).toBe(
      false,
    );
    expect(canShowImageThumbnail(file("all.zip", "application/zip"), "/api/storage/d")).toBe(false);
  });

  it("keeps text, markdown and code as icons — the preview renders them as text", () => {
    expect(canShowImageThumbnail(file("notes.txt", "text/plain"), "/api/storage/e")).toBe(false);
    expect(canShowImageThumbnail(file("README.md", "text/markdown"), "/api/storage/f")).toBe(false);
    expect(canShowImageThumbnail(file("main.ts", "text/plain"), "/api/storage/g")).toBe(false);
    // A text file mislabelled as an image by its MIME type is still text.
    expect(canShowImageThumbnail(file("notes.txt", "image/png"), "/api/storage/h")).toBe(false);
  });

  it("narrows the url for the caller", () => {
    const url: string | null = "/api/storage/i";
    if (canShowImageThumbnail(file("site.png", "image/png"), url)) {
      const src: string = url;
      expect(src).toBe("/api/storage/i");
    }
  });
});
