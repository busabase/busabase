# busabase-cms-sdk

> **This is an npm SDK package, not a hosted system.** You install it into your own Next.js app —
> `"busabase-cms-sdk": "workspace:*"` inside this monorepo, or the published `busabase-cms-sdk` package
> from npm outside it — and call its functions from your own server code. It is not a standalone
> service, product, or thing you deploy on its own; it's a client library that talks to a Busabase
> workspace you already run or have access to.

Typed CMS adapters for the standard Busabase **Posts**, **Pages**, **Categories**, and **Tags**
Bases. The core API is framework-neutral; optional entry points add Next.js caching and safe
Fumadocs rendering.

```ts
import { createBusabaseCms } from "busabase-cms-sdk";

const cms = createBusabaseCms({
  config: {
    baseUrl: process.env.BUSABASE_BASE_URL,
    apiKey: process.env.BUSABASE_API_KEY,
    spaceId: process.env.BUSABASE_SPACE_ID,
  },
  folderId: process.env.BUSABASE_CMS_FOLDER_ID,
  lazyCreate: true,
  schemaProfile: "standard",
});

const posts = await cms.posts.list();
const postIndex = await cms.posts.listSummaries();
const page = await cms.pages.getByPath("/use-cases/automation");
const categories = await cms.categories.list();
const tag = await cms.tags.getBySlug("nextjs");
```

`cms.posts.listSummaries()` returns a `PostSummaryVO[]` for everything that lists Posts: Blog
cards, Category/Tag archives, sitemaps and AI content directories. It validates and paginates the
same published Posts as `posts.list()`, then removes `body` and `attachments` and reduces
`coverImage` to `{ url }`. A summary's `rawFields` holds only your own custom fields; the standard
ones are already typed on the object. Use `posts.getByPath()` for an article. No upstream
field-projection API is required: the projection happens before the SDK returns or caches the
result, not before the network read.

`createCachedBusabaseCms` caches summaries one source page (100 records) at a time, so the number
of published records no longer decides whether they fit Next's 2 MiB limit per cache entry. They
are cached separately from full Post lists and point reads, with the same tags and TTL.
`posts.listSummariesPage(position)` is the single-page read behind it. `posts.list()` still stores
one entry with every body: do not use it for a page or route that only lists Posts.

The Next adapter warns when a serialized summary entry reaches a conservative 1.9 MiB budget,
before Next's default 2 MiB limit. The estimate includes the escaped JSON cache body and counts
UTF-8 bytes. Logs contain only the content kind, record count, estimated size and budget; the
adapter continues returning complete records and preserves custom metadata. Only very large custom
metadata (about 20 KB per record) can still exceed the limit.

### Finding records the site would skip

`auditCmsRecords(records, { kind, helpers, siteUrl })` is pure: give it the records of a Posts or
Pages Base and it returns the published ones that would not appear on the site: `invalid-fields`,
`wrong-path` (the path is not the canonical one for its locale), `duplicate-path` (two published
records claim one URL, so one of them is hidden) and `other-site`.

### Writing records the site will show

`planCmsPublish(articles, { kind, helpers, siteUrl, fields, live, today })` is the writing side of the
same rules, also pure. An article gives `slug` and `locale` (a Page: `path` without the language, and
`locale`) plus its content; the plan holds the complete records to create or the changed fields to
update, with `path`, `schema-version` and by default `canonical-url`, `status` and `published-at`
filled in. `problems` lists everything that would make the site skip or hide an article, including an
address that is already taken: write nothing unless it is empty. Pass `revise: true` to change
existing articles, and the open Change Requests as `pending` to refuse a second change to the same one.
`cmsImageUrls(fields, siteUrl)` lists the pictures an article shows, for the caller to check they exist.

`folderId` is the preferred setup. The first read discovers direct child Bases and stores their
stable IDs in the Folder's `metadata.busabaseCms` namespace. Base display names and slugs may then
be renamed without breaking reads. With `lazyCreate: true`, missing Bases and fields are directly
materialized in Categories, Tags, Posts, Pages order; relation fields point to the resolved
taxonomy Base IDs. Existing extra fields are preserved. Incompatible field type, required state,
or critical options produce `BusabaseCmsSchemaDriftError` instead of a destructive conversion.
Provisioning first preflights every existing Base and field. If any existing schema drift is found,
it performs no Base, field, or metadata write; missing fields are applied only after that complete
read-only pass succeeds.

`schemaProfile` defaults to `standard`. Use `buda` for Buda's existing legacy contract: text cover
URLs, image-only attachments, required Page HTML and Hero JSON, and Buda-specific content fields.
Existing Buda Folders with the legacy optional Page body are explicitly accepted during adoption,
but newly created Buda Pages use the required body contract. The selected profile is stored beside
the Base IDs in `metadata.busabaseCms`; metadata from older versions without a profile is treated as
`standard`, and a later profile mismatch fails before any write. The Next.js cache namespace
includes both the Folder ID and profile.

