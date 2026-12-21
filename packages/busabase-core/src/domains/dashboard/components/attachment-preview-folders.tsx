"use client";

// The preview's side panel for files that sit in folders. A `drive` cell's
// files carry a `path` (an `attachment` cell's never do: converting a drive
// column back to attachments drops them), so when the previewed files have
// paths the panel draws them as the folder tree the record page draws — the
// Drive node's own rows — instead of the flat attachment list. Everything else
// about the preview stays the same dialog.

import { useEffect, useMemo, useRef } from "react";
import { useAssetDownloadUrlBuilder } from "../../assets/hooks/asset-content-url-context";
import { findDrivePathProblem, withDrivePaths } from "../../base/utils/drive-field-value";
import { fileTreeFileName, fileTreeParentPath } from "../helpers/file-tree-files";
import { useDriveTreeExpansion } from "../hooks/use-drive-tree-expansion";
import type { AttachmentPreviewEntry } from "./attachment-preview-dialog";
import { fileTreeThumbnails } from "./attachment-thumbnail";
import {
  buildFileTree,
  collectFolderPaths,
  DriveFileTree,
  renderFileTree,
  type SkillTreeNode,
} from "./file-tree-browser";

export interface PreviewFolderTree {
  nodes: SkillTreeNode[];
  folders: string[];
  /**
   * The files in the order the tree lists them, each named after the last part
   * of its path as the tree names it — what previous / next step through.
   */
  files: AttachmentPreviewEntry[];
  pathByKey: ReadonlyMap<string, string>;
  keyByPath: ReadonlyMap<string, string>;
}

/**
 * The folder tree of a preview's files, or null when they have no paths (an
 * attachment cell) or their paths cannot form one tree — two files on one path
 * get `name (2)` the way a drive cell does, but a file and a folder sharing a
 * name stay a flat list rather than a broken tree.
 */
export const previewFolderTree = (
  entries: readonly AttachmentPreviewEntry[],
): PreviewFolderTree | null => {
  if (!entries.some((entry) => typeof entry.item.path === "string")) return null;
  const placed = withDrivePaths(
    entries.map((entry) => ({ entry, fileName: entry.item.fileName, path: entry.item.path })),
  );
  if (findDrivePathProblem(placed)) return null;
  const nodes = buildFileTree(placed);
  const byPath = new Map(placed.map((file) => [file.path, file]));
  const files: AttachmentPreviewEntry[] = [];
  const walk = (level: SkillTreeNode[]) => {
    for (const node of level) {
      if (node.type === "folder") {
        walk(node.children);
        continue;
      }
      const file = byPath.get(node.path);
      if (file) {
        files.push({
          ...file.entry,
          item: { ...file.entry.item, fileName: fileTreeFileName(file.path) },
        });
      }
    }
  };
  walk(nodes);
  return {
    nodes,
    folders: collectFolderPaths(nodes),
    files,
    pathByKey: new Map(placed.map((file) => [file.entry.key, file.path])),
    keyByPath: new Map(placed.map((file) => [file.path, file.entry.key])),
  };
};

interface PreviewFolderTreePanelProps {
  tree: PreviewFolderTree;
  selectedKey?: string | null;
  onSelect: (key: string) => void;
  /** False while the panel is hidden, so it does not scroll an invisible list. */
  active?: boolean;
}

export function PreviewFolderTreePanel({
  tree,
  selectedKey,
  onSelect,
  active = true,
}: PreviewFolderTreePanelProps) {
  const buildDownloadUrl = useAssetDownloadUrlBuilder();
  // The tree is rebuilt on every render of the dialog; keep the folder list
  // stable while it says the same thing, so expansion state is not recomputed.
  const foldersKey = tree.folders.join("\0");
  const folders = useMemo(() => (foldersKey ? foldersKey.split("\0") : []), [foldersKey]);
  const { expanded, onExpandedChange, reveal } = useDriveTreeExpansion(folders);
  const selectedPath = selectedKey ? tree.pathByKey.get(selectedKey) : undefined;
  const container = useRef<HTMLDivElement>(null);
  const thumbnails = useMemo(
    () =>
      fileTreeThumbnails(
        new Map(
          tree.files.map((file) => [
            tree.pathByKey.get(file.key) ?? file.item.fileName,
            { fileName: file.item.fileName, mimeType: file.item.mimeType, url: file.url },
          ]),
        ),
      ),
    [tree],
  );

  // Stepping to a file inside a folder the reader closed opens that folder again.
  useEffect(() => {
    if (selectedPath) reveal(fileTreeParentPath(selectedPath));
  }, [reveal, selectedPath]);

  // Keep the open file's row in view as previous / next walk through the tree.
  useEffect(() => {
    if (!active || !selectedPath || !container.current) return;
    const row = container.current.querySelector<HTMLElement>(
      '[role="treeitem"][aria-selected="true"]',
    );
    if (!row) return;
    const viewport = container.current.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (viewport.height > 0 && (bounds.top < viewport.top || bounds.bottom > viewport.bottom)) {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [active, selectedPath]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-preview-folder-tree ref={container}>
      <DriveFileTree
        className="rounded-none border-0 bg-transparent"
        expanded={expanded}
        onDownloadFile={(path) => {
          const key = tree.keyByPath.get(path);
          const file = tree.files.find((entry) => entry.key === key);
          if (!file?.url) return;
          const anchor = document.createElement("a");
          anchor.href = file.item.assetId
            ? buildDownloadUrl(file.item.assetId, file.item.fileName)
            : file.url;
          anchor.download = file.item.fileName;
          anchor.rel = "noreferrer";
          anchor.click();
        }}
        onExpandedChange={onExpandedChange}
        renderFileIcon={thumbnails}
        onSelect={(path) => {
          const key = tree.keyByPath.get(path);
          if (key !== undefined) onSelect(key);
        }}
        selectedPath={selectedPath}
      >
        {renderFileTree(tree.nodes)}
      </DriveFileTree>
    </div>
  );
}
