// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { TasksView } from "./tasks-page";

const ANA = person("ana", "Ana");

const serve = (tasks: TaskVO[], detail: Partial<TaskDetailVO> = {}) => {
  const server = {
    tasks: {
      list: vi.fn(async (input: ListTasksInput) => {
        const items = tasks.filter((task) => {
          const closed = task.status === "done" || task.status === "cancelled";
          if (input.status === "all") return true;
          if (input.status === "closed") return closed;
          const mine = task.you.assignee || task.you.requester;
          return !closed && (input.view === "others" ? !mine : true);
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
    spaces: { members: vi.fn(async () => [LIN, ZHE, ANA]) },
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
const write = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value, selectionStart: value.length } });

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the task page", () => {
  it("puts what waits for the reader first and keeps the rest folded", async () => {
    const { orpc, server } = serve([
      taskFixture({ id: "a", title: "Mine to do" }),
      taskFixture({
        id: "b",
        title: "Asked of Zhe",
        requester: LIN,
        you: { assignee: false, requester: true, turn: false, needed: false },
      }),
      taskFixture({
        id: "c",
        title: "Not my business",
        you: { assignee: false, requester: false, turn: false, needed: false },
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

  it("starts with an invitation when there is nothing at all, and says when one is not there", async () => {
    show(<TasksView id={null} orpc={serve([]).orpc} />);
    expect(await screen.findByText("No tasks yet")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "New task" })).toHaveLength(1);
    cleanup();
    show(<TasksView id="tsk_gone" orpc={serve([]).orpc} />);
    expect(await screen.findByText("This task is not here")).toBeTruthy();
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

  it("puts the cursor under a question on its page, and shows the question on a closed card", async () => {
    const asked = taskFixture({
      status: "waiting",
      turn: LIN,
      you: { assignee: false, requester: true, turn: true, needed: true },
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
  it("needs what and who, and offers only people who can open the content", async () => {
    const { orpc, server } = serve([]);
    const onClose = vi.fn();
    const content = { nodeId: "nod_1", recordId: null, name: "Poster" };
    show(<NewTaskDialog content={content} onClose={onClose} orpc={orpc} />);
    const submit = screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    write(screen.getByLabelText("What needs doing"), "New price");
    press("Choose a person");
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
