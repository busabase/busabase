// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type {
  ListTasksInput,
  TaskDetailVO,
  TaskEventVO,
  TaskVO,
} from "busabase-contract/domains/tasks/types";
import type { ChangeRequestVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { draftFixture, LIN, person, taskFixture, ZHE } from "../utils/task-fixture";
import { ContentTasks } from "./content-tasks";
import { YourOk } from "./draft-review";
import { NewTaskDialog } from "./new-task-dialog";
import { TaskCard } from "./task-card";
import { useStayOnPage } from "./task-page-parts";
import { TasksView } from "./tasks-page";

const ANA = person("ana", "Ana");
const DESIGN = { id: "team_design", name: "Design", count: 2 };
const NOBODYS = {
  assignee: null,
  turn: null,
  permissions: { ...taskFixture().permissions, take: true, complete: false, approve: false },
};

const serve = (tasks: TaskVO[], detail: Partial<TaskDetailVO> = {}) => {
  const server = {
    tasks: {
      list: vi.fn(async (input: ListTasksInput) => {
        const items = tasks.filter((task) => {
          const closed = task.status === "done" || task.status === "cancelled";
          if (input.status === "all") return true;
          if (input.status === "closed") return closed;
          if (input.view === "unassigned") return !closed && !task.assignee;
          const mine = task.you.assignee || task.you.requester;
          // As the server does: what nobody has is a list of its own.
          return !closed && (input.view === "others" ? !mine && task.assignee !== null : true);
        });
        return { items, total: items.length, page: 1, pageSize: 50 };
      }),
      get: vi.fn(async ({ taskId }: { taskId: string }) => {
        const task = tasks.find(({ id }) => id === taskId);
        if (!task) throw Object.assign(new Error("gone"), { code: "NOT_FOUND" });
        return { ...task, messages: [], history: [], ...detail };
      }),
      update: vi.fn(async () => tasks[0]),
      create: vi.fn(async () => ({ groupId: null, tasks })),
      approve: vi.fn(async () => ({ ...tasks[0], status: "done" })),
    },
    comments: {
      create: vi.fn(async () => ({})),
      mentionable: vi.fn(async () => [LIN, ZHE]),
    },
    spaces: {
      members: vi.fn(async () => [LIN, ZHE, ANA]),
      teams: vi.fn(async () => [DESIGN, { id: "team_new", name: "Empty", count: 0 }]),
    },
    waiting: {
      list: vi.fn(async () => ({
        needsYou: { byKind: { task: 2, personal_task: 1 }, count: 3, inOtherSpaces: [], items: [] },
      })),
    },
    personalTasks: { list: vi.fn(async () => ({ items: [], total: 0 })) },
    changeRequests: { review: vi.fn(async () => ({ results: [] })) },
  };
  const orpc = createTanstackQueryUtils(server as unknown as BusabaseORPCClient);
  return { orpc, server };
};

const show = (node: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CoreI18nProvider locale="en">{node}</CoreI18nProvider>
    </QueryClientProvider>,
  );
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** What the menu has, once it is open. */
const openMenu = async () => {
  fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), { button: 0 });
  return (await screen.findAllByRole("menuitem")).map(({ textContent }) => textContent);
};
const write = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value, selectionStart: value.length } });

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the tasks of one person", () => {
  const asked = (server: ReturnType<typeof serve>["server"]) =>
    server.tasks.list.mock.calls.map(([input]) => input);

  it("shows what they have to do, and keeps the choice in the address", async () => {
    const { orpc, server } = serve([taskFixture({ id: "a", title: "Hang the lights" })]);
    window.history.replaceState(null, "", "/tasks");
    show(<TasksView id={null} orpc={orpc} />);
    fireEvent.click(await screen.findByRole("button", { name: "Person" }));
    fireEvent.click(screen.getByRole("button", { name: /Ana/ }));
    const heading = await screen.findByRole("heading", { name: /^Ana has to do/ });
    const list = heading.closest("section") as HTMLElement;
    expect(await within(list).findByText("Hang the lights")).toBeTruthy();
    expect(window.location.search).toBe("?taskPerson=ana");
    expect(asked(server)).toContainEqual(
      expect.objectContaining({ person: "ana", view: "assigned", page: 1 }),
    );
    press("Clear filters");
    expect(await screen.findByRole("heading", { name: /^Your turn/ })).toBeTruthy();
  });

  it("combines with the status and with words", async () => {
    const { orpc, server } = serve([
      taskFixture({ id: "a", title: "Hang the lights" }),
      taskFixture({ id: "b", title: "Long done", status: "done" }),
    ]);
    window.history.replaceState(null, "", "/tasks?taskPerson=ana&taskStatus=closed");
    show(<TasksView id={null} orpc={orpc} />);
    expect(await screen.findByText("Long done")).toBeTruthy();
    expect(screen.queryByText("Hang the lights")).toBeNull();
    write(screen.getByRole("searchbox"), "done");
    await waitFor(() =>
      expect(asked(server)).toContainEqual(
        expect.objectContaining({ person: "ana", query: "done", status: "closed" }),
      ),
    );
  });

  it("is on the calendar as well, without what the reader wrote down for themselves", async () => {
    const { orpc, server } = serve([taskFixture({ id: "a", title: "Hang the lights" })]);
    window.history.replaceState(null, "", "/tasks?taskLayout=calendar&taskPerson=ana");
    show(<TasksView id={null} orpc={orpc} />);
    await waitFor(() =>
      expect(asked(server)).toContainEqual(
        expect.objectContaining({ person: "ana", undated: true }),
      ),
    );
    expect(server.personalTasks.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Status" })).toBeNull();
  });
});

