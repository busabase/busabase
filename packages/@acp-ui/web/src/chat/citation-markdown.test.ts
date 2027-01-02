import { describe, expect, it } from "vitest";
import { chatCitationCopyText, hasInternalCitationSyntax } from "./citation-markdown";

describe("delimiter-stripped citation detection", () => {
  it.each([
    "citeturn1url2",
    "来源。citeturn1url2继续正文。",
    "Claim.citeturn1url2turn1url0",
    "- First\n- Second citeturn123url456",
  ])("uses whole-message parsing for complete reserved token %j", (text) => {
    expect(hasInternalCitationSyntax(text)).toBe(true);
  });

  it.each([
    "cite and turn1url2",
    "citeturn1url",
    "citeturn1url2suffix",
    "preciteturn1url2",
    "citeturn1url2_suffix",
    "citeturn1url2-name",
    "/citeturn1url2",
    String.raw`\citeturn1url2`,
    String.raw`\uE200citeturn1url2`,
  ])("does not classify similar ordinary text as a reserved token: %j", (text) => {
    expect(hasInternalCitationSyntax(text)).toBe(false);
  });
});

describe("copying an answer with citations", () => {
  const marker = {
    url: "https://example.com",
    title: "Docs",
    sourceId: "s",
    generatedMarker: true,
  };

  it("leaves out the agent's own [1] markers but keeps cited prose and code", () => {
    const text = "Water boils at 100°C [1]. Use `[1]` in code.";
    const start = text.indexOf("[1]");
    expect(chatCitationCopyText(text, [{ ...marker, start, end: start + 3 }])).toBe(
      "Water boils at 100°C. Use `[1]` in code.",
    );
    expect(
      chatCitationCopyText("cited phrase", [
        { ...marker, generatedMarker: undefined, start: 0, end: 12 },
      ]),
    ).toBe("cited phrase");
  });

  it("returns text without citations as it is", () => {
    expect(chatCitationCopyText("A [1] note")).toBe("A [1] note");
  });
});
