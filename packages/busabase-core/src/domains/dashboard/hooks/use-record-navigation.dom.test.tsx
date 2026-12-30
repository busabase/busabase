// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { BaseVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { useRecordNavigation } from "./use-record-navigation";
import { useRecordsPageQuery } from "./use-records-page-query";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const run = (page: number, recordId: string, totalCapped = false) => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const readPage = async ({ page }: { page: number }) => ({
    // Non-lexical order represents the sorted, filtered result set.
    records:
      page === 1
        ? Array.from({ length: 50 }, (_, i) => ({ id: `rec_${50 - i}` }))
        : [{ id: "rec_103" }, { id: "rec_72" }],
    page,
    pageSize: 50,
    total: 52,
    totalPages: 2,
    totalCapped,
  });
  const list = vi.fn(readPage);
  const get = vi.fn(async (recordId: string) => ({ id: recordId, status: "active" }));
  const orpc = {
    records: {
      listPage: {
        queryOptions: ({ input }: { input: { page: number } }) => ({
          queryKey: ["listPage", { input }],
          queryFn: () => list(input),
        }),
      },
      get: {
        queryOptions: ({ input }: { input: { recordId: string } }) => ({
          queryKey: ["get", { input }],
          queryFn: () => get(input.recordId),
        }),
      },
    },
  } as unknown as BusabaseQueryUtils;
  const onNavigate = vi.fn();
  const { result, rerender } = renderHook(
    (scope: string) => {
      const pages = useRecordsPageQuery({
        orpc,
        view: null,
        base: { id: "base", fields: [] } as unknown as BaseVO,
        blocked: false,
        input: {
          page,
          pageSize: 50,
          listMode: "table",
          baseId: "base",
          viewId: "sorted",
          find: { query: "test", fieldId: "name" },
        },
      });
      return useRecordNavigation({ scope, orpc, recordId, pages, onNavigate });
    },
    { wrapper, initialProps: "table" },
  );
  return { result, rerender, onNavigate, list, readPage, get };
};

it.each([
  [1, "rec_1", 49, "goNext", 2, "rec_103"],
  [2, "rec_103", 50, "goPrevious", 1, "rec_1"],
] as const)(
  "moves from page %i using the grid query and the full target",
  async (page, id, index, command, adjacent, target) => {
    const { result, list, onNavigate } = run(page, id);
    await waitFor(() => expect(result.current?.currentIndex).toBe(index));
    vi.useFakeTimers();
    await act(async () => result.current?.[command]());
    expect(list).toHaveBeenLastCalledWith({ ...list.mock.calls[0][0], page: adjacent });
    expect(onNavigate).toHaveBeenCalledWith({ id: target, status: "active" }, adjacent);
    await advance(200);
    expect(result.current).toMatchObject({ direction: null, showSkeleton: false });
  },
);

it("starts the direction indicator immediately and counts the page read toward the 200ms delay", async () => {
  const { result, list, readPage, get, onNavigate } = run(1, "rec_1");
  await waitFor(() => expect(result.current?.canGoNext).toBe(true));
  vi.useFakeTimers();
  list.mockImplementationOnce(async (input) => {
    await new Promise((resolve) => setTimeout(resolve, 125));
    return readPage(input);
  });
  get.mockImplementationOnce(async (id) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { id, status: "active" };
  });
  act(() => {
    void result.current?.goNext();
  });
  expect(result.current).toMatchObject({
    direction: "next",
    isNavigating: true,
    showSkeleton: false,
  });
  await advance(199);
  expect(get).toHaveBeenCalledOnce();
  expect(result.current?.showSkeleton).toBe(false);
  await advance(1);
  expect(result.current?.showSkeleton).toBe(true);
  expect(onNavigate).not.toHaveBeenCalled();
  await advance(25);
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(result.current).toMatchObject({
    direction: null,
    isNavigating: false,
    showSkeleton: false,
  });
});

it.each(["cancel", "fail"] as const)("resets the slow indicator on %s", async (action) => {
  const { result, get, onNavigate } = run(2, "rec_72");
  await waitFor(() => expect(result.current?.canGoPrevious).toBe(true));
  vi.useFakeTimers();
  get.mockImplementationOnce(async (id) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (action === "fail") throw new Error("Unavailable");
    return { id, status: "active" };
  });
  act(() => {
    void result.current?.goPrevious();
  });
  await advance(200);
  expect(result.current).toMatchObject({ direction: "previous", showSkeleton: true });
  if (action === "cancel") act(() => result.current?.cancel());
  await advance(50);
  expect(result.current).toMatchObject({
    direction: null,
    isNavigating: false,
    showSkeleton: false,
  });
  expect(onNavigate).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledTimes(action === "fail" ? 1 : 0);
});

it("stops at the first row, hides a capped total and retries a failed read in place", async () => {
  const { result, get, onNavigate } = run(1, "rec_50", true);
  await waitFor(() => expect(result.current?.canGoPrevious).toBe(false));
  expect(result.current?.total).toBeNull();
  await act(async () => result.current?.goPrevious());
  expect(get).not.toHaveBeenCalled();
  get.mockRejectedValueOnce(new Error("Unavailable"));
  await act(async () => result.current?.goNext());
  expect(toast.error).toHaveBeenCalledOnce();
  expect(onNavigate).not.toHaveBeenCalled();
  await act(async () => result.current?.goNext());
  expect(onNavigate).toHaveBeenCalledWith({ id: "rec_49", status: "active" }, 1);
});

it("ignores repeated clicks and a late response after leaving the source view", async () => {
  const { result, get, rerender, onNavigate } = run(2, "rec_72");
  await waitFor(() => expect(result.current?.canGoNext).toBe(false));
  vi.useFakeTimers();
  let finish!: () => void;
  get.mockImplementationOnce(
    (id) =>
      new Promise((resolve) => {
        finish = () => resolve({ id, status: "active" });
      }),
  );
  let pending: Promise<void> | undefined;
  act(() => {
    pending = result.current?.goPrevious();
    void result.current?.goPrevious();
  });
  expect(result.current?.isNavigating).toBe(true);
  expect(get).toHaveBeenCalledOnce();
  rerender("different-view");
  await advance(200);
  expect(result.current).toMatchObject({ direction: null, showSkeleton: false });
  await act(async () => {
    finish();
    await pending;
  });
  expect(onNavigate).not.toHaveBeenCalled();
  expect(result.current?.isNavigating).toBe(false);
});
