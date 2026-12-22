/**
 * Record reads and writes for an AirApp, bound to one client — the plumbing
 * every template's `busabase-provider.js` carried its own copy of.
 *
 * Counted across the 64 templates: `readPage` ×54, `findRecord` ×42, `upsert`
 * ×31. The copies agreed on the core and differed only in app-specific business
 * rules (which procedures the app allowed itself, how a record maps onto the
 * app's own row shape, which Base and sort to use). This module is that core and
 * nothing else; the business rules stay in the app.
 *
 * **Reads that stay fast as a Base grows.** `readPage` reads one page whatever
 * the Base's size. Everything an app used to get by reading more pages has a
 * one-request form here: page N and whole-Base search (`readNumberedPage`),
 * per-status counts and totals (`countBy`), the records one screen links to
 * (`readRecords`). Each falls back honestly on a server too old for it — `null`,
 * or more requests — and never by reading the whole Base.
 *
 * **No helper here ever passes `autoMerge`.** A person's write follows their own
 * permission: Busabase merges it for someone with write access and opens a
 * ChangeRequest for someone without. Forcing review from the app — an explicit
 * `false`, or a value worked out from where the app is running — made every
 * owner approve their own click in the inbox; that fix had to be applied to 49
 * copies. Read the outcome instead: every write here returns
 * {@link AirAppWriteOutcome}.
 *
 * Isomorphic, browser-safe: the only I/O is the passed-in client.
 *
 * @example
 * ```js
 * import { createBusabaseClient } from "../vendor/busabase-sdk.js";
 * import { airAppWriteMessage, createAirAppRecords } from "../vendor/busabase-airapp.js";
 *
 * const records = createAirAppRecords(createBusabaseClient({ baseUrl: window.location.origin }), {
 *   appId: "busa-crm",
 *   // Each read of a declared Base then asks for its declared fields only.
 *   bases: appConfig.schema.bases,
 * });
 *
 * const { records: rows, nextCursor } = await records.readPage({ baseId, limit: 50, cursor });
 * const contact = await records.findRecord({ baseId, fieldSlug: "contact-id", valueText: "c-42" });
 * const outcome = await records.upsert({
 *   baseId,
 *   fieldSlug: "followup-id",
 *   valueText: "fu-7",
 *   fields: { "followup-id": "fu-7", status: "approved" },
 *   message: "Approve follow-up fu-7",
 * });
 * notice = airAppWriteMessage(outcome, { locale }); // "Saved." or "Sent for review. …"
 * ```
 */

import type { RecordVO } from "busabase-contract/types";
import { type AirAppWriteOutcome, toAirAppWriteOutcome } from "./airapp-write-outcome.js";
import type { BusabaseClient } from "./client.js";

type ListRecordsInput = NonNullable<Parameters<BusabaseClient["records"]["list"]>[0]>;
type ListRecordsPageInput = Parameters<BusabaseClient["records"]["listPage"]>[0];
type GroupRecordsInput = Parameters<BusabaseClient["records"]["groupBy"]>[0];

/**
 * The client surface these helpers need. Both `BusabaseClient` and `Busabase#client`
 * satisfy it. The methods behind the large-Base reads are optional: a client
 * without one behaves like a server without it.
 */
export type AirAppRecordsClient = {
  records: Pick<BusabaseClient["records"], "list" | "get" | "changeRequest"> &
    Partial<Pick<BusabaseClient["records"], "listPage" | "groupBy" | "getMany">>;
  bases: Pick<BusabaseClient["bases"], "createChangeRequest">;
};

/**
 * A record as these helpers return it: the canonical `RecordVO`, plus `fields` —
 * its current field values keyed by slug, already pulled out of `headCommit`.
 * Every copy re-derived that line (`record.headCommit?.payload ||
 * record.headCommit?.fields || record.fields`); now it is a property.
 */
export type AirAppRecord = RecordVO & { fields: Record<string, unknown> };

/** One page of records and the cursor for the next, `null` at the end. */
export interface AirAppRecordPage {
  records: AirAppRecord[];
  nextCursor: string | null;
}

