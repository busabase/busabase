import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  type ChatSessionFolder,
  type ChatSessionItem,
  ChatSessionList,
  groupChatSessions,
  otherSessionsStatus,
} from "./session-list";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
// Days are counted by the calendar, so a number of hours would depend on the time of the run.
const daysAgo = (days: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString();
};
const session = (id: string, over: Partial<ChatSessionItem> = {}): ChatSessionItem => ({
  id,
  title: `Session ${id}`,
  status: "idle",
  updatedAt: hoursAgo(100),
  ...over,
});
const names = () => screen.getAllByTestId("row").map((row) => row.dataset.sessionId);
const show = (props: Partial<React.ComponentProps<typeof ChatSessionList>> = {}) => {
  const onSelect = vi.fn();
  const onRename = vi.fn();
  const view = render(
    <ChatSessionList
      sessions={[session("a", { title: "Osaka hotels" }), session("b", { title: "Invoices" })]}
      onSelect={onSelect}
      onRename={onRename}
      itemTestId="row"
      {...props}
    />,
  );
  return { ...view, onSelect, onRename };
};
const startRename = async (title: string) => {
  await userEvent.click(screen.getByRole("button", { name: `Rename: ${title}` }));
  return screen.getByRole("textbox", { name: "Session name" });
};

describe("finding a session", () => {
  it("lists the newest first under the day it was last used", () => {
    const now = new Date(2027, 0, 2, 12);
    const day = (date: number) => new Date(2027, 0, date, 9).toISOString();
    const groups = groupChatSessions(
      [
        session("old", { updatedAt: new Date(2026, 11, 1).toISOString() }),
        session("yesterday", { updatedAt: day(1) }),
        session("today", { updatedAt: day(2) }),
      ],
      now,
    );
    expect(groups.map((entry) => [entry.group, entry.sessions.map((s) => s.id)])).toEqual([
      ["today", ["today"]],
      ["yesterday", ["yesterday"]],
      ["earlier", ["old"]],
    ]);
  });

  it("filters by name without minding case, and says when nothing matches", async () => {
    show();
    const search = screen.getByRole("searchbox", { name: "Search sessions" });
    await userEvent.type(search, "OSAKA");
    expect(names()).toEqual(["a"]);
    await userEvent.type(search, " nowhere");
    expect(screen.getByText("No matching sessions")).toBeVisible();
  });

  it("keeps looking through older pages before saying a session does not exist", async () => {
    const onLoadMore = vi.fn();
    const { rerender } = show({ hasMore: true, onLoadMore });
    expect(onLoadMore).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole("searchbox"), "budget");
    expect(onLoadMore).toHaveBeenCalled();
    expect(screen.queryByText("No matching sessions")).not.toBeInTheDocument();
    rerender(
      <ChatSessionList
        sessions={[session("z", { title: "Budget 2026" })]}
        onSelect={vi.fn()}
        itemTestId="row"
      />,
    );
    expect(names()).toEqual(["z"]);
  });

  it("marks the open session and hands over the one that was picked", async () => {
    const { onSelect } = show({ activeId: "b" });
    expect(screen.getByRole("button", { current: true })).toHaveTextContent("Invoices");
    await userEvent.click(screen.getByText("Osaka hotels"));
    expect(onSelect).toHaveBeenCalledWith("a");
  });

  it("moves through the list with the arrow keys", async () => {
    show();
    screen.getByRole("searchbox").focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAttribute("data-session-id", "a");
    await userEvent.keyboard("{ArrowDown}{ArrowUp}{ArrowUp}");
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("spells out only what needs the user", () => {
    show({
      sessions: [
        session("w", { status: "waiting" }),
        session("f", { status: "failed" }),
        session("r", { status: "running" }),
        session("i", { status: "idle", updatedAt: daysAgo(4) }),
      ],
    });
    const row = (id: string) =>
      screen.getAllByTestId("row").find((entry) => entry.dataset.sessionId === id) as HTMLElement;
    expect(row("w")).toHaveTextContent("Waiting for you");
    expect(row("f")).toHaveTextContent("Failed");
    expect(within(row("r")).getByRole("img", { name: "Running" })).toBeInTheDocument();
    expect(row("i")).toHaveTextContent("4 days ago");
  });
});

describe("folders and a server that can search", () => {
  const folder = (over: Partial<ChatSessionFolder> = {}): ChatSessionFolder => ({
    id: "p1",
    name: "Japan trip",
    open: false,
    onOpenChange: vi.fn(),
    sessions: [],
    ...over,
  });

  it("opens a folder in place and lists what is inside", async () => {
    const onOpenChange = vi.fn();
    const inside = [session("k", { title: "Kyoto stations" })];
    const { rerender } = show({ folders: [folder({ onOpenChange, sessions: inside })] });
    const toggle = screen.getByRole("button", { name: "Japan trip", expanded: false });
    expect(screen.queryByText("Kyoto stations")).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    const reopen = (over: Partial<ChatSessionFolder>) =>
      rerender(
        <ChatSessionList
          sessions={[]}
          folders={[folder({ open: true, ...over })]}
          onSelect={vi.fn()}
        />,
      );
    reopen({ loading: true });
    expect(screen.getByText("Loading…")).toBeVisible();
    reopen({});
    expect(screen.getByText("No sessions yet")).toBeVisible();
    reopen({ sessions: inside });
    expect(screen.getByText("Kyoto stations")).toBeVisible();
  });

  it("finds sessions in closed folders and on the server, once each, and says where they are", async () => {
    const onQueryChange = vi.fn();
    show({
      onQueryChange,
      folders: [folder({ sessions: [session("k", { title: "Kyoto stations" })] })],
      searchResults: [
        session("k", { title: "Kyoto (old name)", folderName: "Japan trip" }),
        session("s", { title: "Kyoto budget", folderName: "Finance" }),
        session("x", { title: "Left over from the last letters" }),
      ],
    });
    await userEvent.type(screen.getByRole("searchbox"), "kyoto");
    expect(onQueryChange).toHaveBeenLastCalledWith("kyoto");
    expect(names().sort()).toEqual(["k", "s"]);
    expect(screen.getByText("Kyoto stations")).toBeVisible();
    expect(screen.getByText("Japan trip")).toBeVisible();
    expect(screen.getByText("Finance")).toBeVisible();
  });

  it("waits for the server before saying nothing matches, and never pages on its own", async () => {
    const onLoadMore = vi.fn();
    const props = { hasMore: true, onLoadMore, onQueryChange: vi.fn(), searchResults: [] };
    const { rerender } = show({ ...props, searching: true });
    await userEvent.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("Loading…")).toBeVisible();
    expect(screen.queryByText("No matching sessions")).not.toBeInTheDocument();
    rerender(<ChatSessionList sessions={[]} onSelect={vi.fn()} {...props} searching={false} />);
    expect(screen.getByText("No matching sessions")).toBeVisible();
    expect(onLoadMore).not.toHaveBeenCalled();
  });
});

