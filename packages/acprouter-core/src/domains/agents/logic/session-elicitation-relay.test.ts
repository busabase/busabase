import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerSessionElicitationHandler,
  requestConsumerSessionPermission,
} from "./session-elicitation-relay";

const MINUTE = 60_000;
const request = {
  sessionId: "s1",
  toolCall: { toolCallId: "t1" },
  options: [{ optionId: "yes", name: "Yes", kind: "allow_once" as const }],
};

describe("how long a question waits for a person", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const ask = (answerWithinMs?: number) => {
    let answer = (_optionId: string) => {};
    const stop = registerSessionElicitationHandler(
      "s1",
      async () => ({ action: "decline" }),
      () =>
        new Promise((resolve) => {
          answer = (optionId) => resolve({ outcome: { outcome: "selected", optionId } });
        }),
      answerWithinMs,
    );
    let outcome: unknown;
    void requestConsumerSessionPermission(request)?.then((response) => {
      outcome = response.outcome;
    });
    return { stop, answer: (id: string) => answer(id), outcome: () => outcome };
  };

  it("is five minutes unless the product says otherwise, and then counts as no", async () => {
    const question = ask();
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(question.outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(question.outcome()).toEqual({ outcome: "cancelled" });
    question.stop();
  });

  it("still takes an answer hours later for a product that waits longer", async () => {
    const question = ask(24 * 60 * MINUTE);
    await vi.advanceTimersByTimeAsync(8 * 60 * MINUTE);
    expect(question.outcome()).toBeUndefined();
    question.answer("yes");
    await vi.advanceTimersByTimeAsync(0);
    expect(question.outcome()).toEqual({ outcome: "selected", optionId: "yes" });
    question.stop();
  });
});
