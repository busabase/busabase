import type { BaseFieldVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { boardColumns, hasCardValue, moveTargets } from "./board-columns";

const field = (patch: Partial<BaseFieldVO>) =>
  ({ id: "f", slug: "f", name: "F", type: "text", options: {}, ...patch }) as BaseFieldVO;
const stage = field({
  type: "select",
  options: {
    choices: [
      { id: "talking", name: "沟通中", color: "#5E8C6A" },
      { id: "won", name: "已成交" },
    ],
  },
});

describe("boardColumns", () => {
  it("lists the choices in order, then the cards with no value", () => {
    expect(boardColumns(stage, "未分类").map(({ value, name }) => [value, name])).toEqual([
      ["talking", "沟通中"],
      ["won", "已成交"],
      [null, "未分类"],
    ]);
  });
  it("does not offer to empty a required field", () => {
    const columns = boardColumns(stage, "未分类");
    expect(moveTargets(columns, stage)).toHaveLength(3);
    expect(moveTargets(columns, { ...stage, required: true }).map((c) => c.value)).toEqual([
      "talking",
      "won",
    ]);
  });
});

describe("hasCardValue", () => {
  it("skips empty fields so a card stays short", () => {
    expect(hasCardValue(field({ type: "text" }), "")).toBe(false);
    expect(hasCardValue(field({ type: "attachment" }), [])).toBe(false);
    expect(hasCardValue(field({ type: "relation" }), [])).toBe(false);
    expect(hasCardValue(field({ type: "member" }), null)).toBe(false);
    expect(hasCardValue(stage, null)).toBe(false);
  });
  it("keeps fields that hold something, a zero included", () => {
    expect(hasCardValue(field({ type: "text" }), "青禾")).toBe(true);
    expect(hasCardValue(field({ type: "number" }), 0)).toBe(true);
    expect(hasCardValue(stage, "won")).toBe(true);
    expect(hasCardValue(field({ type: "lookup" }), undefined)).toBe(true);
  });
});