describe("renaming a session", () => {
  it("saves on Enter, once", async () => {
    const { onRename } = show();
    const field = await startRename("Invoices");
    await userEvent.clear(field);
    await userEvent.type(field, "  December invoices {Enter}");
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("b", "December invoices");
  });

  it("keeps the old name on Escape, for an empty name, and for no change", async () => {
    const { onRename } = show();
    await userEvent.type(await startRename("Invoices"), "x{Escape}");
    await userEvent.clear(await startRename("Invoices"));
    await userEvent.keyboard("{Enter}");
    await startRename("Invoices");
    await userEvent.keyboard("{Enter}");
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText("Invoices")).toBeVisible();
  });

  it("does not save when Enter only confirms a Chinese or Japanese word", async () => {
    const { onRename } = show();
    const field = await startRename("Invoices");
    fireEvent.change(field, { target: { value: "发票" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    fireEvent.keyDown(field, { key: "Escape", isComposing: true });
    // Safari ends the composition first, and then reports the Enter.
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("b", "发票");
  });

  it("offers no rename when names are read-only", () => {
    show({ onRename: undefined });
    expect(screen.queryByRole("button", { name: /Rename/ })).not.toBeInTheDocument();
  });
});

describe("what the other sessions need", () => {
  it("puts a decision before a failure before running work, and ignores the open one", () => {
    const waiting = session("w", { status: "waiting" });
    const failed = session("f", { status: "failed" });
    const running = session("r", { status: "running" });
    expect(otherSessionsStatus([running, failed, waiting], "x")).toBe("waiting");
    expect(otherSessionsStatus([running, failed, waiting], "w")).toBe("failed");
    expect(otherSessionsStatus([running, session("u", { unread: true })], null)).toBe("failed");
    expect(otherSessionsStatus([running], "x")).toBe("running");
    expect(otherSessionsStatus([running], "r")).toBeNull();
  });
});
