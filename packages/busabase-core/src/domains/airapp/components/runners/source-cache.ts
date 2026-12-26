import type { AirAppMountedFile } from "./types";

/**
 * A browser-side cache of an AirApp's own source files, so opening an app again
 * downloads only what changed since last time.
 *
 * Every open used to download every file. Most of that is vendored libraries
 * (the SDK, a PDF viewer) that change perhaps once a month: measured on real
 * apps, 1.2 of 1.4 MB and 2.9 of 3.3 MB.
 *
 * A cached copy is used only when it was stored under the exact content hash the
 * file listing names. That makes it as fresh as the listing, so the caller must
 * hand in a current one: a page can hold a listing from before someone's edit,
 * and `useAirAppRunner` asks the server again when there is a cache to reuse. The bytes are checked against the hash
 * before they are stored, so a file edited between the listing and the read is
 * never filed under the older hash. Files without a listed hash (older servers)
 * are simply downloaded, as before.
 *
 * One CacheStorage entry per app, replaced whole, so old versions do not pile up.
 */

const CACHE_NAME = "busabase-airapp-source";
const HASH = /^sha256:[a-f0-9]{64}$/;
/** Apps kept; beyond this the entry written longest ago is dropped. */
export const MAX_CACHED_APPS = 40;
/** An app larger than this is downloaded each time rather than held on disk. */
export const MAX_CACHED_SOURCE_BYTES = 32 * 1024 * 1024;

export interface AirAppSourceListing {
  path: string;
  contentHash?: string | null;
}

interface CachedFile {
  bytes: Uint8Array<ArrayBuffer>;
  isText: boolean;
}
/** Keyed by content hash: a renamed file is still a hit. */
type CachedFiles = Map<string, CachedFile>;

const cacheStorage = (): CacheStorage | null => (typeof caches === "undefined" ? null : caches);
// A CacheStorage key must be an http(s) URL; it is never fetched.
const cacheKey = (nodeId: string) => `https://airapp-source.invalid/${encodeURIComponent(nodeId)}`;

const toBytes = (file: AirAppMountedFile): Uint8Array<ArrayBuffer> =>
  typeof file === "string" ? new TextEncoder().encode(file) : new Uint8Array(file);

const hashOf = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  return `sha256:${hex.join("")}`;
};

// One binary body: a 4-byte header length, a JSON header of
// [hash, byteLength, isText] rows, then every file's bytes back to back.
const encode = (files: CachedFiles): Blob => {
  const rows = [...files].map(([hash, { bytes, isText }]) => [hash, bytes.byteLength, isText]);
  const header = new TextEncoder().encode(JSON.stringify(rows));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.byteLength);
  return new Blob([length, header, ...[...files.values()].map(({ bytes }) => bytes)]);
};

const decode = (buffer: ArrayBuffer): CachedFiles => {
  const headerLength = new DataView(buffer).getUint32(0);
  const rows = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)),
  ) as Array<[string, number, boolean]>;
  const files: CachedFiles = new Map();
  let offset = 4 + headerLength;
  for (const [hash, byteLength, isText] of rows) {
    files.set(hash, { bytes: new Uint8Array(buffer, offset, byteLength), isText });
    offset += byteLength;
  }
  if (offset !== buffer.byteLength) throw new Error("Truncated AirApp source cache entry");
  return files;
};

const load = async (nodeId: string): Promise<CachedFiles> => {
  try {
    const cache = await cacheStorage()?.open(CACHE_NAME);
    const response = await cache?.match(cacheKey(nodeId));
    return response ? decode(await response.arrayBuffer()) : new Map();
  } catch {
    // Unreadable or corrupt is a miss: the files are downloaded normally.
    return new Map();
  }
};

