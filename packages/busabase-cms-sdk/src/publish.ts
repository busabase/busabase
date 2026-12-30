import { auditCmsRecords } from "./audit";
import type { CmsPathHelpers } from "./routing";
import { BUSABASE_CMS_SCHEMA_VERSION } from "./schema";
import type { BusabaseCmsField, BusabaseCmsRecord } from "./source";

/**
 * Turns what an author writes into the records to store, or says why it cannot.
 *
 * On 2026-12-23 a batch of 21 posts was stored with a hand-typed version ("1.0") and hand-typed
 * paths ("/en/blog/…"), and every one answered 404 while the CMS said "published". Both values follow
 * from the others, so here they are computed, and the result is checked with the rules the site
 * reads by. Pure: the caller reads the live records first and does the writing.
 */

/** Field values by slug. `slug` + `locale` identify a Post, `path` (no language) + `locale` a Page. */
export type CmsArticle = Record<string, unknown>;

export type CmsPublishField = Pick<BusabaseCmsField, "slug" | "type" | "required" | "options">;

/** A change someone already submitted and that has not been merged yet. */
export interface CmsPendingChange {
  changeRequestId: string;
  /** Set when it changes an existing record. */
  recordId?: string;
  /** Set when it stores a path. */
  path?: string;
}

export interface PlanCmsPublishOptions {
  kind: "post" | "page";
  helpers: CmsPathHelpers;
  /** The site's public origin. */
  siteUrl: string;
  /** The live fields of the Base being written. */
  fields: readonly CmsPublishField[];
  /** Every record of that Base. */
  live: readonly BusabaseCmsRecord[];
  pending?: readonly CmsPendingChange[];
  /** Allow changing an article that already exists. Only the given fields change. */
  revise?: boolean;
  /** `YYYY-MM-DD`, the date a new Post gets when it names none. */
  today: string;
}

export interface CmsPublishProblem {
  /** The article's address, or its position in the input when it has none. */
  article: string;
  message: string;
}

export interface CmsPublishPlan {
  creates: Array<{ path: string; fields: CmsArticle }>;
  updates: Array<{ path: string; recordId: string; fields: CmsArticle }>;
  /** Addresses that serve a page once the plan is written, unchanged articles included. */
  publishedPaths: string[];
  /** Write nothing unless this is empty. */
  problems: CmsPublishProblem[];
}

const SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const COMPUTED_TYPES = new Set(["updated_time", "created_time", "updated_by", "created_by"]);

const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

/** The address of an article, or why it has none. */
const addressOf = (
  article: CmsArticle,
  kind: "post" | "page",
  { buildPath, options }: CmsPathHelpers,
): { path: string } | { problem: string } => {
  const { locale, slug, path } = article;
  if (typeof locale !== "string" || !options.supportedLocales.includes(locale)) {
    return { problem: `locale must be one of ${options.supportedLocales.join(", ")}` };
  }
  let segments: string[];
  if (kind === "post") {
    if (path !== undefined) return { problem: "leave out path: it follows from slug and locale" };
    segments = ["blog", String(slug ?? "")];
  } else {
    if (typeof path !== "string" || !path.startsWith("/")) {
      return { problem: "path is required, without the language: /compare/a-vs-b" };
    }
    segments = path.slice(1).split("/");
    if (options.supportedLocales.some((item) => item.toLowerCase() === segments[0].toLowerCase())) {
      return { problem: `write path without the language "${segments[0]}": locale adds it` };
    }
    if (slug !== undefined && slug !== segments.at(-1)) {
      return { problem: "leave out slug: it is the last part of path" };
    }
  }
  const wrong = segments.find((segment) => !SEGMENT.test(segment));
  if (wrong !== undefined) {
    return { problem: `"${wrong}" is not a valid address part: use lowercase words and hyphens` };
  }
  const built = buildPath(locale, segments);
  return built ? { path: built } : { problem: "not an address this site serves" };
};

/** Structured values are stored as JSON text, the one form every reader of these fields accepts. */
const encodeField = (type: string | undefined, value: unknown): unknown =>
  type === "json" && isSet(value) && typeof value !== "string" ? JSON.stringify(value) : value;

/**
 * The images an article shows: its cover, then those in its Markdown or HTML body. Code samples are
 * skipped, since an image written there is text. The caller checks that each one exists.
 */
