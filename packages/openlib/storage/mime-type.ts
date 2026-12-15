/**
 * MIME type of a file, inferred from its name — for uploads whose declared type
 * says nothing.
 *
 * One map for everything that has to guess a type from an extension: the
 * Busabase CLI (it sends this as the upload's `mimeType`) and the attachment
 * registry (it stores this when a client declared only
 * `application/octet-stream`). The stored type decides how a file previews,
 * the `Content-Type` it is downloaded with, and whether it counts as text, so
 * a PPTX or CSV stored as "binary, unknown type" can be neither previewed nor
 * searched.
 *
 * Pure and isomorphic: no node imports, safe in the published CLI bundle.
 * Kept as a literal map (no `mime-types` dependency): it only needs the formats
 * people and agents actually upload.
 */

const MIME_TYPES_BY_EXTENSION: Readonly<Record<string, string>> = {
  // Documents
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "text/rtf",
  epub: "application/epub+zip",
  // Text and data
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  ndjson: "application/x-ndjson",
  yaml: "text/yaml",
  yml: "text/yaml",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/typescript",
  // Images
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  heic: "image/heic",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tif: "image/tiff",
  tiff: "image/tiff",
  // Audio and video
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  // Archives
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
};

/**
 * Types that say nothing about the bytes. A client that does not know a file's
 * type sends one of these (browsers send `application/octet-stream` or an empty
 * string for unknown extensions; old CLIs sent octet-stream for every Office
 * file), so a known extension is the better signal.
 */
const GENERIC_MIME_TYPES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "application/x-unknown",
]);

const baseMimeType = (mimeType: string | null | undefined): string =>
  (mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

export const isGenericMimeType = (mimeType: string | null | undefined): boolean =>
  GENERIC_MIME_TYPES.has(baseMimeType(mimeType));

/** The type for `fileName`'s extension (case-insensitive), or `undefined` when unknown. */
export const mimeTypeFromFileName = (fileName: string | null | undefined): string | undefined => {
  const name = (fileName ?? "").split(/[\\/]/).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  return MIME_TYPES_BY_EXTENSION[name.slice(dot + 1).toLowerCase()];
};

/**
 * The type to store for an upload: the declared one, unless it is generic and
 * the file name's extension is known.
 */
export const resolveUploadMimeType = (fileName: string, declaredMimeType: string): string => {
  if (!isGenericMimeType(declaredMimeType)) return declaredMimeType;
  return mimeTypeFromFileName(fileName) ?? (declaredMimeType || "application/octet-stream");
};