export interface AirAppReadPageInput {
  baseId: string;
  /**
   * The page budget for this one read — the app's declared `readLimit`. Defaults
   * to 50, the documented interactive budget. One call reads one page; the next
   * page is a separate call made for a separate user action.
   */
  limit?: number;
  /** The previous page's `nextCursor`. `null`/`undefined`/`""` reads the first page. */
  cursor?: string | null;
  /** View filters (a best-effort superset — see `records.list`). */
  filters?: ListRecordsInput["filters"];
  /** Exact value comparisons — see `records.list`. */
  valueFilters?: ListRecordsInput["valueFilters"];
  /** One number or date field to sort by — see `records.list`. */
  sort?: ListRecordsInput["sort"];
  /**
   * Only these fields, by slug — for a list that renders a few columns of a wide
   * Base. Values come back complete. A server older than the option ignores it
   * and returns every field.
   *
   * Omitted, a Base declared in {@link AirAppRecordsOptions.bases} is read with
   * its declared fields. `null` reads every field.
   */
  fields?: string[] | null;
  /**
   * Compact rows: the Base's field definitions are left out and any value over
   * 4 KB comes back as a placeholder. Off unless asked for, here or for the whole
   * app with {@link AirAppRecordsOptions.summary}: a page that parses a long
   * value (JSON kept in a text field), renders one, or writes a row back, needs
   * the real one.
   */
  summary?: boolean;
}

export interface AirAppNumberedPageInput {
  baseId: string;
  /** 1-based. Defaults to 1; a page past the end comes back as the last one. */
  page?: number;
  /** Rows per page. Defaults to 50. */
  pageSize?: number;
  /** Only records containing this text, looked for in the whole Base. Blank means no search. */
  query?: string;
  /** Only these fields, by slug — see {@link AirAppReadPageInput.fields}. */
  fields?: string[] | null;
}

/** One numbered page, and how much there is around it. */
export interface AirAppNumberedPage {
  records: AirAppRecord[];
  page: number;
  pageSize: number;
  /** Records in the Base, or matching `query`. */
  total: number;
  /** Pages that can be opened by number. */
  totalPages: number;
  /** `total` is a lower bound (more than a million records match). */
  totalCapped: boolean;
  /** There are records past the last numbered page; search reaches them. */
  pagesCapped: boolean;
}

export interface AirAppCountByInput {
  baseId: string;
  /**
   * The field to split by: a select, a checkbox, or a single-line text field
   * that works like a status. Omit it for one group over the whole Base.
   */
  fieldSlug?: string;
  /** Number fields to total within each group, by slug. */
  sum?: string[];
  /** Exact value comparisons the counted records must satisfy — see `records.list`. */
  valueFilters?: GroupRecordsInput["valueFilters"];
}

export interface AirAppCounts {
  /** Records counted, over all groups. */
  total: number;
  groups: {
    /** The stored value (a select gives its choice id); `null` for records without one. */
    value: string | number | boolean | null;
    count: number;
    /** Per requested slug. `null` when no record in the group has a value for it. */
    sums: Record<string, number | null>;
  }[];
}

export interface AirAppFindRecordInput {
  baseId: string;
  /** The field to match on, by slug — usually the app's business id (`"contact-id"`). */
  fieldSlug: string;
  /** The exact text value to match. */
  valueText: string;
}

export interface AirAppCreateRecordInput {
  baseId: string;
  /** Field values keyed by field slug, exactly as the Base declares them. */
  fields: Record<string, unknown>;
  /** Shown to whoever reviews it if it is queued. */
  message?: string;
  /** Dedupes a retried create (after a timeout, say) — see `bases.createChangeRequest`. */
  idempotencyKey?: string;
}

export interface AirAppUpdateRecordInput {
  /** The record to change. */
  recordId: string;
  /**
   * The `headCommitId` the change was made against, for optimistic concurrency:
   * a record someone else changed in the meantime is not silently overwritten.
   * Pass the one from the record you read.
   */
  baseCommitId?: string;
  /** The fields to change, keyed by slug. Fields not named keep their value. */
  fields: Record<string, unknown>;
  message?: string;
}

