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
