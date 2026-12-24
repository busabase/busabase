import { describe, expect, it } from "vitest";
import { guessMimeType } from "./mime-type";
import { uploadTextNotice } from "./upload-text-notice";

const notice = (fileName: string, duplicate?: boolean) =>
  uploadTextNotice({ assetId: "ast_1", fileName, mimeType: guessMimeType(fileName), duplicate });

describe("uploadTextNotice", () => {
  it.each(["scan.pdf", "photo.jpg", "plan.docx", "costs.xlsx", "call.mp3", "blob.unknownext"])(
    "names the next step for %s",
    (fileName) => {
      expect(notice(fileName)).toContain("not searchable yet");
      expect(notice(fileName)).toContain("assets put-text --asset-id ast_1 --file");
    },
  );

  it.each(["notes.md", "rows.csv", "data.json", "cover.svg"])("stays silent for %s", (fileName) => {
    expect(notice(fileName)).toBeNull();
  });

  it("does not claim a file already in the library is unsearchable", () => {
    expect(notice("scan.pdf", true)).not.toContain("not searchable yet");
    expect(notice("scan.pdf", true)).toContain("assets get --asset-id ast_1");
  });

  it("stays silent when the server returned no asset id to hand text to", () => {
    expect(uploadTextNotice({ fileName: "a.pdf", mimeType: "application/pdf" })).toBeNull();
  });
});
