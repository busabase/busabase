import type { RecordVO } from "busabase-contract/types";
import { describe, expect, it, vi } from "vitest";
import {
  type BucketPage,
  bucketCountLabel,
  bucketRecords,
  fetchBucketPage,
  nextBucketPage,
} from "./record-buckets";

const page = (ids: string[], total: number, totalCapped = false) =>
  ({ records: ids.map((id) => ({ id }) as RecordVO), total, totalCapped }) as BucketPage;

describe("fetchBucketPage", () => {
  it("asks for one slice of the view and counts one past the page", async () => {
    const listPage = vi.fn().mockResolvedValue(page([], 0));
    const filter = { fieldSlug: "stage", fieldType: "select", operator: "equals", value: "won" };
    await fetchBucketPage(
      { listPage } as never,
      { baseId: "b", viewId: "v", filter: filter as never, find: { query: "青禾" } },
      2,
    );
    expect(listPage).toHaveBeenCalledWith({
      baseId: "b",
      viewId: "v",
      find: { query: "青禾" },
      filters: [filter],
      page: 2,
      pageSize: 20,
      totalLimit: 41,
    });
  });
});

describe("paging", () => {
  it("stops after the last page", () => {
    expect(nextBucketPage({ page: 1, totalPages: 2 })).toBe(2);
    expect(nextBucketPage({ page: 2, totalPages: 2 })).toBeUndefined();
  });
  it("shows a record once when it shifted onto the next page", () => {
    expect(bucketRecords([page(["a", "b"], 3), page(["b", "c"], 3)]).map((r) => r.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("bucketCountLabel", () => {
  it("is exact when the server counted to the end, a lower bound otherwise", () => {
    const twenty = Array.from({ length: 20 }, (_, index) => `r${index}`);
    expect(bucketCountLabel([])).toBe("");
    expect(bucketCountLabel([page(["a", "b"], 2)])).toBe("2");
    expect(bucketCountLabel([page(twenty, 21, true)])).toBe("20+");
  });
});
