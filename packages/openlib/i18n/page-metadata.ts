/**
 * Page-level metadata helpers: canonical URL + hreflang alternates for a single
 * locale+path, and a `generatePageMetadata` convenience factory built on top of
 * it.
 *
 * Next.js's `generateMetadata` merges results across nested layouts/pages by
 * REPLACING each top-level key wholesale, not deep-merging. In practice this
 * causes three distinct bugs that this module fixes at the source:
 *
 *   1. A page that returns Metadata with no `alternates` key at all still
 *      INHERITS the parent layout's `alternates.canonical` verbatim — typically
 *      the site root — so every child page (docs article, blog post, ...)
 *      would otherwise claim the homepage as its own canonical URL. The layout
 *      half of the fix is `FALLBACK_SELF_ALTERNATES`: a root layout must use it
 *      instead of naming a URL.
 *   2. A page that returns `alternates: { canonical }` without `languages`
 *      silently WIPES OUT the hreflang tags the parent layout set up (Next
 *      does not merge `languages` in from the parent).
 *   3. The same replace-don't-merge rule applies to `openGraph` and `twitter`:
 *      a page returning its own `openGraph` object DROPS the `siteName` (and
 *      `twitter.creator`, `twitter.site`, ...) the root layout established. The
 *      original version of this module guarded only against (1) and (2), so
 *      every page built through it shipped without an `og:site_name` — confirmed
 *      live on buda.im before this was fixed.
 *
 * `getPageAlternates` always returns a complete `{ canonical, languages }`
 * pair (every *available* locale + x-default) so pages can't fall into (1) or
 * (2). `generatePageMetadata` wraps it for the common case and re-asserts the
 * site-level OpenGraph/Twitter identity so pages can't fall into (3).
 *
 * ## hreflang must describe reality, not the app's locale list — two entry points
 *
 * Which locales a page exists in is a FACT about the page, and who owns that
 * fact decides which function a route calls:
 *
 *   - STATIC routes (home, pricing, legal, listing pages): the route itself is
 *     translated into every supported locale, so the app's locale list IS the
 *     fact. `generatePageMetadata` / `getPageAlternates` advertise all of them
 *     and refuse an `availableLocales` argument — passing one is a type error,
 *     which is the signal that the route is content and belongs below.
 *   - CONTENT routes (CMS Posts/Pages, tag/category archives, MDX posts): only
 *     the content source knows which locales exist. `generateContentPageMetadata`
 *     / `getContentPageAlternates` REQUIRE `availableLocales`, so forgetting it
 *     is a compile error instead of a silently wrong `<head>`.
 *
 * The split exists because the old single function DEFAULTED `availableLocales`
 * to every supported locale. Content routes forgot to pass it and nothing failed: a post that exists only in English advertised
 * `hreflang="ja"` for a URL whose canonical points back at the English original,
 * which makes Google discard the whole hreflang cluster (no matching return tag)
 * and wastes crawl budget on duplicates. Compute the set with busabase-cms-sdk
 * (`resolvePostMetadataInput`, `getAvailableCmsPageLocales`,
 * `getCmsTaxonomyLocales`) or, for MDX-only apps, `getLocalPostLocales`.
 *
 * ## canonicalLang vs contentLang vs lang
 *
 * They coincide on an ordinary page and diverge only on a locale fallback (a
 * request for an untranslated locale that is served the English original):
 *   - `lang`          — what the visitor asked for; picks the request URL.
 *   - `canonicalLang` — the locale of the page that actually exists; the
 *                       canonical URL must point there, not at the request URL.
 *   - `contentLang`   — the locale the rendered body really is; drives
 *                       `og:locale` so a share card is not mislabelled.
 *
 * Reuses `createCanonicalUrlHelpers` (./canonical-url.ts) rather than
 * recomputing locale-prefix logic. See that file for the layout-level
 * counterpart, and `./middleware.ts` for the i18n proxy/redirect helpers.
 */

import { createCanonicalUrlHelpers } from "./canonical-url";