export interface AirAppUpsertRecordInput extends AirAppFindRecordInput {
  /**
   * Field values keyed by slug. On a create, the match field is filled in with
   * `valueText` when `fields` leaves it out — otherwise the record could never
   * be found by this same upsert again, and every call would create another.
   */
  fields: Record<string, unknown>;
  message?: string;
}

/** The outcome of a single write, with the raw response kept for anything app-specific. */
export interface AirAppWriteResult extends AirAppWriteOutcome {
  /** The server's response, unchanged. */
  response: unknown;
}

/** An upsert's outcome, plus which of the two writes it made. */
export interface AirAppUpsertResult extends AirAppWriteResult {
  action: "create" | "update";
}

/** A Base as an app declares it: the template's `appConfig.schema.bases` entries fit. */
export interface AirAppDeclaredBase {
  /** The id the app reads the Base by. */
  baseId?: string;
  /** Matched too, for an app that reads its Bases by slug. */
  slug?: string;
  /** The fields the app uses, as slugs or as field declarations (`{ slug }`). */
  fields?: ReadonlyArray<string | { slug?: string }>;
}

export interface AirAppRecordsOptions {
  /**
   * Recorded as `submittedBy` on creates and `author` on updates, so a reviewer
   * can see which app proposed the change. Omit to use the server's default.
   */
  appId?: string;
  /**
   * The Bases this app declared. A `readPage` or `readNumberedPage` of one of
   * them that does not pass `fields` asks only for the declared fields, so a page
   * no longer carries every other column of the Base, nor every other field's
   * definition on every row. Values stay complete. A Base whose live schema lacks
   * a declared field (an older copy, before the app's migration ran) is read in
   * full instead, once the server says so.
   */
  bases?: ReadonlyArray<AirAppDeclaredBase>;
  /**
   * `summary` for every `readPage` that does not pass its own. Off by default,
   * for the reasons on {@link AirAppReadPageInput.summary}; an app whose lists
   * show short values only can turn it on here once.
   */
  summary?: boolean;
}

export interface AirAppRecords {
  /** Read one page. Never loops: the next page is the caller's next call. */
  readPage(input: AirAppReadPageInput): Promise<AirAppRecordPage>;
  /**
   * Page N of a Base in one request, however deep N is — and with `query`, page N
   * of the records that contain it. `null` when this server cannot: keep
   * Prev/Next on `readPage`, and keep searching the rows already loaded.
   */
  readNumberedPage(input: AirAppNumberedPageInput): Promise<AirAppNumberedPage | null>;
  /**
   * How many records hold each value of a field, counted by the server over the
   * whole Base — the numbers behind status tabs and totals, which a loaded page
   * cannot give. `null` when this server cannot count that field: hide the
   * number rather than show one computed from a page.
   */
  countBy(input: AirAppCountByInput): Promise<AirAppCounts | null>;
  /**
   * The records with these ids, in the order given, one request per 100 — for
   * the records a screen's relation cells point at. Ids that no longer resolve
   * are left out. A server without the batched read is asked one id at a time.
   */
  readRecords(
    recordIds: readonly string[],
    options?: { summary?: boolean },
  ): Promise<AirAppRecord[]>;
  /** The one record whose `fieldSlug` is exactly `valueText`, or `null` when there is none. */
  findRecord(input: AirAppFindRecordInput): Promise<AirAppRecord | null>;
  /** Create a record. Permission-aware: never passes `autoMerge`. */
  createRecord(input: AirAppCreateRecordInput): Promise<AirAppWriteResult>;
  /** Change a record. Permission-aware: never passes `autoMerge`. */
  updateRecord(input: AirAppUpdateRecordInput): Promise<AirAppWriteResult>;
  /**
   * Update the record whose `fieldSlug` is exactly `valueText`, or create one
   * when there is none. The update is made against the `headCommitId` it just
   * read. Permission-aware: never passes `autoMerge`.
   */
  upsert(input: AirAppUpsertRecordInput): Promise<AirAppUpsertResult>;
}

