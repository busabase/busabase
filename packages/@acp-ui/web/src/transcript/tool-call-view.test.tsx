import type { AcpToolCallBlock } from "@acp-ui/core/reduce";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AcpToolCallView } from "./tool-call-view";

const block = (overrides: Partial<AcpToolCallBlock> = {}): AcpToolCallBlock => ({
  kind: "tool_call",
  id: "t1",
  title: "Read file",
  toolKind: "read",
  status: "completed",
  ...overrides,
});

describe("compact by default", () => {
  it("renders only the header when the block carries no raw input or output", () => {
    render(<AcpToolCallView block={block()} />);
    expect(screen.getByText("Read file")).toBeVisible();
    expect(screen.queryByText("Parameters")).not.toBeInTheDocument();
    expect(screen.queryByText("Result")).not.toBeInTheDocument();
    // Opening it would only repeat the title, so there is nothing to open.
    expect(screen.queryByTestId("acp-tool-call-trigger")).not.toBeInTheDocument();
  });

  it("can still open a call whose title is too long for one line", async () => {
    const title = "Read the quarterly revenue workbook and every sheet it links to";
    render(<AcpToolCallView block={block({ title })} />);
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByTestId("acp-tool-details")).toHaveTextContent(title);
  });

  it("becomes openable once the running call reports something", () => {
    const { rerender } = render(<AcpToolCallView block={block({ status: "in_progress" })} />);
    expect(screen.queryByTestId("acp-tool-call-trigger")).not.toBeInTheDocument();
    rerender(<AcpToolCallView block={block({ rawOutput: "done" })} />);
    expect(screen.getByTestId("acp-tool-call-trigger")).toBeVisible();
  });

  it("preserves a present null raw value when a saved block supplies one", async () => {
    render(<AcpToolCallView block={block({ rawOutput: null })} />);
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("null");
  });

  it("does not mount or stringify large payloads until the user opens the row", async () => {
    const serialize = vi.fn(() => ({ response: "native output" }));
    const command = `node /agent/${"very-long-command-".repeat(6000)} --full-native-command`;
    render(
      <AcpToolCallView
        block={block({
          title: "Run the complete native command",
          toolKind: "execute",
          rawInput: { command },
          rawOutput: { toJSON: serialize },
          locations: [{ path: "/agent/full-command.mjs", line: 0 }],
        })}
      />,
    );
    const trigger = screen.getByTestId("acp-tool-call-trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("acp-tool-kind")).toHaveTextContent("Shell");
    expect(screen.getByTestId("acp-tool-summary").textContent?.length).toBeLessThanOrEqual(241);
    expect(screen.getByRole("status", { name: "Completed" })).toBeVisible();
    expect(screen.queryByTestId("acp-tool-details")).not.toBeInTheDocument();
    expect(screen.queryByTestId("acp-tool-locations")).not.toBeInTheDocument();
    expect(serialize).not.toHaveBeenCalled();
    await userEvent.click(trigger);
    expect(screen.queryByTestId("acp-tool-title")).not.toBeInTheDocument();
    expect(screen.getByTestId("acp-tool-input")).toHaveTextContent(command);
    expect(screen.getByTestId("acp-tool-locations")).toHaveTextContent("/agent/full-command.mjs:0");
    expect(serialize).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText("Raw", { exact: true }));
    expect(await screen.findByTestId("acp-tool-raw-output")).toHaveTextContent("native output");
    expect(serialize).toHaveBeenCalledTimes(1);
    await userEvent.click(trigger);
    expect(screen.queryByTestId("acp-tool-details")).not.toBeInTheDocument();
  });

  it("opens and closes the original details with Enter and Space", async () => {
    render(<AcpToolCallView block={block({ rawInput: { path: "README.md" } })} />);
    const user = userEvent.setup();
    await user.tab();
    const trigger = screen.getByTestId("acp-tool-call-trigger");
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("acp-tool-input")).toHaveTextContent("README.md");
    await user.keyboard(" ");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("acp-tool-input")).not.toBeInTheDocument();
  });

  it("updates localized running and terminal status without opening the details", () => {
    const labels = {
      "input-available": "执行中",
      "output-available": "已完成",
      "output-error": "失败",
    };
    const { rerender } = render(
      <AcpToolCallView
        block={block({ status: "in_progress", rawInput: "a.ts" })}
        statusLabels={labels}
      />,
    );
    expect(screen.getByRole("status", { name: "执行中" })).toBeVisible();
    rerender(<AcpToolCallView block={block({ rawInput: "a.ts" })} statusLabels={labels} />);
    expect(screen.getByRole("status", { name: "已完成" })).toBeVisible();
    rerender(
      <AcpToolCallView
        block={block({ status: "failed", rawInput: "a.ts" })}
        statusLabels={labels}
      />,
    );
    expect(screen.getByRole("status", { name: "失败" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-call-trigger")).toHaveAttribute("aria-expanded", "false");
  });

  it.each(["cancelled", "interrupted"] as const)(
    "keeps the %s outcome distinct from completed",
    (outcome) => {
      render(
        <AcpToolCallView
          block={block({ outcome })}
          outcomeLabels={{ cancelled: "已停止", interrupted: "已中断" }}
        />,
      );
      expect(
        screen.getByRole("status", { name: outcome === "cancelled" ? "已停止" : "已中断" }),
      ).toBeVisible();
      expect(screen.queryByRole("status", { name: "Completed" })).not.toBeInTheDocument();
    },
  );
});

describe("expanding a completed call reveals its result", () => {
  it("shows readable path and output after clicking the header", async () => {
    render(
      <AcpToolCallView
        block={block({ rawInput: { path: "README.md" }, rawOutput: { content: "# Hello" } })}
      />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByTestId("acp-tool-input")).toHaveTextContent("README.md");
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("Hello");
  });

  it("shows only its path while no output has arrived yet", async () => {
    render(
      <AcpToolCallView block={block({ status: "in_progress", rawInput: { path: "a.ts" } })} />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByTestId("acp-tool-input")).toHaveTextContent("a.ts");
    expect(screen.queryByTestId("acp-tool-output")).not.toBeInTheDocument();
  });
});

describe("failed call shows an error instead of a result", () => {
  it("renders the raw output as Error text, not Result", async () => {
    render(
      <AcpToolCallView
        block={block({
          status: "failed",
          rawInput: { cmd: "rm -rf build" },
          rawOutput: "permission denied",
        })}
      />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByRole("heading", { name: "Error" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("permission denied");
    expect(screen.queryByText("Result")).not.toBeInTheDocument();
  });

  it("stringifies a structured error payload rather than dropping it", async () => {
    render(
      <AcpToolCallView
        block={block({ status: "failed", rawOutput: { code: "EACCES", message: "denied" } })}
      />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByRole("heading", { name: "Error" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("EACCES");
  });
});

describe("falsy but present raw output is not dropped (KUI ToolOutput follow-up)", () => {
  it.each([false, 0, null])("keeps %s raw input visible when expanded", async (rawInput) => {
    render(<AcpToolCallView block={block({ rawInput })} />);
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByTestId("acp-tool-input")).toHaveTextContent(JSON.stringify(rawInput));
  });
  it("shows a Result section for a completed call whose rawOutput is false", async () => {
    render(<AcpToolCallView block={block({ status: "completed", rawOutput: false })} />);
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByRole("heading", { name: "Output" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("false");
    expect(screen.queryByText("Error")).not.toBeInTheDocument();
  });

  it("shows a Result section for a completed call whose rawOutput is 0", async () => {
    render(<AcpToolCallView block={block({ status: "completed", rawOutput: 0 })} />);
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByRole("heading", { name: "Output" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("0");
    expect(screen.queryByText("Error")).not.toBeInTheDocument();
  });

  it("shows an Error section with a visible payload for a failed call whose rawOutput is an empty string", async () => {
    render(<AcpToolCallView block={block({ status: "failed", rawOutput: "" })} />);
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByRole("heading", { name: "Error" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent('""');
    expect(screen.queryByText("Result")).not.toBeInTheDocument();
  });
});

describe("structured output rendering contract", () => {
  it("renders structured web-search titles and safe URLs", async () => {
    render(
      <AcpToolCallView
        block={block({
          toolKind: "other",
          rawInput: { query: "ACP" },
          _meta: {
            "codebuddy.ai/rawResponse": {
              type: "web_search_tool_result",
              query: "ACP",
              results: [{ title: "ACP docs", url: "https://example.com/acp" }],
            },
          },
        })}
        detailLabels={{ searchResults: "Search results" }}
      />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getByTestId("acp-search-results")).toHaveTextContent("ACP docs");
    const link = screen.getByRole("link", { name: "ACP docs" });
    expect(link).toHaveAttribute("href", "https://example.com/acp");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByTestId("acp-search-results")).toHaveTextContent("https://example.com/acp");
    expect(screen.queryByTestId("acp-tool-output")).not.toBeInTheDocument();
  });

  it("falls back to generic output when search metadata has no valid result", async () => {
    render(
      <AcpToolCallView
        block={block({
          toolKind: "search",
          content: [{ type: "content", content: { type: "text", text: "No results" } }],
          _meta: { "codebuddy.ai/rawResponse": { type: "web_search_tool_result", results: [] } },
        })}
      />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.queryByTestId("acp-search-results")).not.toBeInTheDocument();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("No results");
  });

  it("uses the same discoverable output region as the raw fallback exactly once", async () => {
    render(
      <AcpToolCallView
        block={block({
          content: [{ type: "content", content: { type: "text", text: "alpha\n\nbeta" } }],
          rawOutput: { content: "alpha\n\nbeta" },
        })}
      />,
    );
    await userEvent.click(screen.getByTestId("acp-tool-call-trigger"));
    expect(screen.getAllByTestId("acp-tool-output")).toHaveLength(1);
    expect(screen.getByTestId("acp-tool-output")).toBeVisible();
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("alpha");
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("beta");
    expect(screen.queryByTestId("acp-tool-raw-output")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("Raw", { exact: true }));
    expect(await screen.findByTestId("acp-tool-raw-output")).toHaveTextContent("alpha");
  });
  it("shows command and terminal text while preserving the complete envelope behind Raw", async () => {
    render(
      <AcpToolCallView
        block={block({
          toolKind: "execute",
          name: "bash",
          rawInput: { command: "printf hello", timeout: 5000 },
          rawOutput: { stdout: "hello", stderr: "", exitCode: 0 },
        })}
      />,
    );
    const trigger = screen.getByTestId("acp-tool-call-trigger");
    expect(trigger.firstElementChild).toBe(screen.getByRole("status", { name: "Completed" }));
    await userEvent.click(trigger);
    expect(screen.getByRole("heading", { name: "Command" })).toBeVisible();
    expect(screen.getByTestId("acp-tool-input")).toHaveTextContent("printf hello");
    expect(screen.getByTestId("acp-tool-output")).toHaveTextContent("hello");
    expect(screen.getByTestId("acp-tool-details")).not.toHaveTextContent("timeout");
    await userEvent.click(screen.getByText("Raw", { exact: true }));
    expect(await screen.findByTestId("acp-tool-raw-input")).toHaveTextContent('"timeout": 5000');
    expect(screen.getByTestId("acp-tool-raw-output")).toHaveTextContent('"exitCode": 0');
  });
});
