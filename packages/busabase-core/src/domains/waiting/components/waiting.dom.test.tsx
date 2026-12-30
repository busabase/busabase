// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { personalTaskFixture } from "../../personal-tasks/utils/personal-fixture";
import { useNextDays } from "../../tasks/components/home-week";
import { nextDaysAnywhereInput } from "../../tasks/utils/next-days";
import { taskFixture, ZHE } from "../../tasks/utils/task-fixture";
import { localDay } from "../../tasks/utils/task-view";
import { useWaitingCount, useWaitingElsewhere } from "../hooks/use-waiting";
import { waitingFixture, waitingListFixture } from "../utils/waiting-fixture";
import { HomeWaiting } from "./home-waiting";
import { NeedRow } from "./waiting-row";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const serve = (waiting: WaitingVO | Error, unassigned: TaskVO[] = []) => {
  const server = {
    waiting: {
      list: vi.fn(async () => {
        if (waiting instanceof Error) throw waiting;
        return waiting;
      }),
    },
    tasks: {
      list: vi.fn(async () => ({
        items: unassigned,
        total: unassigned.length,
        page: 1,
        pageSize: 20,
      })),
      update: vi.fn(async () => taskFixture()),
    },
    personalTasks: {
      list: vi.fn(async () => ({ items: [], total: 0, page: 1, pageSize: 50 })),
      update: vi.fn(async () => ({})),
    },
    comments: { create: vi.fn(async () => ({})) },
    changeRequests: { reviewCount: vi.fn(async () => ({ review: 4 })) },
  };
  return { orpc: createTanstackQueryUtils(server as unknown as BusabaseORPCClient), server };
};

let client: QueryClient;
const show = (node: ReactNode) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(node, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <CoreI18nProvider locale="en">{children}</CoreI18nProvider>
      </QueryClientProvider>
    ),
  });
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const row = (item: WaitingItemVO) => {
  const { orpc, server } = serve(waitingListFixture());
  show(
    <ul>
      <NeedRow item={item} orpc={orpc} />
    </ul>,
  );
  return server;
};
const unassigned = (over: Partial<TaskVO> = {}) =>
  taskFixture({
    id: "tsk_free",
    title: "Refund rules",
    assignee: null,
    turn: null,
    you: { assignee: false, requester: false, joined: false, turn: false, needed: false },
    permissions: { ...taskFixture().permissions, take: true, complete: false, approve: false },
    ...over,
  });

afterEach(cleanup);

