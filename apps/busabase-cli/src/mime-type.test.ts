import { describe, expect, it } from "vitest";
import { guessMimeType } from "./mime-type.js";

describe("guessMimeType", () => {
  it.each([
    ["deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["old.ppt", "application/vnd.ms-powerpoint"],
    ["brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["memo.doc", "application/msword"],
    ["model.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["legacy.xls", "application/vnd.ms-excel"],
    ["leads.csv", "text/csv"],
    ["notes.md", "text/markdown"],
    ["readme.txt", "text/plain"],
    ["data.json", "application/json"],
    ["price.pdf", "application/pdf"],
    ["a.png", "image/png"],
    ["b.jpg", "image/jpeg"],
    ["c.jpeg", "image/jpeg"],
    ["d.gif", "image/gif"],
    ["e.webp", "image/webp"],
    ["f.svg", "image/svg+xml"],
    ["clip.mp4", "video/mp4"],
    ["clip.mov", "video/quicktime"],
    ["bundle.zip", "application/zip"],
    ["page.html", "text/html"],
  ])("%s → %s", (file, mime) => {
    expect(guessMimeType(file)).toBe(mime);
  });

  it("matches the extension case-insensitively and keeps directories out of it", () => {
    expect(guessMimeType("/tmp/销售/Deck.R12.PPTX")).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );
  });

  it("falls back to octet-stream for unknown or missing extensions", () => {
    expect(guessMimeType("firmware.bin")).toBe("application/octet-stream");
    expect(guessMimeType("Makefile")).toBe("application/octet-stream");
  });
});
