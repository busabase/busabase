import type { RunPlan } from "../../utils/airapp-runtime-descriptor";
import type { AirAppMountedFile } from "./types";

/**
 * Makes the in-browser engine's first `npm install` of an AirApp cheaper.
 *
 * Nodepod's `npm install` always installs `devDependencies` and has no flag to
 * leave them out. Nearly every AirApp made from a Busabase template lists
 * `esbuild-wasm` there (used by its author to bundle the SDK, never when the app
 * runs), so every first open downloaded and unpacked 3.7 MB for nothing. It also
 * reads the registry one dependency level at a time, which is a round trip per
 * level. Both are paid by the viewer, in their browser, before anything shows.
 */

type FileMap = Record<string, AirAppMountedFile>;

interface PackageManifest {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: unknown;
}

const parseManifest = (files: FileMap): PackageManifest | null => {
  const raw = files["package.json"];
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as PackageManifest) : null;
  } catch {
    return null;
  }
};

/** Scripts npm would run around the install or the dev script. */
const LIFECYCLE_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "predev"];
/** `node` flags that do not load any code of their own. */
const INERT_NODE_FLAGS = new Set(["--watch", "--no-warnings", "--enable-source-maps"]);

/** The file `npm run dev` hands straight to `node`, or null for anything else. */
const directNodeEntry = (manifest: PackageManifest, start: string): string | null => {
  if (start.trim() !== "npm run dev") return null;
  if (LIFECYCLE_SCRIPTS.some((name) => manifest.scripts?.[name])) return null;
  const [command, ...args] = (manifest.scripts?.dev ?? "").trim().split(/\s+/);
  if (command !== "node") return null;
  const rest = args.filter((arg) => !INERT_NODE_FLAGS.has(arg));
  return rest.length === 1 && /^[\w./-]+$/.test(rest[0]) && !rest[0].startsWith("-")
    ? rest[0]
    : null;
};

const normalizePath = (path: string): string | null => {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
};

const RESOLVE_SUFFIXES = ["", ".js", ".mjs", ".cjs", ".ts", ".json", "/index.js", "/index.ts"];

const resolveFile = (files: FileMap, path: string): string | null => {
  const normalized = normalizePath(path);
  if (normalized === null) return null;
  const suffix = RESOLVE_SUFFIXES.find((candidate) => files[normalized + candidate] !== undefined);
  return suffix === undefined ? null : normalized + suffix;
};

const SPECIFIER_PATTERNS = [
  /\bfrom\s*["']([^"'\n]+)["']/g,
  /\bimport\s*["']([^"'\n]+)["']/g,
  /\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]/g,
];
/**
 * Ways a file can load a package that reading its imports would miss: a computed
 * specifier, a child process running a package's command, or a path into
 * `node_modules`. Seeing any of them means "do not guess".
 */