describe("the task page", () => {
  it("says on each tab how many of its tasks wait for the reader", async () => {
    const { orpc } = serve([taskFixture({ id: "a", title: "Mine to do" })]);
    show(<TasksView id={null} orpc={orpc} />);
    expect(await screen.findByRole("link", { name: /^This space\s*2$/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Personal\s*1$/ })).toBeTruthy();
  });

  it("puts what waits for the reader first and keeps the rest folded", async () => {
    const { orpc, server } = serve([
      taskFixture({ id: "a", title: "Mine to do" }),
      taskFixture({
        id: "b",
        title: "Asked of Zhe",
        requester: LIN,
        you: { assignee: false, requester: true, joined: false, turn: false, needed: false },
      }),
      taskFixture({
        id: "c",
        title: "Not my business",
        you: { assignee: false, requester: false, joined: false, turn: false, needed: false },
      }),
      taskFixture({ id: "d", title: "Long done", status: "done" }),
    ]);
    show(<TasksView id={null} orpc={orpc} />);
    const needed = (await screen.findByText("Mine to do")).closest(
      "[data-task-section]",
    ) as HTMLElement;
    expect(needed.dataset.taskSection).toBe("needed");
    // The heading says it is waiting; the row does not say it again.
    expect(within(needed).getAllByText("Waiting for you")).toHaveLength(1);
    expect(screen.queryByText("Long done")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Finished/ }));
    expect(await screen.findByText("Long done")).toBeTruthy();

    write(screen.getByRole("searchbox"), "poster");
    await waitFor(() =>
      expect(server.tasks.list).toHaveBeenCalledWith(
        expect.objectContaining({ query: "poster", status: "all" }),
        expect.anything(),
      ),
    );
  });

  it("offers what nobody has, and taking it is one press", async () => {
    const { orpc, server } = serve([
      taskFixture({
        ...NOBODYS,
        id: "free",
        title: "Refund rules",
        you: { assignee: false, requester: false, joined: false, turn: false, needed: false },
      }),
      taskFixture({
        ...NOBODYS,
        id: "asked",
        title: "Asked by me",
        team: { id: DESIGN.id, name: DESIGN.name, yours: false },
        you: { assignee: false, requester: true, joined: false, turn: false, needed: false },
      }),
    ]);
    show(<TasksView id={null} orpc={orpc} />);
    const free = (await screen.findByText("Refund rules")).closest(
      "[data-task-section]",
    ) as HTMLElement;
    expect(free.dataset.taskSection).toBe("nobody");
    // The reader asked for this one, and it is still nobody's: here, and nowhere else too.
    expect(within(free).getByText("Asked by me")).toBeTruthy();
    expect(screen.getAllByText("Asked by me")).toHaveLength(1);
    const row = within(free).getByText("Refund rules").closest("li") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "I'll do it" }));
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "free", take: true }),
    );
  });

  it("starts with an invitation when there is nothing at all, and says when one is not there", async () => {
    show(<TasksView id={null} orpc={serve([]).orpc} />);
    expect(await screen.findByText("No tasks yet")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "New task" })).toHaveLength(1);
    cleanup();
    show(<TasksView id="tsk_gone" orpc={serve([]).orpc} />);
    expect(await screen.findByText("This task is not here")).toBeTruthy();
  });
});

