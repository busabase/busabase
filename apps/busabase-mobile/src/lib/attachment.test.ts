import { describe, expect, it } from "vitest";
import { getAttachmentKind, getAttachmentKindLabel } from "./attachment";

describe("getAttachmentKind", () => {
  it("reads the kind from the mime type first, then the file name", () => {
    expect(getAttachmentKind({ mimeType: "image/png", fileName: "a.pdf" })).toBe("image");
    expect(getAttachmentKind({ mimeType: "application/pdf" })).toBe("pdf");
    expect(getAttachmentKind({ fileName: "Q4.XLSX" })).toBe("spreadsheet");
    expect(getAttachmentKind({ fileName: "deck.key" })).toBe("presentation");
    expect(getAttachmentKind({ mimeType: "application/msword" })).toBe("document");
    expect(getAttachmentKind({ fileName: "notes.md" })).toBe("text");
    expect(getAttachmentKind({ fileName: "archive.zip" })).toBe("file");
  });

  it("keeps the English label for screens that are not localized yet", () => {
    expect(getAttachmentKindLabel({ fileName: "会议资料-1.txt" })).toBe("Text file");
    expect(getAttachmentKindLabel({})).toBe("File");
  });
});
