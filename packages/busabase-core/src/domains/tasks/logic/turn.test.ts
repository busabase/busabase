import { describe, expect, it } from "vitest";
import {
  activeClaim,
  awaitReview,
  draftPrepared,
  markKnown,
  questionWithdrawn,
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
  turnSince: START,
  turnKnownAt: null,
  closedAt: null,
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
    const back = questionWithdrawn(asked, { authorId: "zhe", createdAt: LATER }, LATER);
    expect(turnOf({ ...asked, ...back })).toBe("zhe");
    expect(questionWithdrawn(asked, { authorId: "zhe", createdAt: START }, LATER)).toEqual({});
    expect(questionWithdrawn(asked, { authorId: "zhou", createdAt: LATER }, LATER)).toEqual({});
  });
});
