import { createHash } from "node:crypto";
import { isLocalStorageProvider, storage } from "./factory";
import { LocalMultipartError, type LocalStorage } from "./local";
import { invalidStorageKeyResponse, isSafeStorageKey } from "./storage-key";
import type { IStorage } from "./types";
import { userContentHeaders } from "./user-content-headers";

/**
 * Shared factories for the per-app storage route handlers, named for their
 * usual mount points (`/api/dev/upload` and `/api/dev/attachment/[...key]`)
 * where they are gated to development by default. The handlers themselves are
 * transport-generic and can also back a real production route on a non-dev
 * path — see `gateProduction` below.
 *
 * These are framework-agnostic: they use the standard web `Request`/`Response`
 * types and native `fetch`, so `openlib` does NOT depend on `next` or `axios`.
 * Next.js App-Router route handlers accept exactly this shape:
 *
 *   (req: Request, ctx: { params: Promise<...> }) => Response
 */

const isProduction = () => process.env.NODE_ENV === "production";

const notAvailableInProduction = () => new Response("Not available in production", { status: 404 });

/**
 * Extension → MIME map used by the storage-adapter download branch.
 * This is the UNION of the maps that previously lived inline in each
 * consuming app.
 */
const MIME_TYPES: Record<string, string> = {
  aac: "audio/aac",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  flac: "audio/flac",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  m4a: "audio/mp4",
  m4v: "video/mp4",
  md: "text/markdown",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  ogv: "video/ogg",
  opus: "audio/ogg",
  pdf: "application/pdf",
  png: "image/png",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  svg: "image/svg+xml",
  txt: "text/plain",
  wav: "audio/wav",
  webm: "video/webm",
  webp: "image/webp",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};

const CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Single byte ranges; unsupported units/multipart requests fall back to a full read. */
const objectByteRange = (
  header: string | null,
  size: number,
): { start: number; end: number } | "invalid" | null => {
  if (!header || !header.toLowerCase().startsWith("bytes=")) return null;
  if (header.includes(",")) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || size === 0) return "invalid";
  if (!match[1]) {
    const suffix = Number(match[2]);
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : "invalid";
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || start >= size || end < start) return "invalid";
  return { start, end };
};

export interface CreateDevUploadRouteOptions {
  /**
   * Gate the route behind a production check (returns 404 in production).
   *
   * Anything mounted under `/api/dev/` MUST keep the default: that path prefix
   * means "development only, 404 in production", with no exceptions. This
   * option exists solely for mounting the factory on a NON-dev path — the
   * handler itself is transport-generic, so an app that genuinely serves
   * local-disk storage in production can reuse it at a real route (e.g.
   * `apps/busabase/src/app/api/storage/upload`) instead of reimplementing it.
   *
   * Note the gate is not what keeps a traversal key (`../../etc/passwd`) from
   * reaching `path.join(rootDir, key)` — `./storage-key` is, and these handlers
   * apply it on every request, gated or not. That used to be the caller's job,
   * documented right here; of the two apps that dropped the gate, one did it and
   * one did not, which is how one of them ended up serving an unauthenticated
   * arbitrary-path write in production.
   *
   * @default true
   */
  gateProduction?: boolean;
  /**
   * Choose which storage adapter to write to. Routing hints arrive from the
   * multipart form (POST) or the query string (PUT) — the raw-PUT client only
   * has the URL to carry them in.
   * @default () => storage  (the openlib singleton)
   */
  resolveStorage?: (source: { form?: FormData; params?: URLSearchParams }) => IStorage;
  /** Verify the digest encoded in a content-addressed attachment key before writing it. */
  verifyContentAddressedKey?: boolean;
}

const uploadBodyError = (
  buffer: Buffer,
  key: string,
  verifyContentAddressedKey: boolean,
  expectedLengths: Array<string | null> = [],
): Response | null => {
  for (const raw of expectedLengths) {
    if (raw === null) continue;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      return new Response("Invalid upload content length", { status: 400 });
    }
    if (Number(raw) !== buffer.byteLength) {
      return new Response("Uploaded body size does not match the expected content length", {
        status: 400,
      });
    }
  }
  const digest = verifyContentAddressedKey
    ? /(?:^|\/)blobs\/sha256\/[0-9a-f]{2}\/([0-9a-f]{64})(?:\.[^/]+)?$/.exec(key)?.[1]
    : undefined;
  if (digest && createHash("sha256").update(buffer).digest("hex") !== digest) {
    return new Response("Uploaded body does not match its SHA-256 storage key", { status: 400 });
  }
  return null;
};

