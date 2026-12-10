/**
 * Response-header policy for **user-supplied content** (uploads, attachments,
 * generated artefacts).
 *
 * Why this exists: an uploaded file is hostile input. Anything the browser is
 * willing to interpret as a document — SVG above all, but also HTML/XML/JS
 * payloads renamed to a harmless extension — executes in the *origin that
 * serves it*. When that origin is the app or any subdomain of it, the payload
 * gets the victim's session cookie (see the `SameSite`/`crossSubDomainCookies`
 * configuration in the auth server) and can call the RPC API.
 *
 * So user content is served with three guarantees, applied in one place instead
 * of per app:
 *
 * 1. `X-Content-Type-Options: nosniff` — no MIME sniffing, ever.
 * 2. `Content-Disposition` — `inline` only for types a browser can render
 *    without script (raster images, AV, PDF); everything else is `attachment`.
 * 3. `Content-Security-Policy: default-src 'none'; sandbox` — even if something
 *    slips through as a document, it cannot run script, load subresources, or
 *    reach the app's origin.
 *
 * **Where each guarantee actually holds.** Responses the app serves itself (the
 * local storage driver, `dev-routes`) get all three headers. A presigned S3/R2
 * URL can only override `Content-Type` and `Content-Disposition` — S3 has no
 * `response-*` parameter for `nosniff`, CSP or `X-Frame-Options` — so on object
 * storage the protection is the first half alone: documents are forced to
 * `application/octet-stream` + `attachment`, which is what stops an SVG or HTML
 * upload from rendering. Do not assume CSP is a second layer there; if one is
 * needed, it has to be set on the bucket/CDN response policy.
 *
 * Pure and isomorphic: no node/next imports.
 */

/** Nothing in this policy needs to run script; `sandbox` removes the ability. */
export const USER_CONTENT_CSP = "default-src 'none'; sandbox";

/**
 * Extensions whose content is a *document* rather than a medium. These are
 * served as `application/octet-stream` + `attachment` regardless of what the
 * extension→MIME table says, so a renamed payload cannot become a document.
 */
const NON_INLINE_EXTENSIONS = new Set([
  "htm",
  "html",
  "xhtml",
  "shtml",
  "svg",
  "svgz",
  "xml",
  "xsl",
  "xslt",
  "js",
  "mjs",
  "cjs",
  "json",
  "css",
  "htc",
  "vtt",
]);

/** Media types a browser renders as pixels/sound/frames, with no script surface. */
const INLINE_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/tiff",
  "audio/aac",
  "audio/aiff",
  "audio/flac",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "video/mp4",
  "video/quicktime",
  "video/ogg",
  "video/webm",
  "application/pdf",
]);

const extensionOf = (storageKey: string): string => {
  const lastSegment = storageKey.split("/").pop() ?? "";
  const dot = lastSegment.lastIndexOf(".");
  return dot < 0 ? "" : lastSegment.slice(dot + 1).toLowerCase();
};

/**
 * Filename for `Content-Disposition` — quarantined to ASCII with the quotes and
 * separators a header value must not contain, so a crafted storage key cannot
 * inject a second header or break the parameter.
 */
export const safeContentDispositionFilename = (storageKey: string): string => {
  const raw = storageKey.split("/").pop() ?? "download";
  const cleaned = raw.replace(/[^\w.\-() ]+/g, "_").slice(0, 120);
  return cleaned.length > 0 ? cleaned : "download";
};

export interface UserContentHeadersInput {
  /** Storage key or path the content was fetched by (used for extension checks). */
  storageKey: string;
  /** MIME type the storage layer *would* serve — may come from an extension table. */
  contentType: string;
}

export interface UserContentHeadersResult {
  /** Content type to actually send. */
  contentType: string;
  /** Fully-formed header values to apply. */
  headers: Record<string, string>;
  /** True when the content was downgraded to a download. */
  forcedDownload: boolean;
}

/**
 * Decide the response headers for a user-content read.
 *
 * @example
 * const policy = userContentHeaders({ storageKey: "attachments/u/1/report.svg", contentType: "image/svg+xml" });
 * // policy.contentType === "application/octet-stream"
 * // policy.headers["Content-Disposition"] === 'attachment; filename="report.svg"'
 */
export const userContentHeaders = ({
  storageKey,
  contentType,
}: UserContentHeadersInput): UserContentHeadersResult => {
  const extension = extensionOf(storageKey);
  const normalized = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const isDocument = NON_INLINE_EXTENSIONS.has(extension) || normalized === "image/svg+xml";
  const inline = !isDocument && INLINE_CONTENT_TYPES.has(normalized);
  const resolvedType = isDocument ? "application/octet-stream" : contentType;
  const filename = safeContentDispositionFilename(storageKey);

  return {
    contentType: resolvedType,
    forcedDownload: !inline,
    headers: {
      "Content-Type": resolvedType,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
      "Content-Security-Policy": USER_CONTENT_CSP,
      // User content must never be embedded in the app's own pages.
      "X-Frame-Options": "DENY",
    },
  };
};

/**
 * Signed-URL equivalents for object storage, where the headers travel as query
 * parameters baked into the presigned signature rather than response headers.
 *
 * Only these two survive into a presigned URL (see the module comment): the
 * non-inline guarantee rests entirely on them, so they are always both set.
 */
export const userContentPresignOptions = ({
  storageKey,
  contentType,
}: UserContentHeadersInput): {
  responseContentType: string;
  responseContentDisposition: string;
} => {
  const policy = userContentHeaders({ storageKey, contentType });
  return {
    responseContentType: policy.contentType,
    responseContentDisposition: policy.headers["Content-Disposition"] as string,
  };
};
