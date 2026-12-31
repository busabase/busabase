import { markdownOneLine } from "openlib/utils/markdown-preview";
import { describe, expect, it } from "vitest";
import {
  type AttachedFile,
  attachedAssetId,
  splitAttachedFiles,
  withAttachedFiles,
} from "./attached-files";

const file = (name: string, over: Partial<AttachedFile> = {}): AttachedFile => ({
  assetId: "ast_1",
  isPicture: false,
  name,
  ...over,
});

describe("files that go along with words", () => {
  it("stand below the words, and come back out of them", () => {
    const files = [
      file("offer.pdf"),
      file("shelf.png", { assetId: "ast_2", isPicture: true }),
      file("setup.zip", { assetId: "ast_3" }),
    ];
    const text = withAttachedFiles("Is this right?\n\n- one\n- two", files);
    expect(text).toBe(
      "Is this right?\n\n- one\n- two\n\n[offer.pdf](/api/assets/ast_1/raw)\n\n![shelf.png](/api/assets/ast_2/raw)\n\n[setup.zip](/api/assets/ast_3/raw)",
    );
    expect(splitAttachedFiles(text)).toEqual({ files, words: "Is this right?\n\n- one\n- two" });
  });

  it("need no words, and words need no files", () => {
    expect(withAttachedFiles("", [file("a.pdf")])).toBe("[a.pdf](/api/assets/ast_1/raw)");
    expect(withAttachedFiles("Hello", [])).toBe("Hello");
    expect(splitAttachedFiles("Hello")).toEqual({ files: [], words: "Hello" });
  });

  it("leaves a file that is part of a sentence, or of another place, where it is", () => {
    for (const words of [
      "See [the offer](/api/assets/ast_1/raw)",
      "[the offer](/api/assets/ast_1/raw) is out of date",
      "[the offer](https://example.com/api/assets/ast_1/raw)",
    ])
      expect(splitAttachedFiles(words)).toEqual({ files: [], words });
  });

  it.each([
    ["my_long_name.pdf", "my_long_name.pdf"],
    ["__init__.py", "__init__.py"],
    ["~draft~ *final*.docx", "~draft~ *final*.docx"],
    ["a`b.txt", "a`b.txt"],
    ["报价单（最终）.xlsx", "报价单（最终）.xlsx"],
    // The signs that would end the link are written another way.
    ["plan [v2].pdf", "plan (v2).pdf"],
    ["a<b>.txt", "a(b).txt"],
    ["two\nlines.txt", "two lines.txt"],
  ])("shows the name %s as it is", (name, shown) => {
    const text = withAttachedFiles("", [file(name)]);
    expect(splitAttachedFiles(text).files).toEqual([file(shown)]);
    expect(markdownOneLine(text)).toBe(shown);
  });

  it("knows a file by its address", () => {
    expect(attachedAssetId("/api/assets/ast_1/raw")).toBe("ast_1");
    expect(attachedAssetId("https://example.com/api/assets/ast_1/raw")).toBeNull();
    expect(attachedAssetId("/tasks/tsk_1")).toBeNull();
  });
});
