/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The syntax highlighter is the thing that froze the tab: record every call so
// the tests can assert huge payloads never reach it.
const highlighted: string[] = [];
vi.mock("kui/ai-elements/code-block", () => ({
  CodeBlock: ({ code }: { code: string }) => {
    highlighted.push(code);
    return <pre data-testid="highlighted">{code}</pre>;
  },
  highlightCode: (code: string) => {
    highlighted.push(code);
    return null;
  },
}));

import { type ChatUiLabels, ChatUiProvider } from "./labels";
import { ChatToolInputCard, ChatToolOutputCard } from "./tool-cards";
import { MAX_PREVIEW_CHARS } from "./tool-output-preview";

const BIG_BASE64 = "iVBORw0KGgo".padEnd(3_000_000, "A");

afterEach(() => {
  cleanup();
  highlighted.length = 0;
});

describe("ChatToolOutputCard", () => {
  it("renders the PenPot export_shape result as an image, not as 3 MB of text", () => {
    // What the pi runner sends for an image-only MCP result.
    const output = JSON.stringify({
      content: [{ type: "image", data: BIG_BASE64, mimeType: "image/png" }],
      details: { mode: "call", server: "PenPot", tool: "export_shape" },
    });
    const { container } = render(<ChatToolOutputCard output={output} />);

    const img = container.querySelector("[data-tool-result-image] img");
    expect(img?.getAttribute("src")?.startsWith("data:image/png;base64,iVBORw0KGgo")).toBe(true);
    expect(screen.getByText("PNG image · 2.1 MB")).toBeTruthy();
    expect(highlighted).toEqual([]);
    // Nothing close to the payload size ends up as DOM text.
    expect(container.textContent?.length ?? 0).toBeLessThan(1_000);
  });

  it("asks before decoding an image above the auto-preview limit", () => {
    const huge = "iVBORw0KGgo".padEnd(12 * 1024 * 1024, "A");
    const { container } = render(
      <ChatToolOutputCard
        output={{ content: [{ type: "image", data: huge, mimeType: "image/png" }] }}
      />,
    );
    expect(container.querySelector("[data-tool-result-image] img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /show preview/i }));
    expect(container.querySelector("[data-tool-result-image] img")).not.toBeNull();
  });

  it("shows huge text as a bounded plain preview with show more", () => {
    const output = "lorem ipsum dolor sit amet\n".repeat(40_000); // ~1 MB
    const { container } = render(<ChatToolOutputCard output={output} />);

    expect(highlighted).toEqual([]);
    const pre = container.querySelector("[data-tool-large-text] pre");
    expect(pre?.textContent?.length).toBe(20_000);
    expect(screen.getByText(/Showing 20,000 of 1,080,000 characters/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(container.querySelector("[data-tool-large-text] pre")?.textContent?.length).toBe(
      100_000,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(container.querySelector("[data-tool-large-text] pre")?.textContent?.length).toBe(
      MAX_PREVIEW_CHARS,
    );
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.getByRole("button", { name: /copy all/i })).toBeTruthy();
  });

  it("keeps the footer and Copy all once the whole text is revealed", () => {
    const output = "lorem ipsum dolor sit amet\n".repeat(1_000); // 27,000 chars
    const { container } = render(<ChatToolOutputCard output={output} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(container.querySelector("[data-tool-large-text] pre")?.textContent?.length).toBe(27_000);
    expect(screen.getByText("Showing 27,000 of 27,000 characters")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.getByRole("button", { name: /copy all/i })).toBeTruthy();
  });

  it("elides base64 inside object results", () => {
    render(<ChatToolOutputCard output={{ screenshot: BIG_BASE64, ok: true }} />);
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]).toContain("[base64 data, 2.1 MB]");
    expect(highlighted[0]?.length).toBeLessThan(200);
  });

  it("keeps highlighting normal-sized results", () => {
    render(<ChatToolOutputCard output="ok: ran 24 chars of code" />);
    expect(highlighted).toEqual(["ok: ran 24 chars of code"]);
    render(<ChatToolOutputCard output={{ rows: 3 }} />);
    expect(highlighted[1]).toBe(JSON.stringify({ rows: 3 }, null, 2));
  });

  it("bounds a huge error text", () => {
    const { container } = render(
      <ChatToolOutputCard output={undefined} errorText={"E".repeat(500_000)} />,
    );
    expect(container.querySelector("[data-tool-large-text] pre")?.textContent?.length).toBe(20_000);
  });
});

describe("ChatToolInputCard", () => {
  it("does not highlight huge parameters", () => {
    const { container } = render(
      <ChatToolInputCard
        input={{ code: "const shape = penpot.root; // export\n".repeat(8_000) }}
      />,
    );
    expect(highlighted).toEqual([]);
    expect(container.querySelector("[data-tool-large-text]")).not.toBeNull();
  });

  it("highlights normal parameters", () => {
    render(<ChatToolInputCard input={{ shapeId: "page", format: "png" }} />);
    expect(highlighted[0]).toContain('"shapeId": "page"');
  });
});

describe("localized labels", () => {
  const zh: Partial<ChatUiLabels> = {
    toolResultShowMore: "显示更多",
    toolResultCopyAll: "复制全部",
    toolResultCopied: "已复制",
    toolResultShowPreview: "显示预览",
    toolResultShowing: (shown, total) => `已显示 ${shown} / ${total} 个字符`,
    toolResultImageLabel: (format, size) => `${format} 图片 · ${size}`,
    toolResultImageAlt: "工具结果图片",
  };
  const withLabels = (ui: React.ReactElement) => (
    <ChatUiProvider labels={zh} locale="pt">
      {ui}
    </ChatUiProvider>
  );

  it("uses the app-injected strings for the text preview controls", () => {
    render(
      withLabels(<ChatToolOutputCard output={"lorem ipsum dolor sit amet\n".repeat(40_000)} />),
    );
    expect(screen.getByRole("button", { name: "显示更多" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /复制全部/ })).toBeTruthy();
    // Numbers follow the injected locale (pt groups thousands with a dot).
    expect(screen.getByText("已显示 20.000 / 1.080.000 个字符")).toBeTruthy();
    expect(screen.queryByText("Show more")).toBeNull();
  });

  it("uses the app-injected strings for image results, with a localized decimal separator", () => {
    const data = "iVBORw0KGgo".padEnd(2_400_000, "A"); // about 1.8 MB
    const { container } = render(
      withLabels(
        <ChatToolOutputCard
          output={{ content: [{ type: "image", data, mimeType: "image/png" }] }}
        />,
      ),
    );
    expect(screen.getByText("PNG 图片 · 1,7 MB")).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("PNG 图片 · 1,7 MB");
  });

  it("falls back to English without a provider", () => {
    render(<ChatToolOutputCard output={"lorem ipsum dolor sit amet\n".repeat(40_000)} />);
    expect(screen.getByText(/Showing 20,000 of 1,080,000 characters/)).toBeTruthy();
  });
});
