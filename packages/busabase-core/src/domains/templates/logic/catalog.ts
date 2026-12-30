import "server-only";

import {
  parseTemplateRisk,
  type TemplateLocales,
  type TemplateVideo,
} from "busabase-contract/domains/package/template";
import {
  declaredVideos,
  parseTemplateLocales,
  parseTemplateVideos,
} from "busabase-contract/domains/templates/media";
import type { TemplateCardVO, TemplateCatalogVO } from "busabase-contract/domains/templates/types";
import { AGENT_BRAND } from "../../../agent-brand";

/**
 * The Template Center's catalog, fetched from the brand's template repository.
 *
 * Server-side because the browser cannot do it well: the file is cross-origin,
 * a per-user fetch shares no cache, and letting the page name the host would
 * make "which catalog do I trust" a client-side decision. Here it is one env
 * var an operator sets.
 *
 * Spec: `apps/busabase/content/spec/template-center.md` §6.4.
 */

/**
 * Default catalog.
 *
 * A repository of its own rather than a corner of `busabase/skills`: that one is
 * cloned to install two general-purpose skills, and a single template — an app's
 * whole source, its screenshots, its sample data — was already three quarters of
 * its tracked bytes. Templates there would make every skill install pay for
 * every template.
 */
const DEFAULT_CATALOG_URL = `https://raw.githubusercontent.com/${AGENT_BRAND.templatesRepository}/main/templates.json`;

/**
 * Cached for an hour.
 *
 * The catalog changes when someone merges a template, which is rare; a user
 * opening the gallery three times in a minute should not cost three round trips
 * to GitHub, and an operator behind a rate limit should not be able to exhaust
 * it by refreshing. The refresh button bypasses this, so nobody is ever stuck
 * with a stale answer they can see is stale.
 */
const CACHE_TTL_MS = 60 * 60 * 1000;

interface RawTemplate {
  subdir: string;
  name: string;
  displayName?: string;
  description: string;
  category: string;
  /** Untrusted — normalized through `parseTemplateRisk` before it reaches the VO. */
  risk?: string;
  tags?: string[];
  screenshots?: string[];
  video?: string;
  /**
   * Untrusted, and absent from every catalog built before the field existed —
   * normalized through `parseTemplateVideos`, which drops malformed entries
   * rather than throwing.
   */
  videos?: unknown;
  /**
   * Untrusted, and absent from every catalog built before the field existed —
   * normalized through `parseTemplateLocales`, which ignores anything malformed
   * rather than throwing.
   */
  locales?: unknown;
  agentPrompts?: string[];
  version?: string;
  author?: string;
  license?: string;
  stats: TemplateCardVO["stats"];
}

interface RawCatalog {
  format?: string;
  repo?: string;
  ref?: string;
  templates?: RawTemplate[];
}

let cache: { at: number; value: TemplateCatalogVO } | null = null;

const JSDELIVR_CDN_HOST = "cdn.jsdelivr.net";
const CATALOG_FETCH_TIMEOUT_MS = 5_000;

const envFlag = (value: string | undefined): boolean =>
  /^(?:1|true|yes)$/i.test(value?.trim() ?? "");

/**
 * jsDelivr mirrors the same public GitHub repository and is reachable from
 * mainland China, where raw.githubusercontent.com is commonly blocked. Derive
 * the mirror from the raw catalog URL so an operator-set repository (for
 * example `vikabase/templates`) gets its own mirror without a second setting.
 */
const jsDelivrMirrorUrl = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "raw.githubusercontent.com"
  ) {
    return undefined;
  }
  const [owner, repo, ref, ...rest] = parsed.pathname.split("/").filter(Boolean);
  if (!owner || !repo || !ref || rest.length === 0) return undefined;
  return `https://${JSDELIVR_CDN_HOST}/gh/${owner}/${repo}@${ref}/${rest.join("/")}`;
};

/**
 * Candidate catalog URLs, in the order they should be tried. The normal path
 * is GitHub; a failed fetch falls back to jsDelivr. Deployments in mainland
 * China can prefer the mirror first with BUSABASE_TEMPLATE_CATALOG_PREFER_MIRROR=1
 * to avoid waiting for the blocked GitHub timeout on a cold cache. Operators
 * can also add explicit comma-separated fallbacks with
 * BUSABASE_TEMPLATE_CATALOG_FALLBACK_URLS.
 */
