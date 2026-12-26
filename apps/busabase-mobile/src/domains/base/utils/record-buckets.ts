import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { RecordVO } from "busabase-contract/types";
import type { GridGroupFilter } from "busabase-core/dashboard/view-grouping";
import type { RecordFind } from "./record-pagination";

/** Records per request inside one board column or one group. */
export const BUCKET_PAGE_SIZE = 20;

/** One slice of a view: the records whose field holds one value. */
export interface RecordBucketScope {
  baseId: string;
  viewId: string | null;
  filter: GridGroupFilter;
  find?: RecordFind;
}

export type BucketPage = Awaited<ReturnType<BusabaseORPCClient["records"]["listPage"]>>;

/**
 * One page of a bucket. The count stops one past this page, as on the web's
 * board: neither the cards nor the header wait for a count over the whole Base.
 */
export const fetchBucketPage = (
  records: Pick<BusabaseORPCClient["records"], "listPage">,
  { baseId, viewId, filter, find }: RecordBucketScope,
  page: number,
): Promise<BucketPage> =>
  records.listPage({
    baseId,
    ...(viewId ? { viewId } : {}),
    ...(find ? { find } : {}),
    filters: [filter],
    page,
    pageSize: BUCKET_PAGE_SIZE,
    totalLimit: page * BUCKET_PAGE_SIZE + 1,
  });

export const nextBucketPage = (last: Pick<BucketPage, "page" | "totalPages">) =>
  last.page < last.totalPages ? last.page + 1 : undefined;

/** Loaded rows without repeats: a record can shift onto the next page between two reads. */
export const bucketRecords = (pages: ReadonlyArray<Pick<BucketPage, "records">>): RecordVO[] => {
  const seen = new Set<string>();
  return pages.flatMap((page) =>
    page.records.filter((record) => {
      if (seen.has(record.id)) return false;
      seen.add(record.id);
      return true;
    }),
  );
};

/** A column header's count: exact once every page is loaded, otherwise a lower bound ("20+"). */
export const bucketCountLabel = (
  pages: ReadonlyArray<Pick<BucketPage, "records" | "total" | "totalCapped">>,
): string => {
  const last = pages.at(-1);
  if (!last) return "";
  const capped = Boolean(last.totalCapped);
  const loaded = pages.reduce((sum, page) => sum + page.records.length, 0);
  return `${Math.max(loaded, last.total - (capped ? 1 : 0))}${capped ? "+" : ""}`;
};
