// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { personalTaskFixture } from "../../personal-tasks/utils/personal-fixture";
import { taskFixture } from "../utils/task-fixture";
import { serveTasks } from "../utils/task-server-fixture";
import { HomeWeek, useNextDays } from "./home-week";

function Week({ orpc }: { orpc: Parameters<typeof useNextDays>[0] }) {
  const days = useNextDays(orpc);
  const { isPartly, isReading, retry } = days;
  if (isReading) return <p>reading</p>;
  return (
    <>
      <HomeWeek days={days} orpc={orpc} />
      {isPartly ? (
        <button onClick={retry} type="button">
          Read again
        </button>
      ) : null}
    </>
  );
}

const show = (tasks: TaskVO[], personal: PersonalTaskVO[] | Error = []) => {
  const { orpc, server } = serveTasks(tasks, personal instanceof Error ? [] : personal);
  if (personal instanceof Error) server.personalTasks.list.mockRejectedValue(personal);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoreI18nProvider locale="en">
        <Week orpc={orpc} />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return server;
};
/** The seven columns; the same tasks stand in a list for narrow screens. */
const bars = () =>
  [...document.querySelectorAll<HTMLElement>("[data-calendar-task]")].map((bar) => [
    bar.textContent,
    bar.style.gridColumn,
  ]);

beforeEach(() => {
  // A Friday.
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 12), toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("the next seven days on Home", () => {
  it("starts with today, not with the week, and has what is only the reader's too", async () => {
    const server = show(
      [taskFixture({ title: "New window", startDate: "2026-12-30", dueDate: "2027-01-03" })],
      [personalTaskFixture({ title: "New passport", dueDate: "2027-01-07" })],
    );
    await screen.findByRole("heading", { name: "Next 7 days" });
    // It began before today: here it is drawn from today on.
    expect(bars()).toEqual([
      ["New window", "1 / span 3"],
      ["New passport", "7 / span 1"],
    ]);
    const days = { from: "2027-01-01", to: "2027-01-07" };
    expect(server.tasks.list.mock.calls[0]?.[0]).toMatchObject({ ...days, person: "me" });
    expect(server.personalTasks.list.mock.calls[0]?.[0]).toMatchObject(days);
    // The names of the days stand elsewhere: whoever hears only this has to know when.
    const named = { name: "New passport, Thursday, Personal, only you see it" };
    expect(screen.getAllByRole("button", named)).toHaveLength(2);
  });

  it("is not there when none of them has anything", async () => {
    show([]);
    await vi.waitFor(() => expect(screen.queryByText("reading")).toBeNull());
    expect(document.querySelector("[data-home-section]")).toBeNull();
  });

  it("says how many more there are, and leads to them", async () => {
    show(
      ["Menus", "Poster", "Prices", "Stickers", "Lights"].map((title) =>
        taskFixture({ id: title, title, dueDate: "2027-01-02" }),
      ),
    );
    const more = await screen.findByRole("link", { name: "Open calendar, +2" });
    expect(new URL((more as HTMLAnchorElement).href).searchParams.get("taskLayout")).toBe(
      "calendar",
    );
    expect(bars()).toHaveLength(3);
  });

  it("still has the space's tasks when the personal ones could not be read", async () => {
    const server = show(
      [taskFixture({ title: "New window", dueDate: "2027-01-02" })],
      new Error("no"),
    );
    await screen.findByRole("heading", { name: "Next 7 days" });
    expect(bars()).toEqual([["New window", "2 / span 1"]]);
    expect(within(document.body).queryByText("reading")).toBeNull();
    // And it does not pass for all there is.
    server.personalTasks.list.mockResolvedValue({
      items: [personalTaskFixture({ title: "New passport", dueDate: "2027-01-07" })],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await vi.waitFor(() => expect(bars()).toHaveLength(2));
    expect(server.tasks.list).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Read again" })).toBeNull();
  });
});

describe("something opened from the next seven days", () => {
  const openTask = () => new URL(window.location.href).searchParams.get("openTask");
  const MENU = taskFixture({
    id: "menu",
    title: "Print menus",
    href: "/tasks/menu",
    dueDate: "2027-01-02",
  });
  const PASSPORT = personalTaskFixture({ title: "New passport", dueDate: "2027-01-05" });
  const press = async (role: "link" | "button", name: RegExp) =>
    fireEvent.click((await screen.findAllByRole(role, { name }))[0] as HTMLElement);

  // It comes on demand, and here that takes longer than a test waits.
  beforeAll(async () => void (await import("./opened-task-dialog")));

  it("is the whole task, over Home, and stays there when it was the last one", async () => {
    const tasks = [MENU];
    const server = show(tasks);
    await press("link", /^Print menus/);
    const dialog = await screen.findByRole("dialog", { name: "Print menus" });
    expect(window.location.pathname).toBe("/");
    expect(openTask()).toBe("menu");
    // Finished, it is on none of the days, and those are gone with it.
    server.tasks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Done" }));
    await waitFor(() => expect(bars()).toEqual([]));
    expect(screen.getByRole("dialog", { name: "Print menus" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(openTask()).toBeNull();
  });

  it("leaves a press that asks for a new tab to the browser", async () => {
    show([MENU]);
    const [bar] = await screen.findAllByRole<HTMLAnchorElement>("link", { name: /^Print menus/ });
    expect(new URL(bar?.href ?? "").pathname).toBe("/tasks/menu");
    fireEvent.click(bar as HTMLElement, { ctrlKey: true });
    expect(openTask()).toBeNull();
  });

  it("keeps a reminder that moves beyond them, with its new day, until it is done", async () => {
    const personal = [PASSPORT];
    const server = show([], personal);
    await press("button", /^New passport/);
    const dialog = await screen.findByRole("dialog", { name: "New passport" });
    server.personalTasks.update.mockImplementationOnce(async () => {
      personal[0] = { ...PASSPORT, dueDate: "2027-01-20" };
      return personal[0];
    });
    fireEvent.click(within(dialog).getByRole("button", { name: /^Change the day/ }));
    fireEvent.click(await screen.findByRole("button", { name: /January 20/ }));
    await waitFor(() => expect(bars()).toEqual([]));
    await waitFor(() => expect(within(dialog).getByText(/Jan(uary)? 20/)).toBeTruthy());
    expect(openTask()).toBe("ptk_1");

    server.personalTasks.update.mockImplementationOnce(
      async () => personal.shift() as PersonalTaskVO,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(openTask()).toBeNull();
  });
});