const catalogUrls = (): string[] => {
  const primary = process.env.BUSABASE_TEMPLATE_CATALOG_URL?.trim() || DEFAULT_CATALOG_URL;
  const derivedMirror = jsDelivrMirrorUrl(primary);
  const explicitFallbacks = (process.env.BUSABASE_TEMPLATE_CATALOG_FALLBACK_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  const ordered =
    envFlag(process.env.BUSABASE_TEMPLATE_CATALOG_PREFER_MIRROR) && derivedMirror
      ? [derivedMirror, primary, ...explicitFallbacks]
      : [primary, ...explicitFallbacks, ...(derivedMirror ? [derivedMirror] : [])];
  return [...new Set(ordered)];
};

/** `owner/repo` → the tree URL a card links to, and the URL install is given. */
const githubUrls = (repo: string, ref: string, subdir: string) => {
  const base = `https://github.com/${repo}`;
  const path = subdir ? `/tree/${ref}/${subdir}` : `/tree/${ref}`;
  return { sourceUrl: `${base}${path}`, repoUrl: `${base}${path}` };
};

/**
 * How a fetched catalog's package-relative media paths become browser URLs.
 * GitHub needs two hosts because LFS clips live on the media host while
 * screenshots live on raw. A mirror serves files directly, and jsDelivr cannot
 * expand Git LFS pointers — pointing a <video> at the pointer would fail
 * silently, so that transport omits clips instead of emitting broken URLs.
 */
interface CatalogTransport {
  screenshotUrl: (repo: string, ref: string, subdir: string, file: string) => string;
  videoUrl: (repo: string, ref: string, subdir: string, file: string) => string | undefined;
}

const githubTransport: CatalogTransport = {
  /**
   * Screenshot paths are package-relative in the catalog; the browser needs URLs.
   *
   * Resolved here rather than in the client so a card cannot end up pointing at a
   * different ref than the one its button installs — they are derived from the
   * same two values, once.
   */
  screenshotUrl: (repo, ref, subdir, file) =>
    `https://raw.githubusercontent.com/${repo}/${ref}/${subdir ? `${subdir}/` : ""}${file}`,
  /**
   * Clips resolve against a DIFFERENT host than screenshots, and the difference
   * is not cosmetic.
   *
   * Demo clips are megabytes each, so the catalog repo tracks them with Git LFS —
   * otherwise every template install, which downloads a zip of the whole repo,
   * would carry every other template's video. `raw.githubusercontent.com` serves
   * the LFS *pointer file* as the response body for such a path:
   *
   *     version https://git-lfs.github.com/spec/v1
   *     oid sha256:…
   *
   * A <video> pointed there fails silently. `media.githubusercontent.com/media/…`
   * serves the real bytes. Screenshots are ordinary objects and must keep using
   * the raw host, so these stay two functions rather than one with a flag.
   */
  videoUrl: (repo, ref, subdir, file) =>
    `https://media.githubusercontent.com/media/${repo}/${ref}/${subdir ? `${subdir}/` : ""}${file}`,
};

const catalogDirectoryUrl = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
};

const mirrorTransport = (catalogUrl: string, videos: boolean): CatalogTransport => {
  const base = catalogDirectoryUrl(catalogUrl);
  const asset = (subdir: string, file: string): string =>
    `${base}${subdir ? `${subdir}/` : ""}${file}`;
  return {
    screenshotUrl: (_repo, _ref, subdir, file) => asset(subdir, file),
    videoUrl: videos ? (_repo, _ref, subdir, file) => asset(subdir, file) : () => undefined,
  };
};

const transportFor = (url: string): CatalogTransport => {
  const host = new URL(url).hostname.toLowerCase();
  if (host === "raw.githubusercontent.com") return githubTransport;
  if (host === JSDELIVR_CDN_HOST) return mirrorTransport(url, false);
  return mirrorTransport(url, true);
};

/**
 * Each locale's media, resolved exactly like the defaults: screenshots on the
 * raw host, the clip on the LFS media host. `undefined` when nothing usable is
 * declared, so a card from an old-shape catalog carries no `locales` key at all
 * and is identical to what this server produced before the field existed.
 */
const videoUrls = (
  videos: readonly TemplateVideo[],
  repo: string,
  ref: string,
  subdir: string,
  transport: CatalogTransport,
): TemplateVideo[] =>
  videos.flatMap((clip) => {
    const src = transport.videoUrl(repo, ref, subdir, clip.src);
    if (!src) return [];
    return [
      {
        ...clip,
        src,
        ...(clip.poster ? { poster: transport.screenshotUrl(repo, ref, subdir, clip.poster) } : {}),
      },
    ];
  });

