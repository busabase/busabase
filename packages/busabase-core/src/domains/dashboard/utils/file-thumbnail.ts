import { attachmentTextKind } from "./text-attachment";

/**
 * Whether a file is drawn as its own small picture, rather than as a type icon.
 *
 * One rule for every place that shows file thumbnails — an attachment cell's
 * list, grid and table cell, and the folder trees of a drive cell — so a file
 * never looks like an image in one and like a document in another. `url` is
 * null when the file's bytes cannot be fetched safely, which always means an
 * icon. Text and code files stay icons even when their MIME type says image
 * (the preview renders those as text, not as a picture).
 *
 * Callers still decide for themselves what a failed load looks like: the list
 * keeps the failure so its retry button can clear it, a table cell fades the
 * picture in and can be retried, a tree row just falls back to the icon.
 */
export const canShowImageThumbnail = (
  file: { fileName: string; mimeType: string },
  url: string | null | undefined,
): url is string => Boolean(url) && !attachmentTextKind(file) && file.mimeType.startsWith("image/");
