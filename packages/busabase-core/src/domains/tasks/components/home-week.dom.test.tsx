// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type {
  ListPersonalTasksInput,
  PersonalTaskVO,
} from "busabase-contract/domains/personal-tasks/types";
import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { personalTaskFixture } from "../../personal-tasks/utils/personal-fixture";
import { taskFixture } from "../utils/task-fixture";
import { HomeWeek, useNextDays } from "./home-week";

function Week({ orpc }: { orpc: Parameters<typeof useNextDays>[0] }) {
  const { isPartly, isReading, retry, tasks } = useNextDays(orpc);
  if (isReading) return <p>reading</p>;
  return (
    <>
      <HomeWeek tasks={tasks} />
      {isPartly ? (
        <button onClick={retry} type="button">
          Read again
        </button>
      ) : null}
    </>
  );
}

const show = (tasks: TaskVO[], personal: PersonalTaskVO[] | Error = []) => {
  const page = <T,>(items: T[]) => ({ items, total: items.length, page: 1, pageSize: 50 });
  const server = {
    tasks: { list: vi.fn(async (_: ListTasksInput) => page(tasks)) },
    personalTasks: {
      list: vi.fn(async (_: ListPersonalTasksInput) => {
        if (personal instanceof Error) throw personal;
        return page(personal);
      }),
    },
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoreI18nProvider locale="en">
        <Week orpc={createTanstackQueryUtils(server as unknown as BusabaseORPCClient)} />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return server;
};
/** The seven columns; the same tasks stand in a list for narrow screens. */
const bars = () =>
  screen
    .getAllByRole("link")
    .filter((link) => link.closest("li")?.style.gridColumn)
    .map((link) => [link.textContent, link.closest("li")?.style.gridColumn]);

beforeEach(() => {
  // A Friday.
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 12), toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
    for (const link of screen.getAllByRole("link", {
      // The names of the days stand elsewhere: whoever hears only this has to know when.
      name: "New passport, Thursday, Personal, only you see it",
    })) {
      expect(new URL((link as HTMLAnchorElement).href).pathname).toBe("/tasks/personal");
    }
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
