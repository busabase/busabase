import { describe, expect, it } from "vitest";

import {
  safeContentDispositionFilename,
  USER_CONTENT_CSP,
  userContentHeaders,
  userContentPresignOptions,
} from "./user-content-headers";

describe("userContentHeaders", () => {
  it("forces a download for HTML and SVG, the two executable image-ish types", () => {
    for (const [storageKey, contentType] of [
      ["attachments/u1/page.html", "text/html"],
      ["attachments/u1/poc.svg", "image/svg+xml"],
      ["attachments/u1/payload.xhtml", "application/xhtml+xml"],
    ] as const) {
      const {
        contentType: resolved,
        headers,
        forcedDownload,
      } = userContentHeaders({
        storageKey,
        contentType,
      });

      expect(resolved).toBe("application/octet-stream");
      expect(headers["Content-Disposition"]).toContain("attachment;");
      expect(forcedDownload).toBe(true);
    }
  });

  it("serves raster images inline so the product still renders them", () => {
    const { contentType, headers, forcedDownload } = userContentHeaders({
      storageKey: "attachments/u1/photo.png",
      contentType: "image/png",
    });

    expect(contentType).toBe("image/png");
    expect(headers["Content-Disposition"]).toContain("inline");
    expect(forcedDownload).toBe(false);
  });

  it("never lets the browser re-sniff the type", () => {
    const { headers } = userContentHeaders({
      storageKey: "attachments/u1/photo.png",
      contentType: "image/png",
    });

    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
  });

  it("sandboxes every response, so stored script cannot reach the app origin", () => {
    const { headers } = userContentHeaders({
      storageKey: "attachments/u1/notes.txt",
      contentType: "text/plain",
    });

    expect(headers["Content-Security-Policy"]).toBe(USER_CONTENT_CSP);
    expect(headers["X-Frame-Options"]).toBe("DENY");
  });

  it("keeps quotes and newlines out of the filename", () => {
    const { headers } = userContentHeaders({
      storageKey: 'attachments/u1/re"port\n.txt',
      contentType: "text/plain",
    });

    const disposition = headers["Content-Disposition"];
    expect(disposition).toBe('attachment; filename="re_port_.txt"');
    expect(disposition).not.toMatch(/[\r\n]/);
  });
});

describe("safeContentDispositionFilename", () => {
  it("strips separators and control characters from the last path segment", () => {
    expect(safeContentDispositionFilename("attachments/u1/pass\x01word.txt")).toBe("pass_word.txt");
  });

  it("quarantines characters that would break the Content-Disposition parameter", () => {
    expect(safeContentDispositionFilename('attachments/u1/a"b;c.txt')).toBe("a_b_c.txt");
  });

  it("falls back to a fixed name when the key has no filename", () => {
    expect(safeContentDispositionFilename("attachments/u1/")).toBe("download");
  });
});

describe("userContentPresignOptions", () => {
  it("bakes the hardened headers into the signature", () => {
    const options = userContentPresignOptions({
      storageKey: "attachments/u1/poc.svg",
      contentType: "image/svg+xml",
    });

    expect(options.responseContentDisposition).toContain("attachment;");
    expect(options.responseContentType).toBe("application/octet-stream");
  });
});
