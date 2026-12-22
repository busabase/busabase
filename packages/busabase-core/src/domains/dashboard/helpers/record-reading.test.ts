import type { BaseFieldVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { recordReadingGroups } from "./record-reading";

const field = (id: string, type: BaseFieldVO["type"], position: number): BaseFieldVO => ({
  id,
  baseId: "customers",
  name: id,
  type,
  position,
  options: {},
  required: false,
  slug: id,
});

const base = {
  fields: [
    field("title", "text", 0),
    field("amount", "number", 1),
    field("paid", "checkbox", 2),
    field("derived", "formula", 3),
    field("rate", "lookup", 4),
    field("flag", "lookup", 5),
    field("photos", "attachment", 6),
    field("memo", "text", 7),
    field("newField", "text", 8),
  ],
};

const ids = (fields: BaseFieldVO[]) => fields.map((field) => field.id);

describe("record reading groups", () => {
  it("uses a flat Base-ordered body by default, reserving the primary field for the title", () => {
    const { sections } = recordReadingGroups(base);
    expect(sections).toEqual([{ title: "", collapsed: false, fields: base.fields.slice(1) }]);
  });

  it("keeps pins, section order and remaining fields distinct after a schema change", () => {
    const { pinned, sections } = recordReadingGroups(base, {
      pinnedFieldIds: ["title", "amount", "photos", "deleted"],
      hideEmptyFields: false,
      sections: [
        { title: "Status", collapsed: true, fieldIds: ["flag", "paid", "amount"] },
        { title: "Notes", collapsed: false, fieldIds: ["memo", "missing"] },
      ],
    });
    expect(ids(pinned)).toEqual(["amount"]);
    expect(sections.map((section) => ids(section.fields))).toEqual([
      ["photos"],
      ["flag", "paid"],
      ["memo"],
      ["derived", "rate", "newField"],
    ]);
    expect(sections[1]?.collapsed).toBe(true);
    expect(sections[3]).toMatchObject({ title: "", collapsed: false });
  });

  it("accounts for 100 fields without dropping any blank, unlisted or newly added field", () => {
    const fields = Array.from({ length: 100 }, (_, i) => field(String(i), "number", i));
    const many = { fields };
    const custom = recordReadingGroups(many, {
      pinnedFieldIds: ["2", "30", "12", "28", "37", "41", "53", "67"],
      hideEmptyFields: true,
      sections: [{ title: "Review", collapsed: false, fieldIds: ["31", "3", "9"] }],
    });
    expect(ids(custom.pinned)).toEqual(["2", "30", "12", "28", "37", "41", "53", "67"]);
    expect(ids(custom.sections[0]?.fields ?? [])).toEqual(["31", "3", "9"]);
    expect(custom.sections[1]?.fields).toHaveLength(88);
    expect(
      new Set([...custom.pinned, ...custom.sections.flatMap((section) => section.fields)]),
    ).toEqual(new Set(fields.slice(1)));
  });
});