/** The `fields` property: the record's current values, out of its head commit. */
export function airAppRecordFields(record: unknown): Record<string, unknown> {
  const value = record as {
    headCommit?: { payload?: unknown; fields?: unknown } | null;
    fields?: unknown;
  } | null;
  const fields = value?.headCommit?.payload ?? value?.headCommit?.fields ?? value?.fields;
  return fields && typeof fields === "object" && !Array.isArray(fields)
    ? (fields as Record<string, unknown>)
    : {};
}

// A private copy rather than an import of `airapp.ts`'s: that module re-exports
// this one, and the cycle is not worth four lines.
const isNotFound = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (("code" in error && error.code === "NOT_FOUND") || ("status" in error && error.status === 404));

const withFields = (record: RecordVO): AirAppRecord => ({
  ...record,
  fields: airAppRecordFields(record),
});

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : "");

/**
 * "This server has no such endpoint." An endpoint that exists also answers 404,
 * for a Base or a field that is not there, and that must reach the caller.
 */
const isMissingEndpoint = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  if (status === 405 || status === 501) return true;
  if (code !== "NOT_FOUND" && status !== 404) return false;
  return !/\b(?:Base|Field|View) not found\b/i.test(messageOf(error));
};

/** A grouping the server declines on principle, rather than a request that failed. */
const isUncountable = (error: unknown): boolean =>
  /Cannot group by|more than \d+ different values|too long to compare exactly/.test(
    messageOf(error),
  );

/** The server's bound on `fields`. A longer declaration is not sent. */
const MAX_OUTPUT_FIELDS = 200;

/** The server's answer to a `fields` slug its Base does not have. */
const isUnknownFields = (error: unknown): boolean =>
  /\bUnknown fields? in fields\b/.test(messageOf(error));

/** Base id or slug → the declared field slugs, for the Bases worth projecting. */
const declaredFieldsByBase = (
  bases: ReadonlyArray<AirAppDeclaredBase> | undefined,
): Map<string, string[]> => {
  const declared = new Map<string, string[]>();
  for (const base of bases ?? []) {
    const slugs = [
      ...new Set(
        (base.fields ?? []).flatMap((field) => {
          const slug = typeof field === "string" ? field : field?.slug;
          return typeof slug === "string" && slug ? [slug] : [];
        }),
      ),
    ];
    if (slugs.length === 0 || slugs.length > MAX_OUTPUT_FIELDS) continue;
    for (const key of [base.baseId, base.slug]) {
      if (key) declared.set(key, slugs);
    }
  }
  return declared;
};

/** Ids per batched read — the server's own bound. */
const READ_RECORDS_CHUNK = 100;
/** Single-id reads in flight at once, against a server without the batched read. */
const READ_RECORDS_CONCURRENCY = 6;

/**
 * Bind the record helpers to one client.
 *
 * The client is whatever the app already built — in an AirApp that is
 * `createBusabaseClient({ baseUrl: window.location.origin })`, authenticated by
 * the viewer's ambient session when hosted and by the local gateway's proxy when
 * standalone. These helpers do not care which.
 */