/**
 * The `alternates` a ROOT LAYOUT sets as the fallback for every page beneath it.
 *
 * A layout cannot know which page renders under it, so it must never name a URL. Bug (1)
 * above was exactly that: layouts set `canonical: getLocalizedUrl(baseUrl, locale)` — the
 * HOME page's URL — plus an hreflang set for the home page, and every page that did not set
 * its own `alternates` (/about, /pricing, /brand, ...) inherited both. Those pages told
 * search engines they were duplicates of the homepage, and their share cards got the
 * homepage title too. The helpers above only protect pages that call them.
 *
 * `"./"` is resolved by Next against the URL being requested (using `metadataBase`), so a
 * page that sets nothing canonicalizes to itself, under the locale prefix it was requested
 * with. hreflang is deliberately absent: only the page knows which translations exist, so
 * it comes from `getPageAlternates` / `generatePageMetadata` / `generateContentPageMetadata`.
 * The home page is a page like any other and sets its own.
 *
 * Needs `metadataBase` in the same metadata (every app's root layout spreads it in).
 */
export const FALLBACK_SELF_ALTERNATES: { canonical: string } = { canonical: "./" };

/**
 * `translatedLocales` of a page whose body exists only in English: a hard-coded page, a legal text,
 * a hub that was never translated. A page with copy in several locales names its own set instead.
 */
export const ENGLISH_ONLY_LOCALES = ["en"] as const;

/**
 * Minimal shape of the subset of Next.js's `Metadata` type this module
 * returns. Deliberately not `import type { Metadata } from "next"` — that
 * would be a static type import of Next's ambient global declarations into
 * this package's single `tsc` compilation unit, which (confirmed) makes
 * `process.env.NODE_ENV` read-only project-wide and breaks unrelated test
 * files that reassign it (e.g. `storage/factory.test.ts`). See the `any`
 * convention already used for NextRequest/NextResponse in `./middleware.ts`
 * for the same reason (openlib is consumed by non-Next.js-typed contexts).
 */
export interface PageMetadata {
  /**
   * A bare string flows through the root layout's `title.template`; `{ absolute }`
   * bypasses it. See `absoluteTitle` on the options for when each is right.
   */
  title: string | { absolute: string };
  description: string;
  keywords?: string[];
  alternates: PageAlternates;
  openGraph: {
    title: string;
    description: string;
    type: "website" | "article";
    url: string;
    /** Present so a page-level `openGraph` cannot wipe the root layout's site name. */
    siteName?: string;
    locale?: string;
    alternateLocale?: string[];
    modifiedTime?: string;
    images: Array<{ url: string; width?: number; height?: number; alt: string }>;
  };
  twitter: {
    card: "summary_large_image";
    title: string;
    description: string;
    /** Present for the same replace-don't-merge reason as `openGraph.siteName`. */
    site?: string;
    creator?: string;
    images: string[];
  };
}

export interface PageAlternatesConfig<T extends string> {
  /** App's absolute base URL, e.g. "https://example.com" (no trailing slash) */
  baseUrl: string;
  /** Default locale whose URL prefix is hidden (e.g. 'en') */
  defaultLocale: T;
  /** Supported locales for this app */
  supportedLocales: readonly T[];
}

export interface PageAlternates {
  canonical: string;
  languages: Record<string, string>;
}

export interface PageUrlAndAlternates {
  /** Canonical URL for this locale+path (default locale prefix hidden) */
  url: string;
  /** Complete `alternates`: canonical + hreflang for every available locale + x-default */
  alternates: PageAlternates;
}

export interface PageAlternatesHelpers {
  /**
   * STATIC route: canonical URL + `alternates` advertising EVERY supported locale.
   * Use this directly when a statically-translated page assembles its own Metadata
   * shape (custom openGraph/twitter fields, extra keys like `keywords`/`authors`, a
   * page-specific OG image, etc.) instead of the full `generatePageMetadata`.
   *
   * Takes no `availableLocales` on purpose — for content whose locales vary per
   * item, use `getContentPageAlternates`. See the module doc.
   */
  getPageAlternates(locale: string, path?: string): PageUrlAndAlternates;
  /**
   * CONTENT route: same as `getPageAlternates`, but the hreflang set is exactly
   * `availableLocales` — the locales that really have this item. Required, so a
   * content route cannot fall back to "every locale" by forgetting it.
   */
  getContentPageAlternates(
    locale: string,
    path: string,
    availableLocales: readonly string[],
  ): PageUrlAndAlternates;
  /**
   * STATIC route translated into only SOME locales: the same locale-fallback facts as
   * `generateTranslatedPageMetadata`, for a page that assembles its own Metadata. Any other locale
   * gets the default-locale URL as its canonical, and hreflang is exactly `translatedLocales`.
   */
  getTranslatedPageAlternates(
    locale: string,
    path: string,
    translatedLocales: readonly string[],
  ): PageUrlAndAlternates;
}