const UNPREDICTABLE_LOAD =
  /\b(?:import|require)\s*\(\s*(?:(?!["'`)\s])|`[^`]*\$\{)|child_process|createRequire|require\.resolve|import\.meta\.resolve|node_modules/;

const packageNameOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/**
 * Every package the code reachable from `entry` imports, or null when that
 * cannot be read off the source with confidence.
 */
const packagesLoadedFrom = (files: FileMap, entry: string): Set<string> | null => {
  const first = resolveFile(files, entry);
  if (!first) return null;
  const packages = new Set<string>();
  const seen = new Set([first]);
  const queue = [first];
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (path.endsWith(".json")) continue;
    const source = files[path];
    if (typeof source !== "string" || UNPREDICTABLE_LOAD.test(source)) return null;
    for (const pattern of SPECIFIER_PATTERNS) {
      for (const [, specifier] of source.matchAll(pattern)) {
        if (specifier.startsWith("#") || specifier.startsWith("/")) return null;
        if (!specifier.startsWith(".")) {
          packages.add(packageNameOf(specifier));
          continue;
        }
        const directory = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
        const target = resolveFile(files, `${directory}/${specifier}`);
        if (!target) return null;
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
  }
  return packages;
};

export interface LeanInstall {
  /** `package.json` to install from, without the skipped packages. */
  packageJson: string;
  /** The `devDependencies` left out. */
  skipped: string[];
}

/**
 * The manifest to install from when some `devDependencies` are certainly not
 * loaded by starting the app; null to install everything as declared.
 *
 * Only for an app whose dev script is plain `node <file>`: a dev script that
 * runs a tool (`vite`, `tsx`, …) needs its devDependencies by definition.
 */
export const leanInstallManifest = (
  files: FileMap,
  plan: Pick<RunPlan, "runtime" | "install" | "start">,
): LeanInstall | null => {
  if (plan.runtime !== "node" || !["npm install", "npm i"].includes(plan.install.trim())) {
    return null;
  }
  const manifest = parseManifest(files);
  const devDependencies = manifest?.devDependencies;
  if (!manifest || !devDependencies || manifest.workspaces) return null;
  const entry = directNodeEntry(manifest, plan.start);
  const loaded = entry ? packagesLoadedFrom(files, entry) : null;
  if (!loaded) return null;
  const skipped = Object.keys(devDependencies).filter((name) => !loaded.has(name));
  if (skipped.length === 0) return null;
  const kept = Object.entries(devDependencies).filter(([name]) => loaded.has(name));
  return {
    packageJson: JSON.stringify({ ...manifest, devDependencies: Object.fromEntries(kept) }),
    skipped,
  };
};

const REGISTRY = "https://registry.npmjs.org";
/** The Accept header Nodepod sends. The registry varies on it, so it must match. */
const REGISTRY_ACCEPT = "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8";
/** Beyond this the app is not a small server and warming would compete with it. */
const MAX_WARMED_PACKAGES = 40;

/**
 * What `busabase-sdk` pulls in, level by level. Templates do not ship a
 * lockfile, so this is the only way to know it before the registry answers.
 * Only a hint: a missing name is fetched by the install as before, a stale one
 * costs one small request.
 */
export const BUSABASE_SDK_PACKAGES = [
  "zod",
  "@orpc/client",
  "@orpc/contract",
  "@orpc/openapi-client",
  "@orpc/shared",
  "@orpc/standard-server",
  "@orpc/standard-server-fetch",
  "@orpc/standard-server-peer",
  "@standard-schema/spec",
  "openapi-types",
  "radash",
  "type-fest",
  "tagged-tag",
];

/** Packages whose registry documents the install is going to ask for. */
export const packagesToWarm = (files: FileMap, packageJson: string): string[] => {
  // A custom registry is not the one warmed here.
  if (files[".npmrc"] !== undefined) return [];
  const manifest = parseManifest({ "package.json": packageJson });
  const declared = { ...manifest?.dependencies, ...manifest?.devDependencies };
  const names = Object.entries(declared)
    .filter(([, range]) => !/[:/]/.test(range))
    .map(([name]) => name);
  if (names.includes("busabase-sdk")) names.push(...BUSABASE_SDK_PACKAGES);
  const unique = [...new Set(names)];
  return unique.length > MAX_WARMED_PACKAGES ? [] : unique;
};

/**
 * Nodepod's own cache of registry documents: looked up by request URL before it
 * goes to the network, and trusted while this header says it is recent.
 */
const NODEPOD_REGISTRY_CACHE = "nodepod-registry-v1";
const NODEPOD_STORED_AT_HEADER = "x-nodepod-stored-at";
/** Nodepod's own limit; an older entry is one it would fetch again. */
const NODEPOD_REGISTRY_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const INSTALLED_STORAGE_KEY = "busabase-airapp-installed";
const MAX_INSTALLED_REMEMBERED = 100;

/** Short, stable id of a `package.json`; a collision only skips the warming. */
const manifestId = (packageJson: string): string => {
  let hash = 5381;
  for (let i = 0; i < packageJson.length; i++) hash = (hash * 33 + packageJson.charCodeAt(i)) | 0;
  return `${packageJson.length}.${hash >>> 0}`;
};

const readInstalled = (): string[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(INSTALLED_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/**
 * Whether this browser has installed exactly this `package.json` before.
 *
 * Nodepod keeps finished installs in IndexedDB and then asks the registry
 * nothing. Our own caches cannot tell: WebKit can drop CacheStorage between two
 * pages while IndexedDB stays, and warming then downloads 2 MB nobody reads.
 */
export const wasInstalledHere = (packageJson: string): boolean =>
  readInstalled().includes(manifestId(packageJson));

export const rememberInstalledHere = (packageJson: string): void => {
  const id = manifestId(packageJson);
  try {
    const others = readInstalled().filter((known) => known !== id);
    localStorage.setItem(
      INSTALLED_STORAGE_KEY,
      JSON.stringify([id, ...others].slice(0, MAX_INSTALLED_REMEMBERED)),
    );
  } catch {
    // No storage here: the next open warms again, which is only a wasted hint.
  }
};

/** Already asked for by this page, so an early hint is not repeated at mount. */
const warmed = new Set<string>();

/**
 * Asks the registry about every package at once and leaves the answers where
 * Nodepod looks first, so the install does not wait for them level by level.
 *
 * They are handed over explicitly because the browser's HTTP cache is not
 * enough: WebKit downloaded every document a second time. Never throws and
 * never holds anything up.
 */
export const warmRegistry = (names: string[]): void => {
  if (typeof caches === "undefined") return;
  for (const name of names) {
    const url = `${REGISTRY}/${name.replace("/", "%2f")}`;
    if (warmed.has(url)) continue;
    warmed.add(url);
    void (async () => {
      const cache = await caches.open(NODEPOD_REGISTRY_CACHE);
      const known = await cache.match(url);
      const storedAt = Number(known?.headers.get(NODEPOD_STORED_AT_HEADER) ?? 0);
      if (Date.now() - storedAt < NODEPOD_REGISTRY_MAX_AGE_MS) return;
      const response = await fetch(url, { headers: { Accept: REGISTRY_ACCEPT } });
      if (!response.ok) return;
      const body = await response.text();
      // Nodepod trusts what is in there. A captive portal's sign-in page, say,
      // must not become this package's registry document for the next hours.
      const document: unknown = JSON.parse(body);
      if (!document || typeof document !== "object" || !("versions" in document)) return;
      await cache.put(
        url,
        new Response(body, {
          headers: {
            "content-type": "application/json",
            [NODEPOD_STORED_AT_HEADER]: String(Date.now()),
          },
        }),
      );
    })().catch(() => warmed.delete(url));
  }
};

/**
 * The same, from an app's `package.json` alone, while its other files are still
 * downloading. Whether a development package can be skipped is not known yet, so
 * those wait for `mount()`.
 */
export const warmRegistryForManifest = (packageJson: string, paths: readonly string[]): void => {
  if (paths.includes(".npmrc") || wasInstalledHere(packageJson)) return;
  const manifest = parseManifest({ "package.json": packageJson });
  if (!manifest) return;
  const { dependencies } = manifest;
  warmRegistry(packagesToWarm({}, JSON.stringify({ dependencies })));
};
