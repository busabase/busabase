/**
 * The record helpers against a recording fake client. The property that matters
 * most is the one no template could get wrong once it used these: no write ever
 * carries `autoMerge`. Every write test asserts it on the exact input sent.
 */
import { describe, expect, it, vi } from "vitest";

import {
  type AirAppRecordsClient,
  airAppRecordFields,
  createAirAppRecords,
} from "./airapp-records";
import { airAppWriteMessage } from "./airapp-write-outcome";

const record = (id: string, fields: Record<string, unknown>, baseId = "bas_1") => ({
  id,
  baseId,
  headCommitId: `cmt_${id}`,
  parentRecordId: null,
  parentCommitId: null,
  status: "active" as const,
  createdBy: "usr_1",
  createdByUser: null,
  fieldUsers: {},
  archivedAt: null,
  createdAt: "2026-10-23T00:00:00.000Z",
  updatedAt: "2026-10-23T00:00:00.000Z",
  base: { id: baseId },
  headCommit: { id: `cmt_${id}`, payload: fields },
});

const pendingChangeRequest = (id: string, targetRecordId: string | null) => ({
  id,
  status: "in_review",
  materialized: false,
  operations: [{ targetRecordId, mergedRecordId: null }],
  primaryOperation: { targetRecordId, mergedRecordId: null },
});

const notFound = () =>
  Object.assign(new Error("Record not found"), { status: 404, code: "NOT_FOUND" });

const fakeClient = (overrides: {
  list?: (input: unknown) => unknown;
  get?: (input: unknown) => unknown;
  changeRequest?: (input: unknown) => unknown;
  createChangeRequest?: (input: unknown) => unknown;
}) => {
  const calls = {
    list: vi.fn(
      async (input: unknown) => overrides.list?.(input) ?? { records: [], nextCursor: null },
    ),
    get: vi.fn(async (input: unknown) => {
      if (!overrides.get) throw notFound();
      return overrides.get(input);
    }),
    changeRequest: vi.fn(async (input: unknown) => overrides.changeRequest?.(input)),
    createChangeRequest: vi.fn(async (input: unknown) => overrides.createChangeRequest?.(input)),
  };
  const client = {
    records: { list: calls.list, get: calls.get, changeRequest: calls.changeRequest },
    bases: { createChangeRequest: calls.createChangeRequest },
  } as unknown as AirAppRecordsClient;
  return { client, calls };
};

const sentInput = (mock: { mock: { calls: unknown[][] } }) =>
  mock.mock.calls[0][0] as Record<string, unknown>;

describe("readPage", () => {
  it("reads one page with the app's budget, and hands back the cursor", async () => {
    const { client, calls } = fakeClient({
      list: () => ({ records: [record("rec_1", { name: "Ada" })], nextCursor: "cur_2" }),
    });
    const page = await createAirAppRecords(client).readPage({ baseId: "bas_1", limit: 20 });
    expect(sentInput(calls.list)).toEqual({ baseId: "bas_1", limit: 20 });
    expect(page.nextCursor).toBe("cur_2");
    expect(page.records[0].id).toBe("rec_1");
    expect(page.records[0].headCommitId).toBe("cmt_rec_1");
    expect(page.records[0].fields).toEqual({ name: "Ada" });
    expect(calls.list).toHaveBeenCalledTimes(1);
  });

  it("defaults to the 50-record budget and omits a null cursor", async () => {
    const { client, calls } = fakeClient({});
    const page = await createAirAppRecords(client).readPage({ baseId: "bas_1", cursor: null });
    expect(sentInput(calls.list)).toEqual({ baseId: "bas_1", limit: 50 });
    expect(page).toEqual({ records: [], nextCursor: null });
  });

  it("passes the cursor, filters, value filters and sort through untouched", async () => {
    const { client, calls } = fakeClient({});
    const filters = [
      { fieldSlug: "status", fieldType: "text", operator: "equals" as const, value: "open" },
    ];
    const valueFilters = [{ fieldSlug: "score", operator: "gt" as const, value: 40 }];
    const sort = { fieldSlug: "due", fieldType: "date", direction: "asc" as const };
    await createAirAppRecords(client).readPage({
      baseId: "bas_1",
      limit: 10,
      cursor: "cur_9",
      filters,
      valueFilters,
      sort,
    });
    expect(sentInput(calls.list)).toEqual({
      baseId: "bas_1",
      limit: 10,
      cursor: "cur_9",
      filters,
      valueFilters,
      sort,
    });
  });

  it("keeps only this Base's rows from a pre-pagination server's bare array", async () => {
    // Those servers ignored `baseId` and answered with the whole space.
    const { client } = fakeClient({
      list: () => [record("rec_1", {}, "bas_1"), record("rec_x", {}, "bas_other")],
    });
    const page = await createAirAppRecords(client).readPage({ baseId: "bas_1" });
    expect(page.records.map((row) => row.id)).toEqual(["rec_1"]);
    expect(page.nextCursor).toBeNull();
  });
});

