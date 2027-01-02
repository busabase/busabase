import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatUiProvider } from "./labels";
import {
  ChatCopyAction,
  ChatMessageCollapse,
  ChatMessageFrame,
  ChatMessageTime,
  isLongChatMessage,
} from "./message";

const clipboard = (writeText: (text: string) => Promise<void>) =>
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

afterEach(() => vi.useRealTimers());

// `role` is whose message it is, not an ARIA role; a variable keeps the linter from guessing.
const user = "user" as const;

describe("a chat message", () => {
  it("keeps its footer outside the text the person wrote", () => {
    const { container } = render(
      <ChatMessageFrame role={user} footer={<span>now</span>}>
        Hello
      </ChatMessageFrame>,
    );
    expect(container.querySelector('[data-slot="chat-message-content"]')).toHaveTextContent(
      /^Hello$/,
    );
    expect(screen.getByText("now")).toBeVisible();
  });

  it("counts a message as long by its lines or by its length", () => {
    expect(isLongChatMessage("short")).toBe(false);
    expect(isLongChatMessage(Array(24).fill("line").join("\n"))).toBe(false);
    expect(isLongChatMessage(Array(25).fill("line").join("\n"))).toBe(true);
    expect(isLongChatMessage("x".repeat(1_601))).toBe(true);
  });

  it("opens a folded message and folds it again", () => {
    render(
      <ChatMessageCollapse role={user} collapsible>
        long text
      </ChatMessageCollapse>,
    );
    const open = screen.getByRole("button", { expanded: false });
    const body = document.getElementById(open.getAttribute("aria-controls") ?? "");
    expect(body).toHaveClass("max-h-96");
    fireEvent.click(open);
    expect(body).not.toHaveClass("max-h-96");
    fireEvent.click(screen.getByRole("button", { expanded: true }));
    expect(body).toHaveClass("max-h-96");
  });

  it("shows no fold on a message that is not foldable", () => {
    render(
      <ChatMessageCollapse role={"assistant" as const} collapsible={false}>
        text
      </ChatMessageCollapse>,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("tells when it was sent, in the product's language", () => {
    vi.useFakeTimers({ now: new Date("2027-01-01T08:05:00Z") });
    render(
      <ChatUiProvider locale="zh-CN">
        <ChatMessageTime at="2027-01-01T08:00:00Z" />
      </ChatUiProvider>,
    );
    const time = screen.getByText("5分钟前");
    expect(time).toHaveAttribute("datetime", "2027-01-01T08:00:00Z");
    expect(time.title).not.toBe("");
  });
});

describe("copying a message", () => {
  it("confirms only after the text really reached the clipboard", async () => {
    const written: string[] = [];
    clipboard(async (text) => void written.push(text));
    render(<ChatCopyAction text="the answer" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(written).toEqual(["the answer"]);
  });

  it("does not claim success when the browser refuses", async () => {
    const refused = vi.fn().mockRejectedValue(new Error("denied"));
    clipboard(refused);
    render(<ChatCopyAction text="the answer" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("button", { name: "Copied" })).not.toBeInTheDocument();
  });
});
