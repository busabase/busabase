import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { createDocsMarkdownRequests } from "./markdown-request";

const docs = createDocsMarkdownRequests(["en", "zh-CN", "ja"]);
const request = (path: string, accept: string, method = "GET", extra = {}) =>
  new NextRequest(`https://site.test${path}`, { method, headers: { accept, ...extra } });

describe("explicit Markdown document URLs", () => {
  it.each([
    "*/*",
    "text/html",
    "application/json",
    "text/markdown",
    "text/html;q=0.2,text/markdown;q=0.8",
  ])("strips the suffix before rewriting with Accept: %s", (accept) => {
    for (const locale of ["", "/en", "/zh-CN", "/ja"]) {
      const prefix = locale ? `/llms.mdx${locale}/docs` : "/llms.mdx/docs";
      expect(docs.rewrite(request(`${locale}/docs.mdx`, accept))).toBe(prefix);
      expect(docs.rewrite(request(`${locale}/docs/skills.mdx?source=agent`, accept))).toBe(
        `${prefix}/skills`,
      );
      expect(docs.rewrite(request(`${locale}/docs/skills.mdx`, accept, "HEAD"))).toBe(
        `${prefix}/skills`,
      );
    }
  });
});

describe("negotiated Markdown requests", () => {
  it.each([
    "text/markdown",
    "text/x-markdown",
    "text/plain",
    "text/html;q=0.2,text/markdown;q=0.8",
  ])("supports unprefixed and translated docs with %s", (accept) => {
    expect(docs.rewrite(request("/docs/skills", accept))).toBe("/llms.mdx/docs/skills");
    expect(docs.rewrite(request("/zh-CN/docs/skills", accept))).toBe("/llms.mdx/zh-CN/docs/skills");
  });

  it.each(["*/*", "text/html", "text/html;q=1,text/markdown;q=0.5", "text/markdown;q=0"])(
    "keeps genuine HTML navigation out of the Markdown handler with %s",
    (accept) => expect(docs.rewrite(request("/docs/skills", accept))).toBe(false),
  );

  it("does not claim unrelated routes, unsupported locales, or writes", () => {
    for (const path of [
      "/docs-other.mdx",
      "/api/docs.mdx",
      "/xx/docs/skills.mdx",
      "/blog/skills.mdx",
    ])
      expect(docs.rewrite(request(path, "text/markdown"))).toBe(false);
    expect(docs.rewrite(request("/docs/skills.mdx", "text/markdown", "POST"))).toBe(false);
  });
});

describe("documentation cache separation", () => {
  it("marks negotiated Markdown private and retains encoding and router Vary dimensions", () => {
    const headers = new Headers({
      vary: "Accept-Encoding, RSC, Next-Router-State-Tree",
      "cache-control": "s-maxage=3600",
    });
    docs.applyCacheHeaders(request("/zh-CN/docs/skills", "text/markdown"), headers);
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("vary")).toBe("Accept-Encoding, RSC, Next-Router-State-Tree, Accept");
    docs.applyCacheHeaders(request("/zh-CN/docs/skills", "text/markdown"), headers);
    expect(headers.get("vary")).toBe("Accept-Encoding, RSC, Next-Router-State-Tree, Accept");
  });

  it("keeps explicit Markdown and HTML caching, but declares their negotiation axis", () => {
    for (const [path, accept] of [
      ["/docs/skills.mdx", "text/markdown"],
      ["/docs/skills", "text/html"],
    ]) {
      const headers = new Headers({ "cache-control": "s-maxage=3600" });
      docs.applyCacheHeaders(request(path, accept), headers);
      expect(headers.get("cache-control")).toBe("s-maxage=3600");
      expect(headers.get("vary")).toBe("Accept");
    }
  });

  it("preserves existing no-store and Vary wildcard policies", () => {
    const headers = new Headers({ vary: "*", "cache-control": "private, no-store" });
    docs.applyCacheHeaders(request("/docs/skills", "text/html", "GET", { RSC: "1" }), headers);
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("vary")).toBe("*");
  });

  it("leaves non-document public-page policies unchanged", () => {
    const headers = new Headers({ vary: "Accept-Encoding", "cache-control": "s-maxage=3600" });
    docs.applyCacheHeaders(request("/pricing", "text/markdown"), headers);
    expect(headers.get("cache-control")).toBe("s-maxage=3600");
    expect(headers.get("vary")).toBe("Accept-Encoding");
  });
});
