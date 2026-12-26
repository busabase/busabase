import type { BaseFieldVO, ViewConfigVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { recordFindErrorKey, recordFindFieldChoices } from "./record-find-fields";

const field = (id: string, type: string, position: number) =>
  ({ id, slug: id, name: id, type, position, options: {} }) as unknown as BaseFieldVO;

describe("recordFindFieldChoices", () => {
  const fields = [
    field("notes", "longtext", 2),
    field("title", "text", 0),
    field("done", "checkbox", 1),
  ];

  it("lists searchable fields in Base order and leaves out the ones find cannot search", () => {
    expect(recordFindFieldChoices(fields).map((choice) => choice.field.id)).toEqual([
      "title",
      "notes",
    ]);
  });

  it("marks fields the view hides", () => {
    const view = { hiddenFieldSlugs: ["notes"] } as unknown as ViewConfigVO;
    const choices = recordFindFieldChoices(fields, view);
    expect(choices.find((choice) => choice.field.id === "notes")?.hidden).toBe(true);
    expect(choices.find((choice) => choice.field.id === "title")?.hidden).toBe(false);
  });
});

describe("recordFindErrorKey", () => {
  it("maps the server's reasons to the web's wording", () => {
    expect(recordFindErrorKey({ data: { reason: "unknown_find_field" } })).toBe("removed");
    expect(recordFindErrorKey({ data: { reason: "unsupported_find_relation_title" } })).toBe(
      "relationTitle",
    );
    expect(recordFindErrorKey(new Error("boom"))).toBeNull();
  });
});