describe("findRecord", () => {
  it("matches one exact field value", async () => {
    const { client, calls } = fakeClient({ get: () => record("rec_7", { "contact-id": "c-7" }) });
    const found = await createAirAppRecords(client).findRecord({
      baseId: "bas_1",
      fieldSlug: "contact-id",
      valueText: "c-7",
    });
    expect(sentInput(calls.get)).toEqual({
      baseId: "bas_1",
      fieldSlug: "contact-id",
      valueText: "c-7",
    });
    expect(found?.fields).toEqual({ "contact-id": "c-7" });
  });

  it("is null on a 404, and for an empty value without asking", async () => {
    const { client, calls } = fakeClient({});
    const records = createAirAppRecords(client);
    expect(
      await records.findRecord({ baseId: "b", fieldSlug: "id", valueText: "nope" }),
    ).toBeNull();
    expect(await records.findRecord({ baseId: "b", fieldSlug: "id", valueText: "" })).toBeNull();
    expect(calls.get).toHaveBeenCalledTimes(1);
  });

  it("propagates every other failure", async () => {
    const denied = Object.assign(new Error("Forbidden"), { status: 403, code: "FORBIDDEN" });
    const { client } = fakeClient({
      get: () => {
        throw denied;
      },
    });
    await expect(
      createAirAppRecords(client).findRecord({ baseId: "b", fieldSlug: "id", valueText: "x" }),
    ).rejects.toBe(denied);
  });
});

describe("writes", () => {
  it("creates permission-aware: no autoMerge, the app named as submitter", async () => {
    const { client, calls } = fakeClient({
      createChangeRequest: () => ({ ...record("rec_new", {}), materialized: true }),
    });
    const result = await createAirAppRecords(client, { appId: "busa-crm" }).createRecord({
      baseId: "bas_1",
      fields: { name: "Ada" },
      message: "Add Ada",
    });
    const input = sentInput(calls.createChangeRequest);
    expect(input).toEqual({
      baseId: "bas_1",
      fields: { name: "Ada" },
      message: "Add Ada",
      submittedBy: "busa-crm",
    });
    expect("autoMerge" in input).toBe(false);
    expect(result).toMatchObject({ status: "saved", recordId: "rec_new" });
  });

  it("updates against the head it read, with no autoMerge", async () => {
    const { client, calls } = fakeClient({
      changeRequest: () => pendingChangeRequest("crq_1", "rec_1"),
    });
    const result = await createAirAppRecords(client, { appId: "busa-crm" }).updateRecord({
      recordId: "rec_1",
      baseCommitId: "cmt_rec_1",
      fields: { status: "won" },
      message: "Mark won",
    });
    const input = sentInput(calls.changeRequest);
    expect(input).toEqual({
      recordId: "rec_1",
      operation: "update",
      fields: { status: "won" },
      message: "Mark won",
      author: "busa-crm",
      baseCommitId: "cmt_rec_1",
    });
    expect("autoMerge" in input).toBe(false);
    expect(result).toMatchObject({ status: "queued", recordId: "rec_1", changeRequestId: "crq_1" });
  });

  it("leaves attribution to the server when no appId is given", async () => {
    const { client, calls } = fakeClient({
      createChangeRequest: () => ({ ...record("rec_new", {}), materialized: true }),
    });
    await createAirAppRecords(client).createRecord({ baseId: "bas_1", fields: { a: 1 } });
    expect(sentInput(calls.createChangeRequest)).toEqual({ baseId: "bas_1", fields: { a: 1 } });
  });
});

