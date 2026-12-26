import { describe, expect, it } from "vitest";
import { attachmentRefusal, documentPickerTypes } from "./attachment-limits";

const file = { name: "合同.PDF", mimeType: "application/pdf", size: 2_000 };

describe("attachmentRefusal", () => {
  it("takes anything when the field sets no limits", () => {
    expect(attachmentRefusal(file, undefined)).toBeNull();
    expect(attachmentRefusal(file, { maxFiles: 1, allowedMimeTypes: [] })).toBeNull();
  });
  it("refuses a file over the field's size, up to and including the limit is fine", () => {
    expect(attachmentRefusal(file, { maxFileSize: 1_999 })).toBe("size");
    expect(attachmentRefusal(file, { maxFileSize: 2_000 })).toBeNull();
  });
  it("reads accept entries as a file input does", () => {
    expect(attachmentRefusal(file, { allowedMimeTypes: ["image/*"] })).toBe("type");
    expect(
      attachmentRefusal(file, { allowedMimeTypes: ["image/*", "application/pdf"] }),
    ).toBeNull();
    expect(attachmentRefusal(file, { allowedMimeTypes: [".pdf"] })).toBeNull();
    expect(attachmentRefusal(file, { allowedMimeTypes: ["*/*"] })).toBeNull();
  });
});

describe("documentPickerTypes", () => {
  it("passes MIME types through, and opens up when an extension is listed", () => {
    expect(documentPickerTypes(["application/pdf"])).toEqual(["application/pdf"]);
    expect(documentPickerTypes([".pdf"])).toBe("*/*");
    expect(documentPickerTypes(undefined)).toBe("*/*");
  });
});
