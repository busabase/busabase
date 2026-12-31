// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type {
  ListPersonalTasksInput,
  PersonalTaskVO,
} from "busabase-contract/domains/personal-tasks/types";
import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { personalTaskFixture } from "../../personal-tasks/utils/personal-fixture";
import { openCalendarHref } from "../hooks/use-task-layout";
import { taskFixture, ZHE } from "../utils/task-fixture";
import { NewTaskDialog } from "./new-task-dialog";
import { TasksView } from "./tasks-page";

const OTHERS = { assignee: false, requester: false, joined: false, turn: false, needed: false };

const WINDOW = taskFixture({
  id: "window",
  title: "New window",
  href: "/tasks/window",
  startDate: "2027-01-01",
  dueDate: "2027-01-03",
});

interface Days {
  startDate: string | null;
  dueDate: string | null;
}
const isAskedFor = (
  { dueDate, startDate }: Days,
  { from, to, undated }: Pick<ListTasksInput, "from" | "to" | "undated">,
) => {
  if (undated !== undefined) return undated === (dueDate === null);
  if (!from && !to) return true;
  const first = startDate ?? dueDate;
  return Boolean(dueDate && first && (!from || dueDate >= from) && (!to || first <= to));
};

/** Answers by day as the server does; everything else is the same list. */
const serve = (tasks: TaskVO[], personal: PersonalTaskVO[] = []) => {
  const server = {
    tasks: {
      list: vi.fn(async (input: ListTasksInput) => {
        const items = tasks.filter(
          (task) =>
            (input.person !== "me" || task.you.assignee || task.you.requester) &&
            isAskedFor(task, input),
        );
        return { items, total: items.length, page: 1, pageSize: 100 };
      }),
      get: vi.fn(async ({ taskId }: { taskId: string }) => {
        const task = tasks.find(({ id }) => id === taskId);
        if (!task) throw Object.assign(new Error("no"), { code: "NOT_FOUND" });
        return { ...task, messages: [], history: [] };
      }),
      create: vi.fn(async () => ({ groupId: null, tasks })),
      update: vi.fn(async () => tasks[0]),
    },
    personalTasks: {
      list: vi.fn(async (input: ListPersonalTasksInput) => {
        const items = personal.filter((task) => isAskedFor(task, input));
        return { items, total: items.length, page: 1, pageSize: 100 };
      }),
      update: vi.fn(async () => personal[0]),
    },
    spaces: { members: vi.fn(async () => [ZHE]), teams: vi.fn(async () => []) },
    comments: { mentionable: vi.fn(async () => [ZHE]) },
    waiting: {
      list: vi.fn(async () => ({
        needsYou: { byKind: { task: 2, personal_task: 1 }, count: 3, inOtherSpaces: [], items: [] },
      })),
    },
    changeRequests: { review: vi.fn(async () => ({ results: [] })) },
  };
  return {
    orpc: createTanstackQueryUtils(server as unknown as BusabaseORPCClient),
    server,
  };
};
const show = (node: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">{node}</CoreI18nProvider>
    </QueryClientProvider>,
  );