export function createAirAppRecords(
  client: AirAppRecordsClient,
  options: AirAppRecordsOptions = {},
): AirAppRecords {
  const { appId } = options;
  const declaredFields = declaredFieldsByBase(options.bases);
  // Bases whose live schema rejected their declared fields; read in full from then on.
  const fullReadBases = new Set<string>();

  /**
   * Run a read with the fields to project, falling back to every field when they
   * came from the declaration and the Base does not have one of them. Fields the
   * caller named are the caller's: that 400 is theirs to see.
   */
  const withOutputFields = async <T>(
    baseId: string,
    requested: string[] | null | undefined,
    read: (fields: string[] | undefined) => Promise<T>,
  ): Promise<T> => {
    if (requested !== undefined) return read(requested ?? undefined);
    const declared = fullReadBases.has(baseId) ? undefined : declaredFields.get(baseId);
    if (!declared) return read(undefined);
    try {
      return await read(declared);
    } catch (error) {
      if (!isUnknownFields(error)) throw error;
      fullReadBases.add(baseId);
      return read(undefined);
    }
  };

  const readPage: AirAppRecords["readPage"] = async (input) => {
    const summary = input.summary ?? options.summary;
    const result = (await withOutputFields(input.baseId, input.fields, (fields) =>
      client.records.list({
        baseId: input.baseId,
        // 50 = `AIRAPP_DEFAULT_READ_LIMIT`, the documented interactive budget. Not
        // imported: that lives in the checker, which has no business in a browser bundle.
        limit: input.limit ?? 50,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.filters ? { filters: input.filters } : {}),
        ...(input.valueFilters ? { valueFilters: input.valueFilters } : {}),
        ...(input.sort ? { sort: input.sort } : {}),
        ...(fields ? { fields } : {}),
        ...(summary ? { summary: true } : {}),
      }),
    )) as unknown;
    // A server from before `/records` was paginated answered a bare array — and
    // ignored `baseId` while doing it, returning the whole space. Keep only this
    // Base's rows so an old deployment shows less, never someone else's data.
    if (Array.isArray(result)) {
      return {
        records: (result as RecordVO[])
          .filter((record) => record?.baseId === input.baseId)
          .map(withFields),
        nextCursor: null,
      };
    }
    const page = result as { records?: RecordVO[]; nextCursor?: string | null } | null;
    return {
      records: (page?.records ?? []).map(withFields),
      nextCursor: page?.nextCursor || null,
    };
  };

  // Whether this server applies `find`, once it has proved it either way. A server
  // older than the parameter drops it and answers with every record, which looks
  // exactly like a search where everything matched.
  let searchable: boolean | null = null;
  const canSearch = async (
    listPage: NonNullable<AirAppRecordsClient["records"]["listPage"]>,
    baseId: string,
  ): Promise<boolean> => {
    if (searchable !== null) return searchable;
    const probe = `no-such-record-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const unmatched = await listPage({ baseId, pageSize: 1, find: { query: probe } });
    if (unmatched.total > 0) {
      searchable = false;
      return false;
    }
    // No match proves nothing on an empty Base, so only a Base with records settles it.
    const any = await listPage({ baseId, pageSize: 1 });
    if (any.total > 0) searchable = true;
    return true;
  };

  const readNumberedPage: AirAppRecords["readNumberedPage"] = async (input) => {
    const listPage = client.records.listPage;
    if (!listPage) return null;
    const query = input.query?.trim() ?? "";
    try {
      if (query && !(await canSearch(listPage, input.baseId))) return null;
      const result = await withOutputFields(input.baseId, input.fields, (fields) =>
        listPage({
          baseId: input.baseId,
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 50,
          ...(query ? { find: { query } as ListRecordsPageInput["find"] } : {}),
          ...(fields ? { fields } : {}),
        }),
      );
      return {
        records: result.records.map(withFields),
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages: result.totalPages,
        totalCapped: Boolean(result.totalCapped),
        pagesCapped: Boolean(result.pagesCapped),
      };
    } catch (error) {
      if (isMissingEndpoint(error)) return null;
      throw error;
    }
  };

  const countBy: AirAppRecords["countBy"] = async (input) => {
    const groupBy = client.records.groupBy;
    if (!groupBy) return null;
    const sums = [...new Set(input.sum ?? [])];
    try {
      const result = await groupBy({
        baseId: input.baseId,
        ...(input.fieldSlug ? { fieldSlug: input.fieldSlug } : {}),
        ...(input.valueFilters ? { valueFilters: input.valueFilters } : {}),
        ...(sums.length
          ? { aggregates: sums.map((fieldSlug) => ({ fn: "sum" as const, fieldSlug })) }
          : {}),
      });
      // A server older than `aggregates` drops it and answers with counts alone.
      if (sums.length && result.groups.some((group) => !group.aggregates)) return null;
      return {
        total: result.total,
        groups: result.groups.map((group) => ({
          value: group.value,
          count: group.count,
          sums: Object.fromEntries(
            sums.map((slug) => [slug, group.aggregates?.[`sum:${slug}`] ?? null]),
          ),
        })),
      };
    } catch (error) {
      if (isMissingEndpoint(error) || isUncountable(error)) return null;
      throw error;
    }
  };

  const readEachRecord = async (recordIds: readonly string[]): Promise<AirAppRecord[]> => {
    const found = new Array<AirAppRecord | null>(recordIds.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < recordIds.length) {
        const index = next;
        next += 1;
        try {
          found[index] = withFields(await client.records.get({ recordId: recordIds[index] }));
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(READ_RECORDS_CONCURRENCY, recordIds.length) }, worker),
    );
    return found.filter((record): record is AirAppRecord => record !== null);
  };

  const readRecords: AirAppRecords["readRecords"] = async (recordIds, readOptions) => {
    const ids = [...new Set(recordIds.filter(Boolean))];
    const records: AirAppRecord[] = [];
    let batched = Boolean(client.records.getMany);
    for (let start = 0; start < ids.length; start += READ_RECORDS_CHUNK) {
      const chunk = ids.slice(start, start + READ_RECORDS_CHUNK);
      if (batched && client.records.getMany) {
        try {
          const result = await client.records.getMany({
            recordIds: chunk,
            ...(readOptions?.summary ? { summary: true } : {}),
          });
          records.push(...result.records.map(withFields));
          continue;
        } catch (error) {
          // It reports unknown ids in `missingIds`, so a 404 is never about the ids.
          if (!isNotFound(error) && !isMissingEndpoint(error)) throw error;
          batched = false;
        }
      }
      records.push(...(await readEachRecord(chunk)));
    }
    return records;
  };

  const findRecord: AirAppRecords["findRecord"] = async ({ baseId, fieldSlug, valueText }) => {
    // The server rejects an empty selector with a 400; nothing can match it anyway.
    if (!valueText) return null;
    try {
      return withFields(await client.records.get({ baseId, fieldSlug, valueText }));
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  };

  const createRecord: AirAppRecords["createRecord"] = async (input) => {
    const response = await client.bases.createChangeRequest({
      baseId: input.baseId,
      fields: input.fields,
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(appId ? { submittedBy: appId } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      // `autoMerge` deliberately absent — see the module comment.
    });
    return { ...toAirAppWriteOutcome(response), response };
  };

  const updateRecord: AirAppRecords["updateRecord"] = async (input) => {
    const response = await client.records.changeRequest({
      recordId: input.recordId,
      operation: "update",
      fields: input.fields,
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(appId ? { author: appId } : {}),
      ...(input.baseCommitId ? { baseCommitId: input.baseCommitId } : {}),
      // `autoMerge` deliberately absent — see the module comment.
    });
    return { ...toAirAppWriteOutcome(response), response };
  };

  const upsert: AirAppRecords["upsert"] = async (input) => {
    if (!input.valueText) {
      throw new Error(
        `upsert: valueText for ${input.fieldSlug} is empty, so there is no record to match — pass the record's business id`,
      );
    }
    const existing = await findRecord(input);
    if (existing) {
      const result = await updateRecord({
        recordId: existing.id,
        baseCommitId: existing.headCommitId,
        fields: input.fields,
        message: input.message,
      });
      return { ...result, action: "update" };
    }
    const fields =
      input.fieldSlug in input.fields
        ? input.fields
        : { ...input.fields, [input.fieldSlug]: input.valueText };
    const result = await createRecord({ baseId: input.baseId, fields, message: input.message });
    return { ...result, action: "create" };
  };

  return {
    readPage,
    readNumberedPage,
    countBy,
    readRecords,
    findRecord,
    createRecord,
    updateRecord,
    upsert,
  };
}