/**
 * Build the `/api/dev/upload` handlers.
 *
 * Development-only server-side upload relay: the server writes the received
 * bytes to the configured storage adapter, avoiding presigned-URL signature /
 * CORS issues. Two request shapes, both writing to the same place:
 *
 * - **PUT** (canonical): the raw bytes as the body, `?key=` in the URL — the
 *   exact shape a client uses for an S3 presigned URL, so the client never
 *   knows it's talking to a dev relay.
 * - **POST** (legacy): a `multipart/form-data` body with `file` + `storageKey`.
 */
export function createDevUploadRoute(opts?: CreateDevUploadRouteOptions): {
  POST: (req: Request) => Promise<Response>;
  PUT: (req: Request) => Promise<Response>;
} {
  const gateProduction = opts?.gateProduction ?? true;

  const POST = async (req: Request): Promise<Response> => {
    if (gateProduction && isProduction()) {
      return notAvailableInProduction();
    }

    try {
      const formData = await req.formData();
      const file = formData.get("file") as File | null;
      const storageKey = formData.get("storageKey") as string | null;

      if (!file || !storageKey) {
        return new Response("Missing file or storageKey", { status: 400 });
      }
      if (!isSafeStorageKey(storageKey)) {
        return invalidStorageKeyResponse();
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const integrityError = uploadBodyError(
        buffer,
        storageKey,
        opts?.verifyContentAddressedKey ?? false,
      );
      if (integrityError) return integrityError;

      const targetStorage = opts?.resolveStorage?.({ form: formData }) ?? storage;
      await targetStorage.uploadFileToKey(buffer, storageKey, file.type);

      console.log("[Dev Upload] Uploaded:", storageKey);

      return Response.json({ success: true });
    } catch (error) {
      console.error("[Dev Upload] Error:", error);
      return new Response(error instanceof Error ? error.message : "Upload failed", {
        status: 500,
      });
    }
  };

  // Mirror of an S3 presigned PUT: raw bytes in the body, everything the server
  // needs (storage key + storage routing) carried in the query string — because
  // the URL is all the client has. Lets one client path serve S3 and local.
  const PUT = async (req: Request): Promise<Response> => {
    if (gateProduction && isProduction()) {
      return notAvailableInProduction();
    }

    try {
      const params = new URL(req.url).searchParams;
      const key = params.get("key");

      if (!key) {
        return new Response("Missing key", { status: 400 });
      }
      if (!isSafeStorageKey(key)) {
        return invalidStorageKeyResponse();
      }

      const mimeType = req.headers.get("content-type") || "application/octet-stream";
      const buffer = Buffer.from(await req.arrayBuffer());
      const integrityError = uploadBodyError(
        buffer,
        key,
        opts?.verifyContentAddressedKey ?? false,
        [req.headers.get("content-length"), params.get("contentLength")],
      );
      if (integrityError) return integrityError;

      const targetStorage = opts?.resolveStorage?.({ params }) ?? storage;
      await targetStorage.uploadFileToKey(buffer, key, mimeType);

      console.log("[Dev Upload] Uploaded:", key);

      return Response.json({ success: true });
    } catch (error) {
      console.error("[Dev Upload] Error:", error);
      return new Response(error instanceof Error ? error.message : "Upload failed", {
        status: 500,
      });
    }
  };

  return { POST, PUT };
}

/** Largest part the local multipart relay accepts (64 MB). */
export const LOCAL_MULTIPART_MAX_PART_BYTES = 64 * 1024 * 1024;

export interface CreateLocalMultipartPartRouteOptions {
  /** Same meaning — and same rule for `/api/dev/` mounts — as `createDevUploadRoute`. */
  gateProduction?: boolean;
  /** Override the adapter (tests); defaults to the active local storage singleton. */
  resolveStorage?: () => Pick<LocalStorage, "writeMultipartPart"> | null;
  /** Upper bound on one part's body. @default LOCAL_MULTIPART_MAX_PART_BYTES */
  maxPartBytes?: number;
}

/**
 * Build the PUT handler for `<upload_url>/part` — the local-storage half of a
 * multipart upload (`LocalStorage.getUploadPartPresignedUrl` points here).
 *
 * This is NOT an arbitrary-key write, even with no session check in front of
 * it: the request names an `uploadId`, a 128-bit random capability that only
 * the server mints (inside an authenticated, authorized, size- and
 * quota-checked `createMultipartUpload`), and the handler writes nothing but a
 * part file of that existing upload, after verifying the `key` it was given is
 * the one recorded at creation. The destination object is assembled later, by
 * the server, at the key it chose. An unknown/forged uploadId → 404; a
 * mismatched key → 404; an expired upload → 410; an oversized part → 413.
 */
export function createLocalMultipartPartRoute(opts?: CreateLocalMultipartPartRouteOptions): {
  PUT: (req: Request) => Promise<Response>;
} {
  const gateProduction = opts?.gateProduction ?? true;
  const maxPartBytes = opts?.maxPartBytes ?? LOCAL_MULTIPART_MAX_PART_BYTES;

  const PUT = async (req: Request): Promise<Response> => {
    if (gateProduction && isProduction()) {
      return notAvailableInProduction();
    }
    const params = new URL(req.url).searchParams;
    const key = params.get("key");
    const uploadId = params.get("uploadId");
    const partNumber = Number(params.get("partNumber"));
    if (!key || !uploadId || !Number.isInteger(partNumber)) {
      return new Response("Missing key, uploadId or partNumber", { status: 400 });
    }
    if (!isSafeStorageKey(key)) {
      return invalidStorageKeyResponse();
    }
    const declaredLength = Number(req.headers.get("content-length") ?? "0");
    if (declaredLength > maxPartBytes) {
      return new Response("Part too large", { status: 413 });
    }

    const target = opts?.resolveStorage
      ? opts.resolveStorage()
      : isLocalStorageProvider()
        ? (storage as unknown as LocalStorage)
        : null;
    if (!target) {
      return new Response("Multipart relay is only available for local storage", {
        status: 400,
      });
    }

    try {
      const body = req.body ?? Buffer.alloc(0);
      const { etag } = await target.writeMultipartPart(key, uploadId, partNumber, body, {
        maxBytes: maxPartBytes,
      });
      return new Response(null, {
        status: 200,
        headers: { ETag: `"${etag}"`, "Access-Control-Expose-Headers": "ETag" },
      });
    } catch (error) {
      if (error instanceof LocalMultipartError) {
        return new Response(error.message, { status: error.status });
      }
      console.error("[Multipart Part] Error:", error);
      return new Response("Upload failed", { status: 500 });
    }
  };

  return { PUT };
}

export interface CreateDevAttachmentRouteOptions {
  /**
   * Gate the route behind a production check (returns 404 in production).
   *
   * Anything mounted under `/api/dev/` MUST keep the default: that path prefix
   * means "development only, 404 in production", with no exceptions. This
   * option exists solely for mounting the factory on a NON-dev path — the
   * handler itself is transport-generic, so an app that genuinely serves
   * local-disk storage in production can reuse it at a real route (e.g.
   * `apps/busabase/src/app/api/storage/[...key]`) instead of reimplementing it.
   *
   * Note the gate is not what keeps a traversal key (`../../etc/passwd`) from
   * reaching `path.join(rootDir, key)` — `./storage-key` is, and these handlers
   * apply it on every request, gated or not. That used to be the caller's job,
   * documented right here; of the two apps that dropped the gate, one did it and
   * one did not, which is how one of them ended up serving an unauthenticated
   * arbitrary-path write in production.
   *
   * @default true
   */
  gateProduction?: boolean;
  /**
   * Read through the configured storage adapter even when
   * `STORAGE_PUBLIC_BASE_URL` is set.
   *
   * Use this when the route must read from the exact backend selected by
   * `STORAGE_URL`, such as a local upload/read round trip whose process also
   * carries a stale public-base setting.
   * @default false
   */
  preferStorageAdapter?: boolean;
}

/**
 * Build the GET handler for `/api/dev/attachment/[...key]`.
 *
 * Two download strategies, selected at request time by the presence of
 * `STORAGE_PUBLIC_BASE_URL`:
 *
 * - **Public-base-URL proxy** (when set): fetch `${base}/${key}` over the
 *   network and stream the upstream body + `content-type` back. Mirrors the
 *   former axios-based apps (mcpsdk / previewfile / sandock / tabcy-web /
 *   toolsdk.ai), using native `fetch` instead of axios.
 * - **Storage adapter** (when unset): `storage.getObject(key)` and infer the
 *   `Content-Type` from the file extension. Mirrors the former
 *   `storage.getObject` apps.
 */
export function createDevAttachmentRoute(opts?: CreateDevAttachmentRouteOptions): {
  GET: (req: Request, ctx: { params: Promise<{ key: string[] }> }) => Promise<Response>;
} {
  const gateProduction = opts?.gateProduction ?? true;

  const GET = async (
    req: Request,
    { params }: { params: Promise<{ key: string[] }> },
  ): Promise<Response> => {
    if (gateProduction && isProduction()) {
      return notAvailableInProduction();
    }

    try {
      const { key: keyParts } = await params;

      if (!keyParts || keyParts.length === 0) {
        return new Response("Key is required", { status: 400 });
      }

      const key = keyParts.join("/");
      if (!isSafeStorageKey(key)) {
        return invalidStorageKeyResponse();
      }
      const publicBaseUrl = process.env.STORAGE_PUBLIC_BASE_URL;

      if (publicBaseUrl && !opts?.preferStorageAdapter) {
        // Public-base-URL proxy branch (formerly axios).
        const url = `${publicBaseUrl.replace(/\/$/, "")}/${key}`;
        console.log("[Dev Attachment] Fetching:", url);

        const response = await fetch(url);

        if (!response.ok) {
          console.error("[Dev Attachment] Not found:", url);
          return new Response("File not found", { status: 404 });
        }

        return new Response(response.body, {
          headers: {
            ...userContentHeaders({
              storageKey: key,
              contentType: response.headers.get("content-type") || "application/octet-stream",
            }).headers,
            "Cache-Control": CACHE_CONTROL,
          },
        });
      }

      // Storage-adapter branch (formerly storage.getObject).
      console.log("[Dev Attachment] Fetching:", key);

      const ext = key.split(".").pop()?.toLowerCase();
      const mimeFromExtension = (ext && MIME_TYPES[ext]) || "application/octet-stream";
      // User content is served under a fixed hardening policy: no MIME sniffing,
      // no inline rendering for scriptable documents, and a CSP sandbox. See
      // `user-content-headers.ts` for why an upload is a trust boundary.
      const policy = userContentHeaders({ storageKey: key, contentType: mimeFromExtension });
      const headers = new Headers({
        ...policy.headers,
        "Cache-Control": CACHE_CONTROL,
        "Accept-Ranges": "bytes",
      });
      let fileBuffer: Buffer;
      try {
        const metadata = await storage.getObjectMetadata(key);
        if (!metadata) return new Response("File not found", { status: 404 });
        // Next forwards HEAD to GET when a route exports no HEAD handler. Range
        // applies only to GET; a conditional If-Range falls back to the full file.
        const range =
          req.method === "GET" && !req.headers.has("if-range")
            ? objectByteRange(req.headers.get("range"), metadata.size)
            : null;
        if (range === "invalid") {
          headers.set("Content-Range", `bytes */${metadata.size}`);
          headers.set("Content-Length", "0");
          return new Response(null, { status: 416, headers });
        }
        if (req.method === "HEAD") {
          headers.set("Content-Length", String(metadata.size));
          return new Response(null, { headers });
        }
        fileBuffer = range
          ? await storage.getObjectRange(key, range.start, range.end)
          : await storage.getObject(key);
        headers.set("Content-Length", String(fileBuffer.length));
        if (range) {
          headers.set("Content-Range", `bytes ${range.start}-${range.end}/${metadata.size}`);
          return new Response(new Uint8Array(fileBuffer), { status: 206, headers });
        }
      } catch {
        console.error("[Dev Attachment] Not found:", key);
        return new Response("File not found", { status: 404 });
      }

      return new Response(new Uint8Array(fileBuffer), {
        headers,
      });
    } catch (error) {
      console.error("[Dev Attachment] Error:", error);
      return new Response(error instanceof Error ? error.message : "Error fetching file", {
        status: 500,
      });
    }
  };

  return { GET };
}
