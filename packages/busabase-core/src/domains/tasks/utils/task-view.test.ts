import { describe, expect, it, vi } from "vitest";
import { taskMessages } from "../../../i18n/tasks";
import { draftFixture, LIN, taskFixture, ZHE } from "./task-fixture";
import {
  describeDay,
  describeTaskEvent,
  describeTaskState,
  explainTaskRefusal,
  explainTaskState,
  fill,
  mainTaskAction,
  sortIntoSections,
  taskReplyMode,
} from "./task-view";

const copy = taskMessages.en;
const nameOf = (user: { name?: string | null } | null) => user?.name ?? "nobody";
const theirs = { assignee: false, requester: true, turn: false, needed: false };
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
    expect(say("task.due_changed", { to: null })).toBe("Zhe removed the day");
    expect(say("task.something_new")).toBeNull();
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
