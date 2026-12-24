import { describe, expect, it } from "vitest";
import { auditCmsRecords } from "../src/audit";
import { createCmsPathHelpers } from "../src/routing";
import type { BusabaseCmsRecord } from "../src/source";

const helpers = createCmsPathHelpers({ supportedLocales: ["en", "ja"], defaultLocale: "en" });
const record = (
  id: string,
  fields: Record<string, unknown> = {},
  status: "active" | "archived" = "active",
): BusabaseCmsRecord => ({
  id,
  status,
  updatedAt: "2026-12-24T00:00:00.000Z",
  headCommit: {
    payload: {
      path: "/blog/demo",
      slug: "demo",
      locale: "en",
      status: "published",
      title: "Demo",
      body: "Body",
      "schema-version": 1,
      "canonical-url": "https://busabase.com/blog/demo",
      ...fields,
    },
  },
});
const audit = (records: BusabaseCmsRecord[], kind: "post" | "page" = "post") =>
  auditCmsRecords(records, { kind, helpers, siteUrl: "https://busabase.com" });
const kinds = (records: BusabaseCmsRecord[], kind?: "post" | "page") =>
  audit(records, kind).map((problem) => problem.kind);

describe("auditCmsRecords", () => {
  it("passes good records, drafts in progress, and archived copies", () => {
    expect(
      audit([
        record("en"),
        record("ja", { path: "/ja/blog/demo", locale: "ja", "canonical-url": undefined }),
        record("draft", { path: "/blog/next", status: "draft", body: "", "schema-version": "x" }),
        record("old", {}, "archived"),
      ]),
    ).toEqual([]);
  });

  it("names the field the site would reject (the 21-post 404 of 2026-12-23)", () => {
    const [problem] = audit([record("bad", { "schema-version": "1.0" })]);
    expect(problem).toMatchObject({ kind: "invalid-fields", recordIds: ["bad"] });
    expect(problem.message).toContain("schema-version");
  });

  it("rejects a prefixed default locale, a foreign locale, and the wrong section", () => {
    expect(kinds([record("a", { path: "/en/blog/demo" })])).toEqual(["wrong-path"]);
    expect(kinds([record("a", { locale: "ja" })])).toEqual(["wrong-path"]);
    expect(kinds([record("a", { path: "/pricing-guide" })])).toEqual(["wrong-path"]);
    expect(kinds([record("a")], "page")).toEqual(["wrong-path"]);
  });

  it("reports a shared path once, even when the twin is only a draft", () => {
    expect(audit([record("new"), record("old")])).toMatchObject([
      { kind: "duplicate-path", recordIds: ["new", "old"], path: "/blog/demo" },
    ]);
    expect(kinds([record("new", { status: "draft" }), record("old")])).toEqual(["duplicate-path"]);
    expect(kinds([record("a", { status: "draft" }), record("b", { status: "draft" })])).toEqual([]);
  });

  it("reports content that declares another site", () => {
    expect(kinds([record("a", { "canonical-url": "https://buda.im/blog/demo" })])).toEqual([
      "other-site",
    ]);
  });
});
