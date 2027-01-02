import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChatSendControls } from "./composer";

describe("ChatSendControls", () => {
  const names = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));

  it("sends when idle", () => {
    render(<ChatSendControls onStop={() => undefined} />);
    expect(names()).toEqual(["Submit"]);
    expect(screen.getByRole("button")).toHaveAttribute("type", "submit");
  });

  it("offers only stop while the agent works, even when sending is disabled", async () => {
    const onStop = vi.fn();
    render(<ChatSendControls busy disabled onStop={onStop} />);
    expect(names()).toEqual(["Stop"]);
    await userEvent.click(screen.getByRole("button"));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("offers both when messages can queue behind the running one", () => {
    render(<ChatSendControls busy canQueue onStop={() => undefined} />);
    expect(names()).toEqual(["Stop", "Submit"]);
  });

  it("does not pretend a busy agent can be stopped when it cannot", () => {
    render(<ChatSendControls busy disabled />);
    expect(names()).toEqual(["Submit"]);
    expect(screen.getByRole("button")).toBeDisabled();
  });
});
