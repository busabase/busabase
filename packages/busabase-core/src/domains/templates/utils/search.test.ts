import { describe, expect, it } from "vitest";
import { filterTemplates, matchesTemplateSearch, templateSearchText } from "./search";

const crm = {
  name: "b2b-crm",
  displayName: { en: "B2B CRM", "zh-CN": "B2B客户管理" },
  description: { en: "Accounts, contacts and a deal pipeline", "zh-CN": "客户、联系人和商机" },
  category: "sales",
  tags: ["crm", "pipeline"],
};
const seo = {
  name: "busa-seo-evolve",
  displayName: { en: "Self-Improving SEO Agent", "zh-CN": "自我进化 SEO Agent" },
  description: "Weekly SEO loop",
  category: "growth",
  tags: ["seo"],
};

describe("template search", () => {
  it("matches any locale of the name and description", () => {
    expect(filterTemplates([crm, seo], "客户").map((t) => t.name)).toEqual(["b2b-crm"]);
    expect(filterTemplates([crm, seo], "self-improving").map((t) => t.name)).toEqual([
      "busa-seo-evolve",
    ]);
  });

  it("requires every word, in any order and case", () => {
    expect(filterTemplates([crm, seo], "PIPELINE sales").map((t) => t.name)).toEqual(["b2b-crm"]);
    expect(filterTemplates([crm, seo], "pipeline seo")).toEqual([]);
  });

  it("returns everything for a blank query", () => {
    expect(filterTemplates([crm, seo], "   ")).toHaveLength(2);
    expect(matchesTemplateSearch(templateSearchText(crm), "")).toBe(true);
  });
});
