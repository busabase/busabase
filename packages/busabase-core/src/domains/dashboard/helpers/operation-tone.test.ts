import { describe, expect, it } from "vitest";
import { operationMeta } from "./change-request";
import { getOperationPillClass } from "./operation-tone";

describe("getOperationPillClass", () => {
  it("gives every registered operation a borderless pill with a dark variant", () => {
    for (const [kind, meta] of Object.entries(operationMeta)) {
      const pill = getOperationPillClass(meta.tone);
      expect(pill, kind).toContain("border-transparent");
      expect(pill, kind).toMatch(/\bdark:bg-[a-z]+-400\/15\b/);
      expect(pill, kind).toMatch(/\bdark:text-[a-z]+-300\b/);
    }
  });

  it("keeps the operation's hue", () => {
    expect(getOperationPillClass("border-emerald-200 bg-emerald-50 text-emerald-800")).toContain(
      "text-emerald-800",
    );
  });

  it("falls back to the given tone for an unknown hue", () => {
    expect(getOperationPillClass("border-lime-200 bg-lime-50 text-lime-800")).toBe(
      "border-lime-200 bg-lime-50 text-lime-800",
    );
  });
});
