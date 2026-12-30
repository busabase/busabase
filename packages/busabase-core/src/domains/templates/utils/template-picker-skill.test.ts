import type { TemplateCatalogVO } from "busabase-contract/domains/templates/types";
import { describe, expect, it } from "vitest";
import {
  buildTemplatePickerMarkdown,
  buildTemplatePickerUrl,
  parseTemplatePickerSpace,
} from "./template-picker-skill";

const catalog = {
  repo: "busabase/templates",
  ref: "main",
  error: null,
  templates: [
    {
      id: "templates/busa-email",
      name: "busa-email",
      displayName: { en: "Email desk", "zh-CN": "邮件台" },
      description: "Drafts replies.\nWaits for you.",
      category: "Sales",
    },
  ],
} as unknown as TemplateCatalogVO;

describe("template picker", () => {
  it("pins the space only when there is one", () => {
    expect(buildTemplatePickerUrl("https://busabase.com/")).toBe(
      "https://busabase.com/templates.skill",
    );
    expect(buildTemplatePickerUrl("https://busabase.com", "org_1")).toBe(
      "https://busabase.com/templates.skill?space=org_1",
    );
    expect(parseTemplatePickerSpace("org_1; rm -rf")).toBeUndefined();
  });

  it("lists templates, asks before installing, and points at one address per template", () => {
    const text = buildTemplatePickerMarkdown({
      site: "https://busabase.com",
      spaceId: "org_1",
      catalog,
      templateAddress: (id) => `https://busabase.com/t/${id}.skill?space=org_1`,
    });
    expect(text).toContain("- `busa-email` **Email desk**: Drafts replies. Waits for you.");
    expect(text).toContain("**Wait for them to pick.**");
    expect(text).toContain("https://busabase.com/t/<id>.skill?space=org_1");
    expect(text).toContain("Install into space `org_1`");
  });

  it("spells the commands out where a template has no address of its own", () => {
    const text = buildTemplatePickerMarkdown({ site: "http://localhost:15419", catalog });
    expect(text).toContain(
      "npx skills add https://github.com/busabase/templates/tree/main/templates/<id>",
    );
    expect(text).toContain("http://localhost:15419/SETUP_SKILL.md");
  });

  it("does not present an unreadable catalog as an empty one", () => {
    expect(
      buildTemplatePickerMarkdown({
        site: "https://x.test",
        catalog: { ...catalog, templates: [] },
      }),
    ).toContain("cannot be read right now");
  });
});
