import type {
  BaseFieldVO,
  FieldType,
  ViewConfigVO,
  ViewFilterConditionVO,
} from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { deriveViewFilterPrefill } from "./view-filter-prefill";
import { filterEvaluableRecordsByViewFilters } from "./view-records";

const field = (
  slug: string,
  type: FieldType,
  position: number,
  options: BaseFieldVO["options"] = {},
): BaseFieldVO => ({
  id: `fld_${slug}`,
  baseId: "bas_articles",
  slug,
  name: slug[0]?.toUpperCase() + slug.slice(1),
  type,
  required: false,
  position,
  options,
});

const fields: BaseFieldVO[] = [
  field("title", "text", 0),
  field("status", "select", 1, {
    choices: [
      { id: "opt_draft", name: "Draft" },
      { id: "opt_published", name: "Published" },
      { id: "opt_unpublished", name: "Unpublished" },
    ],
  }),
  field("tags", "multiselect", 2, {
    choices: [
      { id: "opt_ai", name: "AI" },
      { id: "opt_news", name: "News" },
    ],
  }),
  field("featured", "checkbox", 3),
  field("words", "number", 4),
  field("price", "number", 5, { number: { format: "currency", currency: "USD" } }),
  field("contact", "email", 6),
  field("source", "url", 7),
  field("phone", "phone", 8),
  field("notes", "longtext", 9),
  field("published-on", "date", 10),
  field("owner", "member", 11),
  field("related", "relation", 12, { targetBaseId: "bas_other" }),
  field("score", "formula", 13, { formula: { expression: "{words} * 2" } }),
  field("author-name", "lookup", 14, {
    lookup: { relationFieldSlug: "related", targetFieldSlug: "name" },
  }),
  field("number", "auto_number", 15),
  field("created-by", "created_by", 16),
  field("summary", "ai_summary", 17),
];

const config = (
  filters: ViewFilterConditionVO[],
  filterConjunction?: ViewConfigVO["filterConjunction"],
): Pick<ViewConfigVO, "filters" | "filterConjunction"> => ({ filters, filterConjunction });

const prefillMap = (view: Pick<ViewConfigVO, "filters" | "filterConjunction">) =>
  Object.fromEntries(
    deriveViewFilterPrefill(view, fields).map((entry) => [entry.field.slug, entry.value]),
  );

/** A record holding only the prefilled values, judged by the real view matcher. */
const prefilledRecordMatches = (view: Pick<ViewConfigVO, "filters" | "filterConjunction">) =>
  filterEvaluableRecordsByViewFilters(
    [{ id: "rec_new", updatedAt: "2026-12-21T00:00:00.000Z", fields: prefillMap(view) }],
    fields,
    view.filters,
    view.filterConjunction,
  ).length === 1;

