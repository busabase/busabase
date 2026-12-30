import type { AcpToolCallBlock } from "@acp-ui/core/reduce";
import { describe, expect, it } from "vitest";
import { extractAcpSearchPresentation } from "./search-results";

const block = (overrides: Partial<AcpToolCallBlock> = {}): AcpToolCallBlock => ({
  kind: "tool_call",
  id: "search-1",
  title: "WebSearch",
  toolKind: "search",
  status: "completed",
  ...overrides,
});

describe("extractAcpSearchPresentation", () => {
  it("extracts CodeBuddy results from rawResponse metadata", () => {
    expect(
      extractAcpSearchPresentation(
        block({
          rawInput: { query: "ACP Router" },
          _meta: {
            "codebuddy.ai/rawResponse": {
              type: "web_search_tool_result",
              query: "ACP Router",
              results: [{ title: "ACP", url: "https://example.com/acp", snippet: "Protocol" }],
            },
          },
        }),
      ),
    ).toEqual({
      query: "ACP Router",
      results: [{ title: "ACP", url: "https://example.com/acp", snippet: "Protocol" }],
    });
  });

  it("accepts Paseo action sources and open_page", () => {
    const result = extractAcpSearchPresentation(
      block({
        rawInput: { query: "paseo" },
        rawOutput: {
          action: {
            type: "search",
            query: "paseo",
            sources: [{ title: "Paseo", url: "https://example.com/paseo" }],
          },
        },
      }),
    );
    expect(result.results).toEqual([{ title: "Paseo", url: "https://example.com/paseo" }]);
    expect(result.query).toBe("paseo");
  });

  it("maps resource links, rejects unsafe URLs, and de-duplicates", () => {
    const result = extractAcpSearchPresentation(
      block({
        content: [
          {
            type: "content",
            content: { type: "resource_link", uri: "https://example.com/a", name: "" },
          },
          {
            type: "content",
            content: { type: "resource_link", uri: "https://example.com/a", name: "Duplicate" },
          },
          {
            type: "content",
            content: { type: "resource_link", uri: "javascript:alert(1)", name: "" },
          },
          {
            type: "content",
            content: {
              type: "resource_link",
              uri: "https://user:pass@example.com/private",
              name: "",
            },
          },
          { type: "content", content: { type: "resource_link", uri: "file:///tmp/a", name: "" } },
        ],
      }),
    );
    expect(result.results).toEqual([
      { title: "https://example.com/a", url: "https://example.com/a" },
    ]);
  });

  it("bounds entries and fields", () => {
    const results = Array.from({ length: 40 }, (_, index) => ({
      title: "t".repeat(400),
      url: `https://example.com/${index}`,
      snippet: "s".repeat(700),
    }));
    const result = extractAcpSearchPresentation(
      block({ _meta: { "codebuddy.ai/rawResponse": { type: "web_search_tool_result", results } } }),
    );
    expect(result.results).toHaveLength(32);
    expect(result.results[0]?.title).toHaveLength(256);
    expect(result.results[0]?.snippet).toHaveLength(512);
  });

  it("does not infer links from ordinary tool output", () => {
    const result = extractAcpSearchPresentation(
      block({ toolKind: "read", rawOutput: "https://example.com/README" }),
    );
    expect(result.results).toEqual([]);
  });
});
