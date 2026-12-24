import type { AssetAttachmentRef } from "busabase-contract/types";

/** Parse an `attachment` field value (array of denormalized refs) defensively. */
export function getAttachmentRefs(value: unknown): AssetAttachmentRef[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is AssetAttachmentRef =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as AssetAttachmentRef).url === "string" &&
      typeof (item as AssetAttachmentRef).fileName === "string",
  );
}

export function isImageRef(ref: { mimeType?: string }): boolean {
  return typeof ref.mimeType === "string" && ref.mimeType.startsWith("image/");
}

export type AttachmentKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "spreadsheet"
  | "presentation"
  | "document"
  | "text"
  | "file";

export function getAttachmentKind(ref: { mimeType?: string; fileName?: string }): AttachmentKind {
  const mimeType = ref.mimeType?.toLowerCase() ?? "";
  const fileName = ref.fileName?.toLowerCase() ?? "";
  if (mimeType.startsWith("image/")) {
    return "image";
  }
  if (mimeType.startsWith("video/")) {
    return "video";
  }
  if (mimeType.startsWith("audio/")) {
    return "audio";
  }
  if (mimeType === "application/pdf" || fileName.endsWith(".pdf")) {
    return "pdf";
  }
  if (
    mimeType.includes("spreadsheet") ||
    mimeType.includes("excel") ||
    [".csv", ".xls", ".xlsx"].some((suffix) => fileName.endsWith(suffix))
  ) {
    return "spreadsheet";
  }
  if (
    mimeType.includes("presentation") ||
    [".ppt", ".pptx", ".key"].some((suffix) => fileName.endsWith(suffix))
  ) {
    return "presentation";
  }
  if (
    mimeType.includes("word") ||
    [".doc", ".docx", ".pages"].some((suffix) => fileName.endsWith(suffix))
  ) {
    return "document";
  }
  if (
    mimeType.startsWith("text/") ||
    [".md", ".txt", ".json"].some((suffix) => fileName.endsWith(suffix))
  ) {
    return "text";
  }
  return "file";
}

const ATTACHMENT_KIND_LABELS: Record<AttachmentKind, string> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  pdf: "PDF",
  spreadsheet: "Spreadsheet",
  presentation: "Presentation",
  document: "Document",
  text: "Text file",
  file: "File",
};

/** English kind name; screens that follow the app language use `useAttachmentKindLabel`. */
export function getAttachmentKindLabel(ref: { mimeType?: string; fileName?: string }): string {
  return ATTACHMENT_KIND_LABELS[getAttachmentKind(ref)];
}

/**
 * Resolve a possibly-relative attachment/asset URL against the connected server.
 * The self-hosted server returns root-relative paths like `/api/storage/...`;
 * on mobile we must prefix them with the server origin to load the bytes.
 */
export function resolveAttachmentUrl(serverUrl: string | null, url: string): string {
  if (!url || /^https?:\/\//i.test(url) || url.startsWith("data:")) {
    return url;
  }
  if (!serverUrl) {
    return url;
  }
  const base = serverUrl.replace(/\/+$/, "");
  return url.startsWith("/") ? `${base}${url}` : `${base}/${url}`;
}