const localeUrls = (
  raw: unknown,
  repo: string,
  ref: string,
  subdir: string,
  transport: CatalogTransport,
): TemplateLocales | undefined => {
  const locales = parseTemplateLocales(raw);
  if (!locales) return undefined;
  const resolved = Object.fromEntries(
    Object.entries(locales).flatMap(([locale, media]) => {
      const screenshots = media.screenshots?.map((file) =>
        transport.screenshotUrl(repo, ref, subdir, file),
      );
      const video = media.video ? transport.videoUrl(repo, ref, subdir, media.video) : undefined;
      const videos = media.videos
        ? videoUrls(media.videos, repo, ref, subdir, transport)
        : undefined;
      const entry = {
        ...(screenshots ? { screenshots } : {}),
        ...(video ? { video } : {}),
        ...(videos && videos.length > 0 ? { videos } : {}),
      };
      return Object.keys(entry).length > 0 ? [[locale, entry]] : [];
    }),
  );
  return Object.keys(resolved).length > 0 ? resolved : undefined;
};

const toCard = (
  raw: RawTemplate,
  repo: string,
  ref: string,
  transport: CatalogTransport,
): TemplateCardVO => {
  const { sourceUrl, repoUrl } = githubUrls(repo, ref, raw.subdir);
  const risk = parseTemplateRisk(raw.risk);
  const locales = localeUrls(raw.locales, repo, ref, raw.subdir, transport);
  // `video` is always the first clip (what an older client reads); `videos` is
  // there only when the template declared a list, so a single-clip card is
  // unchanged from what this server produced before the field existed.
  const clips = declaredVideos(raw.video, raw.videos);
  const videos = parseTemplateVideos(raw.videos);
  const resolvedClips = clips ? videoUrls(clips, repo, ref, raw.subdir, transport) : [];
  const resolvedVideos = videos ? videoUrls(videos, repo, ref, raw.subdir, transport) : undefined;
  return {
    id: `${repo}/${raw.subdir}`,
    name: raw.name,
    ...(raw.displayName ? { displayName: raw.displayName } : {}),
    description: raw.description,
    category: raw.category,
    ...(risk ? { risk } : {}),
    tags: raw.tags ?? [],
    screenshots: (raw.screenshots ?? []).map((file) =>
      transport.screenshotUrl(repo, ref, raw.subdir, file),
    ),
    ...(resolvedClips[0] ? { video: resolvedClips[0].src } : {}),
    ...(resolvedVideos && resolvedVideos.length > 0 ? { videos: resolvedVideos } : {}),
    ...(locales ? { locales } : {}),
    agentPrompts: raw.agentPrompts ?? [],
    ...(raw.version ? { version: raw.version } : {}),
    ...(raw.author ? { author: raw.author } : {}),
    ...(raw.license ? { license: raw.license } : {}),
    stats: raw.stats,
    install: { repoUrl, intoFolder: raw.name },
    sourceUrl,
  };
};

const empty = (error: string): TemplateCatalogVO => ({
  templates: [],
  repo: "",
  ref: "",
  error,
});

class CatalogFetchError extends Error {}

const fetchCatalog = async (url: string): Promise<RawCatalog> => {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    // Surfaced rather than swallowed: an empty gallery and an unreachable
    // catalog look identical to a user, and only one of them is actionable.
    throw new CatalogFetchError(
      `Could not reach the template catalog at ${url}: ${(error as Error).message}`,
    );
  }
  if (!response.ok) {
    throw new CatalogFetchError(`The template catalog at ${url} returned ${response.status}.`);
  }

  let raw: RawCatalog;
  try {
    raw = (await response.json()) as RawCatalog;
  } catch (error) {
    throw new CatalogFetchError(
      `The template catalog at ${url} is not valid JSON: ${(error as Error).message}`,
    );
  }

  if (typeof raw !== "object" || raw === null || !raw.repo || !Array.isArray(raw.templates)) {
    throw new CatalogFetchError(`The file at ${url} is not a Busabase template catalog.`);
  }
  return raw;
};

export const listTemplates = async (input?: { refresh?: boolean }): Promise<TemplateCatalogVO> => {
  if (!input?.refresh && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;

  const urls = catalogUrls();
  const errors: string[] = [];
  let loaded: { url: string; raw: RawCatalog } | undefined;
  for (const url of urls) {
    try {
      loaded = { url, raw: await fetchCatalog(url) };
      break;
    } catch (error) {
      if (!(error instanceof CatalogFetchError)) throw error;
      errors.push(error.message);
    }
  }
  if (!loaded) return empty(errors.join(" "));

  const { url, raw } = loaded;
  const repo = raw.repo as string;
  const ref = raw.ref || "main";
  const transport = transportFor(url);
  const value: TemplateCatalogVO = {
    repo,
    ref,
    templates: (raw.templates ?? []).map((entry) => toCard(entry, repo, ref, transport)),
  };
  cache = { at: Date.now(), value };
  return value;
};

/** Test seam: drop the cache so a test never inherits another test's answer. */
export const __resetTemplateCatalogCache = (): void => {
  cache = null;
};