Attachment validation is semantic rather than string-based. An explicit PNG/JPEG/WebP/SVG policy
is compatible with the standard `image/*` contract, and an existing policy may be stricter through
smaller file/count limits or fewer permitted MIME types. A broader policy still produces schema
drift. Likewise, an existing required field is compatible with an optional reader expectation, but
an optional field cannot satisfy a required provisioning contract outside the documented Buda Page
adoption exception. Relation targets and field types must still match exactly.

Schema bootstrap requires a write-capable API key and uses `autoMerge` for the already-approved
structure, leaving an `autoMerged` audit record without creating an approval task. This exception
applies only to schema bootstrap. Content creation and edits remain normal Busabase
ChangeRequests that require human review and merge.

Without `lazyCreate`, Folder mode never creates Bases or fields. It still writes the stable ID
mapping once when it adopts an existing standard four-Base structure, so Folder mode always needs
metadata write access; missing setup throws `BusabaseCmsSetupError`. Adoption only trusts standard
names, the Folder-derived slugs, or the legacy standard slugs, so an unrelated Base with similar
fields is never modified. A custom `source` may also provision lazily when it implements all
optional node, Base, field, and metadata methods; incomplete sources fail eagerly.

The legacy slug mode remains available when `folderId` is omitted. Its defaults are
`busabase-cms-posts`, `busabase-cms-pages`, `busabase-cms-categories`, and `busabase-cms-tags`;
override them through `baseSlugs` for an existing site-specific CMS such as Buda. Posts and Pages
must be canonical, active records whose `status` field is `published`; Categories and Tags only
need to be active. Invalid records are skipped with a warning by default; use
`invalidRecords: "throw"` for strict pipelines.

Relation columns are normalized from Busabase's single record id or record id array representation
into `categoryIds` and `tagIds`. Every VO also retains `rawFields` so an application adapter can
parse site-specific columns without widening the shared CMS contract.

The shared Page reader accepts the standard `template` values (`standard`, `landing`, `product`,
and `use-case`) as strings. The standard provisioning profile requires the field to match the live
Busabase CMS schema. The Buda profile omits it. The Buda adapter uses that profile when
`BUSABASE_CMS_FOLDER_ID` is configured; otherwise it keeps its four `buda-*` Base slugs. It parses
Buda-only fields such as `keywords`, legacy `meta-*` values, and structured landing-page sections
from `rawFields`.

## Next.js

```ts
import { createCachedBusabaseCms } from "busabase-cms-sdk/next";

export const cms = createCachedBusabaseCms({}, { revalidate: 300 });
```

## Fumadocs

```tsx
import { SafeMarkdown, getSafeMarkdownToc, sanitizeLandingPageHtml } from "busabase-cms-sdk/fumadocs";

const toc = await getSafeMarkdownToc(post.body, { demoteH1: true });
const body = await SafeMarkdown({ children: post.body, demoteH1: true });
const safeHtml = sanitizeLandingPageHtml(page.body);
```

Stored content is always treated as untrusted. `SafeMarkdown` does not execute MDX or pass raw HTML,
and Page HTML must be sanitized before rendering.

Rendered heading ids carry rehype-sanitize's `user-content-` prefix (DOM-clobbering protection).
`getSafeMarkdownToc` returns URLs for those real ids, and in-body links such as `[see](#setup)` and
GFM footnotes are rewritten to reach them, so the TOC, body links and footnotes all land.

When your template already renders the post title as the page `<h1>`, pass `demoteH1` to both:
a body `# Heading` renders as `<h2>` (same text and id) and its TOC entry reports depth 2. For local
MDX bodies, `withDemotedH1(defaultMdxComponents)` does the same (it reuses your `h2` component), and
`demoteTocH1(page.data.toc)` matches the TOC.

## Next.js integration layer

`busabase-cms-sdk/integration` is the batteries-included glue between this SDK and a Next.js app:
the `BUSABASE_CMS_*` env gate, the memoized cached client with a collision-proof cache key, the
Post / Page / taxonomy reads with degrade-safe fallbacks, cross-locale Post resolution, and Page
metadata generation. Bind it once per app.

```ts
import { createCmsIntegration } from "busabase-cms-sdk/integration";

export const cms = createCmsIntegration({
  appLabel: "ProductReady",           // only used in degrade-safe warning logs
  cacheNamespace: "productready",     // unique per app: cache key prefix + revalidateTag namespace
  supportedLocales: ["en", "zh-CN", "ja"],
  defaultLocale: "en",
  schemaProfile: "productready",
  baseSlugs: {
    posts: "productready-blog-posts",
    pages: "productready-landing-pages",
    categories: "productready-categories",
    tags: "productready-tags",
  },
});

// Reads degrade to bundled content instead of throwing; with the env vars unset they make no
// network attempt at all.
const posts = await cms.listBusabaseBlogPostSummariesOrFallback();
```

It reads `BUSABASE_CMS_BASE_URL`, `BUSABASE_CMS_API_KEY` and `BUSABASE_CMS_SPACE_ID` (all three
required — a partial configuration counts as "off"), plus the optional `BUSABASE_CMS_FOLDER_ID`
and the four `BUSABASE_CMS_{POSTS,PAGES,CATEGORIES,TAGS}_BASE_SLUG` per-deploy overrides.

