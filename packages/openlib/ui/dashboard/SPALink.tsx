"use client";

import type { LinkProps } from "wouter";
import { useLocation, useSearch, Link as WouterLink } from "wouter";
import { useAddDemoParam } from "./demo-client";

/**
 * Query params that name an overlay open on the current page rather than
 * app-wide context — Busabase's record dialog writes `?record=rec_…` so the
 * address can be copied and reopened. They describe this page only, so
 * following a link never carries them somewhere they would mean something else.
 * `fromView` belongs to the originating Base too; a same-record link must
 * name it explicitly instead of leaking it into another Base with the same view slug.
 */
export const PAGE_LOCAL_SEARCH_PARAMS: readonly string[] = ["record", "fromView"];

const TASK_SEARCH_PARAMS: readonly string[] = ["taskLayout", "taskWeek"];

/**
 * Merge the current page's query string into a same-app navigation `href`, so
 * any state carried only in the URL (a host app's active-workspace selector,
 * a filter, `?demo`/`?lang`, ...) survives an in-app click instead of being
 * silently dropped by a bare `href={`/inbox/${id}`}` — every `SPALink` click
 * is effectively a same-page transition, not a real navigation away from
 * whatever context the URL was carrying. `href`'s own explicit query params
 * (if any) win over the current page's for the same key; everything else
 * from the current page except `PAGE_LOCAL_SEARCH_PARAMS` is preserved as-is.
 */
export function mergeSearchIntoHref(href: string, currentSearch: string, currentPath = ""): string {
  if (!currentSearch) return href;
  // The place on the page comes last, or it would take the whole query for its name.
  const [address, hash] = href.split("#", 2);
  const [path, hrefQuery] = address.split("?");
  const merged = new URLSearchParams(currentSearch);
  // Record layouts belong to the open Base. Other dashboards use layout for
  // their persistent workspace mode, which must follow their own navigation.
  if (merged.has("record") || currentPath.startsWith("/base/")) merged.delete("layout");
  for (const key of PAGE_LOCAL_SEARCH_PARAMS) merged.delete(key);
  // How Busabase shows its tasks goes from one task page to the next, and no further.
  if (!/^\/tasks(\/|$)/.test(path)) for (const key of TASK_SEARCH_PARAMS) merged.delete(key);
  if (hrefQuery) {
    for (const [key, value] of new URLSearchParams(hrefQuery)) {
      merged.set(key, value);
    }
  }
  const mergedQuery = merged.toString();
  return `${path}${mergedQuery ? `?${mergedQuery}` : ""}${hash ? `#${hash}` : ""}`;
}

/**
 * SPALink - Wouter Link with Demo Mode integration
 *
 * A custom Link component for Wouter that:
 * - Preserves the current page's query string across in-app navigation (see
 *   `mergeSearchIntoHref` above) — this is the ONE place every dashboard link
 *   (sidebar nav tree, breadcrumbs, in-content links, and anything built on
 *   top of it) funnels through, so fixing it here covers call sites that
 *   build a raw href string well before it ever reaches a `<Link>`.
 * - Automatically appends the active `?demo` param in demo mode, preserving its
 *   value (`?demo=1`, or a named use-case like `?demo=blog`) — layered on top,
 *   after the search-string merge above.
 * - NProgress is handled globally by NProgressProvider
 *
 * Use this instead of wouter's Link in dashboard/SPA components.
 *
 * @example
 * ```tsx
 * // On /dashboard?space=abc, this will navigate to /tasks/123?space=abc
 * // (plus ?demo=1 on top of that, in demo mode)
 * <SPALink href="/tasks/123">View Task</SPALink>
 * ```
 */
export function SPALink({ href, ...props }: LinkProps & { href: string }) {
  const addDemoParam = useAddDemoParam();
  const currentSearch = useSearch();
  const [currentPath] = useLocation();
  const hrefWithSearch = mergeSearchIntoHref(href, currentSearch, currentPath);

  return <WouterLink href={addDemoParam(hrefWithSearch)} {...props} />;
}