/**
 * Strip a trailing slash so `/docs/` and `/docs` cannot produce two different
 * canonical URLs for one page. The root path stays `/`.
 *
 * This is not cosmetic: before it existed, the apps' docs catch-all route built
 * its path by interpolating the slug and emitted `…/docs/` for the index while
 * the page is actually served at `…/docs` — a self-inflicted duplicate, recorded
 * as a known issue when page-level canonicals first landed, fixed here.
 */
function normalizeMetadataPath(path: string): string {
  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  if (withLeadingSlash === "/") return "/";
  return withLeadingSlash.replace(/\/+$/, "") || "/";
}

/**
 * Do two URLs address the same page? Compares pathname only, so an editor-supplied
 * production canonical still matches the same page rendered on a preview or local
 * host. Trailing slashes are ignored for the same reason `normalizeMetadataPath` exists.
 */
function isSamePath(a: string, b: string): boolean {
  const pathOf = (value: string) => {
    try {
      return normalizeMetadataPath(new URL(value).pathname);
    } catch {
      // Not absolute — treat it as a bare path.
      return normalizeMetadataPath(value);
    }
  };
  return pathOf(a) === pathOf(b);
}

/**
 * OpenGraph wants an `en_US`-style locale; our locale codes are BCP-47
 * (`en`, `zh-CN`). A region can't be derived from a bare language code, so an
 * app that cares (buda maps `ja` → `ja_JP`) passes `openGraphLocales`. Without
 * a mapping we only do the part that is unambiguous: `zh-CN` → `zh_CN`.
 */
function toOpenGraphLocale(
  locale: string,
  openGraphLocales?: Readonly<Record<string, string>>,
): string {
  return openGraphLocales?.[locale] ?? locale.replace(/-/g, "_");
}

/**
 * The locale whose body a request for `locale` is served on a partly translated static route.
 * Every other locale gets the default-locale body, so without it there is no page to canonicalize
 * to: a caller bug, which fails on the first render rather than shipping a wrong <head>.
 */
function resolveTranslatedLocale(
  locale: string,
  translatedLocales: readonly string[],
  defaultLocale: string,
): string {
  if (!translatedLocales.includes(defaultLocale)) {
    throw new Error(`translatedLocales must include the default locale "${defaultLocale}"`);
  }
  return translatedLocales.includes(locale) ? locale : defaultLocale;
}

/**
 * Create locale-aware canonical URL helpers bound to an app's base URL and locale config.
 */
export function createPageAlternatesHelpers<T extends string>(
  config: PageAlternatesConfig<T>,
): PageAlternatesHelpers {
  const { baseUrl, defaultLocale, supportedLocales } = config;
  const { getLocalizedUrl } = createCanonicalUrlHelpers({ defaultLocale, supportedLocales });

  function getContentPageAlternates(
    locale: string,
    path: string,
    availableLocales: readonly string[],
  ): PageUrlAndAlternates {
    const normalizedPath = normalizeMetadataPath(path);
    const url = getLocalizedUrl(baseUrl, locale, normalizedPath);
    const languages: Record<string, string> = {};
    for (const availableLocale of availableLocales) {
      languages[availableLocale] = getLocalizedUrl(baseUrl, availableLocale, normalizedPath);
    }
    // x-default names the fallback for unmatched languages, so it only makes sense
    // when the default locale is one of the versions that actually exists.
    if (availableLocales.includes(defaultLocale)) {
      languages["x-default"] = getLocalizedUrl(baseUrl, defaultLocale, normalizedPath);
    }

    return { url, alternates: { canonical: url, languages } };
  }

  // A static route exists in every supported locale — that list IS its available set.
  const getPageAlternates = (locale: string, path = ""): PageUrlAndAlternates =>
    getContentPageAlternates(locale, path, supportedLocales);

  const getTranslatedPageAlternates = (
    locale: string,
    path: string,
    translatedLocales: readonly string[],
  ): PageUrlAndAlternates =>
    getContentPageAlternates(
      resolveTranslatedLocale(locale, translatedLocales, defaultLocale),
      path,
      translatedLocales,
    );

  return { getPageAlternates, getContentPageAlternates, getTranslatedPageAlternates };
}

