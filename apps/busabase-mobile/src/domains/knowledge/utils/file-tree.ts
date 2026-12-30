import type { FileTreeFileVO, FileTreeNodeVO } from "busabase-contract/types";
import type { Locale } from "~/i18n/messages";
import { getAttachmentKindLabel } from "~/lib/attachment";
import { formatListTime } from "~/lib/format";
import type { FileTreeListItem, FileTreeVisibility, MetadataDraft } from "../types/file-tree";

const fileKindByExtension: Record<string, string> = {
  css: "CSS",
  env: "Environment",
  js: "JavaScript",
  json: "JSON",
  jsx: "React",
  md: "Markdown",
  mdx: "MDX",
  ts: "TypeScript",
  tsx: "React",
  txt: "Text file",
  yaml: "YAML",
  yml: "YAML",
};

export const visibilityOptions: Array<{ value: FileTreeVisibility; label: string }> = [
  { value: "private", label: "Private" },
  { value: "workspace", label: "Workspace" },
  { value: "public", label: "Public" },
];

const getExtension = (path: string) => {
  const fileName = path.split("/").filter(Boolean).at(-1) ?? path;
  const extension = fileName.includes(".") ? fileName.split(".").pop() : "";
  return extension?.toLowerCase() ?? "";
};

const getFileKindLabel = (file: FileTreeFileVO) => {
  const extension = getExtension(file.name || file.path);
  return (
    fileKindByExtension[extension] ?? getAttachmentKindLabel({ fileName: file.name || file.path })
  );
};

export const formatFileSubtitle = (file: FileTreeFileVO, locale: Locale) => {
  const kind = getFileKindLabel(file);
  if (!file.updatedAt) {
    return kind;
  }
  if (Number.isNaN(new Date(file.updatedAt).getTime())) {
    return kind;
  }
  return `${kind} · ${formatListTime(file.updatedAt, locale)}`;
};

const countLines = (value: string) => (value.length === 0 ? 0 : value.split(/\r\n|\r|\n/).length);

const countCharacters = (value: string) => Array.from(value).length;

export const formatCount = (value: number, singular: string, plural = `${singular}s`) =>
  `${value.toLocaleString()} ${value === 1 ? singular : plural}`;

const formatSignedCount = (value: number, singular: string, plural = `${singular}s`) => {
  const label = Math.abs(value) === 1 ? singular : plural;
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${value.toLocaleString()} ${label}`;
};

export const formatTextStats = (value: string) =>
  `${formatCount(countLines(value), "line")} · ${formatCount(countCharacters(value), "character")}`;

export const formatTextChangeSummary = (before: string, after: string) => {
  const lineDelta = countLines(after) - countLines(before);
  const characterDelta = countCharacters(after) - countCharacters(before);

  if (lineDelta === 0 && characterDelta === 0) {
    return "No changes";
  }

  return `${formatSignedCount(lineDelta, "line")} · ${formatSignedCount(
    characterDelta,
    "character",
  )}`;
};

export const resolveMessage = (message: string, fallback: string) => message.trim() || fallback;

export const metadataChanged = (fileTree: FileTreeNodeVO | null, draft: MetadataDraft | null) =>
  !!fileTree &&
  !!draft &&
  (draft.entryFile.trim() !== fileTree.entryFile ||
    draft.version.trim() !== fileTree.version ||
    draft.visibility !== fileTree.visibility);

const getParentPath = (path: string) => {
  const parts = path.split("/");
  if (parts.length <= 1) {
    return "Root";
  }
  return parts.slice(0, -1).join("/");
};

export const normalizeFolderPath = (path: string) => path.replace(/^\/+|\/+$/g, "");

/**
 * The folder an item is LISTED IN — for a file its directory, for a folder its
 * parent.
 *
 * A folder used to answer with its own path. The list shows items whose folder
 * equals the one being viewed, so a folder only appeared while you were
 * already inside it — i.e. never. Every file below a folder (a Skill's
 * `scripts/`, a Drive's subdirectories, an AirApp's `src/`) was unreachable on
 * the phone, while the header still counted the folder.
 */
export const getFolderForFile = (file: FileTreeListItem) => {
  if (file.type === "folder") {
    return getParentFolder(file.path);
  }
  return getParentPath(file.path) === "Root" ? "" : normalizeFolderPath(getParentPath(file.path));
};

export const getDisplayName = (file: FileTreeListItem, currentFolder: string) => {
  const prefix = currentFolder ? `${currentFolder}/` : "";
  const relativePath = file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path;
  return file.name || relativePath.split("/").filter(Boolean).at(-1) || file.path;
};

export const getParentFolder = (folderPath: string) => {
  const parts = normalizeFolderPath(folderPath).split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
};

export const getFolderItemCount = (files: FileTreeListItem[], folderPath: string) =>
  files.filter((file) => getFolderForFile(file) === normalizeFolderPath(folderPath)).length;

export const sortFilesForMobile = (files: FileTreeListItem[], currentFolder: string) =>
  [...files].sort((left, right) => {
    if (left.type !== right.type) {
      return left.type === "folder" ? -1 : 1;
    }
    return getDisplayName(left, currentFolder).localeCompare(
      getDisplayName(right, currentFolder),
      undefined,
      { numeric: true, sensitivity: "base" },
    );
  });

/** The list row for the folder at `folderPath`. */
export const buildFolderListItem = (folderPath: string): FileTreeListItem => ({
  path: folderPath,
  name: folderPath.split("/").at(-1) ?? folderPath,
  type: "folder",
  size: 0,
  updatedAt: null,
  mimeType: null,
  assetId: null,
  displayName: null,
});

export const buildFileTreeListItems = (files: FileTreeFileVO[]): FileTreeListItem[] => {
  const folders = new Map<string, FileTreeListItem>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    for (let index = 1; index < parts.length; index++) {
      const folderPath = parts.slice(0, index).join("/");
      if (!folders.has(folderPath)) {
        folders.set(folderPath, buildFolderListItem(folderPath));
      }
    }
  }
  return [...folders.values(), ...files.map((file) => ({ ...file, type: "file" as const }))];
};

export interface FileTreeItemCounts {
  total: number;
  loaded: number;
  folders: number;
}

export interface FileTreeSummaryLabels {
  oneFile: string;
  files: string;
  oneFolder: string;
  folders: string;
  loaded: string;
}

const fillCount = (template: string, count: number) =>
  template.replace("{count}", count.toLocaleString());

/**
 * "12 files · 3 folders", in the app's language. `files` is a page, not the
 * whole tree, so when fewer are loaded than the node counts the summary says
 * how many are on the phone; folders can only be counted from what is loaded.
 */
export const formatFileTreeSummary = (
  counts: FileTreeItemCounts,
  labels: FileTreeSummaryLabels,
) => {
  const files = counts.total === 1 ? labels.oneFile : fillCount(labels.files, counts.total);
  const folders =
    counts.folders === 1 ? labels.oneFolder : fillCount(labels.folders, counts.folders);
  return counts.loaded === counts.total
    ? `${files} · ${folders}`
    : `${files}${fillCount(labels.loaded, counts.loaded)} · ${folders}`;
};
