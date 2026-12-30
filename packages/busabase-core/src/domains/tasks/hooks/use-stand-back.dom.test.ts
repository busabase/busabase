// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStandBack } from "./use-stand-back";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("standing back for what is read above", () => {
  it("ends when that was read, and does not begin again when it is read once more", () => {
    const { rerender, result } = renderHook(useStandBack, { initialProps: true });
    expect(result.current).toBe(true);
    rerender(false);
    expect(result.current).toBe(false);
    // It failed and is asked for again: a half-written answer below it must stay.
    rerender(true);
    expect(result.current).toBe(false);
  });

  it("ends after a second at most", () => {
    const { result } = renderHook(useStandBack, { initialProps: true });
    act(() => void vi.advanceTimersByTime(900));
    expect(result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(200));
    expect(result.current).toBe(false);
  });

  it("does not begin when there is nothing to wait for", () => {
    const { rerender, result } = renderHook(useStandBack, { initialProps: false });
    expect(result.current).toBe(false);
    rerender(true);
    expect(result.current).toBe(false);
  });
});
