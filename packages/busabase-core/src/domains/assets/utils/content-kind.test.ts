import { describe, expect, it } from "vitest";
import { contentKindForMimeType } from "./content-kind";

describe("contentKindForMimeType", () => {
  it.each([
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/pdf",
    "application/zip",
    "application/octet-stream",
    "image/png",
    "video/mp4",
  ])("keeps %s binary", (mimeType) => {
    expect(contentKindForMimeType(mimeType)).toBe("binary");
  });

  it.each([
    "text/plain",
    "text/csv",
    "text/markdown",
    "text/html; charset=utf-8",
    "application/json",
    "application/x-ndjson",
    "application/xml",
    "image/svg+xml",
    "application/rss+xml",
    "text/yaml",
    "text/javascript",
    "TEXT/CSV",
  ])("treats %s as text", (mimeType) => {
    expect(contentKindForMimeType(mimeType)).toBe("text");
  });
});