describe("upsert", () => {
  it("updates the matching record against its current head", async () => {
    const { client, calls } = fakeClient({
      get: () => record("rec_fu", { "followup-id": "fu-1", status: "draft" }),
      changeRequest: () => ({ ...record("rec_fu", { status: "approved" }), materialized: true }),
    });
    const result = await createAirAppRecords(client, { appId: "busa-crm" }).upsert({
      baseId: "bas_fu",
      fieldSlug: "followup-id",
      valueText: "fu-1",
      fields: { "followup-id": "fu-1", status: "approved" },
      message: "Approve fu-1",
    });
    expect(calls.createChangeRequest).not.toHaveBeenCalled();
    const input = sentInput(calls.changeRequest);
    expect(input).toMatchObject({
      recordId: "rec_fu",
      baseCommitId: "cmt_rec_fu",
      operation: "update",
    });
    expect("autoMerge" in input).toBe(false);
    expect(result).toMatchObject({ action: "update", status: "saved", recordId: "rec_fu" });
    expect(airAppWriteMessage(result, { locale: "en" })).toBe("Saved.");
  });

  it("creates when nothing matches, and reports a queued create honestly", async () => {
    const { client, calls } = fakeClient({
      createChangeRequest: () => pendingChangeRequest("crq_9", null),
    });
    const result = await createAirAppRecords(client, { appId: "busa-crm" }).upsert({
      baseId: "bas_fu",
      fieldSlug: "followup-id",
      valueText: "fu-2",
      fields: { status: "approved" },
      message: "Approve fu-2",
    });
    expect(calls.changeRequest).not.toHaveBeenCalled();
    const input = sentInput(calls.createChangeRequest);
    // The match field is filled in, so the next upsert finds this record instead
    // of creating another.
    expect(input.fields).toEqual({ status: "approved", "followup-id": "fu-2" });
    expect("autoMerge" in input).toBe(false);
    expect(result).toMatchObject({ action: "create", status: "queued", changeRequestId: "crq_9" });
    expect(result.recordId).toBeUndefined();
    expect(airAppWriteMessage(result, { locale: "zh-CN" })).toBe(
      "已提交审核。你在这里没有写权限，需要有写权限的人批准后才会生效。",
    );
  });

  it("keeps the caller's own value for the match field", async () => {
    const { client, calls } = fakeClient({
      createChangeRequest: () => ({ ...record("rec_n", {}), materialized: true }),
    });
    await createAirAppRecords(client).upsert({
      baseId: "b",
      fieldSlug: "id",
      valueText: "x-1",
      fields: { id: "x-1", name: "n" },
    });
    expect(sentInput(calls.createChangeRequest).fields).toEqual({ id: "x-1", name: "n" });
  });

  it("refuses an empty match value rather than creating an unfindable record", async () => {
    const { client, calls } = fakeClient({});
    await expect(
      createAirAppRecords(client).upsert({
        baseId: "b",
        fieldSlug: "id",
        valueText: "",
        fields: {},
      }),
    ).rejects.toThrow(/valueText for id is empty/);
    expect(calls.createChangeRequest).not.toHaveBeenCalled();
  });
});

describe("airAppRecordFields", () => {
  it("reads the head commit's payload, then the older spellings, else {}", () => {
    expect(airAppRecordFields({ headCommit: { payload: { a: 1 } } })).toEqual({ a: 1 });
    expect(airAppRecordFields({ headCommit: { fields: { b: 2 } } })).toEqual({ b: 2 });
    expect(airAppRecordFields({ fields: { c: 3 } })).toEqual({ c: 3 });
    expect(airAppRecordFields(null)).toEqual({});
    expect(airAppRecordFields({ headCommit: { payload: ["not", "a", "map"] } })).toEqual({});
  });
});

