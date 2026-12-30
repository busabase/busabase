import { describe, expect, it } from "vitest";
import { auditCmsRecords } from "../src/audit";
import {
  type CmsArticle,
  cmsImageUrls,
  type PlanCmsPublishOptions,
  planCmsPublish,
} from "../src/publish";
import { createCmsPathHelpers } from "../src/routing";
import { getBusabaseCmsBaseDefinition } from "../src/schema";
import type { BusabaseCmsRecord } from "../src/source";

const helpers = createCmsPathHelpers({
  supportedLocales: ["en", "zh-CN", "ja"],
  defaultLocale: "en",
});
const siteUrl = "https://busabase.com";
const post = (fields: CmsArticle = {}): CmsArticle => ({
  slug: "demo",
  locale: "en",
  title: "Demo",
  body: "Body",
  ...fields,
});
const page = (fields: CmsArticle = {}): CmsArticle => ({
  path: "/compare/a-vs-b",
  locale: "en",
  title: "A vs B",
  template: "landing",
  body: "<h1>A vs B</h1>",
  ...fields,
});
const stored = (id: string, fields: CmsArticle = {}): BusabaseCmsRecord => ({
  id,
  status: "active",
  updatedAt: "2026-12-01T00:00:00.000Z",
  headCommit: {
    payload: {
      path: "/blog/demo",
      slug: "demo",
      locale: "en",
      status: "published",
      title: "Live demo",
      body: "Live body",
      "published-at": "2026-12-01",
      "canonical-url": `${siteUrl}/blog/demo`,
      "schema-version": 1,
      ...fields,
    },
  },
});
const plan = (articles: CmsArticle[], options: Partial<PlanCmsPublishOptions> = {}) =>
  planCmsPublish(articles, {
    kind: "post",
    helpers,
    siteUrl,
    fields: [
      ...getBusabaseCmsBaseDefinition(options.kind === "page" ? "pages" : "posts").fields,
      { slug: "keywords", type: "json", required: false, options: {} },
    ],
    live: [],
    today: "2026-12-29",
    ...options,
  });
const messages = (articles: CmsArticle[], options?: Partial<PlanCmsPublishOptions>) =>
  plan(articles, options).problems.map(({ message }) => message);

describe("planCmsPublish: new articles", () => {
  it("computes the address, version, canonical, status and date", () => {
    const { creates, updates, publishedPaths, problems } = plan([
      post(),
      post({ locale: "zh-CN", title: "演示" }),
    ]);
    expect(problems).toEqual([]);
    expect(updates).toEqual([]);
    expect(publishedPaths).toEqual(["/blog/demo", "/zh-CN/blog/demo"]);
    expect(creates[1].fields).toEqual({
      slug: "demo",
      locale: "zh-CN",
      title: "演示",
      body: "Body",
      status: "published",
      path: "/zh-CN/blog/demo",
      "canonical-url": "https://busabase.com/zh-CN/blog/demo",
      "published-at": "2026-12-29",
      "schema-version": 1,
    });
  });

  it("builds a Page from its path and gives it no publication date", () => {
    const { creates, problems } = plan([page({ locale: "ja" })], { kind: "page" });
    expect(problems).toEqual([]);
    expect(creates[0].fields).toMatchObject({ path: "/ja/compare/a-vs-b", slug: "a-vs-b" });
    expect(creates[0].fields).not.toHaveProperty("published-at");
  });

  it("produces records the site accepts", () => {
    const records = plan([post(), post({ locale: "ja" })]).creates.map(({ fields }, index) => ({
      ...stored(String(index)),
      headCommit: { payload: fields },
    }));
    expect(auditCmsRecords(records, { kind: "post", helpers, siteUrl })).toEqual([]);
  });

  it("stores structured values as JSON text and keeps text as given", () => {
    const { creates } = plan([
      post({ keywords: ["a", "b"] }),
      post({ slug: "other", keywords: '["c"]' }),
    ]);
    expect(creates.map(({ fields }) => fields.keywords)).toEqual(['["a","b"]', '["c"]']);
  });

  it("keeps a draft out of the addresses to open", () => {
    expect(plan([post({ status: "draft" })])).toMatchObject({ problems: [], publishedPaths: [] });
  });
});

