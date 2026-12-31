import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberReads } from "./remembered-reads";

const slow = <T>(value: T, ms: number) =>
  vi.fn(() => new Promise<T>((done) => setTimeout(() => done(value), ms)));

describe("rememberReads", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const memory = () =>
    rememberReads<number>({ what: "a number", freshForMs: 1_000, waitAtMostMs: 100 });
  const waiting = async <T>(ms: number, answer: Promise<T>) => {
    await vi.advanceTimersByTimeAsync(ms);
    return answer;
  };

  it("reads once for all who ask, and not again while the answer is fresh", async () => {
    const { recall } = memory();
    const read = slow(7, 10);
    const all = Promise.all([recall("a", read), recall("a", read), recall("a", read)]);
    expect(await waiting(10, all)).toEqual([7, 7, 7]);
    await vi.advanceTimersByTimeAsync(900);
    expect(await recall("a", read)).toBe(7);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads again when it is too old, and gives the old answer when that takes long", async () => {
    const { recall } = memory();
    await waiting(10, recall("a", slow(1, 10)));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await waiting(10, recall("a", slow(2, 10)))).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await waiting(100, recall("a", slow(3, 500)))).toBe(2);
    await vi.advanceTimersByTimeAsync(400);
    expect(await recall("a", slow(4, 10))).toBe(3);
  });

  it("knows nothing yet rather than keep somebody waiting", async () => {
    const { recall } = memory();
    expect(await waiting(100, recall("a", slow(1, 5_000)))).toBeUndefined();
  });

  it("runs one read at a time, whatever is asked for", async () => {
    const { recall } = memory();
    let running = 0;
    let most = 0;
    const read = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((done) => setTimeout(done, 5));
      running -= 1;
      return 1;
    };
    const all = Promise.all(["a", "b", "c", "d"].map((key) => recall(key, read)));
    expect(await waiting(20, all)).toEqual([1, 1, 1, 1]);
    expect(most).toBe(1);
  });

  it("repeats a slow read less often than a quick one", async () => {
    const { recall } = memory();
    const read = slow(1, 90);
    await waiting(90, recall("a", read));
    await vi.advanceTimersByTimeAsync(8_000);
    await recall("a", read);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await waiting(90, recall("a", read));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("goes on after a read that failed, with what it knew before", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { forgetAll, recall } = memory();
    await waiting(10, recall("a", slow(1, 10)));
    await vi.advanceTimersByTimeAsync(2_000);
    const failing = vi.fn(async () => {
      throw new Error("no connection");
    });
    expect(await recall("a", failing)).toBe(1);
    expect(quiet).toHaveBeenCalled();
    expect(await waiting(10, recall("b", slow(2, 10)))).toBe(2);
    forgetAll();
    expect(await recall("a", failing)).toBeUndefined();
  });
});