export const cmsImageUrls = (fields: CmsArticle, siteUrl: string): string[] => {
  const { "cover-image": cover, body } = fields;
  const attachment = Array.isArray(cover) ? cover[0] : cover;
  const prose = String(body ?? "")
    .replace(/^( *)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\2[`~]*[ \t]*$/gm, "")
    .replace(/<(pre|code)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/(`+)[^`][\s\S]*?\1/g, "");
  const found = [
    typeof attachment === "string" ? attachment : (attachment as { url?: unknown } | null)?.url,
    ...[...prose.matchAll(/!\[[^\]]*\]\(\s*<?([^\s)>]+)/g)].map((match) => match[1]),
    ...[...prose.matchAll(/<img\b[^>]*?\ssrc=["']([^"']+)["']/gi)].map((match) => match[1]),
  ];
  const urls = found
    .filter((url): url is string => typeof url === "string" && url !== "")
    .map((url) =>
      URL.canParse(url, siteUrl) ? new URL(url.replaceAll("&amp;", "&"), siteUrl) : url,
    )
    .filter((url) => typeof url === "string" || url.protocol.startsWith("http"));
  return [...new Set(urls.map(String))];
};

const fieldProblems = (
  article: CmsArticle,
  fields: ReadonlyMap<string, CmsPublishField>,
  kind: "post" | "page",
): string[] => {
  const problems: string[] = [];
  if (article["schema-version"] !== undefined) {
    problems.push("leave out schema-version: it is set automatically");
  }
  for (const [slug, value] of Object.entries(article)) {
    const { type, options } = fields.get(slug) ?? {};
    const choices = type === "select" ? (options?.choices ?? []).map((choice) => choice.id) : [];
    if (!type) problems.push(`the Base has no field "${slug}"`);
    else if (COMPUTED_TYPES.has(type)) problems.push(`leave out ${slug}: Busabase sets it`);
    else if (choices.length > 0 && isSet(value) && !choices.includes(String(value))) {
      problems.push(`${slug} must be one of ${choices.join(", ")}`);
    } else if (type === "json" && typeof value === "string" && value !== "") {
      try {
        JSON.parse(value);
      } catch {
        problems.push(`${slug} is not valid JSON`);
      }
    }
  }
  // The Page renderer reads HTML: Markdown would show as raw text.
  if (kind === "page" && isSet(article.body) && !/<[a-z]/i.test(String(article.body))) {
    problems.push("a Page body is HTML, and this one has no HTML tag");
  }
  return problems;
};

export const planCmsPublish = (
  articles: readonly CmsArticle[],
  { kind, helpers, siteUrl, fields, live, pending = [], revise, today }: PlanCmsPublishOptions,
): CmsPublishPlan => {
  const plan: CmsPublishPlan = { creates: [], updates: [], publishedPaths: [], problems: [] };
  const bySlug = new Map(fields.map((field) => [field.slug, field]));
  const active = live.filter((record) => record.status === "active");
  // The Base as it would be after the write, for the same audit that judges live records.
  const after = new Map(active.map((record) => [record.id, record]));
  const seen = new Set<string>();
  const report = (article: string, message: string) => plan.problems.push({ article, message });

  for (const [index, article] of articles.entries()) {
    const address = addressOf(article, kind, helpers);
    if ("problem" in address) {
      report(`#${index + 1} ${article.slug ?? article.path ?? ""}`.trim(), address.problem);
      continue;
    }
    const { path } = address;
    if (seen.has(path)) {
      report(path, "two articles in this file have this address");
      continue;
    }
    seen.add(path);
    for (const message of fieldProblems(article, bySlug, kind)) report(path, message);

    const owners = active.filter((record) => record.headCommit.payload.path === path);
    const [existing] = owners;
    const waiting = pending.find(
      (change) => change.path === path || owners.some((record) => record.id === change.recordId),
    );
    if (waiting) {
      report(
        path,
        `${waiting.changeRequestId} already changes this article: merge or close it first`,
      );
    }
    if (existing && !revise) {
      const { title } = existing.headCommit.payload;
      report(path, `already exists (${existing.id} "${title}"): revise it or choose another slug`);
      continue;
    }

    const given = Object.fromEntries(
      Object.entries(article).map(([slug, value]) => [
        slug,
        encodeField(bySlug.get(slug)?.type, value),
      ]),
    );
    const before = existing?.headCommit.payload ?? {
      status: "published",
      "canonical-url": `${siteUrl}${path}`,
      ...(kind === "post" ? { "published-at": today } : {}),
    };
    const stored: CmsArticle = {
      ...before,
      ...given,
      path,
      slug: path.split("/").at(-1),
      "schema-version": BUSABASE_CMS_SCHEMA_VERSION,
    };
    const id = existing?.id ?? `new ${path}`;
    after.set(id, {
      ...(existing ?? { id, status: "active", updatedAt: today }),
      headCommit: { ...existing?.headCommit, payload: stored },
    });
    if (stored.status === "published") plan.publishedPaths.push(path);

    if (!existing) {
      const missing = fields.filter(({ slug, required }) => required && !isSet(stored[slug]));
      if (missing.length > 0)
        report(path, `missing: ${missing.map(({ slug }) => slug).join(", ")}`);
      plan.creates.push({ path, fields: stored });
      continue;
    }
    const changed = Object.entries(stored).filter(
      ([slug, value]) => JSON.stringify(value) !== JSON.stringify(before[slug]),
    );
    if (changed.length > 0) {
      plan.updates.push({ path, recordId: existing.id, fields: Object.fromEntries(changed) });
    }
  }

  // Problems other articles already had are not this author's to fix.
  for (const problem of auditCmsRecords([...after.values()], { kind, helpers, siteUrl })) {
    if (seen.has(problem.path)) report(problem.path, problem.message);
  }
  return plan;
};