describe("one thing that needs the reader", () => {
  it("still starts with a name when nobody knows who it was", () => {
    row(waitingFixture({ kind: "change_request", from: null, text: "New prices" }));
    expect(screen.getByRole("listitem").textContent).toMatch(/^Unknown user\s*proposed a change/i);
  });

  it("says who, what and where, and a mention is answered with one press", async () => {
    const server = row(waitingFixture({ via: "Claude" }));
    const line = screen.getByRole("listitem");
    expect(line.textContent).toMatch(/Lin.*mentioned you.*through Claude.*Poster/);
    expect(
      screen.getByRole("link", { name: "@Zhe is this the new price?" }).getAttribute("href"),
    ).toBe("/doc/poster?comment=com_1");
    press("Got it");
    await waitFor(() =>
      expect(server.comments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          body: "Got it",
          replyToCommentId: "com_0",
          subjectId: "nod_1",
          subjectType: "node",
        }),
      ),
    );
  });

  it("answers a question in a task inside that task", async () => {
    const server = row(
      waitingFixture({
        kind: "task_question",
        id: "tsk_1",
        text: "New price\n\nFront or back?",
        comment: {
          commentId: "com_2",
          discussionId: "com_2",
          subjectType: "task",
          subjectId: "tsk_1",
          inReplyTo: null,
        },
      }),
    );
    expect(screen.getByText("Front or back?")).toBeTruthy();
    press("Got it");
    await waitFor(() => expect(server.comments.create).toHaveBeenCalled());
    const [sent] = server.comments.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(sent).toMatchObject({ subjectType: "task", subjectId: "tsk_1" });
    expect(sent.replyToCommentId).toBeUndefined();
  });

  it("leads straight to a prepared change", () => {
    row(
      waitingFixture({
        kind: "task",
        text: "New price",
        href: "/tasks/tsk_1",
        comment: null,
        task: {
          taskId: "tsk_1",
          state: "draft",
          overdue: false,
          drafts: [{ changeRequestId: "crq_1", message: "98 is 108 now", place: "Poster" }],
          newWords: null,
        },
      }),
    );
    expect(screen.getByRole("link", { name: "Take a look" }).getAttribute("href")).toBe(
      "/inbox/crq_1",
    );
    expect(screen.getByText("Needs your OK")).toBeTruthy();
  });

  it("does not say that somebody asked themselves", () => {
    row(waitingFixture({ kind: "task", from: null, text: "Print it", comment: null }));
    expect(screen.getByText("Your own task")).toBeTruthy();
    expect(screen.queryByText("asks you to do this")).toBeNull();
    cleanup();
    row(waitingFixture({ kind: "unassigned_task", from: null, text: "Print it", comment: null }));
    expect(screen.getByText("You asked for this")).toBeTruthy();
  });

  it("ticks a reminder off, and takes what nobody has, without leaving", async () => {
    const own = row(
      waitingFixture({ kind: "personal_task", id: "ptk_1", from: null, text: "Call the printer" }),
    );
    press("Done");
    await waitFor(() =>
      expect(own.personalTasks.update).toHaveBeenCalledWith({
        personalTaskId: "ptk_1",
        done: true,
      }),
    );
    cleanup();
    const free = row(waitingFixture({ kind: "unassigned_task", id: "tsk_9", text: "Refunds" }));
    press("I'll do it");
    await waitFor(() =>
      expect(free.tasks.update).toHaveBeenCalledWith({ taskId: "tsk_9", take: true }),
    );
    // It is off this list now, so it has to be said.
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });

  it("says it once, also when it was pressed again after a lost connection", async () => {
    const server = row(waitingFixture());
    server.comments.create.mockRejectedValueOnce(new Error("Failed to fetch"));
    press("Got it");
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    press("Got it");
    await waitFor(() => expect(server.comments.create).toHaveBeenCalledTimes(2));
    const keys = (
      server.comments.create.mock.calls as unknown as [{ idempotencyKey: string }][]
    ).map(([{ idempotencyKey }]) => idempotencyKey);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
  });

  it("shows a kind it does not know in the server's own words, and an address outside as one", () => {
    row(
      waitingFixture({
        kind: "from_the_future",
        what: "A contract waits for a signature.",
        text: null,
        place: "Contract 7",
        href: null,
        url: "https://example.com/contract/7",
      }),
    );
    expect(screen.getByText(/A contract waits for a signature/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Take a look" }).getAttribute("href")).toBe(
      "https://example.com/contract/7",
    );
  });
});

describe("what broke or runs out", () => {
  const NOBODY = { from: null, comment: null, place: null, text: null } as const;
  const shown = (over: Partial<WaitingItemVO>) => {
    row(waitingFixture({ ...NOBODY, ...over }));
    return document.querySelector("[data-waiting]")?.textContent ?? "";
  };

  it("names the connection, and leads to where it is connected again", () => {
    const text = shown({
      kind: "broken_connection",
      place: "Notion",
      href: "/home?settings=space&tab=space-integrations",
    });
    expect(text).toContain("A connection stopped workingNotion");
    expect(screen.getByRole("link", { name: "Reconnect" }).getAttribute("href")).toContain(
      "tab=space-integrations",
    );
  });

  it("names the workflow, and says below it why it failed", () => {
    const text = shown({
      kind: "workflow_failure",
      place: "Morning report",
      text: "Step 2:\nthe server said 401",
    });
    expect(text).toContain("A workflow failedMorning reportStep 2: the server said 401");
    expect(screen.getByRole("link", { name: "See why" })).toBeTruthy();
  });

  it("leaves out how the run words a failed step, but not which step it was", () => {
    const why = 'Function step "Send the orders" (do) failed: the printer is offline';
    const failed = (place: string, text = why) =>
      shown({ kind: "workflow_failure", place, text }).split("A workflow failed")[1];
    expect(failed("Morning report")).toMatch(
      /^Morning reportSend the orders: the printer is offline/,
    );
    cleanup();
    // A workflow of one step, named after it.
    expect(failed("Send the orders")).toMatch(/^Send the ordersthe printer is offline/);
    cleanup();
    expect(failed("Daily", 'Find records step "Open orders" failed: more than 50 records')).toMatch(
      /^DailyOpen orders: more than 50 records/,
    );
  });

  it("leads from a filtered list to the run itself, and opens settings over the list", () => {
    window.history.replaceState(null, "", "/inbox?view=waiting");
    row(waitingFixture({ kind: "workflow_failure", href: "/workflow/daily#failed-run1" }));
    expect(screen.getByRole("link", { name: "See why" }).getAttribute("href")).toBe(
      "/workflow/daily?view=waiting#failed-run1",
    );
    cleanup();
    row(waitingFixture({ kind: "expiring_key", href: "/home?settings=account&tab=api-keys" }));
    expect(screen.getByRole("link", { name: "Extend" }).getAttribute("href")).toBe(
      "/inbox?view=waiting&settings=account&tab=api-keys",
    );
    window.history.replaceState(null, "", "/");
  });

  it("says by when a key has to be extended", () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const text = shown({
      kind: "expiring_key",
      place: "Claude on my laptop",
      dueAt: localDay(tomorrow),
    });
    expect(text).toContain("This Agent key has to be extendedClaude on my laptop");
    expect(text).toMatch(/Due tomorrow/i);
  });

  it("counts the moment a key ends as a day where the reader is", () => {
    const ends = new Date();
    ends.setDate(ends.getDate() + 1);
    ends.setHours(0, 30, 0, 0);
    // Half past midnight here is still the day before in UTC for a reader east of it.
    expect(
      shown({ kind: "expiring_key", dueAt: "2000-01-01", endsAt: ends.toISOString() }),
    ).toMatch(/Due tomorrow/i);
    cleanup();
    // It ended earlier today: over, although the day is not.
    const ended = new Date(Date.now() - 1000);
    expect(shown({ kind: "expiring_key", endsAt: ended.toISOString() })).toMatch(
      /overdue|expired/i,
    );
  });

  it("says a full plan is full, not that it is filling up", () => {
    const text = shown({
      kind: "plan_full",
      id: "nodes",
      text: "20 / 20",
      since: new Date().toISOString(),
    });
    expect(text).toContain("Your plan has no room leftNodes 20 / 20");
    // It filled up little by little: "just now" would be wrong.
    expect(text).not.toMatch(/now|ago|today/i);
  });

  it("says in the reader's language what the plan runs out of", () => {
    expect(shown({ kind: "plan_limit", id: "records", text: "4900 / 5000" })).toContain(
      "Your plan is running out of roomRecords 4900 / 5000",
    );
    cleanup();
    // One this version has no word for still shows the numbers.
    expect(shown({ kind: "plan_limit", id: "seats", text: "9 / 10" })).toContain("9 / 10");
  });
});

