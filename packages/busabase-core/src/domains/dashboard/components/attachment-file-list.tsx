"use client";

import { Button } from "kui/button";
import { Download, ExternalLink, RotateCcw } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { useAssetDownloadUrlBuilder } from "../../assets/hooks/asset-content-url-context";
import { formatAttachmentSize } from "../helpers/format";
import { attachmentFileType } from "../utils/attachment-file-type";
import { canShowImageThumbnail } from "../utils/file-thumbnail";
import { AttachmentFileIcon } from "./attachment-file-icon";
import type { AttachmentPreviewEntry } from "./attachment-preview-dialog";

interface AttachmentFileListProps {
  entries: readonly AttachmentPreviewEntry[];
  selectedKey?: string | null;
  onSelect: (
    entry: AttachmentPreviewEntry,
    event: MouseEvent<HTMLButtonElement | HTMLAnchorElement>,
  ) => void;
  className?: string;
  active?: boolean;
  showActions?: boolean;
  detailView?: "grid" | "list";
}

export const AttachmentFileList = ({
  entries,
  selectedKey,
  onSelect,
  className = "",
  active = true,
  showActions = false,
  detailView,
}: AttachmentFileListProps) => {
  const messages = useCoreI18n();
  const grid = detailView === "grid";
  const buildDownloadUrl = useAssetDownloadUrlBuilder();
  const container = useRef<HTMLUListElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const [failedThumbnails, setFailedThumbnails] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!active || selectedKey == null || !container.current) return;
    const row = rows.current.get(selectedKey);
    if (!row) return;
    const viewport = container.current.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (viewport.height > 0 && (bounds.top < viewport.top || bounds.bottom > viewport.bottom)) {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [active, selectedKey]);

  return (
    <ul
      className={`m-0 grid min-h-0 auto-rows-max list-none content-start p-0 ${detailView ? "gap-2" : "gap-1 overflow-y-auto"} ${className}`}
      ref={container}
    >
      {entries.map((entry, index) => {
        const { item, key, url } = entry;
        const failed = url && failedThumbnails[key] === url;
        const thumbnail = (
          <span
            className={`flex shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/40 ${grid ? "aspect-[4/3] w-full" : "size-10"}`}
          >
            {!failed && canShowImageThumbnail(item, url) ? (
              <img
                alt={detailView ? item.fileName : ""}
                className="size-full object-contain"
                loading="lazy"
                onError={() => setFailedThumbnails((failed) => ({ ...failed, [key]: url }))}
                src={url}
              />
            ) : (
              <AttachmentFileIcon
                fileName={item.fileName}
                mimeType={item.mimeType}
                size={grid ? 48 : 32}
              />
            )}
          </span>
        );
        const fileName = (
          <span className="min-w-0 flex-1 line-clamp-2 break-all" title={item.fileName}>
            {item.fileName}
          </span>
        );
        const metadata = detailView ? (
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {[
              attachmentFileType(item.fileName, item.mimeType).label,
              formatAttachmentSize(item.size),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        ) : null;
        const content = detailView ? (
          <>
            {thumbnail}
            <span
              className={`flex min-w-0 flex-col ${grid ? "w-full" : "flex-1 @lg/record:flex-row @lg/record:items-center @lg/record:gap-2"}`}
            >
              {fileName}
              {metadata}
            </span>
          </>
        ) : (
          <>
            {thumbnail}
            {fileName}
          </>
        );
        const fileClass = `flex min-w-0 flex-1 gap-2 rounded p-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent ${grid ? "w-full flex-col" : "items-center"}`;
        return (
          <li
            className={`group/file relative flex min-w-0 gap-1 rounded hover:bg-accent focus-within:bg-accent data-[selected=true]:bg-accent ${grid ? "flex-col" : "items-center"}`}
            data-selected={key === selectedKey}
            key={key}
          >
            {detailView ? (
              url ? (
                <a
                  aria-label={item.fileName}
                  className={fileClass}
                  data-attachment-detail-item
                  href={url}
                  onClick={(event) => onSelect(entry, event)}
                  rel="noreferrer"
                  target="_blank"
                  title={item.fileName}
                >
                  {content}
                </a>
              ) : (
                <span className={fileClass} title={item.fileName}>
                  {content}
                </span>
              )
            ) : (
              <button
                aria-label={item.fileName}
                aria-pressed={selectedKey == null ? undefined : key === selectedKey}
                className={fileClass}
                data-attachment-cell-item
                data-attachment-key={key}
                data-attachment-index={index}
                onClick={(event) => onSelect(entry, event)}
                ref={(element) => {
                  if (element) rows.current.set(key, element);
                  else rows.current.delete(key);
                }}
                title={item.fileName}
                type="button"
              >
                {content}
              </button>
            )}
            {failed && detailView && (
              <Button
                aria-label={`${messages.nodeDetail.filePreviewRetry}: ${item.fileName}`}
                className="absolute top-2 left-2 bg-background"
                onClick={() => setFailedThumbnails((state) => ({ ...state, [key]: "" }))}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <RotateCcw aria-hidden className="size-4" />
              </Button>
            )}
            {showActions && url ? (
              <div
                className={`${grid ? "absolute top-2 right-2 rounded bg-background/90" : ""} pointer-events-none flex shrink-0 items-center gap-0.5 pr-1 opacity-0 group-hover/file:pointer-events-auto group-hover/file:opacity-100 group-focus-within/file:pointer-events-auto group-focus-within/file:opacity-100 group-data-[selected=true]/file:pointer-events-auto group-data-[selected=true]/file:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100`}
              >
                <Button asChild size="icon-sm" variant="ghost">
                  <a
                    aria-label={`${messages.nodeDetail.downloadFile}: ${item.fileName}`}
                    download={item.fileName}
                    href={item.assetId ? buildDownloadUrl(item.assetId, item.fileName) : url}
                    onClick={(event) => event.stopPropagation()}
                    title={messages.nodeDetail.downloadFile}
                  >
                    <Download aria-hidden className="size-4" />
                  </a>
                </Button>
                <Button asChild size="icon-sm" variant="ghost">
                  <a
                    aria-label={`${messages.nodeDetail.openFileInNewTab}: ${item.fileName}`}
                    href={url}
                    onClick={(event) => event.stopPropagation()}
                    rel="noreferrer"
                    target="_blank"
                    title={messages.nodeDetail.openFileInNewTab}
                  >
                    <ExternalLink aria-hidden className="size-4" />
                  </a>
                </Button>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
};
