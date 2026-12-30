import { describe, expect, it } from "vitest";
import {
  activeClaim,
  awaitReview,
  draftPrepared,
  isInTask,
  isNewsFor,
  joinedIds,
  markKnown,
  questionWithdrawn,
  reassign,
  returnToAssignee,
  type TaskState,
  turnAfterComment,
  turnOf,
} from "./turn";

const START = new Date("2026-12-27T01:00:00Z");
const LATER = new Date("2026-12-27T02:00:00Z");
const task = (over: Partial<TaskState> = {}): TaskState => ({
  status: "open",
  requesterId: "lin",
  assigneeId: "zhe",
  waitingOnId: null,
  participantIds: [],
  turnSince: START,
  turnKnownAt: null,
  closedAt: null,
  closedById: null,
  claimedBy: null,
  claimId: null,
  claimExpiresAt: null,
  ...over,
});
const say = (
  state: TaskState,
  authorId: string,
  mentionedIds: string[] = [],
  byAgent = false,
): { state: TaskState; effect: string } => {
  const { patch, effect } = turnAfterComment(state, { authorId, byAgent, mentionedIds }, LATER);
  return { state: { ...state, ...patch }, effect };
};

describe("whose turn it is", () => {
  it("goes to whoever the assignee mentions, and back with their answer", () => {
    const asked = say(task(), "zhe", ["lin"]);
    expect([turnOf(asked.state), asked.effect]).toEqual(["lin", "asked"]);
    const answered = say(asked.state, "lin");
    expect([turnOf(answered.state), answered.effect]).toEqual(["zhe", "answered"]);
  });

  it("goes on to the next person when whoever was asked names one, and back at the end", () => {
    const first = say(task(), "zhe", ["zhou"]).state;
    const second = say(first, "zhou", ["mia"]);
    expect([turnOf(second.state), second.effect]).toEqual(["mia", "asked"]);
    const third = say(second.state, "mia");
    expect([turnOf(third.state), third.effect]).toEqual(["zhe", "answered"]);
    // Whoever had a turn stays in it; the one who asked for it always is.
    expect(joinedIds(third.state)).toEqual(["zhou", "mia"]);
    expect(joinedIds(say(task(), "zhe", ["lin"]).state)).toEqual([]);
  });

  it("takes naming whoever has it for the answer", () => {
    const asked = say(task(), "zhe", ["zhou"]).state;
    expect(say(asked, "zhou", ["zhe"]).effect).toBe("answered");
    expect(turnOf(say(asked, "zhou", ["zhe", "mia"]).state)).toBe("zhe");
  });

  it("is not passed on by anybody who only joined", () => {
    const joined = task({ participantIds: ["mia"] });
    expect(turnOf(say(joined, "mia", ["zhou"]).state)).toBe("zhe");
  });

  it("is not passed on by anybody but the assignee", () => {
    expect(turnOf(say(task(), "lin", ["zhou"]).state)).toBe("zhe");
    expect(turnOf(say(task(), "zhou", ["lin"]).state)).toBe("zhe");
    expect(turnOf(say(task(), "zhe", ["zhe"]).state)).toBe("zhe");
  });

  it("does not come back because somebody else says something", () => {
    const asked = say(task(), "zhe", ["lin"]).state;
    expect(turnOf(say(asked, "zhou").state)).toBe("lin");
  });

  it("belongs to nobody once it is closed or with a reviewer", () => {
    expect(turnOf(task({ status: "done" }))).toBeNull();
    const reviewed = { ...task(), ...awaitReview(task(), LATER) } as TaskState;
    expect(turnOf(reviewed)).toBeNull();
    expect(say(reviewed, "zhe", ["lin"]).effect).toBe("said");
    expect(turnOf({ ...reviewed, ...returnToAssignee(reviewed, LATER, null) })).toBe("zhe");
  });
});

describe("who is in it", () => {
  it("keeps whoever had it, but does not count the two people twice", () => {
    const next = { ...task(), ...reassign(task(), "zhou", LATER, null) } as TaskState;
    expect(joinedIds(next)).toEqual(["zhe"]);
    expect(isInTask(next, "zhe")).toBe(true);
    expect(isInTask(next, "mia")).toBe(false);
    const back = { ...next, ...reassign(next, "zhe", LATER, null) } as TaskState;
    expect(joinedIds(back)).toEqual(["zhou"]);
    const own = task({ requesterId: "zhe" });
    expect(joinedIds({ ...own, ...reassign(own, "zhou", LATER, null) } as TaskState)).toEqual([]);
  });

  it("counts whoever is asked right now, also in a task from before people could join", () => {
    expect(isInTask(task({ status: "waiting", waitingOnId: "zhou" }), "zhou")).toBe(true);
  });

  it("tells whoever asked that somebody else finished it, also when they have it themselves", () => {
    const own = task({ status: "done", requesterId: "zhe" });
    expect(isNewsFor({ ...own, closedById: "zhou" })).toBe("zhe");
    expect(isNewsFor(own)).toBeNull();
  });
});

describe("whether the person knows", () => {
  it("does not count what their agent wrote", () => {
    expect(say(task(), "zhe", [], false).state.turnKnownAt).toEqual(LATER);
    expect(say(task(), "zhe", [], true).state.turnKnownAt).toBeNull();
  });

  it("starts again with new words from somebody else, and with a draft", () => {
    const known = task({ turnKnownAt: START });
    expect(say(known, "lin").state.turnKnownAt).toBeNull();
    expect({ ...known, ...draftPrepared(known, LATER) }.turnKnownAt).toBeNull();
  });

  it("is noted only for whose turn it is", () => {
    expect(markKnown(task(), "zhe", LATER)).toEqual({ turnKnownAt: LATER });
    expect(markKnown(task(), "lin", LATER)).toEqual({});
  });
});

describe("an agent's claim", () => {
  const claimed = task({
    status: "in_progress",
    claimedBy: "Codex",
    claimId: "c1",
    claimExpiresAt: LATER,
  });
  it("holds until it runs out, and not while the task waits for a person", () => {
    expect(activeClaim(claimed, START)).toMatchObject({ by: "Codex", id: "c1" });
    expect(activeClaim(claimed, LATER)).toBeNull();
    expect(activeClaim({ ...claimed, status: "waiting" }, START)).toBeNull();
    expect(say(claimed, "zhe", ["lin"]).state.claimId).toBeNull();
  });
});

describe("a question that was deleted", () => {
  const asked = say(task(), "zhe", ["lin"]).state;
  it("gives the turn back, but only for the question it waits on", () => {
    const question = { authorId: "zhe", createdAt: LATER, mentionedIds: ["lin"] };
    const back = questionWithdrawn(asked, question, LATER);
    expect(turnOf({ ...asked, ...back })).toBe("zhe");
    expect(questionWithdrawn(asked, { ...question, createdAt: START }, LATER)).toEqual({});
    const other = { authorId: "zhou", createdAt: LATER, mentionedIds: [] };
    expect(questionWithdrawn(asked, other, LATER)).toEqual({});
  });
  it("gives it back to whoever had passed it on, not to the assignee", () => {
    const first = say(task(), "zhe", ["zhou"]).state;
    const { state } = say(first, "zhou", ["mia"]);
    const question = { authorId: "zhou", createdAt: LATER, mentionedIds: ["mia"] };
    expect(turnOf({ ...state, ...questionWithdrawn(state, question, LATER) })).toBe("zhou");
  });
});
