import type { BaseFieldVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { recordGroupsZhCN } from "~/i18n/record-groups";
import { summaryItems } from "./view-summary-text";

const amount = {
  id: "f1",
  slug: "amount",
  name: "合同金额",
  type: "number",
  options: { number: { format: "currency", currency: "CNY", locale: "zh-CN" } },
} as unknown as BaseFieldVO;
const done = {
  id: "f2",
  slug: "done",
  name: "已跟进",
  type: "checkbox",
  options: {},
} as BaseFieldVO;

describe("summaryItems", () => {
  it("names the field and the function, and formats money as the field does", () => {
    const items = summaryItems(
      [
        { field: amount, fn: "sum" },
        { field: done, fn: "percent_checked" },
      ],
      { count: 4, aggregates: { "sum:amount": 338000, "checked:done": 1 } },
      recordGroupsZhCN,
      "zh-CN",
    );
    expect(items?.map((item) => item.label)).toEqual(["合同金额 求和", "已跟进 勾选率"]);
    expect(items?.[0]?.value).toMatch(/^¥338,000/);
    expect(items?.[1]?.value).toBe("25%");
  });
  it("says nothing rather than zero when the aggregates are missing", () => {
    expect(
      summaryItems([{ field: amount, fn: "sum" }], { count: 4 }, recordGroupsZhCN, "zh-CN"),
    ).toBeNull();
  });
  it("shows a dash for a sum over no records", () => {
    expect(
      summaryItems([{ field: amount, fn: "sum" }], { count: 0 }, recordGroupsZhCN, "zh-CN")?.[0]
        ?.value,
    ).toBe("—");
  });
});