describe("reads for large Bases", () => {
  const httpError = (status: number, message: string) =>
    Object.assign(new Error(message), { status, code: status === 404 ? "NOT_FOUND" : "ERROR" });

  const clientWith = (records: Record<string, unknown>) =>
    ({
      records: { list: vi.fn(), get: vi.fn(), changeRequest: vi.fn(), ...records },
      bases: { createChangeRequest: vi.fn() },
    }) as unknown as AirAppRecordsClient;

  const pageOf = (rows: ReturnType<typeof record>[], total: number, page = 1) => ({
    records: rows,
    total,
    totalPages: Math.ceil(total / 50),
    page,
    pageSize: 50,
  });

  describe("readPage options", () => {
    it("passes fields and summary through when asked", async () => {
      const { client, calls } = fakeClient({});
      await createAirAppRecords(client).readPage({
        baseId: "bas_1",
        fields: ["name", "status"],
        summary: true,
      });
      expect(sentInput(calls.list)).toEqual({
        baseId: "bas_1",
        limit: 50,
        fields: ["name", "status"],
        summary: true,
      });
    });

    it("sends neither by default, so a page keeps its complete values", async () => {
      const { client, calls } = fakeClient({});
      await createAirAppRecords(client).readPage({ baseId: "bas_1", summary: false });
      expect(sentInput(calls.list)).toEqual({ baseId: "bas_1", limit: 50 });
    });

    const declared = [
      // The template's `appConfig.schema.bases` shape: field declarations, not slugs.
      {
        key: "contacts",
        slug: "crm-contacts",
        baseId: "bas_1",
        fields: [{ slug: "name" }, { slug: "status" }, { slug: "name" }],
      },
      { key: "notes", slug: "crm-notes", baseId: "bas_2", fields: ["body"] },
      { key: "empty", baseId: "bas_3", fields: [] },
    ];

    it("reads a declared Base with its declared fields, by id or slug", async () => {
      const { client, calls } = fakeClient({});
      const records = createAirAppRecords(client, { bases: declared });
      await records.readPage({ baseId: "bas_1" });
      await records.readPage({ baseId: "crm-notes", cursor: "cur_2" });
      await records.readPage({ baseId: "bas_3" });
      await records.readPage({ baseId: "bas_other" });
      expect(calls.list.mock.calls.map(([input]) => input)).toEqual([
        { baseId: "bas_1", limit: 50, fields: ["name", "status"] },
        { baseId: "crm-notes", limit: 50, cursor: "cur_2", fields: ["body"] },
        { baseId: "bas_3", limit: 50 },
        { baseId: "bas_other", limit: 50 },
      ]);
    });

    it("lets a call name its own fields, or ask for every one with null", async () => {
      const { client, calls } = fakeClient({});
      const records = createAirAppRecords(client, { bases: declared });
      await records.readPage({ baseId: "bas_1", fields: ["status"] });
      await records.readPage({ baseId: "bas_1", fields: null });
      expect(calls.list.mock.calls.map(([input]) => input)).toEqual([
        { baseId: "bas_1", limit: 50, fields: ["status"] },
        { baseId: "bas_1", limit: 50 },
      ]);
    });

    it("reads in full, from then on, a Base that lacks a declared field", async () => {
      const unknownField = Object.assign(
        new Error("Unknown field in fields: status. This Base has: name"),
        { status: 400, code: "BAD_REQUEST" },
      );
      const { client, calls } = fakeClient({
        list: (input) => {
          if ((input as { fields?: unknown }).fields) throw unknownField;
          return { records: [record("rec_1", { name: "Ada" })], nextCursor: null };
        },
      });
      const records = createAirAppRecords(client, { bases: declared });
      const page = await records.readPage({ baseId: "bas_1" });
      await records.readPage({ baseId: "bas_1" });
      expect(page.records.map((row) => row.fields)).toEqual([{ name: "Ada" }]);
      expect(calls.list.mock.calls.map(([input]) => input)).toEqual([
        { baseId: "bas_1", limit: 50, fields: ["name", "status"] },
        { baseId: "bas_1", limit: 50 },
        { baseId: "bas_1", limit: 50 },
      ]);
      // Fields the caller named are not second-guessed: their 400 is theirs.
      await expect(records.readPage({ baseId: "bas_1", fields: ["status"] })).rejects.toBe(
        unknownField,
      );
    });

    it("takes the app-wide summary default unless the call says otherwise", async () => {
      const { client, calls } = fakeClient({});
      const records = createAirAppRecords(client, { summary: true });
      await records.readPage({ baseId: "bas_1" });
      await records.readPage({ baseId: "bas_1", summary: false });
      expect(calls.list.mock.calls.map(([input]) => input)).toEqual([
        { baseId: "bas_1", limit: 50, summary: true },
        { baseId: "bas_1", limit: 50 },
      ]);
    });
  });

  describe("readNumberedPage", () => {
    it("opens a distant page in one request", async () => {
      const listPage = vi.fn(async () => pageOf([record("rec_1", { name: "Ada" })], 60_000, 900));
      const page = await createAirAppRecords(clientWith({ listPage })).readNumberedPage({
        baseId: "bas_1",
        page: 900,
      });
      expect(listPage).toHaveBeenCalledTimes(1);
      expect(listPage).toHaveBeenCalledWith({ baseId: "bas_1", page: 900, pageSize: 50 });
      expect(page).toMatchObject({
        page: 900,
        total: 60_000,
        totalPages: 1200,
        totalCapped: false,
        pagesCapped: false,
      });
      expect(page?.records[0]?.fields).toEqual({ name: "Ada" });
    });

    it("passes fields through", async () => {
      const listPage = vi.fn(async () => pageOf([], 0));
      await createAirAppRecords(clientWith({ listPage })).readNumberedPage({
        baseId: "bas_1",
        fields: ["name"],
      });
      expect(listPage).toHaveBeenCalledWith({
        baseId: "bas_1",
        page: 1,
        pageSize: 50,
        fields: ["name"],
      });
    });

    it("reads a declared Base with its declared fields", async () => {
      const listPage = vi.fn(async () => pageOf([], 0));
      await createAirAppRecords(clientWith({ listPage }), {
        bases: [{ baseId: "bas_1", fields: ["name"] }],
      }).readNumberedPage({ baseId: "bas_1" });
      expect(listPage).toHaveBeenCalledWith({
        baseId: "bas_1",
        page: 1,
        pageSize: 50,
        fields: ["name"],
      });
    });

    it("is null for a client or a server without the endpoint", async () => {
      expect(
        await createAirAppRecords(clientWith({})).readNumberedPage({ baseId: "bas_1" }),
      ).toBeNull();
      const listPage = vi.fn(async () => {
        throw httpError(404, "404 page not found");
      });
      expect(
        await createAirAppRecords(clientWith({ listPage })).readNumberedPage({ baseId: "bas_1" }),
      ).toBeNull();
    });

    it("does not mistake a missing Base for a missing endpoint", async () => {
      const listPage = vi.fn(async () => {
        throw httpError(404, "Base not found: bas_gone");
      });
      await expect(
        createAirAppRecords(clientWith({ listPage })).readNumberedPage({ baseId: "bas_gone" }),
      ).rejects.toThrow("Base not found");
    });

    it("propagates a failure", async () => {
      const listPage = vi.fn(async () => {
        throw httpError(500, "boom");
      });
      await expect(
        createAirAppRecords(clientWith({ listPage })).readNumberedPage({ baseId: "bas_1" }),
      ).rejects.toThrow("boom");
    });
  });

  describe("search", () => {
    type Input = { find?: { query: string }; pageSize: number };

    /** A server with 3 records, one of which contains "heron". */
    const searchingServer = () =>
      vi.fn(async (input: Input) => {
        if (!input.find) return pageOf([], 3);
        return input.find.query === "heron"
          ? pageOf([record("rec_h", { name: "heron" })], 1)
          : pageOf([], 0);
      });

    it("searches the whole Base once the server has shown it applies find", async () => {
      const listPage = searchingServer();
      const records = createAirAppRecords(clientWith({ listPage }));
      const page = await records.readNumberedPage({ baseId: "bas_1", query: "  heron " });
      expect(page?.records.map((row) => row.id)).toEqual(["rec_h"]);
      expect(listPage).toHaveBeenLastCalledWith({
        baseId: "bas_1",
        page: 1,
        pageSize: 50,
        find: { query: "heron" },
      });
    });

    it("asks the capability question once", async () => {
      const listPage = searchingServer();
      const records = createAirAppRecords(clientWith({ listPage }));
      await records.readNumberedPage({ baseId: "bas_1", query: "heron" });
      expect(listPage).toHaveBeenCalledTimes(3);
      await records.readNumberedPage({ baseId: "bas_1", query: "heron" });
      expect(listPage).toHaveBeenCalledTimes(4);
    });

    it("is null on a server that drops find, instead of calling every record a match", async () => {
      const listPage = vi.fn(async () => pageOf([record("rec_1", {})], 3));
      const records = createAirAppRecords(clientWith({ listPage }));
      expect(await records.readNumberedPage({ baseId: "bas_1", query: "heron" })).toBeNull();
      expect(await records.readNumberedPage({ baseId: "bas_1", query: "kite" })).toBeNull();
      expect(listPage).toHaveBeenCalledTimes(1);
      // Page numbers still work there; only search does not.
      expect(await records.readNumberedPage({ baseId: "bas_1", page: 2 })).not.toBeNull();
    });

    it("decides nothing from an empty Base", async () => {
      let size = 0;
      const listPage = vi.fn(async () => pageOf([], size));
      const records = createAirAppRecords(clientWith({ listPage }));
      expect((await records.readNumberedPage({ baseId: "bas_1", query: "heron" }))?.total).toBe(0);
      // The same server turns out to drop `find` once there is something to match.
      size = 5;
      expect(await records.readNumberedPage({ baseId: "bas_1", query: "heron" })).toBeNull();
    });

    it("treats a blank query as no search", async () => {
      const listPage = searchingServer();
      await createAirAppRecords(clientWith({ listPage })).readNumberedPage({
        baseId: "bas_1",
        query: "   ",
      });
      expect(listPage).toHaveBeenCalledTimes(1);
      expect(listPage).toHaveBeenCalledWith({ baseId: "bas_1", page: 1, pageSize: 50 });
    });
  });

  describe("countBy", () => {
    it("counts per value, with totals for the requested number fields", async () => {
      const groupBy = vi.fn(async () => ({
        total: 5,
        groups: [
          { value: "open", count: 3, aggregates: { "sum:amount": 120 } },
          { value: null, count: 2, aggregates: { "sum:amount": null } },
        ],
      }));
      const counts = await createAirAppRecords(clientWith({ groupBy })).countBy({
        baseId: "bas_1",
        fieldSlug: "status",
        sum: ["amount", "amount"],
      });
      expect(groupBy).toHaveBeenCalledWith({
        baseId: "bas_1",
        fieldSlug: "status",
        aggregates: [{ fn: "sum", fieldSlug: "amount" }],
      });
      expect(counts).toEqual({
        total: 5,
        groups: [
          { value: "open", count: 3, sums: { amount: 120 } },
          { value: null, count: 2, sums: { amount: null } },
        ],
      });
    });

    it("counts the whole Base without a field, and passes value filters", async () => {
      const groupBy = vi.fn(async () => ({ total: 7, groups: [{ value: null, count: 7 }] }));
      const valueFilters = [{ fieldSlug: "owner", operator: "eq" as const, value: "ana" }];
      const counts = await createAirAppRecords(clientWith({ groupBy })).countBy({
        baseId: "bas_1",
        valueFilters,
      });
      expect(groupBy).toHaveBeenCalledWith({ baseId: "bas_1", valueFilters });
      expect(counts?.total).toBe(7);
    });

    it.each([
      [400, "Cannot group by a text field: status. Groupable types: select, checkbox."],
      [400, "Cannot group by status: it holds more than 200 different values."],
      [400, "Cannot group by notes: it holds a value too long to compare exactly."],
      [404, "404 page not found"],
    ])("is null when the server cannot count the field (%i %s)", async (status, message) => {
      const groupBy = vi.fn(async () => {
        throw httpError(status, message);
      });
      expect(
        await createAirAppRecords(clientWith({ groupBy })).countBy({
          baseId: "bas_1",
          fieldSlug: "status",
        }),
      ).toBeNull();
    });

    it("is null for a client without the method", async () => {
      expect(await createAirAppRecords(clientWith({})).countBy({ baseId: "bas_1" })).toBeNull();
    });

    it("is null when the server dropped the sums, rather than reporting them as empty", async () => {
      const groupBy = vi.fn(async () => ({ total: 3, groups: [{ value: "open", count: 3 }] }));
      expect(
        await createAirAppRecords(clientWith({ groupBy })).countBy({
          baseId: "bas_1",
          fieldSlug: "status",
          sum: ["amount"],
        }),
      ).toBeNull();
    });

    it.each([
      [404, "Field not found in Base bas_1: stauts"],
      [404, "Base not found: bas_gone"],
      [500, "boom"],
    ])("propagates %i %s", async (status, message) => {
      const groupBy = vi.fn(async () => {
        throw httpError(status, message);
      });
      await expect(
        createAirAppRecords(clientWith({ groupBy })).countBy({
          baseId: "bas_1",
          fieldSlug: "stauts",
        }),
      ).rejects.toThrow(message);
    });
  });

  describe("readRecords", () => {
    it("reads 250 ids in three requests", async () => {
      const getMany = vi.fn(async ({ recordIds }: { recordIds: string[] }) => ({
        records: recordIds.map((id) => record(id, {})),
        missingIds: [],
      }));
      const ids = Array.from({ length: 250 }, (_, index) => `rec_${index}`);
      const rows = await createAirAppRecords(clientWith({ getMany })).readRecords(ids);
      expect(getMany.mock.calls.map(([input]) => input.recordIds.length)).toEqual([100, 100, 50]);
      expect(rows.map((row) => row.id)).toEqual(ids);
    });

    it("asks once per distinct id, and passes summary", async () => {
      const getMany = vi.fn(async () => ({
        records: [record("rec_1", { name: "Ada" })],
        missingIds: ["rec_gone"],
      }));
      const rows = await createAirAppRecords(clientWith({ getMany })).readRecords(
        ["rec_1", "rec_gone", "rec_1", ""],
        { summary: true },
      );
      expect(getMany).toHaveBeenCalledWith({ recordIds: ["rec_1", "rec_gone"], summary: true });
      expect(rows.map((row) => row.fields)).toEqual([{ name: "Ada" }]);
    });

    it("makes no request for no ids", async () => {
      const getMany = vi.fn();
      expect(await createAirAppRecords(clientWith({ getMany })).readRecords([])).toEqual([]);
      expect(getMany).not.toHaveBeenCalled();
    });

    it("reads one id at a time from a server without the endpoint, keeping the order", async () => {
      const getMany = vi.fn(async () => {
        throw httpError(404, "404 page not found");
      });
      const get = vi.fn(async ({ recordId }: { recordId: string }) => {
        if (recordId === "rec_gone") throw notFound();
        // Later ids answer first: the result must not be in arrival order.
        await new Promise((resolve) => setTimeout(resolve, recordId === "rec_1" ? 20 : 0));
        return record(recordId, {});
      });
      const rows = await createAirAppRecords(clientWith({ getMany, get })).readRecords([
        "rec_1",
        "rec_gone",
        "rec_2",
      ]);
      expect(rows.map((row) => row.id)).toEqual(["rec_1", "rec_2"]);
    });

    it("stops asking for the batched read after the first 404", async () => {
      const getMany = vi.fn(async () => {
        throw httpError(404, "404 page not found");
      });
      const get = vi.fn(async ({ recordId }: { recordId: string }) => record(recordId, {}));
      const ids = Array.from({ length: 150 }, (_, index) => `rec_${index}`);
      const rows = await createAirAppRecords(clientWith({ getMany, get })).readRecords(ids);
      expect(getMany).toHaveBeenCalledTimes(1);
      expect(rows).toHaveLength(150);
    });

    it("propagates a failure instead of falling back to 100 requests", async () => {
      const getMany = vi.fn(async () => {
        throw httpError(500, "boom");
      });
      const get = vi.fn();
      await expect(
        createAirAppRecords(clientWith({ getMany, get })).readRecords(["rec_1"]),
      ).rejects.toThrow("boom");
      expect(get).not.toHaveBeenCalled();
    });
  });
});
