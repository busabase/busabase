import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ChatProcess, formatChatDuration } from "./process";

describe("formatChatDuration", () => {
  it.each([
    [Number.NaN, "—"],
    [-5, "—"],
    [400, "<1s"],
    [59_999, "59s"],
    [185_000, "3m 5s"],
    [3_720_000, "1h 2m"],
  ])("%d ms reads %s", (milliseconds, text) => {
    expect(formatChatDuration(milliseconds)).toBe(text);
  });
});

describe("ChatProcess", () => {
  const summary = () => screen.getByTestId("chat-process-summary");

  it("is open while the agent works and folds when it is done", async () => {
    const { rerender } = render(
      <ChatProcess status="running" title="Working for 5s">
        <p>Read a file</p>
      </ChatProcess>,
    );
    expect(screen.getByText("Read a file")).toBeVisible();
    rerender(
      <ChatProcess status="done" title="Worked for 6s">
        <p>Read a file</p>
      </ChatProcess>,
    );
    expect(screen.queryByText("Read a file")).toBeNull();
    await userEvent.click(summary());
    expect(screen.getByText("Read a file")).toBeVisible();
  });

  it("stays open afterwards when the host asks for it", () => {
    render(
      <ChatProcess status="done" title="Worked for 6s" keepOpen>
        <p>Read a file</p>
      </ChatProcess>,
    );
    expect(screen.getByText("Read a file")).toBeVisible();
  });

  it("offers nothing to open when there were no steps", () => {
    render(<ChatProcess status="done" title="Worked for 2s" />);
    expect(summary()).toHaveTextContent("Worked for 2s");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps a choice the reader made while the work goes on", async () => {
    const block = (title: string) => (
      <ChatProcess status="running" title={title}>
        <p>Read a file</p>
      </ChatProcess>
    );
    const { rerender } = render(block("Working for 5s"));
    await userEvent.click(summary());
    rerender(block("Working for 6s"));
    expect(screen.queryByText("Read a file")).toBeNull();
  });
});
