import { describe, expect, it } from "vitest";
import { PackageViewConfigSchema } from "../../package/types";
import {
  ALWAYS_SET_FIELD_TYPES,
  type BaseFieldVO,
  GROUPABLE_FIELD_TYPES,
  getViewSummaryFunctions,
  isReverseRelationField,
  isViewSummaryFunctionAllowed,
  NUMERIC_AGGREGATE_FIELD_TYPES,
  reverseOfFieldIdOf,
  VIEW_GROUP_MAX_LEVELS,
  VIEW_SUMMARY_FUNCTIONS,
} from "../types";
import { getRecordFindFieldSupport } from "./record-find";
import { groupRecordsInputSchema, listRecordsPageInputSchema } from "./record-schemas";
import {
  createViewInputSchema,
  updateViewInputSchema,
  viewChangeRequestInputSchema,
  viewConfigSchema,
} from "./view-schemas";

describe("table grouping config", () => {
  it("accepts one level across create, patch, operation and portable config", () => {
    const groupBy = [{ fieldSlug: "status", fieldId: "fld_status", direction: "desc" as const }];
    expect(viewConfigSchema.parse({ groupBy }).groupBy).toEqual(groupBy);
    expect(createViewInputSchema.parse({ name: "Grid", config: { groupBy } }).config).toMatchObject(
      {
        groupBy,
      },
    );
    expect(updateViewInputSchema.parse({ config: { groupBy } }).config).toEqual({ groupBy });
    const operation = viewChangeRequestInputSchema.parse({
      operation: "update",
      viewId: "view_grouped",
      config: { groupBy },
    });
    if (operation.operation !== "update") throw new Error("Expected an update operation");
    expect(operation.config).toEqual({ groupBy });
    // Portable packages drop the server-populated id; slugs survive re-id'ing.
    expect(PackageViewConfigSchema.parse({ groupBy }).groupBy).toEqual([
      { fieldSlug: "status", direction: "desc" },
    ]);
  });

  it("defaults the direction and clears with an empty array", () => {
    expect(viewConfigSchema.parse({ groupBy: [{ fieldSlug: "status" }] }).groupBy).toEqual([
      { fieldSlug: "status", direction: "asc" },
    ]);
    expect(updateViewInputSchema.parse({ config: { groupBy: [] } }).config).toEqual({
      groupBy: [],
    });
  });

  it(`rejects more than ${VIEW_GROUP_MAX_LEVELS} level and malformed levels`, () => {
    expect(VIEW_GROUP_MAX_LEVELS).toBe(1);
    const twoLevels = [{ fieldSlug: "status" }, { fieldSlug: "done" }];
    expect(viewConfigSchema.safeParse({ groupBy: twoLevels }).success).toBe(false);
    expect(updateViewInputSchema.safeParse({ config: { groupBy: twoLevels } }).success).toBe(false);
    expect(PackageViewConfigSchema.safeParse({ groupBy: twoLevels }).success).toBe(false);
    for (const groupBy of [
      [{ fieldSlug: "" }],
      [{ fieldSlug: "status", direction: "up" }],
      [{ direction: "asc" }],
      "status",
      { fieldSlug: "status" },
    ]) {
      expect(viewConfigSchema.safeParse({ groupBy }).success).toBe(false);
    }
  });

  it("keeps unrelated patches free of a synthetic grouping edit", () => {
    expect(Object.hasOwn(viewConfigSchema.parse({}), "groupBy")).toBe(false);
    expect(Object.hasOwn(viewConfigSchema.parse({}), "fieldSummaries")).toBe(false);
    expect(updateViewInputSchema.parse({ config: { rowHeight: "tall" } }).config).toEqual({
      rowHeight: "tall",
    });
  });

  it("groups only by select and checkbox", () => {
    expect([...GROUPABLE_FIELD_TYPES]).toEqual(["select", "checkbox"]);
  });
});