describe("deriveViewFilterPrefill", () => {
  it("inherits every unambiguous AND condition, in field order, as stored values", () => {
    const view = config([
      { fieldSlug: "phone", fieldId: "fld_phone", operator: "equals", value: "+1 555 0100" },
      { fieldSlug: "status", fieldId: "fld_status", operator: "equals", value: "opt_published" },
      { fieldSlug: "tags", fieldId: "fld_tags", operator: "contains", value: "opt_ai" },
      { fieldSlug: "featured", fieldId: "fld_featured", operator: "is_true" },
      { fieldSlug: "words", fieldId: "fld_words", operator: "equals", value: "1200" },
      { fieldSlug: "price", fieldId: "fld_price", operator: "equals", value: "12" },
      { fieldSlug: "contact", fieldId: "fld_contact", operator: "equals", value: "a@b.co" },
      { fieldSlug: "source", fieldId: "fld_source", operator: "equals", value: "https://x.dev" },
      { fieldSlug: "title", fieldId: "fld_title", operator: "equals", value: "Launch notes" },
    ]);

    const prefill = deriveViewFilterPrefill(view, fields);
    expect(prefill.map((entry) => entry.field.slug)).toEqual([
      "title",
      "status",
      "tags",
      "featured",
      "words",
      "price",
      "contact",
      "source",
      "phone",
    ]);
    expect(prefillMap(view)).toEqual({
      title: "Launch notes",
      status: "opt_published",
      tags: ["opt_ai"],
      featured: true,
      words: 1200,
      price: 12,
      contact: "a@b.co",
      source: "https://x.dev",
      phone: "+1 555 0100",
    });
    // The guard that matters: the new record lands in the view it came from.
    expect(prefilledRecordMatches(view)).toBe(true);
  });

  it("makes every produced value satisfy its own condition under the view matcher", () => {
    const conditions: ViewFilterConditionVO[] = [
      { fieldSlug: "status", operator: "contains", value: "opt_published" },
      { fieldSlug: "tags", operator: "equals", value: "opt_news" },
      { fieldSlug: "featured", operator: "is_true" },
      { fieldSlug: "words", operator: "equals", value: 7 },
      { fieldSlug: "title", operator: "equals", value: "MiXeD Case" },
    ];
    for (const condition of conditions) {
      const view = config([condition]);
      const [entry, ...rest] = deriveViewFilterPrefill(view, fields);
      expect(rest).toEqual([]);
      expect(entry, JSON.stringify(condition)).toBeDefined();
      expect(prefilledRecordMatches(view), JSON.stringify(condition)).toBe(true);
    }
  });

  it("resolves a choice named by its label when exactly one choice carries it", () => {
    expect(
      prefillMap(config([{ fieldSlug: "status", operator: "equals", value: "published" }])),
    ).toEqual({ status: "opt_published" });
    const twins = [
      {
        ...fields[1],
        options: {
          choices: [
            { id: "a", name: "Same" },
            { id: "b", name: "Same" },
          ],
        },
      } as BaseFieldVO,
    ];
    expect(
      deriveViewFilterPrefill(
        config([{ fieldSlug: "status", operator: "equals", value: "Same" }]),
        twins,
      ),
    ).toEqual([]);
    expect(
      prefillMap(config([{ fieldSlug: "status", operator: "equals", value: "Archived" }])),
    ).toEqual({});
  });

  it("inherits nothing from an OR of several conditions, but a lone OR condition still counts", () => {
    const or = config(
      [
        { fieldSlug: "status", operator: "equals", value: "opt_published" },
        { fieldSlug: "featured", operator: "is_true" },
      ],
      "or",
    );
    expect(deriveViewFilterPrefill(or, fields)).toEqual([]);
    expect(prefillMap(config([{ fieldSlug: "featured", operator: "is_true" }], "or"))).toEqual({
      featured: true,
    });
  });

  it("skips negations, empty checks and free-text contains", () => {
    const view = config([
      { fieldSlug: "featured", operator: "is_false" },
      { fieldSlug: "status", operator: "not_empty" },
      { fieldSlug: "tags", operator: "is_empty" },
      { fieldSlug: "title", operator: "contains", value: "launch" },
      { fieldSlug: "contact", operator: "equals", value: "   " },
    ]);
    expect(deriveViewFilterPrefill(view, fields)).toEqual([]);
  });

  it("skips nested groups but keeps the root conditions beside them", () => {
    const view = config([
      {
        conjunction: "and",
        conditions: [{ fieldSlug: "tags", operator: "contains", value: "opt_ai" }],
      },
      { fieldSlug: "featured", operator: "is_true" },
    ]);
    expect(prefillMap(view)).toEqual({ featured: true });
  });

  it("skips computed, read-only, date, people, relation and long-form fields", () => {
    const view = config([
      { fieldSlug: "score", operator: "equals", value: "10" },
      { fieldSlug: "author-name", operator: "equals", value: "Ada" },
      { fieldSlug: "number", operator: "equals", value: "3" },
      { fieldSlug: "created-by", operator: "equals", value: "usr_1" },
      { fieldSlug: "summary", operator: "equals", value: "x" },
      { fieldSlug: "published-on", operator: "equals", value: "2026-12-21" },
      { fieldSlug: "owner", operator: "equals", value: "usr_1" },
      { fieldSlug: "related", operator: "not_empty" },
      { fieldSlug: "notes", operator: "equals", value: "long" },
    ]);
    expect(deriveViewFilterPrefill(view, fields)).toEqual([]);
  });

  it("skips a field that more than one condition names, even inside a nested group", () => {
    const view = config([
      { fieldSlug: "status", operator: "equals", value: "opt_published" },
      { fieldSlug: "status", operator: "contains", value: "opt_draft" },
      { fieldSlug: "featured", operator: "is_true" },
      { fieldSlug: "title", operator: "equals", value: "Launch" },
      {
        conjunction: "or",
        conditions: [{ fieldSlug: "title", operator: "contains", value: "Draft" }],
      },
    ]);
    expect(prefillMap(view)).toEqual({ featured: true });
  });

  it("drops a value the view matcher would not keep", () => {
    // A plain number stores 12, which compares as "12", never as "12.0".
    expect(
      deriveViewFilterPrefill(
        config([{ fieldSlug: "words", operator: "equals", value: "12.0" }]),
        fields,
      ),
    ).toEqual([]);
    expect(
      deriveViewFilterPrefill(
        config([{ fieldSlug: "words", operator: "equals", value: "twelve" }]),
        fields,
      ),
    ).toEqual([]);
  });

  it("follows the matcher's field resolution: a stale field id never binds to a reused slug", () => {
    expect(
      deriveViewFilterPrefill(
        config([
          { fieldSlug: "title", fieldId: "fld_deleted", operator: "equals", value: "Launch" },
          { fieldSlug: "gone", operator: "equals", value: "x" },
        ]),
        fields,
      ),
    ).toEqual([]);
  });

  it("returns nothing without a view or filters", () => {
    expect(deriveViewFilterPrefill(undefined, fields)).toEqual([]);
    expect(deriveViewFilterPrefill(config([]), fields)).toEqual([]);
  });
});
