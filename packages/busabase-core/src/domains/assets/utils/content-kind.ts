/**
 * Whether an uploaded file is stored as a text asset (greppable, registered as
 * its own extracted text, readable inline by agents) or as binary. Pure and
 * isomorphic: decided from the MIME type alone.
 */

/**
 * XML is text only as a format of its own (`application/xml`) or a `+xml`
 * structured suffix (`image/svg+xml`, `application/rss+xml`). A bare
 * `includes("xml")` also matched every Office file —
 * `application/vnd.openxmlformats-officedocument.*` — and stored DOCX/XLSX/PPTX
 * zip bytes as "text": registered as their own extracted text, grepped, and
 * pasted raw into agent context.
 */
const isXmlTextMimeType = (base: string): boolean => base.endsWith("/xml") || base.endsWith("+xml");

export const contentKindForMimeType = (mimeType: string): "text" | "binary" => {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return base.startsWith("text/") ||
    base.includes("json") ||
    isXmlTextMimeType(base) ||
    base.includes("yaml") ||
    base.includes("javascript") ||
    base.includes("typescript")
    ? "text"
    : "binary";
};

/**
 * Office and OpenDocument files (and plain zip archives) are zip containers:
 * their bytes start with `PK\x03\x04` and are never readable text. Before
 * #9236 the `xml` match above stored DOCX/XLSX/PPTX as text, so their zip
 * bytes were registered as "extracted text", searched and shown to agents.
 * Anything carrying one of these types must never get, or keep, its own bytes
 * as its text.
 */
export const isZipContainerMimeType = (mimeType: string): boolean => {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    base.startsWith("application/vnd.openxmlformats-officedocument.") ||
    base.startsWith("application/vnd.oasis.opendocument.") ||
    base.startsWith("application/vnd.ms-excel.") ||
    base.startsWith("application/vnd.ms-powerpoint.") ||
    base.startsWith("application/vnd.ms-word.") ||
    base === "application/zip" ||
    base === "application/x-zip-compressed" ||
    base === "application/epub+zip"
  );
};