const store = async (nodeId: string, files: CachedFiles): Promise<void> => {
  const cache = await cacheStorage()?.open(CACHE_NAME);
  if (!cache) return;
  let total = 0;
  for (const { bytes } of files.values()) total += bytes.byteLength;
  if (files.size === 0 || total > MAX_CACHED_SOURCE_BYTES) {
    await cache.delete(cacheKey(nodeId));
    return;
  }
  // Delete first so the entry moves to the end: `keys()` is in insertion order.
  await cache.delete(cacheKey(nodeId));
  await cache.put(cacheKey(nodeId), new Response(encode(files)));
  const keys = await cache.keys();
  await Promise.all(
    keys.slice(0, Math.max(0, keys.length - MAX_CACHED_APPS)).map((key) => cache.delete(key)),
  );
};

/** Whether there is anything to reuse for this app, and so a listing to trust. */
export const hasCachedAirAppSource = async (nodeId: string): Promise<boolean> => {
  try {
    const cache = await cacheStorage()?.open(CACHE_NAME);
    return (await cache?.match(cacheKey(nodeId))) !== undefined;
  } catch {
    return false;
  }
};

/** Drop every cached app. Called on sign-out: app source can hold private data. */
export const clearAirAppSourceCache = async (): Promise<void> => {
  try {
    await cacheStorage()?.delete(CACHE_NAME);
  } catch {
    // Storage is blocked, so nothing was stored either.
  }
};

export interface AirAppSource {
  /** One file, from the cache or the server. Null when it has no content to mount. */
  read: (path: string) => Promise<AirAppMountedFile | null>;
  /** Every file, ready to mount. Refreshes the cache in the background. */
  readAll: () => Promise<Record<string, AirAppMountedFile>>;
}

export const openAirAppSource = ({
  nodeId,
  files,
  download,
}: {
  nodeId: string;
  files: readonly AirAppSourceListing[];
  download: (path: string) => Promise<AirAppMountedFile | null>;
}): AirAppSource => {
  const canCache =
    cacheStorage() !== null && typeof crypto !== "undefined" && crypto.subtle !== undefined;
  const hashes = new Map(
    files.map(({ path, contentHash }) => [
      path,
      canCache && contentHash && HASH.test(contentHash) ? contentHash : null,
    ]),
  );
  let cached: Promise<CachedFiles> | null = null;
  const pending = new Map<string, Promise<AirAppMountedFile | null>>();

  const readOnce = async (path: string): Promise<AirAppMountedFile | null> => {
    const hash = hashes.get(path);
    if (hash) {
      cached ??= load(nodeId);
      const hit = (await cached).get(hash);
      if (hit) {
        // `ignoreBOM` keeps a leading BOM, as the server's own read does.
        return hit.isText
          ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(hit.bytes)
          : new Uint8Array(hit.bytes);
      }
    }
    return download(path);
  };

  const read = (path: string) => {
    const existing = pending.get(path);
    if (existing) return existing;
    const reading = readOnce(path);
    pending.set(path, reading);
    return reading;
  };

  const refresh = async (mounted: Record<string, AirAppMountedFile>) => {
    const previous = (await cached) ?? new Map();
    const next: CachedFiles = new Map();
    let changed = false;
    for (const [path, file] of Object.entries(mounted)) {
      const hash = hashes.get(path);
      if (!hash || next.has(hash)) continue;
      const known = previous.get(hash);
      if (known) {
        next.set(hash, known);
        continue;
      }
      const bytes = toBytes(file);
      if ((await hashOf(bytes)) !== hash) continue;
      next.set(hash, { bytes, isText: typeof file === "string" });
      changed = true;
    }
    if (changed || next.size !== previous.size) await store(nodeId, next);
  };

  return {
    read,
    readAll: async () => {
      const mounted: Record<string, AirAppMountedFile> = {};
      const contents = await Promise.all(files.map(({ path }) => read(path)));
      files.forEach(({ path }, index) => {
        const content = contents[index];
        if (content !== null) mounted[path] = content;
      });
      // Not awaited: a full or blocked disk must not delay or fail the run.
      void refresh({ ...mounted }).catch(() => undefined);
      return mounted;
    },
  };
};