describe("the three lists on Home", () => {
  const sections = () =>
    [...document.querySelectorAll<HTMLElement>("[data-home-section]")].map(
      (section) => section.dataset.homeSection,
    );

  it("shows only lists with something in them, and what the reader asked for only once", async () => {
    const { orpc } = serve(
      waitingListFixture({
        needsYou: [waitingFixture()],
        youWaitFor: [
          waitingFixture({
            kind: "task",
            id: "tsk_2",
            from: ZHE,
            text: "Two photos",
            comment: null,
            task: { taskId: "tsk_2", state: "working", overdue: false, drafts: [], newWords: null },
          }),
          waitingFixture({ id: "com_7", from: ZHE, text: "@Zhe lunch?" }),
        ],
        answered: [
          waitingFixture({
            id: "com_9",
            from: ZHE,
            text: "Friday works",
            comment: {
              commentId: "com_9",
              discussionId: "com_8",
              subjectType: "node",
              subjectId: "nod_1",
              inReplyTo: "@Zhe when can we print?",
            },
          }),
        ],
      }),
      [
        unassigned(),
        unassigned({
          id: "tsk_mine",
          title: "Asked by me",
          you: { assignee: false, requester: true, joined: false, turn: false, needed: false },
        }),
      ],
    );
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    await screen.findByText("Refund rules");
    expect(sections()).toEqual(["needs-you", "you-wait", "nobody"]);
    expect(screen.queryByText("Asked by me")).toBeNull();
    const waits = document.querySelector('[data-home-section="you-wait"]') as HTMLElement;
    const lines = within(waits)
      .getAllByRole("listitem")
      .map((line) => line.textContent);
    // The answer comes first, and is not called something still awaited.
    expect(lines[0]).toMatch(/when can we print\? Friday works.*Zhe answered you/);
    expect(lines[1]).toMatch(/Two photos.*Zhe is on it/);
    expect(lines[2]).toMatch(/lunch\?.*Waiting for Zhe's answer/);
  });

  it("says that a task was taken, since it leaves the list, and leads to it", async () => {
    toast.success.mockClear();
    window.history.replaceState(null, "", "/home");
    const { orpc, server } = serve(waitingListFixture(), [
      unassigned({ id: "tsk_window", title: "Take the stickers down" }),
    ]);
    server.tasks.update.mockImplementation(async () => {
      server.tasks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
      return taskFixture();
    });
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    fireEvent.click(await screen.findByRole("button", { name: "I'll do it" }));
    await waitFor(() => expect(sections()).toEqual(["all-clear"]));
    expect(toast.success).toHaveBeenCalledTimes(1);
    const [said, more] = toast.success.mock.calls[0] ?? [];
    expect([said, more.description, more.action.label]).toEqual([
      "You are on it",
      "Take the stickers down",
      "Take a look",
    ]);
    act(() => more.action.onClick());
    expect(window.location.pathname).toBe("/tasks/tsk_window");
  });

  it("says who was faster, although the row leaves the list all the same", async () => {
    toast.success.mockClear();
    toast.error.mockClear();
    const { orpc, server } = serve(waitingListFixture(), [unassigned()]);
    server.tasks.update.mockImplementation(async () => {
      server.tasks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
      throw Object.assign(new Error("Mei was faster"), {
        code: "CONFLICT",
        data: { reason: "already_taken", by: "Mei" },
      });
    });
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    fireEvent.click(await screen.findByRole("button", { name: "I'll do it" }));
    await waitFor(() => expect(sections()).toEqual(["all-clear"]));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    const [said, more] = toast.error.mock.calls[0] ?? [];
    expect(said).toContain("Mei");
    expect(more.description).toBe("Refund rules");
  });

  it("says that it could not be read, not that nothing waits, and tries again", async () => {
    const { orpc, server } = serve(new Error("Internal server error"));
    show(<HomeWaiting orpc={orpc} otherwise="what is in review" />);
    const again = await screen.findByRole("button", { name: "Retry" }, { timeout: 4000 });
    expect(screen.queryByText("what is in review")).toBeNull();
    server.waiting.list.mockResolvedValue(
      waitingListFixture({ needsYou: [waitingFixture({ text: "New prices" })] }),
    );
    fireEvent.click(again);
    expect(await screen.findByText("New prices")).toBeTruthy();
  });

  it("says when a part of it is missing", async () => {
    const whole = waitingListFixture({ needsYou: [waitingFixture({ text: "New prices" })] });
    const { orpc, server } = serve({ ...whole, incomplete: true });
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    expect((await screen.findByRole("status")).textContent).toMatch(/there may be more/);
    server.waiting.list.mockResolvedValue(whole);
    press("Retry");
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByText("New prices")).toBeTruthy();
  });

  it("does not say that nothing waits when some of it could not be read", async () => {
    const { orpc, server } = serve({ ...waitingListFixture(), incomplete: true });
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    expect((await screen.findByRole("status")).textContent).toMatch(/there may be more/);
    expect(sections()).toEqual([]);
    server.waiting.list.mockResolvedValue(waitingListFixture());
    press("Retry");
    await waitFor(() => expect(sections()).toEqual(["all-clear"]));
  });

  it("is one line when there is nothing, and still says where things are", async () => {
    window.history.replaceState(null, "", "/home?taskLayout=calendar&taskWeek=2027-03-07");
    const { orpc } = serve(waitingListFixture());
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    await screen.findByText("Nothing is waiting for you");
    expect(sections()).toEqual(["all-clear"]);
    expect(screen.queryByText("old")).toBeNull();
    const to = (name: string) =>
      new URL(screen.getByRole<HTMLAnchorElement>("link", { name }).href, "http://x");
    expect(to("Inbox").pathname).toBe("/inbox");
    // Each its own page, also for somebody who comes from a calendar turned to March.
    expect(to("Tasks").pathname).toBe("/tasks");
    expect(to("Tasks").searchParams.get("taskLayout")).toBe("list");
    expect(to("Calendar").searchParams.get("taskLayout")).toBe("calendar");
    expect(to("Calendar").searchParams.get("taskWeek")).toBe("now");
  });

  it("does not say that nothing waits while it is not known", async () => {
    const { orpc, server } = serve(waitingListFixture());
    server.waiting.list.mockImplementation(() => new Promise(() => {}));
    show(<HomeWaiting orpc={orpc} otherwise="old" />);
    await waitFor(() => expect(server.waiting.list).toHaveBeenCalled());
    expect(sections()).toEqual([]);
  });

  it("falls back to what an older server knows", async () => {
    const { orpc } = serve(Object.assign(new Error("Not Found"), { code: "NOT_FOUND" }));
    show(<HomeWaiting orpc={orpc} otherwise="what is in review" />);
    expect(await screen.findByText("what is in review", {}, { timeout: 4000 })).toBeTruthy();
  });
});

