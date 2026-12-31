// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type {
  ListPersonalTasksInput,
  PersonalTaskVO,
} from "busabase-contract/domains/personal-tasks/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { AgentIntegrationProvider } from "../../dashboard/agent-integration-context";
import { TasksView } from "../../tasks/components/tasks-page";
import { person } from "../../tasks/utils/task-fixture";
import { localDay } from "../../tasks/utils/task-view";
import { personalTaskFixture } from "../utils/personal-fixture";

const TODAY = localDay(new Date());

const own = (over: Partial<PersonalTaskVO> = {}) =>
  personalTaskFixture({ dueDate: TODAY, ...over });

const open = (tasks: PersonalTaskVO[], edition: "cloud" | "desktop" = "cloud") => {
  const server = {
    personalTasks: {
      list: vi.fn(async ({ status = "open" }: ListPersonalTasksInput) => {
        const items = tasks.filter((task) => (task.doneAt !== null) === (status === "done"));
        return { items, total: items.length, page: 1, pageSize: 50 };
      }),
      create: vi.fn(async () => own()),
      update: vi.fn(async () => own()),
      remove: vi.fn(async () => ({ deleted: true })),
    },
    tasks: { create: vi.fn(async () => ({ groupId: null, tasks: [] })) },
    spaces: {
      members: vi.fn(async () => [person("zhe", "Zhe")]),
      teams: vi.fn(async () => []),
    },
    comments: { mentionable: vi.fn(async () => []) },
    waiting: {
      list: vi.fn(async () => ({
        needsYou: { byKind: {}, count: 0, inOtherSpaces: [], items: [] },
      })),
    },
  };
  const orpc = createTanstackQueryUtils(server as unknown as BusabaseORPCClient);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">
        <AgentIntegrationProvider agentIntegration={{ edition }}>
          <TasksView id="personal" orpc={orpc} />
        </AgentIntegrationProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return server;
};
const section = (name: string) =>
  document.querySelector<HTMLElement>(`[data-task-section="${name}"]`);