const openCalendar = (
  tasks: TaskVO[],
  personal: PersonalTaskVO[] = [],
  at = "/tasks?taskLayout=calendar",
) => {
  window.history.replaceState(null, "", at);
  const { orpc, server } = serve(tasks, personal);
  show(<TasksView id={null} orpc={orpc} />);
  return server;
};
const pickDay = async (label: RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name: label }));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 12), toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("the calendar of tasks", () => {
  it("shows something that takes several days on each of them", async () => {
    openCalendar([WINDOW]);
    // From Friday to Sunday: a week starts on Sunday, so it goes on in the next row.
    const bars = await screen.findAllByRole("link", { name: /^New window, today – Sunday$/ });
    expect(bars.map((bar) => (bar.closest("li") as HTMLElement).style.gridColumn)).toEqual([
      "6 / span 2",
      "1 / span 1",
    ]);
    for (const day of ["Friday, January 1", "Saturday, January 2", "Sunday, January 3"]) {
      expect(screen.getByRole("button", { name: `${day}, 1` })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /January 4/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Saturday, January 2, 1" }));
    const day = await screen.findByRole("dialog");
    expect(within(day).getByText("New window")).toBeTruthy();
  });

  it("starts with the reader's own, asks for the weeks it shows, and keeps the finished out", async () => {
    const server = openCalendar([
      WINDOW,
      taskFixture({ id: "menu", title: "Print menus", dueDate: "2027-01-08", you: OTHERS }),
      taskFixture({ id: "idea", title: "Ideas for spring" }),
      taskFixture({
        id: "late",
        title: "Old poster",
        startDate: "2026-12-20",
        dueDate: "2026-12-24",
        overdue: true,
      }),
    ]);
    await screen.findAllByRole("link", { name: /^New window/ });
    expect(server.tasks.list).toHaveBeenCalledWith(
      expect.objectContaining({ from: "2026-12-27", to: "2027-01-30", person: "me" }),
    );
    const byDay = server.tasks.list.mock.calls.filter(([{ to, undated }]) => to || undated);
    expect(byDay.length).toBeGreaterThan(2);
    for (const [input] of byDay) expect(input.status).toBeUndefined();
    expect(screen.queryByText("Print menus")).toBeNull();
    const undated = document.querySelector('[data-task-section="undated"]') as HTMLElement;
    expect(within(undated).getByText("Ideas for spring")).toBeTruthy();
    // Older than the weeks on screen, and still not forgotten.
    fireEvent.click(screen.getByRole("button", { name: /Past their day/ }));
    expect(await screen.findByText("Old poster")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Everybody's" }));
    expect(await screen.findByRole("link", { name: /^Print menus/ })).toBeTruthy();
  });

  it("has the reader's personal ones among theirs, and never among everybody's", async () => {
    const server = openCalendar(
      [WINDOW],
      [
        personalTaskFixture({ id: "passport", title: "New passport", dueDate: "2027-01-02" }),
        personalTaskFixture({ id: "gift", title: "Gift for Mei", dueDate: null }),
      ],
    );
    const only = "Personal, only you see it";
    expect(
      await screen.findByRole("button", { name: new RegExp(`^New passport.*${only}`) }),
    ).toBeTruthy();
    const undated = document.querySelector('[data-task-section="undated"]') as HTMLElement;
    expect(within(undated).getByText("Gift for Mei")).toBeTruthy();
    // Both kinds on one day, and the list of that day says which of them others see.
    fireEvent.click(screen.getByRole("button", { name: "Saturday, January 2, 2" }));
    const day = await screen.findByRole("dialog");
    const row = within(day).getByText("New passport").closest("[data-personal-task]");
    expect(row?.textContent).toContain(only);
    expect(within(day).getAllByText(only)).toHaveLength(1);
    fireEvent.click(within(day).getByRole("button", { name: "Close" }));

    // The page says everybody can see these. Not that one.
    expect(screen.getByText(/Everybody in this space can see these/).textContent).toContain(
      "only you see it",
    );
    server.personalTasks.list.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Everybody's" }));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    await screen.findAllByRole("link", { name: /^New window/ });
    expect(screen.queryByText("New passport")).toBeNull();
    expect(screen.queryByText("Gift for Mei")).toBeNull();
    expect(screen.queryByText(only)).toBeNull();
    expect(server.personalTasks.list).not.toHaveBeenCalled();
  });

  it("takes them away at once, also while everybody's are still being read", async () => {
    const server = openCalendar(
      [WINDOW],
      [personalTaskFixture({ title: "New passport", dueDate: "2027-01-02" })],
    );
    await screen.findByRole("button", { name: /^New passport/ });
    server.tasks.list.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Everybody's" }));
    expect(screen.queryByText("New passport")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    // Theirs were read a moment ago.
    fireEvent.click(screen.getByRole("button", { name: "Yours" }));
    expect(screen.getByRole("button", { name: /^New passport/ })).toBeTruthy();
  });

  it("keeps the space's tasks when the personal ones could not be read, and says so", async () => {
    const passport = personalTaskFixture({ title: "New passport", dueDate: "2027-01-02" });
    const server = openCalendar([WINDOW]);
    await screen.findAllByRole("link", { name: /^New window/ });
    cleanup();
    server.personalTasks.list.mockRejectedValue(new Error("no"));
    show(<TasksView id={null} orpc={createTanstackQueryUtils(server as never)} />);
    expect(await screen.findByText(/could not be read/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /^New window/ })).toHaveLength(2);
    server.personalTasks.list.mockResolvedValue({
      items: [passport],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findAllByRole("button", { name: /^New passport/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/could not be read/)).toBeNull());
  });

  it("shows only personal ones as well, in a space where nobody asked for anything", async () => {
    openCalendar([], [personalTaskFixture({ title: "New passport", dueDate: "2027-01-02" })]);
    expect(await screen.findByRole("button", { name: /^New passport/ })).toBeTruthy();
  });

  it("begins with this week, and is there again when it is opened from elsewhere", async () => {
    const server = openCalendar([WINDOW], [], "/tasks?taskLayout=calendar&taskWeek=2027-03-10");
    const firstDays = () => server.tasks.list.mock.calls.flatMap(([{ from }]) => from ?? []);
    await waitFor(() => expect(firstDays()).toContain("2027-03-07"));
    fireEvent.click(screen.getByRole("button", { name: "Earlier weeks" }));
    await waitFor(() => expect(firstDays()).toContain("2027-01-31"));
    act(() => window.history.pushState(null, "", openCalendarHref));
    await waitFor(() => expect(firstDays()).toContain("2026-12-27"));
    // An address somebody typed is no reason to show nothing.
    act(() => window.history.pushState(null, "", "/tasks?taskLayout=calendar&taskWeek=soon"));
    expect(await screen.findAllByRole("link", { name: /^New window/ })).toHaveLength(2);
  });

  it("never lets weeks that are still being read look empty", async () => {
    const server = openCalendar([WINDOW]);
    await screen.findAllByRole("link", { name: /^New window/ });
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    let answer = () => {};
    const inTime = server.tasks.list.getMockImplementation() as (
      input: ListTasksInput,
    ) => ReturnType<typeof server.tasks.list>;
    server.tasks.list.mockImplementation(async (input) => {
      if (input.to) {
        await new Promise<void>((done) => {
          answer = done;
        });
      }
      return inTime(input);
    });
    fireEvent.click(screen.getByRole("button", { name: "Later weeks" }));
    expect(await screen.findByText("Loading…")).toBeTruthy();
    await waitFor(() => expect(server.tasks.list.mock.calls.at(-1)?.[0].from).toBe("2027-01-31"));
    answer();
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  });

  it("goes back to the list, and to the calendar from a task", async () => {
    openCalendar([WINDOW]);
    const list = await screen.findByRole<HTMLAnchorElement>("link", { name: "List" });
    const [bar] = await screen.findAllByRole<HTMLAnchorElement>("link", { name: /^New window,/ });
    expect(new URL(bar?.href ?? "").searchParams.get("taskLayout")).toBe("calendar");
    fireEvent.click(list);
    expect(await screen.findByRole("searchbox")).toBeTruthy();
    expect(document.querySelector("[data-task-calendar]")).toBeNull();
  });

  it("offers no handle on what the reader may not change", async () => {
    const mine = taskFixture({ id: "mine", title: "Mine", dueDate: "2027-01-05" });
    openCalendar([
      mine,
      taskFixture({
        id: "fixed",
        title: "Not to be moved",
        dueDate: "2027-01-06",
        permissions: { ...mine.permissions, edit: false },
      }),
    ]);
    const handles = async (title: string) =>
      within(
        (await screen.findByRole("link", { name: new RegExp(`^${title}`) })).closest(
          "li",
        ) as HTMLElement,
      ).queryAllByRole("button").length;
    expect(await handles("Mine")).toBeGreaterThan(0);
    expect(await handles("Not to be moved")).toBe(0);
  });
});

describe("something opened over the calendar", () => {
  const address = () => new URL(window.location.href);
  const MENU = taskFixture({
    id: "menu",
    title: "Print menus",
    href: "/tasks/menu",
    dueDate: "2027-01-02",
  });
  const PASSPORT = personalTaskFixture({ title: "New passport", dueDate: "2027-01-05" });

  it("is the whole task, and the calendar is still there when it is closed", async () => {
    openCalendar([MENU], [], "/tasks?taskLayout=calendar&taskWeek=2026-12-30");
    fireEvent.click(await screen.findByRole("link", { name: /^Print menus/ }));
    const dialog = await screen.findByRole("dialog", { name: "Print menus" });
    expect(await within(dialog).findByRole("textbox")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
    // It can be sent to somebody, and it stays on the days they had turned to.
    expect(address().pathname).toBe("/tasks");
    expect(address().searchParams.get("openTask")).toBe("menu");
    expect(address().searchParams.get("taskWeek")).toBe("2026-12-30");
    // Its page is one press away, and does not open the dialog again.
    const page = new URL(
      within(dialog).getByRole<HTMLAnchorElement>("link", { name: "Open full page" }).href,
    );
    expect(page.pathname).toBe("/tasks/menu");
    expect(page.searchParams.get("openTask")).toBeNull();
    expect(page.searchParams.get("taskLayout")).toBe("calendar");

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address().search).toBe("?taskLayout=calendar&taskWeek=2026-12-30");
    // The keyboard is where it was.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Print menus/),
    );
  });

  it("leaves a press that asks for a new tab to the browser", async () => {
    openCalendar([MENU]);
    const bar = await screen.findByRole<HTMLAnchorElement>("link", { name: /^Print menus/ });
    expect(new URL(bar.href).pathname).toBe("/tasks/menu");
    fireEvent.click(bar, { ctrlKey: true });
    expect(address().searchParams.get("openTask")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens from an address, also a task that is on none of these days", async () => {
    const far = taskFixture({ id: "far", title: "Summer party", dueDate: "2027-07-01" });
    openCalendar([MENU, far], [], "/tasks?taskLayout=calendar&openTask=far");
    expect(await screen.findByRole("dialog", { name: "Summer party" })).toBeTruthy();
    cleanup();
    openCalendar([MENU], [], "/tasks?taskLayout=calendar&openTask=tsk_deleted");
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("This task is not here")).toBeTruthy();
  });

  it("asks before it drops words that were not sent", async () => {
    openCalendar([MENU]);
    fireEvent.click(await screen.findByRole("link", { name: /^Print menus/ }));
    const dialog = await screen.findByRole("dialog", { name: "Print menus" });
    fireEvent.change(await within(dialog).findByRole("textbox"), {
      target: { value: "Which paper?" },
    });
    fireEvent.keyDown(dialog, { key: "Escape" });
    const question = await screen.findByRole("dialog", { name: "Close without sending?" });
    fireEvent.click(within(question).getByRole("button", { name: "Keep writing" }));
    await waitFor(() => expect(screen.queryByText("Close without sending?")).toBeNull());
    expect(within(dialog).getByRole<HTMLTextAreaElement>("textbox").value).toBe("Which paper?");

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close anyway" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address().searchParams.get("openTask")).toBeNull();
  });

  it("goes back to the list of the day that it was opened from", async () => {
    openCalendar([MENU, WINDOW]);
    fireEvent.click(await screen.findByRole("button", { name: "Saturday, January 2, 2" }));
    const day = await screen.findByRole("dialog", { name: "Saturday, January 2" });
    fireEvent.click(within(day).getByRole("link", { name: "Print menus" }));
    const task = await screen.findByRole("dialog", { name: "Print menus" });
    // One at a time. By role it would not be found under the other one either.
    await waitFor(() => expect(document.querySelector("[data-task-day-list]")).toBeNull());
    fireEvent.click(within(task).getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("dialog", { name: "Saturday, January 2" })).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("is only that one reminder, and closes by itself once that is done", async () => {
    const personal = [
      PASSPORT,
      personalTaskFixture({ id: "ptk_2", title: "Other", dueDate: null }),
    ];
    const server = openCalendar([], personal);
    fireEvent.click(await screen.findByRole("button", { name: /^New passport/ }));
    const dialog = await screen.findByRole("dialog", { name: "New passport" });
    expect(within(dialog).getByText("Personal, only you see it")).toBeTruthy();
    expect(within(dialog).queryByText("Other")).toBeNull();
    expect(within(dialog).queryByRole("link", { name: "Open full page" })).toBeNull();
    server.personalTasks.update.mockImplementation(async () => personal.shift() as PersonalTaskVO);
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address().searchParams.get("openTask")).toBeNull();
    // One without a day opens as well.
    fireEvent.click(screen.getByRole("button", { name: /^Other/ }));
    expect(await screen.findByRole("dialog", { name: "Other" })).toBeTruthy();
  });

  it("ends the new words of a reminder with Escape, and not the dialog", async () => {
    openCalendar([], [PASSPORT], "/tasks?taskLayout=calendar&openTask=ptk_1");
    const dialog = await screen.findByRole("dialog", { name: "New passport" });
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "More actions" }), {
      button: 0,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Change the words" }));
    const box = await within(dialog).findByRole("textbox", { name: "Change the words" });
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(within(dialog).queryByRole("textbox")).toBeNull());
    expect(screen.getByRole("dialog", { name: "New passport" })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the first day", () => {
  it("is asked for only when wanted, and goes along with the last one", async () => {
    const { orpc, server } = serve([]);
    show(<NewTaskDialog onClose={vi.fn()} orpc={orpc} />);
    expect(screen.queryByRole("button", { name: "Add a first day" })).toBeNull();
    fireEvent.change(screen.getByLabelText("What needs doing"), {
      target: { value: "New window" },
    });
    fireEvent.click(screen.getByRole("button", { name: "By when" }));
    await pickDay(/January 8/);
    fireEvent.click(await screen.findByRole("button", { name: "Add a first day" }));
    // It opens by itself, and offers nothing after the last day.
    expect(
      (await screen.findByRole<HTMLButtonElement>("button", { name: /January 9/ })).disabled,
    ).toBe(true);
    await pickDay(/January 6/);
    fireEvent.click(screen.getByRole("button", { name: "Create without a person" }));
    await waitFor(() =>
      expect(server.tasks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tasks: [expect.objectContaining({ startDate: "2027-01-06", dueDate: "2027-01-08" })],
        }),
      ),
    );
  });

  it("stands on the card, and can be taken off there", async () => {
    const { orpc, server } = serve([WINDOW]);
    show(<TasksView id="window" orpc={orpc} />);
    fireEvent.click(await screen.findByRole("button", { name: /^First day/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    // Nothing about the last day or its zone: that is when the other one is reminded.
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "window", startDate: null }),
    );
  });
});