export interface PageMetadataConfig<T extends string> extends PageAlternatesConfig<T> {
  /** Default OG/Twitter image URL used when a page doesn't pass its own `imageUrl` */
  defaultImageUrl: string;
  /**
   * Site name for `og:site_name`. Set it — without it every page built here
   * silently drops the root layout's `og:site_name` (see bug 3 in the module doc).
   */
  siteName?: string;
  /** `twitter:site` handle, e.g. "@buda_agent". Same replace-don't-merge reason. */
  twitterSite?: string;
  /** `twitter:creator` handle. Same replace-don't-merge reason. */
  twitterCreator?: string;
  /** Locale → OpenGraph locale, e.g. `{ en: "en_US", ja: "ja_JP" }`. */
  openGraphLocales?: Readonly<Record<string, string>>;
  /**
   * Build a page-specific OG image URL from `imageText` (typically an `/og?text=`
   * route). Without it, `imageText` is ignored and `defaultImageUrl` is used.
   */
  buildImageTextUrl?: (text: string) => string;
  /**
   * The brand the app's `title.template` appends (e.g. "Buda" for `%s | Buda`). Next's template
   * cannot look at the title it decorates, so a title that already names the brand — "How Buda
   * works", an editor's "X | Buda" — would carry it twice. With this set, such a title is emitted
   * `{ absolute }`; every other title still flows through the template. See `brandedTitle`.
   */
  brandName?: string;
  /**
   * Optional identity parts the document title must carry for the REQUESTED locale.
   * The first nonempty entry is the primary name. Later entries may be additional
   * names or a localized full label beginning with that primary; its repeated
   * primary prefix is removed before computing which identity parts are missing.
   * The helper emits a complete `{ absolute }` title and appends only names it does
   * not already contain, so a locale-aware root template cannot duplicate a brand.
   * This affects no share-card fields and does not override `absoluteTitle: true`.
   * Omitted or empty lists retain the existing `brandName` / layout-template behavior.
   */
  titleBrandNames?: (locale: string) => readonly string[];
}

export interface GeneratePageMetadataOptions {
  title: string;
  description: string;
  path: string;
  /** The locale the visitor requested — picks the request URL. */
  lang: string;
  /**
   * The locale of the page that actually exists; the canonical URL points here.
   * Defaults to `lang`, and differs only on a locale fallback.
   */
  canonicalLang?: string;
  /**
   * The locale the rendered body really is; drives `og:locale`. Defaults to
   * `lang`, and differs only on a locale fallback.
   */
  contentLang?: string;
  /**
   * Not accepted here: `generatePageMetadata` is the STATIC-route entry point and
   * always advertises every supported locale. A route that knows its item exists
   * in only some locales is a content route — call `generateContentPageMetadata`,
   * where this field is required. (Typed `never` so passing it is a compile error
   * pointing at this comment, rather than being silently accepted.)
   */
  availableLocales?: never;
  /**
   * An explicit canonical URL that overrides the computed one — a CMS
   * `canonical-url` field, or a page deliberately consolidated onto another URL.
   *
   * hreflang is suppressed ONLY when this points at a different PATH than the
   * computed self-canonical, i.e. a genuine consolidation onto another page. An
   * hreflang cluster is valid only when each member's canonical points back at
   * itself, and we cannot know the alternates of a page we did not compute — a
   * guessed set is what makes Google discard the annotations outright.
   *
   * The path comparison deliberately ignores host and scheme. Editors fill this
   * field with the PRODUCTION URL, so a preview, staging, or local render would
   * otherwise see `https://buda.im/x` against `http://localhost:3040/x`, read a
   * self-canonical as a consolidation, and silently drop hreflang everywhere.
   * Caught exactly that way on a real page.
   */
  canonicalUrl?: string;
  type?: "website" | "article";
  imageUrl?: string;
  /** Page-specific OG image text, rendered through `buildImageTextUrl`. */
  imageText?: string;
  /**
   * Treat `title` as the COMPLETE document title and bypass the root layout's
   * `title.template`.
   *
   * A template like `%s | Buda` exists for pages that supply a fragment
   * ("Pricing" -> "Pricing | Buda"). A CMS `seo-title` is not a fragment: an
   * editor authored the whole title, brand included. Running it through the
   * template anyway is what produced the live
   * `Buda AI - GPT-6 Astra for Agent Workflows | Buda` — the brand twice, and a
   * `<title>` that no longer matched its own `og:title` (OpenGraph does not apply
   * the template). Stripping the duplicate with a regex would be guessing at the
   * editor's intent; honouring it verbatim is not.
   */
  absoluteTitle?: boolean;
  /** Page-specific keywords. Omit rather than inheriting an unrelated site-wide list. */
  keywords?: readonly string[];
  /**
   * ISO 8601 last-modified timestamp. Emitted only for `type: "article"` —
   * `og:modified_time` belongs to OpenGraph's article variant, and Next's own
   * `Metadata` type rejects it on a `website`. Landing pages express the same
   * fact through JSON-LD `dateModified` instead.
   */
  modifiedTime?: string;
}