const choose = async (row: HTMLElement, item: string) => {
  fireEvent.keyDown(within(row).getByRole("button", { name: "More actions" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};
const rowOf = async (title: string) =>
  (await screen.findByText(title)).closest("[data-personal-task]") as HTMLElement;

afterEach(cleanup);

describe("what somebody wrote down for themselves", () => {
  it("separates what will come up from what waits for nothing", async () => {
    const link = {
      type: "task" as const,
      id: "tsk_1",
      spaceId: "spc",
      name: "Website prices",
      href: "/tasks/tsk_1",
    };
    open([
      own(),
      own({
        id: "follows",
        title: "Tell the customer",
        dueDate: null,
        due: false,
        link: { ...link, closed: false },
        via: "Claude",
      }),
      own({
        id: "ended",
        title: "Ask for the bill",
        dueDate: null,
        due: true,
        link: { ...link, closed: true },
      }),
      own({ id: "idea", title: "Think about next year", dueDate: null, due: false }),
      own({ id: "done", title: "Paid the printer", doneAt: "2026-12-27T08:00:00.000Z" }),
    ]);
    await screen.findByText("Send the contract");
    const titles = (name: string) =>
      [...(section(name)?.querySelectorAll("[data-personal-task]") ?? [])].map((row) =>
        row.getAttribute("data-personal-task"),
      );
    expect(titles("soon")).toEqual(["ptk_1", "follows", "ended"]);
    expect(titles("later")).toEqual(["idea"]);
    expect((await rowOf("Tell the customer")).textContent).toContain(
      "Claude wrote it down for you·When “Website prices” is finished",
    );
    expect((await rowOf("Ask for the bill")).textContent).toContain("“Website prices” is finished");
    expect(screen.queryByText("Paid the printer")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Finished/ }));
    expect(await screen.findByText("Paid the printer")).toBeTruthy();
  });

  it("is written in one line and means today, unless the day is taken off", async () => {
    const server = open([]);
    const box = await screen.findByPlaceholderText("What do you want to be reminded of?");
    expect(screen.getByText("Nothing written down")).toBeTruthy();
    fireEvent.change(box, { target: { value: " Call the printer " } });
    fireEvent.click(screen.getByRole("button", { name: "Remind me" }));
    await waitFor(() =>
      expect(server.personalTasks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Call the printer",
          dueDate: TODAY,
          timeZone: expect.any(String),
          idempotencyKey: expect.any(String),
        }),
      ),
    );
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(""));
    fireEvent.change(box, { target: { value: "Someday" } });
    fireEvent.click(screen.getByRole("button", { name: "Which day" }));
    fireEvent.click(await screen.findByRole("button", { name: /Clear/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Write it down" }));
    await waitFor(() =>
      expect(server.personalTasks.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: "Someday", dueDate: null }),
      ),
    );
  });

  it("is finished with one press, reworded once, and deleted only when they mean it", async () => {
    const server = open([own()]);
    const row = await rowOf("Send the contract");
    fireEvent.click(within(row).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(server.personalTasks.update).toHaveBeenCalledWith({
        personalTaskId: "ptk_1",
        done: true,
      }),
    );
    server.personalTasks.update.mockClear();

    await choose(row, "Change the words");
    const box = await within(row).findByRole("textbox", { name: "Change the words" });
    await waitFor(() => expect(document.activeElement).toBe(box));
    fireEvent.change(box, { target: { value: "Send both contracts" } });
    fireEvent.submit(box);
    fireEvent.blur(box);
    await waitFor(() =>
      expect(server.personalTasks.update).toHaveBeenCalledWith({
        personalTaskId: "ptk_1",
        title: "Send both contracts",
      }),
    );
    expect(server.personalTasks.update).toHaveBeenCalledTimes(1);

    await choose(row, "Delete");
    expect(await screen.findByText("This cannot be undone.")).toBeTruthy();
    expect(server.personalTasks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(server.personalTasks.remove).toHaveBeenCalledWith({ personalTaskId: "ptk_1" }),
    );
  });

  it("becomes somebody else's task with the note in sight, and ends in the same step", async () => {
    const server = open([own({ note: "He wants two copies" })]);
    await choose(await rowOf("Send the contract"), "Ask somebody instead");
    const dialog = await screen.findByRole("dialog");
    // Others are about to read it, so it must not hide behind "More".
    expect(within(dialog).getByDisplayValue("He wants two copies")).toBeTruthy();
    expect(within(dialog).getByDisplayValue("Send the contract")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Choose a person" }));
    fireEvent.click(await screen.findByRole("button", { name: /Zhe/ }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Ask Zhe" }));
    await waitFor(() =>
      expect(server.tasks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          personalTaskId: "ptk_1",
          tasks: [
            expect.objectContaining({
              title: "Send the contract",
              assignee: "zhe",
              dueDate: TODAY,
              brief: { materials: "He wants two copies" },
            }),
          ],
        }),
      ),
    );
    // Two requests could end half way: asked, and still on the reader's own list.
    expect(server.personalTasks.update).not.toHaveBeenCalled();
  });

  it("does not talk about others on somebody's own server", async () => {
    open([own()], "desktop");
    fireEvent.keyDown(
      within(await rowOf("Send the contract")).getByRole("button", { name: "More actions" }),
      { key: "Enter" },
    );
    expect(await screen.findByRole("menuitem", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Ask somebody instead" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/admin|e-?mail/i);
  });

  it("keeps the keyboard in the list when a row leaves it", async () => {
    const tasks = [own(), own({ id: "ptk_2", title: "Call the bank" })];
    const server = open(tasks);
    server.personalTasks.update.mockImplementation(async () => {
      tasks[0] = own({ doneAt: "2026-12-28T08:00:00.000Z" });
      return own();
    });
    const button = within(await rowOf("Send the contract")).getByRole("button", { name: "Done" });
    button.focus();
    fireEvent.click(button);
    await waitFor(async () =>
      expect((await rowOf("Call the bank")).contains(document.activeElement)).toBe(true),
    );
  });
});