describe("the number on the Inbox", () => {
  const Count = ({ orpc }: { orpc: ReturnType<typeof serve>["orpc"] }) => (
    <output>{useWaitingCount(orpc)}</output>
  );

  it("counts what needs the reader, not what they wait for", async () => {
    const { orpc } = serve(
      waitingListFixture({
        needsYou: [waitingFixture(), waitingFixture({ id: "com_2" })],
        youWaitFor: [waitingFixture({ id: "com_3" })],
      }),
    );
    show(<Count orpc={orpc} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("2"));
  });

  it("starts from what the server read for this page, and does not read it twice", async () => {
    const { orpc, server } = serve(waitingListFixture({ needsYou: [] }));
    const items = [taskFixture({ title: "Count the stock" })];
    const today = localDay(new Date());
    const page = <T,>(...all: T[]) => ({ items: all, total: all.length, page: 1, pageSize: 50 });
    const start = {
      waiting: waitingListFixture({ needsYou: [waitingFixture({ text: "New prices" })] }),
      unassigned: { items, total: 1, page: 1, pageSize: 20 },
      days: {
        ...nextDaysAnywhereInput(new Date()),
        space: page(taskFixture({ id: "tsk_window", title: "New window", dueDate: today })),
        personal: page(personalTaskFixture({ title: "New passport", dueDate: today })),
      },
    };
    const Page = () => {
      const count = useWaitingCount(orpc, start);
      const { isReading, tasks } = useNextDays(orpc);
      return (
        <>
          <output>{count}</output>
          {isReading ? null : <p>{tasks.map(({ title }) => title).join(" + ")}</p>}
          <HomeWaiting orpc={orpc} otherwise={null} />
        </>
      );
    };
    show(<Page />);
    // Without waiting for anything: this is what the first paint has.
    expect(screen.getByRole("status").textContent).toBe("1");
    expect(screen.getByText("New prices")).toBeTruthy();
    expect(screen.getByText("Count the stock")).toBeTruthy();
    expect(screen.getByText("New window + New passport")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.waiting.list).not.toHaveBeenCalled();
    expect(server.personalTasks.list).not.toHaveBeenCalled();
    // Something happened: now it is read.
    await client.invalidateQueries({ queryKey: orpc.waiting.key() });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("0"));
    expect(server.waiting.list).toHaveBeenCalledTimes(1);
  });

  it("after a change reads this space again, and leaves the other spaces' numbers alone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { orpc, server } = serve(waitingListFixture({ needsYou: [waitingFixture()] }));
      const Page = () => {
        useWaitingElsewhere(orpc, true);
        const save = useMutation({ mutationFn: async () => "saved" });
        return (
          <>
            <Count orpc={orpc} />
            <button type="button" onClick={() => save.mutate()}>
              Save
            </button>
          </>
        );
      };
      show(<Page />);
      await waitFor(() => expect(screen.getByRole("status").textContent).toBe("1"));
      const scopes = () =>
        server.waiting.list.mock.calls.map((call) => (call as unknown[])[0]) as {
          scope?: string;
        }[];
      await waitFor(() =>
        expect(
          scopes()
            .map(({ scope }) => scope)
            .sort(),
        ).toEqual(["everywhere", "space"]),
      );
      press("Save");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      await waitFor(() =>
        expect(scopes().filter(({ scope }) => scope === "space")).toHaveLength(2),
      );
      expect(scopes().filter(({ scope }) => scope === "everywhere")).toHaveLength(1);
      // Neither does a refresh of every waiting list, as a live event or a task action asks for.
      await act(async () => {
        await client.invalidateQueries({ queryKey: orpc.waiting.key() });
      });
      await waitFor(() =>
        expect(scopes().filter(({ scope }) => scope === "space")).toHaveLength(3),
      );
      expect(scopes().filter(({ scope }) => scope === "everywhere")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is read once for the side menu and the page that opens a moment later", async () => {
    const { orpc, server } = serve(
      waitingListFixture({ needsYou: [waitingFixture({ text: "New prices" })] }),
    );
    const Page = ({ open }: { open: boolean }) => (
      <>
        <Count orpc={orpc} />
        {open ? <HomeWaiting orpc={orpc} otherwise={null} /> : null}
      </>
    );
    const { rerender } = show(<Page open={false} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("1"));
    rerender(<Page open />);
    expect(await screen.findByText("New prices")).toBeTruthy();
    await waitFor(() => expect(server.tasks.list).toHaveBeenCalled());
    expect(server.waiting.list).toHaveBeenCalledTimes(1);
  });

  it("counts what is in review on a server without the list", async () => {
    const { orpc } = serve(Object.assign(new Error("Not Found"), { code: "NOT_FOUND" }));
    show(<Count orpc={orpc} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("4"), {
      timeout: 4000,
    });
  });
});
