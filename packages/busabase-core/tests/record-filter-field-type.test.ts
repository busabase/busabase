import { describe, expect, it } from "vitest";
import { resolveRecordFilterFieldTypes } from "../src/domains/base/logic/record-filter-field-type";

const classmates = {
  fields: [
    { slug: "name", type: "text" },
    { slug: "bio", type: "longtext" },
    { slug: "verified", type: "checkbox" },
    { slug: "donation", type: "number" },
    { slug: "page", type: "html" },
    { slug: "class", type: "select" },
  ],
};

describe("resolveRecordFilterFieldTypes", () => {
  it("fills an omitted fieldType from the Base for text-like fields and checkboxes", () => {
    expect(
      resolveRecordFilterFieldTypes(
        [
          { fieldSlug: "name", operator: "contains", value: "Zhang" },
          { fieldSlug: "bio", operator: "contains", value: "AI" },
          { fieldSlug: "verified", operator: "is_true" },
        ],
        [classmates],
      ),
    ).toEqual([
      { fieldSlug: "name", fieldType: "text", operator: "contains", value: "Zhang" },
      { fieldSlug: "bio", fieldType: "longtext", operator: "contains", value: "AI" },
      { fieldSlug: "verified", fieldType: "checkbox", operator: "is_true" },
    ]);
  });

  it("keeps a caller-supplied fieldType as given, even when it differs from the schema", () => {
    const filter = { fieldSlug: "donation", fieldType: "text", operator: "contains", value: "12" };
    expect(resolveRecordFilterFieldTypes([filter], [classmates])).toEqual([filter]);
  });

  it("does not fill in types whose grid text differs from the stored text", () => {
    // number: the grid shows "$1,234.00", the projection stores "1234".
    for (const fieldSlug of ["donation", "page", "class"]) {
      const filter = { fieldSlug, operator: "contains", value: "1,234" };
      expect(resolveRecordFilterFieldTypes([filter], [classmates])).toEqual([filter]);
    }
  });

  it("leaves an unknown slug alone instead of failing", () => {
    const filter = { fieldSlug: "nickname", operator: "contains", value: "Z" };
    expect(resolveRecordFilterFieldTypes([filter], [classmates])).toEqual([filter]);
  });

  it("fills in across a space-wide listing only when every Base agrees on the type", () => {
    const people = { fields: [{ slug: "name", type: "text" }] };
    const products = { fields: [{ slug: "name", type: "select" }] };
    const filter = { fieldSlug: "name", operator: "contains", value: "Z" };
    expect(resolveRecordFilterFieldTypes([filter], [classmates, people])).toEqual([
      { ...filter, fieldType: "text" },
    ]);
    expect(resolveRecordFilterFieldTypes([filter], [classmates, products])).toEqual([filter]);
  });
});
