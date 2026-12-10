import { isMarkdownPreferred, rewritePath } from "fumadocs-core/negotiation";

const { rewrite: rewriteDefault } = rewritePath("/docs{/*path}", "/llms.mdx/docs{/*path}");
const { rewrite: rewriteLocalized } = rewritePath(
  "/:lang/docs{/*path}",
  "/llms.mdx/:lang/docs{/*path}",
);

/**
 * Bind only public docs. These headers protect proxy-owned responses; next.config
 * also guards negotiated Markdown because Next can replace proxy cache headers on
 * prerendered pages. The renderer controls final HTML Vary dimensions. Explicit
 * .mdx routes keep their own success/error cache policy rather than forcing public caching.
 */
export const createDocsMarkdownRequests = (locales: readonly string[]) => {
  const docsPath = (pathname: string): string | false => {
    const source = pathname.endsWith(".mdx") ? pathname.slice(0, -4) : pathname;
    if (source === "/docs" || source.startsWith("/docs/")) return source;
    const locale = source.split("/")[1];
    return locales.includes(locale) && rewriteLocalized(source) ? source : false;
  };

  return {
    rewrite(request: Request): string | false {
      if (request.method !== "GET" && request.method !== "HEAD") return false;
      const pathname = new URL(request.url).pathname;
      const source = docsPath(pathname);
      if (!source || (!pathname.endsWith(".mdx") && !isMarkdownPreferred(request))) return false;
      return rewriteDefault(source) || rewriteLocalized(source);
    },
    applyCacheHeaders(request: Request, headers: Headers): void {
      const pathname = new URL(request.url).pathname;
      if (!docsPath(pathname)) return;
      const vary = headers.get("vary");
      if (
        vary?.trim() !== "*" &&
        !vary?.split(",").some((name) => name.trim().toLowerCase() === "accept")
      ) {
        headers.set("vary", vary ? `${vary}, Accept` : "Accept");
      }
      // HTML and Markdown share this URL. Explicit .mdx URLs have only one representation.
      if (!pathname.endsWith(".mdx") && isMarkdownPreferred(request)) {
        headers.set("cache-control", "private, no-store");
      }
    },
  };
};