/**
 * Options for a CONTENT route: the static options plus a REQUIRED `availableLocales`.
 * Structurally what busabase-cms-sdk's `resolvePostMetadataInput` returns (plus `type`),
 * so a CMS post route is `generateContentPageMetadata({ ...input, type: "article" })`.
 */
export interface GenerateContentPageMetadataOptions
  extends Omit<GeneratePageMetadataOptions, "availableLocales"> {
  /**
   * The locales that really have THIS item (its own CMS record or its own MDX
   * file — never a fumadocs fallback), in any order. Drives hreflang and
   * `og:locale:alternate`; `x-default` is added only when the default locale is
   * among them.
   */
  availableLocales: readonly string[];
  /**
   * The item's own cover image (a CMS `cover-image`, a local post's `image`). Used as
   * the OG/Twitter image when no explicit `imageUrl` is passed, so a route that spreads
   * busabase-cms-sdk's metadata input gets its post's cover on share cards without
   * having to remember to wire it up — which is how every app except one shipped
   * posts with covers that never reached a share card.
   */
  coverImageUrl?: string;
}

/**
 * Options for a STATIC route whose body is translated into only SOME locales.
 */
export interface GenerateTranslatedPageMetadataOptions
  extends Omit<GeneratePageMetadataOptions, "canonicalLang" | "contentLang" | "availableLocales"> {
  /**
   * The locales whose BODY really is translated — the page's own copy, not a UI shell around an
   * English body. Must include the default locale: it is the body every other locale is served.
   */
  translatedLocales: readonly string[];
}

/**
 * The part of a Next `Metadata` that `withSiteIdentity` reads and fills. Structural, for the reason
 * `PageMetadata` is: openlib does not import Next's types.
 */
export interface SiteIdentityCarrier {
  openGraph?: object | null;
  twitter?: object | null;
}

export interface PageMetadataHelpers extends PageAlternatesHelpers {
  /**
   * STATIC route: OpenGraph/Twitter/alternates metadata for a page translated into
   * every supported locale. Apps instantiate this once with their own config and
   * re-export it from `lib/metadata-helper.ts`.
   *
   * For CMS/MDX content use `generateContentPageMetadata` — see the module doc.
   */
  generatePageMetadata(options: GeneratePageMetadataOptions): PageMetadata;
  /**
   * The complete title for a page that builds its own metadata instead of calling the helpers:
   * `title` as-is when it already names `brandName`, otherwise `title | brandName`. Use it as
   * `title: { absolute: brandedTitle(x) }` and for the share-card titles, so the brand appears
   * once. Returns `title` unchanged when the app sets no `brandName`.
   */
  brandedTitle(title: string): string;
  /**
   * The `title` for a page that builds its own metadata and keeps the root layout's template: as
   * written when it already names the brand, otherwise left for the template to complete. For titles
   * people type (a Community question), which name the brand often and cannot be edited.
   */
  documentTitle(title: string, locale: string): PageMetadata["title"];
  /**
   * CONTENT route: identical output shape, but `availableLocales` is required so
   * the hreflang set can only come from the content source, never from a default.
   */
  generateContentPageMetadata(options: GenerateContentPageMetadataOptions): PageMetadata;
  /**
   * STATIC route translated into only SOME locales (a landing page with copy for five languages,
   * an English-only legal page): every other locale is served the default-locale body.
   *
   * That is a locale fallback, so the page canonicalizes to the default-locale URL, hreflang lists
   * exactly `translatedLocales`, and `og:locale` follows the body — the same facts
   * `canonicalLang` / `contentLang` / `availableLocales` carry, derived here from the one thing the
   * caller actually knows.
   */
  generateTranslatedPageMetadata(options: GenerateTranslatedPageMetadataOptions): PageMetadata;
  /**
   * A page that assembles its own Metadata (a docs route with a per-page share image, a
   * `type: "article"` with authors, a sign-in layout) returns its own `openGraph` and `twitter`
   * objects, and Next replaces the root layout's wholesale: `og:site_name`, `twitter:site` and
   * `twitter:creator` vanish. Pass the result through this and the site identity is filled in
   * wherever the page left it out. A value the page sets itself always wins, and a block the page
   * does not return is left alone, because Next then inherits the layout's complete one.
   *
   * It restores identity only. The title, image, `og:locale` and alternates stay the page's own.
   */
  withSiteIdentity<M extends SiteIdentityCarrier>(metadata: M): M;
  /**
   * Locale → OpenGraph locale (`zh-CN` → `zh_CN`), for pages that assemble their
   * own `openGraph` block instead of calling `generatePageMetadata`.
   */
  getOpenGraphLocale(locale: string): string;
  /**
   * Every OpenGraph locale except the page's own. Pass `availableLocales` for CMS
   * content, for the same reason hreflang needs it.
   */
  getOpenGraphAlternateLocales(locale: string, availableLocales?: readonly string[]): string[];
}

