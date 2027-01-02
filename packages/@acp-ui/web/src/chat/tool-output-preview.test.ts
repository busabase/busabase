import { describe, expect, it } from "vitest";
import {
  estimateBase64Bytes,
  extractToolResultMedia,
  formatByteSize,
  looksLikeBase64,
  MAX_HIGHLIGHT_CHARS,
  MAX_PREVIEW_CHARS,
  nextPreviewLimit,
  PREVIEW_STEP_CHARS,
  shouldHighlight,
  sliceForPreview,
  stringifyForDisplay,
} from "./tool-output-preview";

// 3 MB of base64 — the size of a real PenPot `export_shape` PNG.
const BIG_BASE64 = "iVBORw0KGgo".padEnd(3_000_000, "A");
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("estimateBase64Bytes / formatByteSize", () => {
  it("estimates decoded size from base64 length and padding", () => {
    expect(estimateBase64Bytes("")).toBe(0);
    expect(estimateBase64Bytes("QQ==")).toBe(1);
    expect(estimateBase64Bytes("QUI=")).toBe(2);
    expect(estimateBase64Bytes("QUJD")).toBe(3);
    expect(estimateBase64Bytes(PNG_1PX)).toBe(70);
  });

  it("formats sizes for people", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(840 * 1024)).toBe("840 KB");
    expect(formatByteSize(2.3 * 1024 * 1024)).toBe("2.3 MB");
    expect(formatByteSize(42 * 1024 * 1024)).toBe("42 MB");
  });

  it("only localizes the decimal separator, never the unit", () => {
    expect(formatByteSize(2.3 * 1024 * 1024, "pt")).toBe("2,3 MB");
    expect(formatByteSize(2.3 * 1024 * 1024, "ja")).toBe("2.3 MB");
    expect(formatByteSize(1536, "zh-CN")).toBe("1.5 KB");
  });
});

describe("looksLikeBase64", () => {
  it("accepts long base64 and rejects prose, short strings and JSON", () => {
    expect(looksLikeBase64(BIG_BASE64)).toBe(true);
    expect(looksLikeBase64(PNG_1PX)).toBe(false); // below the elide threshold
    expect(looksLikeBase64("lorem ipsum dolor ".repeat(200))).toBe(false);
    expect(looksLikeBase64(JSON.stringify({ a: "b".repeat(5000) }))).toBe(false);
  });
});

describe("extractToolResultMedia", () => {
  it("reads the pi runner's serialized image-only MCP result (the PenPot export_shape case)", () => {
    const serialized = JSON.stringify({
      content: [{ type: "image", data: BIG_BASE64, mimeType: "image/png" }],
      details: { mode: "call", server: "PenPot", tool: "export_shape" },
    });
    const media = extractToolResultMedia(serialized);
    expect(media).not.toBeNull();
    expect(media?.images).toHaveLength(1);
    expect(media?.images[0]).toMatchObject({ mimeType: "image/png", byteLength: 2_250_000 });
    expect(media?.images[0]?.data).toBe(BIG_BASE64);
    expect(media?.texts).toEqual([]);
  });

  it("reads object results with text + image blocks and MCP image resources", () => {
    const media = extractToolResultMedia({
      content: [
        { type: "text", text: "Exported board" },
        { type: "image", data: PNG_1PX, mimeType: "image/webp" },
        { type: "resource", resource: { uri: "x", blob: PNG_1PX, mimeType: "image/jpeg" } },
      ],
    });
    expect(media?.texts).toEqual(["Exported board"]);
    expect(media?.images.map((image) => image.mimeType)).toEqual(["image/webp", "image/jpeg"]);
  });

  it("defaults a missing or non-image mime type to image/png", () => {
    const media = extractToolResultMedia({ content: [{ type: "image", data: PNG_1PX }] });
    expect(media?.images[0]?.mimeType).toBe("image/png");
  });

  it("returns null for results without images so existing rendering is kept", () => {
    expect(extractToolResultMedia({ content: [{ type: "text", text: "ok" }] })).toBeNull();
    expect(
      extractToolResultMedia(JSON.stringify({ content: [{ type: "text", text: "ok" }] })),
    ).toBeNull();
    expect(extractToolResultMedia("ok: ran 24 chars of code")).toBeNull();
    expect(extractToolResultMedia("{ not json")).toBeNull();
    expect(extractToolResultMedia(JSON.stringify({ rows: [1, 2, 3] }))).toBeNull();
    expect(extractToolResultMedia(null)).toBeNull();
    expect(extractToolResultMedia([{ type: "image", data: PNG_1PX }])).toBeNull();
  });
});

describe("stringifyForDisplay", () => {
  it("elides base64 blobs so a JSON view stays small", () => {
    const text = stringifyForDisplay({
      content: [{ type: "image", data: BIG_BASE64, mimeType: "image/png" }],
    });
    expect(text.length).toBeLessThan(200);
    expect(text).toContain("[base64 data, 2.1 MB]");
    expect(text).toContain('"mimeType": "image/png"');
  });

  it("leaves ordinary values untouched", () => {
    const value = { command: "ls -la", note: "x".repeat(50) };
    expect(stringifyForDisplay(value)).toBe(JSON.stringify(value, null, 2));
  });

  it("survives values JSON cannot serialize", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(stringifyForDisplay(circular)).toBe("[object Object]");
    expect(stringifyForDisplay(undefined)).toBe("undefined");
  });
});

describe("shouldHighlight / sliceForPreview", () => {
  it("only highlights text up to the threshold", () => {
    expect(shouldHighlight("a".repeat(MAX_HIGHLIGHT_CHARS))).toBe(true);
    expect(shouldHighlight("a".repeat(MAX_HIGHLIGHT_CHARS + 1))).toBe(false);
  });

  it("slices oversized text and reports what is hidden", () => {
    const text = "x".repeat(1_000_000);
    const first = sliceForPreview(text, 20_000);
    expect(first.visible).toHaveLength(20_000);
    expect(first.hiddenChars).toBe(980_000);
    expect(first.canShowMore).toBe(true);
  });

  it("never renders more than the DOM ceiling, even when asked", () => {
    const text = "x".repeat(1_000_000);
    const capped = sliceForPreview(text, Number.MAX_SAFE_INTEGER);
    expect(capped.visible).toHaveLength(MAX_PREVIEW_CHARS);
    expect(capped.canShowMore).toBe(false);
    expect(capped.hiddenChars).toBe(1_000_000 - MAX_PREVIEW_CHARS);
  });

  it("returns the whole text when it fits", () => {
    expect(sliceForPreview("short", 20_000)).toEqual({
      visible: "short",
      hiddenChars: 0,
      canShowMore: false,
    });
  });

  it("steps the limit up to the ceiling", () => {
    expect(nextPreviewLimit(20_000)).toBe(20_000 + PREVIEW_STEP_CHARS);
    expect(nextPreviewLimit(MAX_PREVIEW_CHARS - 1)).toBe(MAX_PREVIEW_CHARS);
  });
});
