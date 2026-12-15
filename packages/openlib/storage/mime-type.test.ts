import { describe, expect, it } from "vitest";

import { isGenericMimeType, mimeTypeFromFileName, resolveUploadMimeType } from "./mime-type";

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

describe("mimeTypeFromFileName", () => {
  it.each([
    ["deck.pptx", PPTX],
    ["报价 r14.PPTX", PPTX],
    ["sheet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["notes.csv", "text/csv"],
    ["dir/sub/readme.md", "text/markdown"],
    ["C:\\files\\scan.pdf", "application/pdf"],
  ])("%s → %s", (fileName, expected) => {
    expect(mimeTypeFromFileName(fileName)).toBe(expected);
  });

  it.each(["Makefile", ".env", "trailing.", "archive.unknownext", "", null, undefined])(
    "%s → undefined",
    (fileName) => {
      expect(mimeTypeFromFileName(fileName)).toBeUndefined();
    },
  );
});

describe("isGenericMimeType", () => {
  it.each(["", "application/octet-stream", "Application/Octet-Stream; charset=binary", null])(
    "%s is generic",
    (mimeType) => {
      expect(isGenericMimeType(mimeType)).toBe(true);
    },
  );

  it.each(["application/pdf", PPTX, "text/plain"])("%s is specific", (mimeType) => {
    expect(isGenericMimeType(mimeType)).toBe(false);
  });
});

describe("resolveUploadMimeType", () => {
  it("keeps a specific declared type, even when the extension disagrees", () => {
    expect(resolveUploadMimeType("deck.pptx", "application/pdf")).toBe("application/pdf");
  });

  it("replaces a generic declared type with the extension's", () => {
    expect(resolveUploadMimeType("deck.pptx", "application/octet-stream")).toBe(PPTX);
    expect(resolveUploadMimeType("data.csv", "")).toBe("text/csv");
  });

  it("keeps the generic type when the extension is unknown", () => {
    expect(resolveUploadMimeType("blob.bin", "application/octet-stream")).toBe(
      "application/octet-stream",
    );
    expect(resolveUploadMimeType("blob", "")).toBe("application/octet-stream");
  });
});
