"use client";

import type { NodeVO } from "busabase-contract/types";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { type BaseLocationHook, Router, useLocation, useRouter } from "wouter";
import {
  folderModeBase,
  folderModeInnerPath,
  folderModeOutgoingPath,
  isUnderFolderModeBase,
  parseFolderModeLocation,
} from "../utils/folder-mode-route";

/**
 * Folder mode, as far as routing goes: which folder the workbench is narrowed
 * to (from the `/f/<slug>` URL), and how to build links that leave or switch it.
 *
 * `folderSlug` is null in the ordinary whole-space view.
 */
export interface FolderModeRoute {
  folderSlug: string | null;
  /**
   * The host router's full base (e.g. `/dashboard/local`). Links that enter,
   * switch or leave folder mode are written as wouter absolute paths
   * (`~${outerBase}…`) so they resolve the same from inside and outside it.
   */
  outerBase: string;
}

const FolderModeRouteContext = createContext<FolderModeRoute | null>(null);

const WHOLE_SPACE: FolderModeRoute = { folderSlug: null, outerBase: "" };

/** The current folder mode route; the whole-space default outside any folder router. */
export const useFolderModeRoute = (): FolderModeRoute =>
  useContext(FolderModeRouteContext) ?? WHOLE_SPACE;

/** Absolute (wouter `~`) link into folder mode for `folderSlug`. */
export const folderModeEnterHref = (route: FolderModeRoute, folderSlug: string): string =>
  `~${route.outerBase}${folderModeBase(folderSlug)}`;

/** Absolute (wouter `~`) link to the same `innerPath` in the whole space. */
export const folderModeExitHref = (route: FolderModeRoute, innerPath = "/home"): string =>
  `~${route.outerBase}${innerPath}`;

const safeDecodePath = (path: string): string => {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

type RouterOptions = ReturnType<typeof useRouter>;

/**
 * Wraps the host's location hook so that, inside `/f/<slug>`:
 * - the folder's own URL (and `/home` under it) reads as `/folder/<slug>` — the
 *   folder page is the folder's home screen;
 * - navigating or linking to `/folder/<slug>` lands on `/f/<slug>` itself,
 *   and to another folder mode URL (`/f/<other>/…`) switches to that folder —
 *   see `folderModeOutgoingPath`.
 *
 * It calls the parent hook exactly once and adds no hooks of its own, so
 * swapping between this and the parent hook as the URL enters or leaves a
 * folder keeps React's hook order intact.
 */
const createFolderModeHook = (
  parent: RouterOptions,
  folderSlug: string,
): { hook: BaseLocationHook; hrefs: RouterOptions["hrefs"] } => {
  const focusBase = `${parent.base}${folderModeBase(folderSlug)}`;
  const toInner = (absolute: string): string => {
    const decoded = safeDecodePath(absolute);
    if (!isUnderFolderModeBase(decoded, focusBase)) return absolute;
    const rest = decoded.slice(focusBase.length).replace(/\/+$/, "") || "/";
    return `${focusBase}${folderModeInnerPath(rest, folderSlug)}`;
  };
  const toOuter = (absolute: string): string =>
    folderModeOutgoingPath(absolute, parent.base, folderSlug);
  const hook: BaseLocationHook = (router) => {
    const [location, navigate] = parent.hook(router);
    return [
      toInner(location),
      (to: string, options?: unknown) =>
        (navigate as (to: string, options?: unknown) => void)(toOuter(to), options),
    ];
  };
  return {
    hook,
    hrefs: (href, router) => parent.hrefs(toOuter(href), router),
  };
};

/**
 * Mounts folder mode around the workbench: reads `/f/<slug>` from the host
 * router's location and, while it is there, nests a router whose base is that
 * prefix. Everything inside — the sidebar, the dashboard, every `/doc/…` link
 * — then keeps working with ordinary paths and simply stays in the folder.
 *
 * Always renders the same `<Router>` element (with or without a folder), so
 * entering or leaving folder mode is a re-render, never a remount: an open
 * AirApp iframe or a live stream is not torn down by switching scope.
 *
 * Idempotent: a second one inside the first passes straight through, so a host
 * can wrap its whole tree while `BusabaseDashboardRouteRenderer` still wraps
 * itself for hosts that do not.
 */
export function BusabaseFolderModeRouter({ children }: { children: ReactNode }) {
  const existing = useContext(FolderModeRouteContext);
  if (existing) return <>{children}</>;
  return <FolderModeRouterRoot>{children}</FolderModeRouterRoot>;
}

function FolderModeRouterRoot({ children }: { children: ReactNode }) {
  const parent = useRouter();
  const [location] = useLocation();
  const folderSlug = parseFolderModeLocation(location)?.folderSlug ?? null;

  const routerOptions = useMemo(() => {
    const mapped = folderSlug ? createFolderModeHook(parent, folderSlug) : null;
    return {
      // A custom `hook` makes wouter inherit from its DEFAULT router rather
      // than the parent, so every parent option is restated here.
      parser: parent.parser,
      searchHook: parent.searchHook,
      ssrPath: parent.ssrPath,
      ssrSearch: parent.ssrSearch,
      ssrContext: parent.ssrContext,
      aroundNav: parent.aroundNav,
      base: folderSlug ? `${parent.base}${folderModeBase(folderSlug)}` : parent.base,
      hook: mapped?.hook ?? parent.hook,
      hrefs: mapped?.hrefs ?? parent.hrefs,
    };
  }, [parent, folderSlug]);

  const route = useMemo<FolderModeRoute>(
    () => ({ folderSlug, outerBase: parent.base }),
    [folderSlug, parent.base],
  );

  return (
    <FolderModeRouteContext.Provider value={route}>
      <Router {...routerOptions}>{children}</Router>
    </FolderModeRouteContext.Provider>
  );
}

/**
 * The folder the workbench is narrowed to, once the sidebar has resolved it to
 * a real node. Provided by the shell over its content so the dashboard (search
 * above all) can scope itself without resolving the slug a second time. Null
 * in the whole-space view and while the folder is still loading.
 */
export interface FolderScope {
  id: string;
  slug: string;
  name: string;
  icon?: NodeVO["icon"];
  /** Every node under the folder that the client has loaded (see the shell). */
  nodeIds: ReadonlySet<string>;
}

export const FolderScopeContext = createContext<FolderScope | null>(null);

export const useFolderScope = (): FolderScope | null => useContext(FolderScopeContext);
