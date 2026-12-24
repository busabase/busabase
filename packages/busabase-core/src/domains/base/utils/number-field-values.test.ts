import { describe, expect, it } from "vitest";
import { coerceNumberFieldValues } from "./number-field-values";

const defs = [
  { slug: "version", type: "number" },
  { slug: "title", type: "text" },
];
const coerce = (version: unknown) => coerceNumberFieldValues({ version }, defs).version;

describe("coerceNumberFieldValues", () => {
  it.each([
    ["1.0", 1],
    [" 42 ", 42],
    ["-3.14", -3.14],
    ["1e3", 1000],
    ["0.000000000000001", 1e-15],
  ])("stores numeric text %j as the number %d", (text, value) => {
    expect(coerce(text)).toBe(value);
  });

  it("keeps digits a number cannot hold exactly", () => {
    expect(coerce("12345678901234567890")).toBe("12345678901234567890");
    expect(coerce("0.12345678901234567")).toBe("0.12345678901234567");
  });

  it.each(["", "  ", "abc", null, undefined, true, 7])("leaves %j for validation to judge", (v) => {
    expect(coerce(v)).toBe(v);
  });

  it("touches number fields only, and never the caller's object", () => {
    const input = { version: "1.0", title: "1.0", unknown: "2" };
    expect(coerceNumberFieldValues(input, defs)).toEqual({
      version: 1,
      title: "1.0",
      unknown: "2",
    });
    expect(input.version).toBe("1.0");
    const untouched = { title: "x" };
    expect(coerceNumberFieldValues(untouched, defs)).toBe(untouched);
  });
});