/**
 * Create a page-level `generatePageMetadata` (+ the lower-level
 * `getPageAlternates`) bound to an app's base URL, locale config, and default
 * OG image.
 */
export function createPageMetadataHelpers<T extends string>(
  config: PageMetadataConfig<T>,
): PageMetadataHelpers {
  const {
    defaultImageUrl,
    siteName,
    twitterSite,
    twitterCreator,
    openGraphLocales,
    buildImageTextUrl,
    brandName,
    titleBrandNames,
    ...alternatesConfig
  } = config;
  const { getPageAlternates, getContentPageAlternates, getTranslatedPageAlternates } =
    createPageAlternatesHelpers(alternatesConfig);

  const getOpenGraphLocale = (locale: string) => toOpenGraphLocale(locale, openGraphLocales);

  // Bounded by Latin letters and digits only: "Budapest" is not the brand "Buda", but CJK text runs
  // straight into it ("为什么做Buda") and that is.
  const brandPattern = brandName
    ? new RegExp(
        `(^|[^A-Za-z0-9])${brandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9])`,
      )
    : null;
  const namesBrand = (title: string) => brandPattern?.test(title) ?? false;
  const brandedTitle = (title: string) =>
    !brandName || namesBrand(title) ? title : `${title} | ${brandName}`;

  const documentTitle = (
    title: string,
    locale: string,
    absolute = false,
  ): PageMetadata["title"] => {
    if (absolute) return { absolute: title };
    if (!titleBrandNames) return namesBrand(title) ? { absolute: title } : title;

    const configured = titleBrandNames(locale)
      .map((name) => name.trim())
      .filter(Boolean);
    if (!configured.length) return namesBrand(title) ? { absolute: title } : title;
    const literalPrimary = configured[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const primaryEnd = /[A-Za-z0-9]$/.test(configured[0]) ? "(?=$|[^A-Za-z0-9])" : "";
    const primaryPrefix = new RegExp(`^${literalPrimary}${primaryEnd}`, "i");
    const seen = new Set<string>();
    const missing = configured
      .map((name, index) => (index ? name.replace(primaryPrefix, "").trim() : name))
      .filter((name) => {
        if (!name || seen.has(name.toLowerCase())) return false;
        seen.add(name.toLowerCase());
        // A Latin word must end at a boundary (Buda ≠ Budapest). CJK names can run
        // straight into surrounding copy, including another brand: Busabase布沙知识仓.
        const start = /^[A-Za-z0-9]/.test(name) ? "(^|[^A-Za-z0-9])" : "";
        const end = /[A-Za-z0-9]$/.test(name) ? "($|[^A-Za-z0-9])" : "";
        const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return !new RegExp(`${start}${literal}${end}`, "i").test(title);
      });
    return { absolute: missing.length ? `${title} | ${missing.join(" ")}` : title };
  };

  const getOpenGraphAlternateLocales = (
    locale: string,
    availableLocales: readonly string[] = alternatesConfig.supportedLocales,
  ) =>
    availableLocales
      .filter((candidate) => candidate !== locale)
      .map((candidate) => toOpenGraphLocale(candidate, openGraphLocales));

  function generateContentPageMetadata({
    title,
    description,
    path,
    lang,
    canonicalLang = lang,
    contentLang = lang,
    availableLocales,
    canonicalUrl,
    type = "website",
    imageUrl,
    coverImageUrl,
    imageText,
    absoluteTitle = false,
    keywords,
    modifiedTime,
  }: GenerateContentPageMetadataOptions): PageMetadata {
    // The canonical URL follows the page that exists, not the URL that was requested;
    // the hreflang set stays keyed on the same path so every alternate agrees.
    const computed = getContentPageAlternates(canonicalLang, path, availableLocales);
    const url = canonicalUrl ?? computed.url;
    const consolidatedElsewhere = Boolean(canonicalUrl) && !isSamePath(url, computed.url);
    const alternates: PageAlternates = consolidatedElsewhere
      ? { canonical: url, languages: {} }
      : { canonical: url, languages: computed.alternates.languages };
    const ownImage = imageUrl ?? coverImageUrl;
    const image =
      ownImage ?? (imageText && buildImageTextUrl ? buildImageTextUrl(imageText) : defaultImageUrl);
    const alternateLocale = getOpenGraphAlternateLocales(contentLang, availableLocales);

    return {
      // og:title / twitter:title always stay the bare string — the template is a
      // document-title concern and must not leak into share cards.
      title: documentTitle(title, lang, absoluteTitle),
      description,
      ...(keywords?.length ? { keywords: [...keywords] } : {}),
      alternates,
      openGraph: {
        title,
        description,
        type,
        url,
        ...(siteName ? { siteName } : {}),
        locale: toOpenGraphLocale(contentLang, openGraphLocales),
        ...(alternateLocale.length ? { alternateLocale } : {}),
        ...(modifiedTime && type === "article" ? { modifiedTime } : {}),
        // 1200x630 is true only of the images generated here (the site default and
        // `imageText` cards); an uploaded cover can be any size, and wrong declared
        // dimensions make some scrapers crop or reject it — so omit them there.
        images: [
          ownImage
            ? { url: image, alt: title }
            : { url: image, width: 1200, height: 630, alt: title },
        ],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        ...(twitterSite ? { site: twitterSite } : {}),
        ...(twitterCreator ? { creator: twitterCreator } : {}),
        images: [image],
      },
    };
  }

  // A static route exists in every supported locale — that list IS its available set.
  const generatePageMetadata = (options: GeneratePageMetadataOptions): PageMetadata =>
    generateContentPageMetadata({
      ...options,
      availableLocales: alternatesConfig.supportedLocales,
    });

  const generateTranslatedPageMetadata = ({
    translatedLocales,
    ...options
  }: GenerateTranslatedPageMetadataOptions): PageMetadata => {
    const contentLang = resolveTranslatedLocale(
      options.lang,
      translatedLocales,
      alternatesConfig.defaultLocale,
    );
    return generateContentPageMetadata({
      ...options,
      canonicalLang: contentLang,
      contentLang,
      availableLocales: translatedLocales,
    });
  };

  const withSiteIdentity = <M extends SiteIdentityCarrier>(metadata: M): M => {
    const { openGraph, twitter } = metadata;
    return {
      ...metadata,
      // The page's own keys come last, so what it states is never overwritten.
      ...(openGraph && siteName ? { openGraph: { siteName, ...openGraph } } : {}),
      ...(twitter && (twitterSite || twitterCreator)
        ? {
            twitter: {
              ...(twitterSite ? { site: twitterSite } : {}),
              ...(twitterCreator ? { creator: twitterCreator } : {}),
              ...twitter,
            },
          }
        : {}),
    };
  };

  return {
    getPageAlternates,
    getContentPageAlternates,
    getTranslatedPageAlternates,
    generatePageMetadata,
    generateContentPageMetadata,
    generateTranslatedPageMetadata,
    brandedTitle,
    documentTitle,
    withSiteIdentity,
    getOpenGraphLocale,
    getOpenGraphAlternateLocales,
  };
}
