"use client";

// A file's small picture: the image itself for an image, its type icon for
// anything else. The `drive` column's folder trees — the record page, the
// record editor and the preview's side panel — show it on every file row, so a
// drive cell's files are as recognisable as an attachment cell's.

import { type ReactNode, useState } from "react";
import { attachmentTextKind } from "../utils/text-attachment";
import { AttachmentFileIcon } from "./attachment-file-icon";

export interface ThumbnailFile {
  fileName: string;
  mimeType: string;
  /** Where the file's bytes load from; null when it cannot be fetched safely. */
  url: string | null;
}

/** Same edge as the tree's row content, so rows keep their height. */
const TREE_THUMBNAIL_SIZE = 24;

export function AttachmentThumbnail({
  file,
  size = TREE_THUMBNAIL_SIZE,
}: {
  file: ThumbnailFile;
  size?: number;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { url } = file;
  const showImage =
    url !== null &&
    failedUrl !== url &&
    !attachmentTextKind(file) &&
    file.mimeType.startsWith("image/");
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center overflow-hidden rounded"
      data-file-thumbnail={showImage ? "image" : "icon"}
      style={{ height: size, width: size }}
    >
      {showImage ? (
        <img
          alt=""
          className="size-full rounded border bg-muted/40 object-cover"
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => setFailedUrl(url)}
          src={url}
        />
      ) : (
        <AttachmentFileIcon fileName={file.fileName} mimeType={file.mimeType} size={size - 4} />
      )}
    </span>
  );
}

/**
 * The `renderFileIcon` a drive tree takes: each file row's thumbnail, looked up
 * by the row's path. A path with no file (not expected) keeps the tree's glyph.
 */
export const fileTreeThumbnails =
  (byPath: ReadonlyMap<string, ThumbnailFile>) =>
  (path: string): ReactNode => {
    const file = byPath.get(path);
    return file ? <AttachmentThumbnail file={file} /> : null;
  };
