import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChatSessionSwitcher } from "./session-switcher";

const sessions = [
  { id: "a", title: "Osaka hotels", status: "idle" as const, updatedAt: "2026-01-01T00:00:00Z" },
  { id: "b", title: "Invoices", status: "waiting" as const, updatedAt: "2026-01-02T00:00:00Z" },
];
const open = async () => {
  const onSelect = vi.fn();
  const onRename = vi.fn();
  render(
    <ChatSessionSwitcher
      title="Osaka hotels"
      sessions={sessions}
      activeId="a"
      onSelect={onSelect}
      onRename={onRename}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Osaka hotels/ }));
  return { onSelect, onRename };
};

describe("switching sessions from the title", () => {
  it("lets Escape cancel a rename first, and close the list second", async () => {
    const { onRename } = await open();
    screen.getByRole("button", { name: "Rename: Invoices" }).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("not this{Escape}");
    expect(screen.getByRole("searchbox")).toBeVisible();
    expect(screen.getByText("Invoices")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("closes once a session was picked", async () => {
    const { onSelect } = await open();
    await userEvent.click(screen.getByText("Invoices"));
    expect(onSelect).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });
});
