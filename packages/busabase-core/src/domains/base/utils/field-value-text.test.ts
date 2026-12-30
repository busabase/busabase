import type { BaseFieldVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { fieldValueText } from "./field-value-text";
import { LIST_OMITTED_LONG_TEXT_VALUE } from "./list-payload-preview";

const field = (type: BaseFieldVO["type"], options: BaseFieldVO["options"] = {}) =>
  ({ id: "fld", slug: "f", name: "F", type, options, position: 0 }) as BaseFieldVO;

describe("fieldValueText", () => {
  it("names choices instead of their ids", () => {
    const options = { choices: [{ id: "opt_a", name: "Signed" }] } as BaseFieldVO["options"];
    expect(fieldValueText(field("select", options), "opt_a")).toBe("Signed");
    expect(fieldValueText(field("multiselect", options), ["opt_a", "New"])).toBe("Signed, New");
  });

  it("gives file names, never links or asset ids", () => {
    const text = fieldValueText(field("attachment"), [
      { fileName: "quote.pdf", assetId: "ast_1", url: "https://files.test/quote.pdf?sig=secret" },
    ]);
    expect(text).toBe("quote.pdf");
  });

  it("keeps people and linked records unnamed when they are not resolved", () => {
    expect(fieldValueText(field("member"), ["usr_1", "usr_2"])).toBe("(member), (member)");
    expect(fieldValueText(field("appUser"), "apu_1")).toBe("(app user)");
    expect(fieldValueText(field("relation"), ["rec_1", "rec_2"])).toBe("2 linked");
  });

  it("reads a lookup from its computed value only", () => {
    expect(fieldValueText(field("lookup"), "stale")).toBe("");
    const computedFields = { f: { status: "ready", value: ["Paris", "Rome"], sources: [] } };
    expect(fieldValueText(field("lookup"), null, { computedFields } as never)).toBe("Paris, Rome");
  });

  it("keeps falsy values and drops empty ones", () => {
    expect(fieldValueText(field("number"), 0)).toBe("0");
    expect(fieldValueText(field("checkbox"), false)).toBe("false");
    expect(fieldValueText(field("text"), null)).toBe("");
    expect(fieldValueText(field("longtext"), LIST_OMITTED_LONG_TEXT_VALUE)).toContain("long value");
  });
});