describe("planCmsPublish: what it refuses", () => {
  it("does not take the values that broke 21 posts on 2026-12-23", () => {
    expect(messages([post({ path: "/en/blog/demo" })])[0]).toContain("leave out path");
    expect(messages([post({ "schema-version": "1.0" })])[0]).toContain("leave out schema-version");
  });

  it.each([
    ["an unsupported locale", post({ locale: "pt" }), "locale must be one of en, zh-CN, ja"],
    ["no slug", post({ slug: undefined }), "not a valid address part"],
    ["a slug with capitals", post({ slug: "My Post" }), "not a valid address part"],
    ["an unknown field", post({ excerpt: "x" }), 'no field "excerpt"'],
    ["a computed field", post({ "updated-at": "2026-01-01" }), "Busabase sets it"],
    ["an unknown status", post({ status: "publish" }), "status must be one of draft"],
    ["broken JSON", post({ keywords: "[a" }), "keywords is not valid JSON"],
    ["a missing title", post({ title: "" }), "missing: title"],
    ["a cover that is not a URL", post({ "cover-image": "/assets/a.png" }), "cover-image"],
    ["another site's canonical", post({ "canonical-url": "https://buda.im/blog/x" }), "buda.im"],
  ])("refuses %s", (_name, article, message) => {
    expect(messages([article]).join("\n")).toContain(message);
  });

  it.each([
    ["a language in the path", page({ path: "/en/compare/a-vs-b" }), 'without the language "en"'],
    ["a slug that differs", page({ slug: "other" }), "leave out slug"],
    ["a Blog address", page({ path: "/blog/demo" }), "/blog/ is for Posts"],
    ["Markdown", page({ body: "# A vs B" }), "no HTML tag"],
  ])("refuses a Page with %s", (_name, article, message) => {
    expect(messages([article], { kind: "page" }).join("\n")).toContain(message);
  });

  it("refuses an address that is taken, whatever the state of its owner", () => {
    expect(messages([post()], { live: [stored("rec1")] })[0]).toContain("already exists (rec1");
    expect(messages([post()], { live: [stored("rec1", { status: "draft" })] })).toHaveLength(1);
    expect(messages([post(), post()])[0]).toContain("two articles in this file");
  });

  it("frees the address of an archived record", () => {
    expect(messages([post()], { live: [{ ...stored("rec1"), status: "archived" }] })).toEqual([]);
  });

  it("refuses while another change to the article waits for review", () => {
    const created = { changeRequestId: "crq1", path: "/blog/demo" };
    const updated = { changeRequestId: "crq2", recordId: "rec1" };
    expect(messages([post()], { pending: [created] })[0]).toContain("crq1");
    expect(
      messages([post()], { live: [stored("rec1")], pending: [updated], revise: true })[0],
    ).toContain("crq2");
    expect(messages([post({ slug: "other" })], { pending: [created, updated] })).toEqual([]);
  });

  it("ignores the problems other articles already have", () => {
    const live = [stored("old", { path: "/blog/old", slug: "old", "schema-version": "1.0" })];
    expect(messages([post()], { live })).toEqual([]);
  });
});

describe("planCmsPublish: revising", () => {
  const live = [stored("rec1")];
  const revise = (fields: CmsArticle, records = live) =>
    plan([{ slug: "demo", locale: "en", ...fields }], { live: records, revise: true });

  it("sends only what changes and keeps the original date", () => {
    expect(revise({ title: "New title", body: "Live body" })).toEqual({
      creates: [],
      updates: [{ path: "/blog/demo", recordId: "rec1", fields: { title: "New title" } }],
      publishedPaths: ["/blog/demo"],
      problems: [],
    });
  });

  it("writes nothing when nothing changed, and still names the page to open", () => {
    expect(revise({ title: "Live demo" })).toMatchObject({
      updates: [],
      publishedPaths: ["/blog/demo"],
    });
  });

  it("repairs a stored version, which an author cannot do", () => {
    const { updates, problems } = revise({}, [stored("rec1", { "schema-version": "1.0" })]);
    expect(problems).toEqual([]);
    expect(updates[0].fields).toEqual({ "schema-version": 1 });
  });

  it("refuses to pick one of two records that share the address", () => {
    const { problems } = revise({ title: "New" }, [stored("rec1"), stored("rec2")]);
    expect(problems[0].message).toContain("2 records share this path");
  });

  it("adds the languages an article does not have yet", () => {
    const { creates, updates } = plan([post(), post({ locale: "ja" })], { live, revise: true });
    expect(creates.map(({ path }) => path)).toEqual(["/ja/blog/demo"]);
    expect(updates.map(({ recordId }) => recordId)).toEqual(["rec1"]);
  });
});

describe("cmsImageUrls", () => {
  const images = (fields: CmsArticle) => cmsImageUrls(fields, siteUrl);

  it("reads the cover as an address or as an attachment", () => {
    expect(images({ "cover-image": "https://cdn.test/a.png" })).toEqual(["https://cdn.test/a.png"]);
    expect(images({ "cover-image": [{ id: "att1", url: "https://cdn.test/b.png" }] })).toEqual([
      "https://cdn.test/b.png",
    ]);
    expect(images({ "cover-image": "", body: "No picture" })).toEqual([]);
  });

  it("reads Markdown and HTML pictures once each, relative ones from the site", () => {
    const body = [
      '![One](https://cdn.test/1.png "Title") and ![](/images/2.png)',
      '<p><img alt="x" src="https://cdn.test/3.png?a=1&amp;b=2"></p>',
      "![Again](https://cdn.test/1.png)",
    ].join("\n\n");
    expect(images({ body })).toEqual([
      "https://cdn.test/1.png",
      "https://busabase.com/images/2.png",
      "https://cdn.test/3.png?a=1&b=2",
    ]);
  });

  it("leaves out images that are code samples or carry their own data", () => {
    const body = [
      "```md\n![x](https://example.com/fence.png)\n```",
      "~~~md\n![x](https://example.com/tilde.png)\n~~~",
      "Write `![x](https://example.com/inline.png)` to show one.",
      '<pre><img src="https://example.com/pre.png"></pre>',
      "![x](data:image/png;base64,AAAA)",
      "![real](https://cdn.test/real.png)",
    ].join("\n\n");
    expect(images({ body })).toEqual(["https://cdn.test/real.png"]);
  });
});