describe("a list with pages", () => {
  it("goes back a page once the last row of the last one is dealt with", () => {
    const setPage = vi.fn();
    const { rerender } = renderHook(({ left }) => useStayOnPage(2, left, setPage), {
      initialProps: { left: 2 },
    });
    expect(setPage).not.toHaveBeenCalled();
    rerender({ left: 1 });
    expect(setPage).toHaveBeenCalledWith(1);
    setPage.mockClear();
    // Nothing at all has no page to go back to.
    rerender({ left: 0 });
    expect(setPage).not.toHaveBeenCalled();
  });
});

describe("a task", () => {
  const open = (task: TaskVO, detail: Partial<TaskDetailVO> = {}) => {
    const { orpc, server } = serve([task], detail);
    show(<TasksView id={task.id} orpc={orpc} />);
    return server;
  };

  it("is finished with one press, but never throws a prepared change away unasked", async () => {
    const plain = open(taskFixture());
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(plain.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", status: "done" }),
    );
    cleanup();

    const { orpc, server } = serve([
      taskFixture({ drafts: [draftFixture({ state: "redoing", feedback: "Bigger" })] }),
    ]);
    show(<TasksView id={null} orpc={orpc} />);
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(await screen.findByText("Finish without the prepared change?")).toBeTruthy();
    expect(server.tasks.update).not.toHaveBeenCalled();
    press("Finish");
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({
        taskId: "tsk_1",
        status: "done",
        discardDrafts: true,
      }),
    );
  });

  it("tells two drafts apart that say the same", async () => {
    const drafts = ["Poster", "Menu"].map((place) =>
      draftFixture({ changeRequestId: `crq_${place}`, href: `/inbox/crq_${place}`, place }),
    );
    open(taskFixture({ drafts }));
    for (const place of ["Poster", "Menu"]) {
      const link = await screen.findByRole("link", { name: `${place} · 98 is 108 now` });
      expect(link.getAttribute("href")).toContain(`crq_${place}`);
    }
  });

  it("sends plain words to the agent while its change waits, and named ones to the person", async () => {
    const server = open(taskFixture({ drafts: [draftFixture()] }));
    expect(await screen.findByRole("link", { name: "Take a look" })).toBeTruthy();
    write(await screen.findByPlaceholderText("What should be different?"), "Bigger");
    press("Send it back");
    await waitFor(() =>
      expect(server.changeRequests.review).toHaveBeenCalledWith({
        changeRequestIds: ["crq_1"],
        verdict: "rejected",
        reason: "Bigger",
      }),
    );
    expect(server.comments.create).not.toHaveBeenCalled();
  });

  it("fills in the name of whoever is asked, and goes on typing without a list in the way", async () => {
    const server = open(taskFixture());
    const box = await screen.findByPlaceholderText("Ask Lin something");
    fireEvent.focus(box);
    write(box, "@Lin morning or afternoon?");
    expect(screen.queryByText(/No matches/)).toBeNull();
    expect(screen.getByText(/Then it waits for Lin/)).toBeTruthy();
    press("Send");
    await waitFor(() =>
      expect(server.comments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          subjectType: "task",
          subjectId: "tsk_1",
          body: "@Lin morning or afternoon?",
          mentions: [{ type: "member", id: "lin", start: 0, end: 4 }],
        }),
      ),
    );
  });

  it("lets anybody join what somebody else has, and leave it again", async () => {
    const outsider = {
      assignee: false,
      requester: false,
      joined: false,
      turn: false,
      needed: false,
    };
    const none = { ...taskFixture().permissions, complete: false, edit: false, reassign: false };
    const task = taskFixture({
      you: outsider,
      permissions: { ...none, approve: false, join: true },
    });
    const server = open(task);
    fireEvent.click(await screen.findByRole("button", { name: "Join in" }));
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", join: true }),
    );
    cleanup();

    const joined = open({
      ...task,
      participants: [ANA],
      you: { ...outsider, joined: true },
      permissions: { ...none, approve: false, complete: true, leave: true },
    });
    const doers = (await screen.findByText("Doing it")).nextElementSibling as HTMLElement;
    expect(
      [...(doers.firstElementChild as HTMLElement).children].map(({ textContent }) => textContent),
    ).toEqual([expect.stringMatching(/Zhe.*Up now/), expect.stringMatching(/Ana$/)]);
    expect(screen.queryByRole("button", { name: "Join in" })).toBeNull();
    // It is not their turn, and they can finish it all the same. The menu does not say it again.
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(await openMenu()).toEqual(["Leave"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Leave" }));
    await waitFor(() =>
      expect(joined.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", leave: true }),
    );
  });

  it("hands it to the next person: the only other one is chosen already", async () => {
    const server = open(taskFixture({ participants: [ANA] }));
    fireEvent.click(await screen.findByRole("button", { name: "Hand it to the next person" }));
    expect(await screen.findByRole("dialog", { name: "Who is next?" })).toBeTruthy();
    press("Hand it to Ana");
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", assignee: "ana" }),
    );
  });

  it("lets whoever was named finish it or hand it on, not only answer", async () => {
    const you = { assignee: false, requester: false, joined: true, turn: true, needed: true };
    const task = taskFixture({
      status: "waiting",
      turn: ANA,
      participants: [ANA, LIN],
      you,
      permissions: { ...taskFixture().permissions, approve: false, edit: false },
    });
    const server = open(task);
    fireEvent.click(await screen.findByRole("button", { name: "Hand it to the next person" }));
    // Ana is the one who hands it on, so Lin is the only other one.
    expect(await screen.findByRole("button", { name: "Hand it to Lin" })).toBeTruthy();
    press("Cancel");
    press("Done");
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", status: "done" }),
    );
    cleanup();

    // Whoever asked for it is asked something: they answer, or say that it is done.
    open({ ...task, participants: [LIN], you: { ...you, joined: false } });
    expect(await screen.findByRole("textbox")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hand it to the next person" })).toBeNull();
  });

  const requester = {
    assignee: false,
    requester: true,
    joined: false,
    turn: false,
    needed: false,
  };

  it("shows whoever asked for it what they can do, beside what it changes", async () => {
    const task = taskFixture({
      you: requester,
      dueDate: "2027-01-08",
      permissions: { ...taskFixture().permissions, approve: false, cancel: true },
    });
    const server = open(task);
    const beside = await screen.findByRole("complementary");
    // The menu keeps what is rare or cannot be undone.
    expect(await openMenu()).toEqual(["Limit it to the two people in it", "Call it off"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    const factOf = (label: string) =>
      within(within(beside).getByText(label).nextElementSibling as HTMLElement);
    const change = factOf("Doing it").getByRole("button", { name: "Change" });
    change.focus();
    fireEvent.click(change);
    // The list of people opens by itself on top of the question.
    expect(await screen.findByText("Who should do it instead?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true }));
    await waitFor(() => expect(document.activeElement).toBe(change));

    fireEvent.click(factOf("By when").getByRole("button", { name: "Add a first day" }));
    expect(await screen.findByRole("button", { name: "First day" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a first day" })).toBeNull();

    fireEvent.click(within(beside).getByRole("button", { name: "Done", hidden: true }));
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", status: "done" }),
    );
  });

  it("does not seem to replace the last of several people", async () => {
    open(taskFixture({ you: requester, participants: [ANA] }));
    const doers = (await screen.findByText("Doing it")).nextElementSibling as HTMLElement;
    expect(within(doers).getByRole("button").textContent).toBe("Hand it to somebody else");
  });

  it("puts taking it first when nobody has it, and asking somebody where the name would be", async () => {
    open(
      taskFixture({
        ...NOBODYS,
        you: requester,
        permissions: { ...NOBODYS.permissions, complete: true },
      }),
    );
    const beside = await screen.findByRole("complementary");
    const buttons = within(beside)
      .getAllByRole("button")
      .map(({ textContent }) => textContent);
    expect(buttons.indexOf("I'll do it")).toBeGreaterThan(-1);
    expect(buttons.indexOf("Done")).toBe(buttons.indexOf("I'll do it") + 1);
    fireEvent.click(within(beside).getByRole("button", { name: "Ask somebody" }));
    expect(await screen.findByText("Who should do it?")).toBeTruthy();
  });

  it("asks for a decision above the background, and for the work below it", async () => {
    const brief = { why: "The price went up", materials: null, doneWhen: null };
    const nobodys = taskFixture({
      ...NOBODYS,
      brief,
      you: requester,
      permissions: { ...NOBODYS.permissions, complete: true },
    });
    const isAbove = (first: HTMLElement, second: HTMLElement) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    show(<TaskCard expanded orpc={serve([nobodys]).orpc} task={nobodys} />);
    expect(
      isAbove(screen.getByRole("button", { name: "I'll do it" }), screen.getByText(brief.why)),
    ).toBe(true);
    cleanup();

    const asked = taskFixture({ brief, you: requester });
    show(<TaskCard expanded orpc={serve([asked]).orpc} task={asked} />);
    expect(isAbove(screen.getByText(brief.why), screen.getByRole("button", { name: "Done" }))).toBe(
      true,
    );
  });

  it("says in the menu that finishing goes past a prepared change", async () => {
    const server = open(taskFixture({ you: requester, drafts: [draftFixture()] }));
    expect(await screen.findByRole("complementary")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(await openMenu()).toContain("Finish without waiting for the change");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Finish without waiting for the change" }),
    );
    expect(await screen.findByText("Finish without the prepared change?")).toBeTruthy();
    expect(server.tasks.update).not.toHaveBeenCalled();
    cleanup();

    // With a reviewer: the task ends when they approve, so there is nothing to press.
    const inReview = draftFixture({ state: "in_review" });
    open(taskFixture({ you: requester, turn: null, drafts: [inReview] }));
    expect(await screen.findByText(/A reviewer has to approve/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(await openMenu()).toEqual(["Limit it to the two people in it"]);
  });

  it("shows finishing on an open card beside content, and in the menu of a closed one", async () => {
    const task = taskFixture({ you: requester });
    const { orpc } = serve([task]);
    show(<TaskCard expanded onToggle={vi.fn()} orpc={orpc} task={task} />);
    expect(await screen.findByRole("button", { name: "Done" })).toBeTruthy();
    expect(await openMenu()).not.toContain("Done");
    cleanup();

    show(<TaskCard expanded={false} onToggle={vi.fn()} orpc={orpc} task={task} />);
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(await openMenu()).toContain("Done");
  });

  it("puts whoever joined on top of the people it can go to", async () => {
    open(taskFixture({ participants: [ANA, LIN] }));
    fireEvent.click(await screen.findByRole("button", { name: "Hand it to the next person" }));
    const [first, ...rest] = await screen.findAllByText("In it already");
    expect(rest).toHaveLength(1);
    const choices = within(
      first?.closest("[data-radix-popper-content-wrapper]") as HTMLElement,
    ).getAllByRole("button");
    expect(choices.map(({ textContent }) => textContent).slice(0, 2)).toEqual([
      expect.stringContaining("Lin"),
      expect.stringContaining("Ana"),
    ]);
  });

  it("shows what was written in Markdown formatted, and keeps the lines of plain text", async () => {
    const task = taskFixture({
      brief: {
        why: "Phone: 1\nAddress: 2",
        materials:
          "# Where\n\n- [the list](https://example.com/list)\n\n![the shelf](/api/assets/ast_1/raw)",
        doneWhen: "[click](javascript:alert(1))",
      },
    });
    show(<TaskCard expanded orpc={serve([task]).orpc} task={task} />);
    const picture = await screen.findByAltText("the shelf", undefined, { timeout: 10_000 });
    expect(picture.getAttribute("src")).toBe("/api/assets/ast_1/raw");
    const brief = picture.closest("[data-task-brief]") as HTMLElement;
    // Smaller than the title of the task, which is a heading itself.
    expect(within(brief).getByRole("heading", { name: "Where" }).tagName).toBe("H3");
    const links = within(brief).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://example.com/list"]);
    expect(within(brief).getByText(/Phone: 1/).textContent).toBe("Phone: 1\nAddress: 2");
  });

  it("puts the cursor under a question on its page, and shows the question on a closed card", async () => {
    const asked = taskFixture({
      status: "waiting",
      turn: LIN,
      you: { assignee: false, requester: true, joined: false, turn: true, needed: true },
      lastWords: {
        commentId: "com_1",
        author: ZHE,
        via: null,
        text: "Morning or afternoon?",
        createdAt: "2026-12-27T08:20:00.000Z",
      },
    });
    open(asked);
    const box = await screen.findByPlaceholderText(/Write an answer/);
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    cleanup();

    const onToggle = vi.fn();
    show(<TaskCard expanded={false} onToggle={onToggle} orpc={serve([asked]).orpc} task={asked} />);
    expect(screen.getByText("Morning or afternoon?")).toBeTruthy();
    press("Reply");
    expect(onToggle).toHaveBeenCalled();
  });

  it("says who, when and what it is about once, beside what it says", async () => {
    const place = { nodeId: "nod_1", recordId: null, name: "Poster", href: "/p/nod_1" };
    open(
      taskFixture({
        place: place as unknown as TaskVO["place"],
        visibility: "involved",
        group: { id: "tgr_1", title: "Price change", done: 1, total: 3 },
      }),
    );
    const beside = await screen.findByRole("complementary");
    const facts = [...beside.querySelectorAll("dt")].map((label) => [
      label.textContent,
      label.nextElementSibling?.textContent,
    ]);
    expect(facts).toEqual([
      // One person does it, and the short state names them: nothing to mark.
      ["Doing it", expect.stringMatching(/ZheChange$/)],
      ["Asked by", expect.stringMatching(/Lin$/)],
      ["By when", expect.any(String)],
      ["About", "Poster"],
      ["Same request", "1 of 3 done"],
    ]);
    expect(within(beside).getByText(/Only the two people in it/)).toBeTruthy();
    expect(within(beside).getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByText("Lin asked you")).toBeNull();
  });

  it("does not call an answer something that needs none", async () => {
    const answering = taskFixture({
      status: "waiting",
      turn: LIN,
      you: { assignee: false, requester: true, joined: false, turn: true, needed: true },
    });
    open(answering);
    const box = await screen.findByPlaceholderText("Write an answer. Then it is Zhe's turn again.");
    expect(screen.queryByText(/No answer needed/)).toBeNull();
    write(box, "Morning");
    expect(screen.getByText("Write an answer. Then it is Zhe's turn again.")).toBeTruthy();
    expect(screen.queryByText(/No answer needed/)).toBeNull();
  });

  it("is opened again with a word when it is not finished, and at once when it was called off", async () => {
    const reopen = { ...taskFixture().permissions, complete: false, reopen: true };
    const closed = taskFixture({ status: "done", turn: null, permissions: reopen });
    const done = open(closed);
    fireEvent.click(await screen.findByRole("button", { name: "Not finished" }));
    write(screen.getByPlaceholderText("What is not finished yet?"), "The back too");
    fireEvent.click(screen.getAllByRole("button", { name: "Not finished" }).at(-1) as HTMLElement);
    await waitFor(() =>
      expect(done.tasks.update).toHaveBeenCalledWith({
        taskId: "tsk_1",
        status: "open",
        note: "The back too",
      }),
    );
    cleanup();

    const calledOff = open({ ...closed, status: "cancelled" });
    fireEvent.click(await screen.findByRole("button", { name: "Still needed" }));
    await waitFor(() =>
      expect(calledOff.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", status: "open" }),
    );
  });

  it("tells what happened and what was said in one line of time, with who did it through what", async () => {
    const event = (over: Partial<TaskEventVO>): TaskEventVO => ({
      id: "aud",
      action: "task.created",
      actor: LIN,
      via: null,
      detail: {},
      createdAt: "2026-12-27T08:00:00.000Z",
      ...over,
    });
    open(taskFixture(), {
      history: [
        event({ id: "1" }),
        event({
          id: "2",
          action: "task.draft_prepared",
          actor: ZHE,
          via: "Codex",
          detail: { words: "98 is 108 now" },
          createdAt: "2026-12-27T08:10:00.000Z",
        }),
        event({ id: "3", action: "task.reopened", createdAt: "2026-12-27T08:30:00.000Z" }),
      ],
      messages: [
        {
          id: "com_1",
          author: LIN,
          authorId: "lin",
          body: "The back too",
          mentions: [],
          via: null,
          permissions: { edit: false, delete: false, resolve: false, reopen: false },
          createdAt: "2026-12-27T08:30:00.000Z",
        } as unknown as TaskDetailVO["messages"][number],
      ],
    });
    const lines = within(await screen.findByRole("list", { name: "What happened" }))
      .getAllByRole("listitem")
      .map((line) => line.textContent);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toMatch(/Zhe.*Codex.*made a change.*98 is 108 now/s);
    expect(lines[2]).toContain("Lin says it is not finished");
    expect(lines[3]).toContain("The back too");
  });

  it("is marked as seen once, by looking at it", async () => {
    const server = open(taskFixture({ seen: false }));
    await waitFor(() =>
      expect(server.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_1", seen: true }),
    );
    await screen.findByRole("list", { name: "What happened" });
    expect(server.tasks.update).toHaveBeenCalledTimes(1);
  });
});

describe("asking somebody", () => {
  it("needs to know what, and offers only people who can open the content", async () => {
    const { orpc, server } = serve([]);
    const onClose = vi.fn();
    const content = { nodeId: "nod_1", recordId: null, name: "Poster" };
    show(<NewTaskDialog content={content} onClose={onClose} orpc={orpc} />);
    const submit = screen.getByRole<HTMLButtonElement>("button", {
      name: "Create without a person",
    });
    expect(submit.disabled).toBe(true);
    write(screen.getByLabelText("What needs doing"), "New price");
    fireEvent.click(await screen.findByRole("button", { name: "Choose a person or a group" }));
    fireEvent.click(await screen.findByRole("button", { name: /Zhe/ }));
    expect(server.spaces.members).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Ask Zhe" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(server.tasks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.any(String),
        timeZone: expect.any(String),
        tasks: [
          expect.objectContaining({
            title: "New price",
            assignee: "zhe",
            nodeId: "nod_1",
            visibility: "public",
          }),
        ],
      }),
    );
  });

  it("can ask a group, and nobody in particular", async () => {
    const { orpc, server } = serve([]);
    show(<NewTaskDialog onClose={vi.fn()} orpc={orpc} />);
    write(screen.getByLabelText("What needs doing"), "New price");
    fireEvent.click(await screen.findByRole("button", { name: "Choose a person or a group" }));
    // Asking a group without people would be asking nobody without saying so.
    const empty = await screen.findByRole<HTMLButtonElement>("button", { name: /Empty/ });
    expect(empty.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Design/ }));
    press(/More/);
    // "Only the two of us" takes two people.
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Ask Design" }));
    await waitFor(() => expect(server.tasks.create).toHaveBeenCalledTimes(1));
    const sent = (call: number) =>
      (
        server.tasks.create.mock.calls[call] as unknown as [
          { idempotencyKey: string; tasks: Record<string, unknown>[] },
        ]
      )[0];
    expect(sent(0).tasks).toEqual([
      expect.objectContaining({ title: "New price", team: "team_design", visibility: "public" }),
    ]);
    expect(sent(0).tasks[0]).not.toHaveProperty("assignee");

    press("Remove Design");
    press("Create without a person");
    await waitFor(() => expect(server.tasks.create).toHaveBeenCalledTimes(2));
    expect(sent(1).tasks).toHaveLength(1);
    expect(sent(1).tasks[0]).not.toHaveProperty("assignee");
    expect(sent(1).tasks[0]).not.toHaveProperty("team");
    expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
  });

  it("starts from the content, where its open tasks are", async () => {
    const { orpc } = serve([
      taskFixture(),
      taskFixture({ id: "old", title: "Old", status: "done" }),
    ]);
    show(
      <ContentTasks content={{ nodeId: "nod_1", recordId: null, name: "Poster" }} orpc={orpc} />,
    );
    // The only open one, and the reader is in it: it is open already.
    expect(await screen.findByPlaceholderText("Ask Lin something")).toBeTruthy();
    expect(screen.queryByText("Old")).toBeNull();
    press("1 finished");
    expect(screen.getByText("Old")).toBeTruthy();
    press("Ask somebody");
    expect(await screen.findByText("On “Poster”")).toBeTruthy();
  });
});

describe("the prepared change on the review page", () => {
  const changeRequest = {
    id: "crq_1",
    status: "in_review",
    task: { id: "tsk_1", title: "New price", heldFor: ZHE, heldForYou: true, draftsVersion: "v1" },
  } as unknown as ChangeRequestVO;
  const review = (over: Partial<ChangeRequestVO> = {}, drafts = [draftFixture()]) => {
    // The task is read later than the change, so it may know a newer version.
    const { orpc, server } = serve([taskFixture({ drafts, draftsVersion: "v2" })]);
    const onReject = vi.fn();
    show(
      <YourOk
        changeRequest={{ ...changeRequest, ...over }}
        isRejecting={false}
        onReject={onReject}
        orpc={orpc}
        taskId="tsk_1"
      />,
    );
    return { onReject, server };
  };

  it("takes one yes, then goes back to the list", async () => {
    const { server } = review();
    const ok = screen.getByRole<HTMLButtonElement>("button", { name: "OK, use it" });
    expect(ok.disabled).toBe(true);
    await waitFor(() => expect(ok.disabled).toBe(false));
    press("OK, use it");
    await waitFor(() => expect(window.location.pathname).toBe("/tasks"));
    // The yes names what was on the screen, so that nothing newer goes with it.
    expect(server.tasks.approve).toHaveBeenCalledWith({ taskId: "tsk_1", draftsVersion: "v1" });
  });

  it("goes back to the agent only with words", () => {
    const { onReject } = review();
    press("I want it different");
    const send = screen.getByRole("button", { name: "Send it back" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    write(screen.getByPlaceholderText("What should be different?"), "Bigger");
    fireEvent.click(send);
    expect(onReject).toHaveBeenCalledWith("crq_1", "Bigger");
  });

  it("says that what was sent back is not part of the yes", async () => {
    const drafts = [
      draftFixture(),
      draftFixture({ changeRequestId: "crq_2", state: "redoing", message: "New menu" }),
    ];
    review({}, drafts);
    expect(
      await screen.findByText(/has 2 changes. With your OK 1 of them take effect/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "OK, use it" })).toBeTruthy();
    expect(screen.getByText("Sent back. It has to be reworked.")).toBeTruthy();
    cleanup();
    // On the page of the one that was sent back, a yes would be about the other one.
    review({ id: "crq_2", status: "changes_requested" }, drafts);
    expect(await screen.findByText("Poster · New menu")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^OK/ })).toBeNull();
  });

  it("cannot be used once the content is different", () => {
    review({ status: "conflict" });
    expect(screen.queryByRole("button", { name: "OK, use it" })).toBeNull();
    expect(screen.getByText(/content is different by now/)).toBeTruthy();
  });
});
