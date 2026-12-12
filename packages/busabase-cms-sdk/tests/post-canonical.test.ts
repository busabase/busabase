import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("react", () => ({ cache: <T>(fn: T) => fn }));

import { createCmsPostResolver } from "../src/integration/posts";
import { resolveCmsPostCanonicalUrl } from "../src/metadata";
import { createCmsPathHelpers } from "../src/routing";
import type { PostVO } from "../src/types";

const baseUrl = "https://busabase.com";
const locales = ["en", "zh-CN", "ja"];
const paths = createCmsPathHelpers({ supportedLocales: locales, defaultLocale: "en" });
const post = (locale: string, canonicalUrl: string | null = null): PostVO =>
  ({
    path: paths.buildPath(locale, ["blog", "example"]),
    locale,
    title: `Title ${locale}`,
    description: `Description ${locale}`,
    canonicalUrl,
    seoTitle: null,
    seoDescription: null,
    coverImage: null,
    author: null,
    publishedAt: null,
    updatedAt: "2026-12-09T00:00:00.000Z",
  }) as PostVO;

const resolverFor = (posts: PostVO[], respectCmsCanonicalUrl?: boolean) =>
  createCmsPostResolver({
    integration: {
      buildCmsPath: paths.buildPath,
      parseCmsPath: paths.parsePath,
      isCmsContentForLocale: paths.isForLocale,
      getBusabaseBlogPostByPathOrFallback: async (path) =>
        posts.find((candidate) => candidate.path === path) ?? null,
    },
    localSource: { getPage: (): { data: { title: string } } | undefined => undefined },
    supportedLocales: locales,
    defaultLocale: "en",
    respectCmsCanonicalUrl,
    jsonLdSite: { baseUrl, siteName: "Busabase" },
  });

const assertSchema = (nodes: Array<Record<string, unknown>>, url: string, locale: string) => {
  const article = nodes.find((node) => node["@type"] === "BlogPosting");
  expect(article).toMatchObject({
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    inLanguage: locale,
  });
  const trail = nodes.find((node) => node["@type"] === "BreadcrumbList");
  expect((trail?.itemListElement as Array<{ item: string }>).at(-1)?.item).toBe(url);
};

describe("opt-in CMS Post canonical ownership", () => {
  it.each(["你好", "agent memory"])(
    "keeps self-canonical translated Posts in the language cluster for %s",
    async (slug) => {
      const posts = ["en", "zh-CN"].map((locale) => {
        const path = paths.buildPath(locale, ["blog", slug]);
        return { ...post(locale), path, canonicalUrl: `${baseUrl}${path}` } as PostVO;
      });
      const resolver = resolverFor(posts, true);
      expect((await resolver.resolvePostMetadataInput("en", slug))?.availableLocales).toEqual([
        "en",
        "zh-CN",
      ]);
      expect((await resolver.resolvePostMetadataInput("zh-CN", slug))?.availableLocales).toEqual([
        "en",
        "zh-CN",
      ]);
      const canonical = new URL(`${baseUrl}${posts[1].path}`).href;
      assertSchema(await resolver.resolvePostJsonLd("zh-CN", slug), canonical, "zh-CN");
    },
  );

  it("leaves default integrations' metadata, locale probes and JSON-LD unchanged", async () => {
    const resolver = resolverFor([post("en"), post("zh-CN", `${baseUrl}/blog/example`)]);
    const input = await resolver.resolvePostMetadataInput("zh-CN", "example");
    expect(input).not.toHaveProperty("canonicalUrl");
    expect(input?.availableLocales).toEqual(["en", "zh-CN"]);
    assertSchema(
      await resolver.resolvePostJsonLd("zh-CN", "example"),
      `${baseUrl}/zh-CN/blog/example`,
      "zh-CN",
    );
  });

  it("keeps a real self-canonical translation and its locale siblings", async () => {
    const canonicalUrl = `${baseUrl}/zh-CN/blog/example/?from=editor#top`;
    const resolver = resolverFor([post("en"), post("zh-CN", canonicalUrl)], true);
    expect(await resolver.resolvePostMetadataInput("zh-CN", "example")).toMatchObject({
      canonicalUrl,
      contentLang: "zh-CN",
      canonicalLang: "zh-CN",
      availableLocales: ["en", "zh-CN"],
    });
    assertSchema(await resolver.resolvePostJsonLd("zh-CN", "example"), canonicalUrl, "zh-CN");
  });

  it("honors an alias canonical in metadata and schema while preserving the body language", async () => {
    const canonicalUrl = "https://external.example/original";
    const resolver = resolverFor([post("en"), post("zh-CN", canonicalUrl)], true);
    expect(await resolver.resolvePostMetadataInput("zh-CN", "example")).toMatchObject({
      canonicalUrl,
      contentLang: "zh-CN",
    });
    assertSchema(await resolver.resolvePostJsonLd("zh-CN", "example"), canonicalUrl, "zh-CN");
    // An owner must not advertise the translated alias as its reciprocal sibling.
    expect((await resolver.resolvePostMetadataInput("en", "example"))?.availableLocales).toEqual([
      "en",
    ]);
  });

  it("does not resurrect an alias through the local file shadowed by its CMS record", async () => {
    const resolver = resolverFor([], true);
    const locales = await resolver.getAvailablePostLocalesWithDependencies("example", "en", {
      getCmsPost: async (locale) =>
        locale === "zh-CN" ? post("zh-CN", `${baseUrl}/blog/example`) : null,
      getLocalPost: (locale) =>
        locale === "zh-CN" ? { data: { title: "Shadowed local translation" } } : undefined,
    });
    expect(locales).toEqual(["en"]);
  });

  it("leaves local MDX fallback metadata and schema at its actual English URL", async () => {
    const resolver = resolverFor([], true);
    const dependencies = {
      getCmsPost: async () => null,
      getLocalPost: (locale: string) =>
        locale === "en" ? { data: { title: "Local original" } } : undefined,
    };
    const input = await resolver.resolvePostMetadataInputWithDependencies(
      "ja",
      "example",
      dependencies,
    );
    expect(input).toMatchObject({
      canonicalLang: "en",
      contentLang: "en",
      availableLocales: ["en"],
    });
    expect(input).not.toHaveProperty("canonicalUrl");
    assertSchema(
      await resolver.resolvePostJsonLdWithDependencies("ja", "example", dependencies),
      `${baseUrl}/blog/example`,
      "en",
    );
  });

  it.each([
    null,
    "",
    "  ",
    "not a URL",
    "ftp://example.com/other",
    "https://user:pass@example.com/other",
  ])("ignores an unsafe or malformed override consistently: %s", async (canonicalUrl) => {
    const resolver = resolverFor([post("en"), post("zh-CN", canonicalUrl)], true);
    expect(resolveCmsPostCanonicalUrl({ canonicalUrl })).toBeUndefined();
    const input = await resolver.resolvePostMetadataInput("zh-CN", "example");
    expect(input).not.toHaveProperty("canonicalUrl");
    expect(input?.availableLocales).toEqual(["en", "zh-CN"]);
    assertSchema(
      await resolver.resolvePostJsonLd("zh-CN", "example"),
      `${baseUrl}/zh-CN/blog/example`,
      "zh-CN",
    );
  });
});
