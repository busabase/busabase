"use client";

// The `drive` field's folder tree, read-only: the record page draws a drive
// cell with it, and the record editor (`drive-field-editor.tsx`) reuses its
// pieces. Rows are the Drive node's own (`DriveFileTree` + `renderFileTree`),
// so a drive column's files look like a Drive's files; a file opens in the same
// preview the attachment column uses, whose side panel then shows this tree.

import { FileText } from "lucide-react";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import {
  useAssetContentUrlResolver,
  useAssetDownloadUrlBuilder,
} from "../../assets/hooks/asset-content-url-context";
import { buildAssetDownloadUrl } from "../../assets/utils/asset-content-url";
import { getDriveFieldEntries, getSafeAttachmentUrl } from "../helpers/field";
import { fileTreeFileName } from "../helpers/file-tree-files";
import { useDriveTreeExpansion } from "../hooks/use-drive-tree-expansion";
import { AttachmentPreviewDialog } from "./attachment-preview-dialog";
import { fileTreeThumbnails } from "./attachment-thumbnail";
import {
  buildFileTree,
  collectFolderPaths,
  DriveFileTree,
  renderFileTree,
} from "./file-tree-browser";

export type DriveFieldEntry = ReturnType<typeof getDriveFieldEntries>[number];

/** Where a drive file's bytes load from — the address its preview and thumbnail use. */
function useDriveEntryUrl() {
  const resolveAssetUrl = useAssetContentUrlResolver();
  return useCallback(
    (entry: DriveFieldEntry) =>
      entry.assetId && resolveAssetUrl
        ? resolveAssetUrl(entry.assetId)
        : getSafeAttachmentUrl(entry),
    [resolveAssetUrl],
  );
}

/** A drive cell's tree draws each file with its thumbnail, as an attachment cell does. */
export function useDriveEntryThumbnails(entries: readonly DriveFieldEntry[]) {
  const urlOf = useDriveEntryUrl();
  return useMemo(
    () =>
      fileTreeThumbnails(
        new Map(
          entries.map((entry) => [
            entry.path,
            { fileName: entry.fileName, mimeType: entry.mimeType, url: urlOf(entry) },
          ]),
        ),
      ),
    [entries, urlOf],
  );
}

/** Download one file of a drive cell under the name the tree shows for it. */
export const downloadDriveEntry = (
  entry: DriveFieldEntry,
  buildDownloadUrl: (assetId: string, fileName?: string | null) => string = buildAssetDownloadUrl,
) => {
  const name = fileTreeFileName(entry.path);
  const url = entry.assetId ? buildDownloadUrl(entry.assetId, name) : getSafeAttachmentUrl(entry);
  if (!url) return;
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.rel = "noreferrer";
  anchor.click();
};

/**
 * A drive cell's files in the preview the attachment column uses. It gets every
 * file of the cell, so previous / next and the side panel work the same way;
 * because the files carry their paths, that panel draws them as this folder tree.
 */
export function DriveFilePreviewDialog({
  entries,
  selectedPath,
  onSelect,
  onClose,
  opener,
}: {
  entries: readonly DriveFieldEntry[];
  /** The open file, or null while the preview is closed. */
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onClose: () => void;
  opener?: RefObject<HTMLElement | null>;
}) {
  const urlOf = useDriveEntryUrl();
  const open = selectedPath !== null && entries.some((entry) => entry.path === selectedPath);
  return (
    <AttachmentPreviewDialog
      entries={entries.map((entry) => ({ key: entry.path, item: entry, url: urlOf(entry) }))}
      selectedKey={selectedPath}
      onSelect={onSelect}
      onCloseAutoFocus={
        opener
          ? (event) => {
              if (opener.current?.isConnected) {
                event.preventDefault();
                opener.current.focus({ preventScroll: true });
              }
            }
          : undefined
      }
      testId="drive-file-preview-dialog"
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    />
  );
}

/**
 * A drive cell as a read-only folder tree (the record page). Clicking a file
 * opens its preview; its row menu downloads it. An empty cell is the same `-`
 * every other empty value shows.
 */
export function DriveFieldTree({ value }: { value: unknown }) {
  const entries = useMemo(() => getDriveFieldEntries(value), [value]);
  const entryByPath = useMemo(
    () => new Map(entries.map((entry) => [entry.path, entry])),
    [entries],
  );
  const tree = useMemo(() => buildFileTree(entries), [entries]);
  const folders = useMemo(() => collectFolderPaths(tree), [tree]);
  const expansion = useDriveTreeExpansion(folders);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const previewOpener = useRef<HTMLElement | null>(null);
  const buildDownloadUrl = useAssetDownloadUrlBuilder();
  const thumbnails = useDriveEntryThumbnails(entries);

  if (entries.length === 0) return <span className="text-muted-foreground">-</span>;

  return (
    <div
      className="min-w-0"
      data-drive-field-tree
      onClickCapture={(event) => {
        if (event.target instanceof Element) {
          const trigger = event.target.closest<HTMLElement>('[role="treeitem"]');
          if (trigger) previewOpener.current = trigger;
        }
      }}
    >
      <DriveFileTree
        expanded={expansion.expanded}
        onDownloadFile={(path) => {
          const entry = entryByPath.get(path);
          if (entry) downloadDriveEntry(entry, buildDownloadUrl);
        }}
        onExpandedChange={expansion.onExpandedChange}
        onSelect={(path) => {
          if (entryByPath.has(path)) setPreviewPath(path);
        }}
        renderFileIcon={thumbnails}
      >
        {renderFileTree(tree)}
      </DriveFileTree>
      <DriveFilePreviewDialog
        entries={entries}
        opener={previewOpener}
        selectedPath={previewPath}
        onSelect={setPreviewPath}
        onClose={() => setPreviewPath(null)}
      />
    </div>
  );
}

/**
 * A drive cell as the paths of its files, one per line and sorted — what a
 * change-request diff shows, so a file that only MOVED reads as a change
 * instead of the same file name on both sides.
 */
export function DriveFieldPathList({ value }: { value: unknown }) {
  const entries = getDriveFieldEntries(value).sort((a, b) => a.path.localeCompare(b.path));
  if (entries.length === 0) return <span className="text-muted-foreground">-</span>;
  return (
    <ul className="grid min-w-0 gap-0.5" data-drive-field-paths>
      {entries.map((entry) => (
        <li className="flex min-w-0 items-center gap-1.5 font-mono text-xs" key={entry.path}>
          <FileText aria-hidden className="size-3.5 shrink-0 opacity-70" />
          <span className="break-all">{entry.path}</span>
        </li>
      ))}
    </ul>
  );
}
