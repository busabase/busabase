import { describe, expect, it } from "vitest";
import {
  readCommand,
  readFilePath,
  readLines,
  readOutputText,
  readString,
  toolDetail,
} from "./tool-fields";

describe("reading what agents send", () => {
  it("accepts every spelling of a file path", () => {
    for (const key of ["file_path", "filePath", "path", "filename"])
      expect(readFilePath({ [key]: "/a.md" })).toBe("/a.md");
    expect(readFilePath({ path: "  " })).toBeUndefined();
    expect(readFilePath("not an object")).toBeUndefined();
  });

  it("shows the script a shell wrapper runs, not the wrapper", () => {
    expect(readCommand({ command: "pnpm test" })).toBe("pnpm test");
    expect(readCommand({ command: ["bash", "-lc", "pnpm test && echo ok"] })).toBe(
      "pnpm test && echo ok",
    );
    expect(readCommand({ cmd: ["git", "status", "--short"] })).toBe("git status --short");
    expect(readCommand({ command: [] })).toBeUndefined();
    expect(readCommand({})).toBeUndefined();
  });

  it("keeps an empty output apart from a missing one", () => {
    expect(readOutputText({ stdout: "" }, "stdout")).toBe("");
    expect(readOutputText({ exitCode: 0 }, "stdout")).toBeUndefined();
    expect(readString({ stdout: "" }, "stdout")).toBeUndefined();
  });

  it("turns a list result into lines however it was sent", () => {
    expect(readLines("a\n\nb\n")).toEqual(["a", "b"]);
    expect(readLines({ files: ["a", 1, "b"] }, "files")).toEqual(["a", "b"]);
    expect(readLines({ stdout: "a\nb" }, "files")).toEqual(["a", "b"]);
    expect(readLines(null)).toEqual([]);
  });
});

describe("the detail after a tool's name", () => {
  it.each([
    ["Bash", { command: ["bash", "-lc", "ls"] }, "ls"],
    ["Read", { file_path: "/a.md", description: "look" }, "/a.md"],
    ["Grep", { pattern: "Plus", path: "/site" }, "Plus"],
    ["WebFetch", { url: "https://example.com" }, "https://example.com"],
    ["custom", { description: "Count the rows" }, "Count the rows"],
  ])("%s", (name, input, detail) => {
    expect(toolDetail(name, input)).toBe(detail);
  });

  it("shortens a long command and says nothing for no input", () => {
    const detail = toolDetail("bash", { command: "x".repeat(200) });
    expect(detail?.endsWith("…")).toBe(true);
    expect(detail?.length).toBeLessThanOrEqual(80);
    expect(toolDetail("bash", undefined)).toBeNull();
  });
});
