/**
 * Folder mode URLs — pure, isomorphic helpers.
 *
 * Folder mode narrows the whole workbench (sidebar, search, "new", home) to one
 * folder, the way opening a single Base in a spreadsheet product narrows the
 * left rail to that Base's tables. The folder lives in the URL so a refresh,
 * Back, or a link sent to a colleague keeps it:
 *
 *   /f/<folder-slug>                 the folder's home (its folder page)
 *   /f/<folder-slug>/doc/<slug>      any ordinary route, inside the folder
 *
 * The prefix is `/f/` rather than the existing `/folder/<slug>` on purpose:
 * `/folder/<slug>` already means "this folder's page in the whole space", and
 * every old link to it must keep meaning exactly that.
 *
 * Everything below works on router-relative paths (what wouter's
 * `useLocation()` returns under the host's base).
 */

export const FOLDER_MODE_PREFIX = "/f/";

export interface FolderModeLocation {
  folderSlug: string;
  /** The ordinary route inside the folder; `/` for the folder's home. */
  rest: string;
}

const pathOf = (location: string): string => {
  const index = location.search(/[?#]/);
  return index === -1 ? location : location.slice(0, index);
};

const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** `/f/<slug>(/rest)` → its parts, or null for every other location. */
export const parseFolderModeLocation = (location: string): FolderModeLocation | null => {
  const match = /^\/f\/([^/]+)(\/.*)?$/.exec(pathOf(location));
  if (!match?.[1]) return null;
  const folderSlug = decodeSegment(match[1]);
  if (!folderSlug) return null;
  const rest = match[2] && match[2] !== "/" ? match[2].replace(/\/+$/, "") || "/" : "/";
  return { folderSlug, rest };
};

/** The router base of folder mode, relative to the host's own base. */
export const folderModeBase = (folderSlug: string): string => `${FOLDER_MODE_PREFIX}${folderSlug}`;

/** The folder's ordinary page — what folder mode shows as its home. */
export const folderHomePath = (folderSlug: string): string => `/folder/${folderSlug}`;

/**
 * What the dashboard should see for `rest` inside folder mode. The folder's
 * own URL (and its `/home`) render the folder page, so the folder IS the home
 * screen; everything else passes through untouched.
 */
export const folderModeInnerPath = (rest: string, folderSlug: string): string =>
  rest === "/" || rest === "/home" ? folderHomePath(folderSlug) : rest;

/**
 * The reverse of `folderModeInnerPath` for an outgoing link: a link to the
 * folder's own page while inside it goes to the folder mode root instead of
 * `/f/<slug>/folder/<slug>`. Query and hash are kept.
 */
export const canonicalFolderModeTarget = (target: string, folderSlug: string): string => {
  const path = pathOf(target);
  const suffix = target.slice(path.length);
  if (path === folderHomePath(folderSlug) || path === "/home") return `/${suffix}`;
  return target;
};

/**
 * Is the absolute `path` at or under `focusBase`? Case-insensitive, the same
 * comparison wouter uses to strip a router base, so the two always agree.
 */
export const isUnderFolderModeBase = (path: string, focusBase: string): boolean =>
  path.toLowerCase().indexOf(focusBase.toLowerCase()) === 0 &&
  (path.length === focusBase.length || "/?#".includes(path[focusBase.length] ?? ""));

/**
 * Where a navigation or link made from inside folder `folderSlug` really goes,
 * as an absolute path. wouter prefixes every relative target with the folder's
 * base (`<parentBase>/f/<slug>`), so the absolute path it hands over needs:
 * - the folder's own page (`/folder/<slug>`, `/home`) → the folder mode root,
 *   never `/f/<slug>/folder/<slug>`;
 * - a target that is itself a folder mode URL (`/f/<other>/…` — say, a link
 *   copied from the address bar and pasted into a doc) → that folder, never
 *   the doubled `/f/<slug>/f/<other>/…`, which matches no route;
 * - anything else kept as it is.
 * Query and hash are kept in every case.
 */
export const folderModeOutgoingPath = (
  absolute: string,
  parentBase: string,
  folderSlug: string,
): string => {
  const focusBase = `${parentBase}${folderModeBase(folderSlug)}`;
  if (!isUnderFolderModeBase(absolute, focusBase)) return absolute;
  const inner = absolute.slice(focusBase.length);
  if (parseFolderModeLocation(inner)) return `${parentBase}${inner}`;
  const canonical = canonicalFolderModeTarget(inner, folderSlug);
  // `canonical` is "/" plus any query/hash: the folder root itself.
  return canonical === inner ? absolute : `${focusBase}${canonical.slice(1)}`;
};

/**
 * Keep folder mode across a host-level navigation that only knows the
 * ordinary route (e.g. "open the node you just created"): when `currentLocation`
 * is inside a folder, prefix `target` with that folder.
 */
export const keepFolderMode = (currentLocation: string, target: string): string => {
  const current = parseFolderModeLocation(currentLocation);
  // A target that already names a folder keeps its own; nesting it would be
  // `/f/<a>/f/<b>/…`, which matches no route.
  if (!current || parseFolderModeLocation(target)) return target;
  const path = pathOf(target);
  const suffix = target.slice(path.length);
  const base = folderModeBase(current.folderSlug);
  if (path === "/" || path === "" || path === "/home") return `${base}${suffix}`;
  return `${base}${target}`;
};

/** The ordinary route a location shows, with any `/f/<slug>` prefix removed. */
export const withoutFolderMode = (location: string): string =>
  parseFolderModeLocation(location)?.rest ?? location;
