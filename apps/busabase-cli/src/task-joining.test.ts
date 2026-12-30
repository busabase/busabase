import { describe, expect, it } from "vitest";
import { explainNoJoining, lostJoining } from "./task-joining.js";

describe("joining a task on a server that does not know it", () => {
  it("says what to do instead of the server's puzzling answer", () => {
    const answer = explainNoJoining(new Error("Say what to change")) as Error;
    expect(answer.message).toContain("cannot let somebody join or leave a task yet");
    // Every other refusal is told as it is.
    const other = new Error("This task is closed. Reopen it first");
    expect(explainNoJoining(other)).toBe(other);
  });

  it("notices when the rest was saved without it", () => {
    expect(lostJoining({ id: "tsk_1" })).toContain("nobody joined or left");
    expect(lostJoining({ id: "tsk_1", participants: [] })).toBeNull();
  });
});