`createCmsPostResolver` adds the "CMS Post → bundled MDX → English fallback" cascade for
`/blog/[...slug]` routes, and `createCmsPageHelpers` resolves a Page plus its metadata. Two
optional hooks cover app-specific Bases: `filterPage(page)` treats records another route owns as
missing (Busabase Cloud drops `/blog/...` records from its Pages Base), and
`resolveSeoFields(page)` picks the `<title>` / description fields (Buda prefers its own
`meta-title` / `meta-description`; the default is `defaultCmsPageSeoFields`). The Page
body sanitizer stays in `busabase-cms-sdk/fumadocs` (`getSanitizedCmsPageBody`) so that consumers of
`busabase-cms-sdk/integration` do not pull remark/rehype/sanitize-html into their bundle.

### Site index entries (`/llms.txt` and friends)

`cms.listCmsIndexEntriesOrFallback()` returns one locale's published, canonical Posts and Pages as
plain `{ canonicalPath, segments, title, description, publishedAt, updatedAt }` entries — records
whose `canonical-url` names another page, or whose path and `locale` field disagree, are left
out. It reads through the `*OrFallback` reads, so an unconfigured or unreachable CMS yields empty
lists. Rendering is left to the app. An app with its own client can apply the same rules to
records it already holds with `selectCmsIndexEntries(records, { parsePath })`.

### Page `<head>` metadata: one call per route

hreflang must list only the locales a piece of content **really** exists in — advertising
`hreflang="ja"` for a post that has no Japanese version (while its canonical points at the
English original) makes Google discard the whole cluster. The SDK owns that fact, so it hands a
route everything its `<head>` needs in one object, `CmsContentMetadataInput`:
`title`, `description`, `absoluteTitle` (an editor-authored `seo-title` is a complete title and
bypasses the app's title template), `path`, `lang` / `canonicalLang` / `contentLang`,
`availableLocales`, and an optional `coverImageUrl`.

```ts
const resolver = createCmsPostResolver({
  integration: cms,
  localSource: blogSource,          // fumadocs loader, for bundled MDX posts
  supportedLocales: ["en", "zh-CN", "ja"],
  defaultLocale: "en",              // detects fumadocs' fallbackLanguage copies
});

export async function generateMetadata({ params }) {
  const { lang, slug } = await params;
  const input = await resolver.resolvePostMetadataInput(lang, slug.join("/"));
  if (!input) return {};
  // The field names match a metadata helper's options, so the object spreads straight in.
  return myContentMetadataHelper({ ...input, type: "article" });
}
```

- `resolvePostMetadataInput(lang, slugPath, { localeFallback })` — resolves the post (same
  cascade and request cache as `resolvePostPage`) and probes its real locales. Pass
  `{ localeFallback: false }` for a route that 404s untranslated URLs instead of serving English.
- `buildCmsContentMetadataInput(...)` (root export) — the same object from content you resolved
  yourself, e.g. with an extra non-CMS source layered on top.
- Pages: `createCmsPageHelpers(...).generateCmsPageMetadata(page, lang)` is already the one call.
  The injected helper is typed `(options: CmsContentPageMetadataOptions) => …`, where
  `availableLocales` is always present, so it can be a helper that *requires* the locale set.
- Tag/Category archives: `getCmsTaxonomyLocales(allTaxonomies, taxonomy, supportedLocales)`.

### Structured data (JSON-LD): one call per route

Pages and Posts each get their JSON-LD nodes from one call, ready to stringify into
`<script type="application/ld+json">` tags:

- Pages: `createCmsPageHelpers({ jsonLdSite, ... }).buildCmsPageJsonLd(page, lang)` →
  `WebPage` + `BreadcrumbList` (+ `FAQPage` when the body really contains one).
- Posts: `createCmsPostResolver({ jsonLdSite, homeLabel, blogLabel, ... }).resolvePostJsonLd(lang, slugPath, { localeFallback })`
  → `BlogPosting` + a Home → Blog → Post `BreadcrumbList`. Same resolution and request cache as
  `resolvePostMetadataInput`, so pass it the same `localeFallback`. On a locale fallback the
  nodes describe the English original: `url` / `mainEntityOfPage` are its canonical URL and
  `inLanguage` is the body's language. Returns `[]` without a `jsonLdSite` or a post.
- `buildCmsPostJsonLd(site, input)` (root export) — the same nodes from values you resolved
  yourself. Optional fields with no real value (cover, dates, author, description) are omitted,
  never emitted empty; dates that do not parse are dropped.

`jsonLdSite.organizationId` should be the `@id` of the Organization node the app already renders
site-wide, so `publisher` references it; without one the publisher is inlined from `siteName`.

The sitemap-side builders (`buildCmsAlternateLanguages`, `buildCmsAlternates`) must produce the
same hreflang map as the app's `<head>` helper — if you keep both, test them against each other
with identical inputs (all locales, a subset, a single non-default locale, default only).