describe("column summary config", () => {
  it("accepts every function in view, patch and portable config", () => {
    const fieldSummaries = Object.fromEntries(
      VIEW_SUMMARY_FUNCTIONS.map((fn, index) => [`field_${index}`, fn]),
    );
    expect(viewConfigSchema.parse({ fieldSummaries }).fieldSummaries).toEqual(fieldSummaries);
    expect(updateViewInputSchema.parse({ config: { fieldSummaries } }).config).toEqual({
      fieldSummaries,
    });
    expect(PackageViewConfigSchema.parse({ fieldSummaries }).fieldSummaries).toEqual(
      fieldSummaries,
    );
  });

  it.each(["median", "count", "", null, 3, "SUM"])("rejects unknown function %j", (fn) => {
    expect(viewConfigSchema.safeParse({ fieldSummaries: { amount: fn } }).success).toBe(false);
    expect(
      updateViewInputSchema.safeParse({ config: { fieldSummaries: { amount: fn } } }).success,
    ).toBe(false);
    expect(PackageViewConfigSchema.safeParse({ fieldSummaries: { amount: fn } }).success).toBe(
      false,
    );
  });

  it("offers numeric functions only for number-shaped fields", () => {
    expect([...NUMERIC_AGGREGATE_FIELD_TYPES]).toEqual(["number", "auto_number"]);
    expect(getViewSummaryFunctions({ type: "number", options: {} })).toEqual([
      "sum",
      "avg",
      "min",
      "max",
      "filled",
      "empty",
      "percent_filled",
    ]);
    for (const type of ["text", "select", "multiselect", "relation", "lookup", "date"] as const) {
      expect(getViewSummaryFunctions({ type, options: {} })).toEqual([
        "filled",
        "empty",
        "percent_filled",
      ]);
    }
    // The write-time check the server applies per supplied summary.
    expect(isViewSummaryFunctionAllowed({ type: "number", options: {} }, "sum")).toBe(true);
    expect(isViewSummaryFunctionAllowed({ type: "text", options: {} }, "sum")).toBe(false);
    expect(isViewSummaryFunctionAllowed({ type: "text", options: {} }, "avg")).toBe(false);
    expect(isViewSummaryFunctionAllowed({ type: "text", options: {} }, "filled")).toBe(true);
    expect(isViewSummaryFunctionAllowed({ type: "number", options: {} }, "median")).toBe(false);
  });

  it("counts checked boxes on a checkbox instead of filled values", () => {
    // An unchecked box is still a value, so "filled" would always read 100%.
    expect(getViewSummaryFunctions({ type: "checkbox", options: {} })).toEqual([
      "checked",
      "unchecked",
      "percent_checked",
    ]);
    for (const fn of ["filled", "empty", "percent_filled", "sum", "avg"]) {
      expect(isViewSummaryFunctionAllowed({ type: "checkbox", options: {} }, fn)).toBe(false);
    }
    for (const type of ["text", "number", "select", "auto_number"] as const) {
      for (const fn of ["checked", "unchecked", "percent_checked"]) {
        expect(isViewSummaryFunctionAllowed({ type, options: {} }, fn)).toBe(false);
      }
    }
  });

  it("offers filled summaries on both sides of a relation", () => {
    const forward: Pick<BaseFieldVO, "type" | "options"> = {
      type: "relation",
      options: { targetBaseId: "companies" },
    };
    const reverse = { ...forward, options: { reverseOfFieldId: "fld_company" } };
    expect(getViewSummaryFunctions(forward)).toEqual(["filled", "empty", "percent_filled"]);
    expect(getViewSummaryFunctions(reverse)).toEqual(["filled", "empty", "percent_filled"]);
    for (const fn of VIEW_SUMMARY_FUNCTIONS) {
      expect(isViewSummaryFunctionAllowed(reverse, fn)).toBe(
        ["filled", "empty", "percent_filled"].includes(fn),
      );
    }
  });

  it.each([
    { label: "missing", reverseOfFieldId: undefined },
    { label: "null", reverseOfFieldId: null },
    { label: "empty string", reverseOfFieldId: "" },
    { label: "true", reverseOfFieldId: true },
    { label: "false", reverseOfFieldId: false },
    { label: "zero", reverseOfFieldId: 0 },
    { label: "nonzero number", reverseOfFieldId: 1 },
    { label: "object", reverseOfFieldId: {} },
    { label: "array", reverseOfFieldId: [] },
  ])("treats $label reverse relation marker as a forward field", ({ reverseOfFieldId }) => {
    // Persisted legacy data can predate the field-options input schema.
    const field = {
      type: "relation",
      options: { reverseOfFieldId },
    } as unknown as Pick<BaseFieldVO, "type" | "options">;
    expect(reverseOfFieldIdOf(field)).toBeNull();
    expect(isReverseRelationField(field)).toBe(false);
    expect(getViewSummaryFunctions(field)).toEqual(["filled", "empty", "percent_filled"]);
    expect(getRecordFindFieldSupport(field)).toMatchObject({ supported: true });
  });

  it("recognizes only relation fields with a non-empty forward-field id", () => {
    expect(reverseOfFieldIdOf({ type: "relation", options: null })).toBeNull();
    expect(reverseOfFieldIdOf({ type: "relation" })).toBeNull();
    expect(
      reverseOfFieldIdOf({ type: "text", options: { reverseOfFieldId: "fld_company" } }),
    ).toBeNull();
    const reverse = { type: "relation", options: { reverseOfFieldId: "fld_company" } };
    expect(reverseOfFieldIdOf(reverse)).toBe("fld_company");
    expect(isReverseRelationField(reverse)).toBe(true);
  });

  it("offers no filled family on always-set system fields; auto numbers keep the math", () => {
    expect([...ALWAYS_SET_FIELD_TYPES].sort()).toEqual(
      ["auto_number", "created_by", "created_time", "updated_by", "updated_time"].sort(),
    );
    expect(getViewSummaryFunctions({ type: "auto_number", options: {} })).toEqual([
      "sum",
      "avg",
      "min",
      "max",
    ]);
    for (const type of ["created_time", "updated_time", "created_by", "updated_by"] as const) {
      expect(getViewSummaryFunctions({ type, options: {} })).toEqual([]);
      expect(isViewSummaryFunctionAllowed({ type, options: {} }, "filled")).toBe(false);
    }
    expect(
      isViewSummaryFunctionAllowed({ type: "auto_number", options: {} }, "percent_filled"),
    ).toBe(false);
    expect(isViewSummaryFunctionAllowed({ type: "auto_number", options: {} }, "max")).toBe(true);
  });
});

describe("records.groupBy input", () => {
  it("accepts the filled aggregate on any field and the listPage find shape", () => {
    const parsed = groupRecordsInputSchema.parse({
      baseId: "base",
      aggregates: [
        { fn: "filled", fieldSlug: "title" },
        { fn: "sum", fieldSlug: "amount" },
        { fn: "checked", fieldSlug: "done" },
      ],
      find: { query: "  acme  ", fieldId: "fld_title" },
    });
    expect(parsed.aggregates).toHaveLength(3);
    // Same trimming as records.listPage, so both read the same search.
    expect(parsed.find).toEqual(
      listRecordsPageInputSchema.parse({
        baseId: "base",
        find: { query: "  acme  ", fieldId: "fld_title" },
      }).find,
    );
  });

  it("rejects unknown aggregates and an empty find", () => {
    expect(
      groupRecordsInputSchema.safeParse({
        baseId: "base",
        aggregates: [{ fn: "empty", fieldSlug: "title" }],
      }).success,
    ).toBe(false);
    expect(
      groupRecordsInputSchema.safeParse({ baseId: "base", find: { query: "  " } }).success,
    ).toBe(false);
  });
});
