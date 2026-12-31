import { describe, expect, it, vi } from "vitest";
import { taskMessages } from "../../../i18n/tasks";
import { draftFixture, LIN, person, taskFixture, ZHE } from "./task-fixture";
import {
  canFinishInMenu,
  canFinishToo,
  canPassOn,
  describeDay,
  describeDue,
  describeTaskEvent,
  describeTaskState,
  describeTogether,
  explainTaskRefusal,
  explainTaskState,
  fill,
  listenersOf,
  mainTaskAction,
  nameFinish,
  nextInTask,
  passesTurnTo,
  sortIntoSections,
  taskEventWords,
  taskReplyMode,
} from "./task-view";

const copy = taskMessages.en;
const MIA = person("mia", "Mia");
const nameOf = (user: { name?: string | null } | null) => user?.name ?? "nobody";
const theirs = { assignee: false, requester: true, joined: false, turn: false, needed: false };
const read = (over: Parameters<typeof taskFixture>[0]) => {
  const task = taskFixture(over);
  return [describeTaskState(task, copy, nameOf).label, mainTaskAction(task), taskReplyMode(task)];
};

const now = new Date(2026, 11, 27, 9);

describe("how a task reads", () => {
  it("says who has to do what, and offers the one thing to press", () => {
    expect(read({})).toEqual(["Waiting for you", "complete", "ask"]);
    expect(read({ you: theirs })).toEqual(["Waiting for Zhe", null, "say"]);
    // They know and are on it.
    expect(read({ status: "in_progress", you: { ...taskFixture().you, needed: false } })).toEqual([
      "You are on it",
      "complete",
      "ask",
    ]);
    const claim = { by: "Codex", expiresAt: "2026-12-27T09:00:00.000Z" };
    expect(read({ claim })[0]).toBe("Codex is on it");
  });

  it("puts a prepared change before everything else, for the one who decides", () => {
    const drafts = [draftFixture()];
    expect(read({ drafts })).toEqual(["Needs your OK", "look", "agent"]);
    expect(
      read({ drafts, you: theirs, permissions: { ...taskFixture().permissions, approve: false } }),
    ).toEqual(["Waiting for Zhe's OK", null, "say"]);
    expect(explainTaskState(taskFixture({ drafts }), copy)).toBe(
      "Codex prepared a change. It takes effect when you say OK.",
    );
    expect(explainTaskState(taskFixture({ drafts, you: theirs }), copy)).toBe(copy.notInEffect);

    const redoing = [draftFixture({ state: "redoing", feedback: "Bigger" })];
    expect(read({ drafts: redoing })[0]).toBe("Being reworked");
    expect(explainTaskState(taskFixture({ drafts: redoing }), copy)).toBe("Sent back: Bigger");
  });

  it("asks whoever was asked to answer", () => {
    const waiting = { status: "waiting", turn: LIN } as const;
    expect(read({ ...waiting, you: { ...theirs, turn: true, needed: true } })).toEqual([
      "Waiting for your answer",
      "reply",
      "answer",
    ]);
    expect(read({ ...waiting, you: { ...taskFixture().you, turn: false, needed: false } })).toEqual(
      ["Waiting for Lin's answer", null, "ask"],
    );
    // Said yes, and now a reviewer has it.
    const nobody = { ...taskFixture().you, turn: false, needed: false };
    expect(read({ status: "waiting", turn: null, you: nobody })).toEqual([
      "In review",
      null,
      "say",
    ]);
  });

  it("names everybody who does it, and whose turn it is, only when several do", () => {
    const together = (over: Parameters<typeof taskFixture>[0]) =>
      describeTogether(taskFixture(over), copy, nameOf, "en");
    expect(together({})).toBeNull();
    // An older server does not know that people can join.
    expect(together({ participants: undefined })).toBeNull();
    expect(together({ participants: [MIA] })).toBe(
      "Doing it together: Zhe, Mia · Now it is your turn",
    );
    expect(together({ participants: [MIA], you: theirs })).toBe(
      "Doing it together: Zhe, Mia · Now it is Zhe's turn",
    );
    const inChinese = describeTogether(
      taskFixture({ participants: [MIA] }),
      taskMessages["zh-CN"] ?? copy,
      nameOf,
      "zh-CN",
    );
    expect(inChinese).toContain("Zhe、Mia");
    expect(together({ participants: [MIA], assignee: null, turn: null, you: theirs })).toBe(
      "Doing it together: Mia",
    );
  });

  it("offers the next person to whoever's turn it is, once somebody joined", () => {
    const participants = [MIA];
    expect(canPassOn(taskFixture())).toBe(false);
    expect(canPassOn(taskFixture({ participants }))).toBe(true);
    expect(canPassOn(taskFixture({ participants, you: theirs }))).toBe(false);
    // A draft waits for their yes: that comes first.
    expect(canPassOn(taskFixture({ participants, drafts: [draftFixture()] }))).toBe(false);
    // "My part is done" must not put a question to whoever asked for it.
    expect(taskReplyMode(taskFixture({ participants }))).toBe("say");
  });

  it("keeps finishing in sight for whoever may do it, whoever's turn it is", () => {
    // Lin asked for it, and heard from Zhe elsewhere that it is done.
    expect(mainTaskAction(taskFixture({ you: theirs }))).toBeNull();
    expect(canFinishToo(taskFixture({ you: theirs }))).toBe(true);
    // Nobody has it: taking it comes first.
    const { permissions } = taskFixture();
    const nobodys = taskFixture({
      assignee: null,
      turn: null,
      you: theirs,
      permissions: { ...permissions, take: true },
    });
    expect(mainTaskAction(nobodys)).toBe("take");
    expect(canFinishToo(nobodys)).toBe(true);
    // It is the main button already, or not theirs to press.
    expect(canFinishToo(taskFixture())).toBe(false);
    expect(
      canFinishToo(taskFixture({ you: theirs, permissions: { ...permissions, complete: false } })),
    ).toBe(false);
  });

  it("does not offer going past a prepared change like any other button, but says what it is", () => {
    for (const state of ["needs_yes", "redoing"] as const) {
      const task = taskFixture({ you: theirs, drafts: [draftFixture({ state })] });
      expect(canFinishToo(task), state).toBe(false);
      expect(canFinishInMenu(task), state).toBe(true);
      expect(nameFinish(task, copy), state).toBe("Finish without waiting for the change");
    }
    expect(nameFinish(taskFixture(), copy)).toBe("Done");
  });

  it("does not offer finishing while a reviewer has a change, because it would change nothing", () => {
    for (const state of ["in_review", "returned"] as const) {
      const drafts = [draftFixture(), draftFixture({ changeRequestId: "crq_2", state })];
      for (const some of [drafts, drafts.slice(1)]) {
        const task = taskFixture({ you: theirs, drafts: some });
        expect(canFinishToo(task), state).toBe(false);
        expect(canFinishInMenu(task), state).toBe(false);
      }
    }
  });

  it("offers finishing beside the answer to whoever was named in a relay", () => {
    const you = { ...theirs, requester: false, joined: true, turn: true, needed: true };
    const named = taskFixture({ status: "waiting", turn: MIA, participants: [MIA, LIN], you });
    expect(mainTaskAction(named)).toBe("reply");
    expect(canFinishToo(named)).toBe(true);
    expect(canPassOn(named)).toBe(true);
    expect(nextInTask(named)).toEqual([LIN]);
    // Whoever wanted it done and is asked something finishes it too, but hands it to nobody.
    const asked = { ...named, participants: [LIN], you: { ...you, joined: false } };
    expect(canFinishToo(asked)).toBe(true);
    expect(canPassOn(asked)).toBe(false);
  });

  it("names everybody who hears a message once: the two people, and whoever has it now", () => {
    const heard = (over: Parameters<typeof taskFixture>[0]) =>
      listenersOf(taskFixture(over)).map(({ name }) => name);
    const named = { status: "waiting" as const, turn: MIA };
    expect(heard({ you: theirs })).toEqual([ZHE.name]);
    expect(heard({ ...named, you: theirs })).toEqual([ZHE.name, "Mia"]);
    // Mia herself writes to the two people; whoever only looks on writes to all of them.
    expect(heard({ ...named, you: { ...theirs, requester: false, turn: true } })).toEqual([
      LIN.name,
      ZHE.name,
    ]);
    expect(heard({ ...named, you: { ...theirs, requester: false } })).toHaveLength(3);
    // Asked back, the requester has the turn and is named once.
    expect(heard({ status: "waiting", turn: LIN })).toEqual([LIN.name]);
  });

  it("knows whose turn it becomes when somebody is named", () => {
    const outsider = { ...theirs, requester: false };
    const asked = { ...outsider, joined: true, turn: true, needed: true };
    expect(passesTurnTo(taskFixture(), MIA.id)).toBe(true);
    expect(passesTurnTo(taskFixture({ you: outsider }), MIA.id)).toBe(false);
    const waiting = taskFixture({
      status: "waiting",
      turn: MIA,
      participants: [MIA],
      you: asked,
    });
    expect(passesTurnTo(waiting, LIN.id)).toBe(true);
    // Naming whoever has it is the answer they wait for.
    expect(passesTurnTo(waiting, ZHE.id)).toBe(false);
    expect(passesTurnTo(taskFixture({ turn: null }), MIA.id)).toBe(false);
  });

  it("has nothing left to press on a closed one, but the result to look at", () => {
    const place = { nodeId: "nod_1", recordId: null, name: "Poster", href: "/doc/poster" };
    expect(read({ status: "done", turn: null, place, you: theirs })).toEqual([
      "Done",
      "visit",
      "say",
    ]);
    expect(read({ status: "cancelled", turn: null, place, you: theirs })[1]).toBeNull();
  });

  it("sorts what stops without the reader to the top", () => {
    const tasks = [
      taskFixture({ id: "waiting", you: theirs }),
      taskFixture({ id: "working", you: { ...taskFixture().you, needed: false } }),
      taskFixture({ id: "closed", status: "done" }),
      taskFixture({ id: "needed" }),
    ];
    const { needed, waiting, working } = sortIntoSections(tasks);
    expect([needed, working, waiting].map((part) => part.map(({ id }) => id))).toEqual([
      ["needed"],
      ["working"],
      ["waiting"],
    ]);
  });

  it("names a day as near as it is", () => {
    const day = (value: string, locale = "en") => describeDay(value, locale, now);
    expect(["2026-12-26", "2026-12-27", "2026-12-28"].map((value) => day(value))).toEqual([
      "yesterday",
      "today",
      "tomorrow",
    ]);
    expect([day("2026-12-31"), day("2026-12-20"), day("2027-01-12")]).toEqual([
      "Thursday",
      "Dec 20",
      "Jan 12, 2027",
    ]);
    expect(day("2026-12-31", "zh-CN")).toBe("星期四");
  });

  it("names the first and the last day of what takes several", () => {
    const due = (startDate: string | null, dueDate: string | null, overdue = false) =>
      describeDue({ startDate, dueDate, overdue }, copy, "en", now);
    expect(due(null, null)).toBeNull();
    expect(due(null, "2026-12-28")).toBe("Due tomorrow");
    expect(due("2026-12-28", "2026-12-31")).toBe("tomorrow – Thursday");
    expect(due("2026-12-10", "2026-12-12", true)).toBe("Overdue, Dec 10 – Dec 12");
  });

  it("still says today where the engine has no relative times", () => {
    vi.stubGlobal("Intl", { DateTimeFormat: Intl.DateTimeFormat });
    const day = (value: string, locale: string) => describeDay(value, locale, now);
    expect([day("2026-12-27", "zh-CN"), day("2026-12-28", "en")]).toEqual(["今天", "tomorrow"]);
    // Not one of the phone's languages: the date is still right.
    expect(day("2026-12-28", "de")).toBe("28. Dez.");
    vi.unstubAllGlobals();
  });

  it("tells what happened, and leaves out what it does not know", () => {
    const say = (action: string, detail: Record<string, unknown> = {}) =>
      describeTaskEvent(
        { id: "aud_1", action, actor: ZHE, via: null, detail, createdAt: "" },
        copy,
        nameOf,
        "Zhe",
        "en",
        new Date(2026, 11, 27),
      );
    expect(say("task.draft_sent_back", { words: "Bigger" })).toBe("Zhe sent it back");
    expect(say("task.reassigned", { from: LIN, to: ZHE })).toBe("Zhe handed it from Lin to Zhe");
    // Whoever had it gave it away themselves: their name once is enough.
    expect(say("task.reassigned", { from: ZHE, to: LIN })).toBe("Zhe handed it to Lin");
    expect(say("task.reassigned", { from: LIN, to: ZHE, left: "assignee" })).toBe(
      "Lin left the space. Zhe has it now.",
    );
    expect(say("task.reassigned", { from: LIN, to: ZHE, left: "requester" })).toBe(
      "Lin left the space. It is what Zhe asked for now.",
    );
    expect(say("task.joined")).toBe("Zhe joined");
    expect(say("task.left")).toBe("Zhe is not in it any more");
    expect(say("task.left", { person: LIN })).toBe("Lin is not in it any more");
    expect(say("task.due_changed", { to: null })).toBe("Zhe removed the day");
    expect(say("task.due_changed", { from: null, to: "2026-12-28" })).toBe(
      "Zhe set the day to tomorrow",
    );
    expect(say("task.due_changed", { from: "2026-12-28", to: "2026-12-20" })).toBe(
      "Zhe moved the day from tomorrow to Dec 20",
    );
    const moved = { from: "2027-01-12", to: "2026-12-28" };
    expect(say("task.due_changed", { ...moved, fromStart: "2027-01-10" })).toBe(
      "Zhe moved the day from Jan 10, 2027 – Jan 12, 2027 to tomorrow",
    );
    expect(say("task.due_changed", { ...moved, from: null, toStart: "2026-12-27" })).toBe(
      "Zhe set the day to today – tomorrow",
    );
    expect(say("task.something_new")).toBeNull();
  });

  it("shows an edit as it was and as it is", () => {
    const words = (detail: Record<string, unknown>) =>
      taskEventWords({ action: "task.edited", detail }, copy);
    expect(
      words({
        from: { title: "Poster", why: null },
        to: { title: "Two posters", why: "New\n\nprices" },
      }),
    ).toBe("What needs doing: Poster → Two posters\nWhy: (empty) → New prices");
    expect(words({ from: { why: "x".repeat(500) }, to: { why: null } })).toBe(
      `Why: ${"x".repeat(160)}… → (empty)`,
    );
    expect(
      words({
        from: { why: "## Now\n\n| Pot | Price |\n| --- | ---: |\n| Big | **39** |" },
        to: { why: "- [the list](/a)\n- ![the shelf](/api/assets/ast_1/raw)" },
      }),
    ).toBe("Why: Now → the list [the shelf]");
    expect(
      words({
        from: { why: "Old" },
        to: { why: "Look:\n\n```mermaid\nflowchart TD\naccTitle: Who pays\nA --> B\n```" },
      }),
    ).toBe("Why: Old → Look: [Who pays]");
    expect(words({ from: { why: "[list](/a)" }, to: { why: "[list](/b)" } })).toBe(
      "Why: [list](/a) → [list](/b)",
    );
    expect(words({})).toBeNull();
    const back = { action: "task.draft_sent_back", detail: { words: "Bigger" } };
    expect(taskEventWords(back, copy)).toBe("Bigger");
  });

  it("puts a space between Latin and Chinese, and never two", () => {
    expect(fill("请{name}办", { name: "Mia" })).toBe("请 Mia 办");
    expect(fill("请{name}办", { name: "小林" })).toBe("请小林办");
    expect(fill("{who}把它从{from}换给{to}", { who: "Lin", from: "Zhe", to: "老吴" })).toBe(
      "Lin 把它从 Zhe 换给老吴",
    );
    expect(fill("已进入「{name}」{missing}", { name: "Q1" })).toBe("已进入「Q1」{missing}");
    expect(fill("{who} asked", { who: "Lin via Claude " })).toBe("Lin via Claude asked");
  });

  it("explains a refusal, and only its own", () => {
    const refused = (data: unknown) => explainTaskRefusal({ data }, copy);
    expect(refused({ reason: "assignee_without_access", names: ["Zhe"] })).toContain(
      "Zhe cannot open this content",
    );
    expect(refused({ reason: "something_else" })).toBeNull();
    expect(explainTaskRefusal(new Error("offline"), copy)).toBeNull();
  });
});
