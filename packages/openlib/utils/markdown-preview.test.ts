import { describe, expect, it } from "vitest";
import { keepMarkdownLineBreaks } from "./markdown-preview";

describe("keepMarkdownLineBreaks", () => {
  it("keeps lines somebody typed one under the other", () => {
    expect(keepMarkdownLineBreaks("Phone: 1\r\nAddress: 2\n\nThanks")).toBe(
      "Phone: 1  \nAddress: 2\n\nThanks",
    );
  });

  it("does not touch code, also in a list or behind a quote", () => {
    for (const code of [
      "```mermaid\ngraph TD\nA-->B\n```",
      "~~~~\na\n~~~\nb\n~~~~",
      "- ```\n  a\n  b\n  ```",
      "> ```\n> a\n> b\n> ```",
      "```\nnever closed\nstill code",
    ]) {
      expect(keepMarkdownLineBreaks(code), code).toBe(code);
    }
  });

  it("goes on after the code, and takes inline code for text", () => {
    expect(keepMarkdownLineBreaks("```\na\n```\nb\nc")).toBe("```\na\n```\nb  \nc");
    expect(keepMarkdownLineBreaks("```a``` b\nc")).toBe("```a``` b  \nc");
  });

  it("leaves a break alone that is there already", () => {
    expect(keepMarkdownLineBreaks("a\\\nb  \nc")).toBe("a\\\nb  \nc");
  });
});
