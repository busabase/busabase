"use client";

// Shared file-tree browsing building blocks — extracted out of node-detail-views.tsx
// so any file-tree-backed node type (skill/drive/airapp/…) can reuse the same
// delete dialog, tree builder, and tree renderer instead of duplicating them.
// `FileTreeDetailView` (node-detail-views.tsx) and `AirAppDetailView`
// (../../airapp/components/AirAppDetailView.tsx) both build on top of this module.
//
// `DriveFileTree`/`DriveFileTreeFolder`/`DriveFileTreeFile` below are a
// deliberately independent reimplementation of `kui/ai-elements/file-tree` —
// that kui component hardcodes its row/icon/indentation styling with no
// className override hooks and doesn't export its context, so there was no
// way to reskin it without either modifying the protected `packages/kui`
// (out of bounds without explicit sign-off) or duplicating the expand/select
// state machine here. This is that duplication, done once, on purpose.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FileTreeNodeVO } from "busabase-contract/types";
import { Checkbox } from "kui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "kui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { cn } from "kui/utils";
import {
  ChevronRightIcon,
  Database,
  Download,
  FileCode,
  FileCog,
  FileIcon,
  FileJson,
  FileTerminal,
  FileText,
  FolderIcon,
  FolderOpenIcon,
  type LucideIcon,
  MoreHorizontal,
  Paintbrush,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useLocation, useSearch } from "wouter";
import { fmt, useCoreI18n } from "../../../i18n";
import {
  type FileTreeSelectionKey,
  type FileTreeSelectionKind,
  fileTreeSelectionKey,
} from "../helpers/file-tree-bulk-actions";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { useIsAnonymousVisitor } from "../visitor-context";
import type { SkillCodeLanguage } from "./field-preview";
import { ConfirmActionDialog } from "./primitives";

/**
 * Drop `nodeId` (and with it, its subtree) from a cached node tree. The delete
 * dialog closes before the node lists refetch, so without this the archived row
 * would sit in the sidebar until the refetch lands.
 */
const pruneNodeFromTree = (tree: unknown, nodeId: string): unknown => {
  if (!Array.isArray(tree)) {
    return tree;
  }
  return tree
    .filter((node) => (node as { id?: string })?.id !== nodeId)
    .map((node) => {
      const children = (node as { children?: unknown })?.children;
      return Array.isArray(children)
        ? { ...(node as object), children: pruneNodeFromTree(children, nodeId) }
        : node;
    });
};

/**
 * The confirm-and-archive half of the delete flow, with no trigger of its own —
 * the caller owns `open`. Delete used to be a standalone toolbar button sitting
 * next to the "•••" menu; it now lives as an item *inside* that menu
 * (`NodeActionsMenu`, and the sidebar row's equivalent in `dashboard-shell.tsx`),
 * so the trigger and the dialog were separated and only this half remains here.
 * Every entry point drives this one implementation, which is what keeps the
 * confirm copy, the folder cascade warning, and the CR-approve-merge sequence
 * from drifting apart.
 *
 * Creates a `node_delete` change request and approve-merges it (soft-archive →
 * recoverable from Trash). Folders warn about the cascade (their subtree is
 * archived in one batch). `mergeNodeDelete` already special-cases
 * `node.type === "base"` (archives the base + its records in lockstep), so this
 * works unchanged with `nodeType="base"`.
 */
export function NodeDeleteDialog({
  orpc,
  nodeId,
  nodeType,
  nodeName,
  childCount = 0,
  open,
  onOpenChange,
  onDeleted,
  navigateHome = true,
  returnFocusRef,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  nodeType: string;
  nodeName: string;
  childCount?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional hook fired right after a successful delete (e.g. so an
   *  airapp node can tear down its live Nodepod runner instead of leaking
   *  it). No-op for node types that don't pass it. */
  onDeleted?: () => void;
  /**
   * Navigate to the workbench root after a successful delete. Correct for a
   * detail page (you just archived the very node you were looking at, so the
   * route no longer resolves), but wrong for the sidebar, where deleting some
   * OTHER node must not yank you off the page you're working on — that caller
   * passes `false` unless the deleted node is the one currently open.
   */
  navigateHome?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const messages = useCoreI18n();
  const [, rawSetLocation] = useLocation();
  const currentSearch = useSearch();
  const setLocation = (to: string) => rawSetLocation(mergeSearchIntoHref(to, currentSearch));
  const queryClient = useQueryClient();
  const createCr = useMutation(orpc.nodes.createChangeRequest.mutationOptions());
  const pending = createCr.isPending;
  // Deleting a node is manage-only; a public read-only visitor never sees it.
  // Self-gating here covers every mount. All hooks run first.
  const isAnon = useIsAnonymousVisitor();
  if (isAnon || !open || typeof document === "undefined") {
    return null;
  }
  const nodeTypeLabels: Record<string, string> = {
    doc: messages.nodeDetail.doc,
    file: messages.nodeDetail.file,
    folder: messages.nodeDetail.folder,
    drive: messages.nodeDetail.drive,
    skill: messages.nodeDetail.skill,
    base: messages.nodeDetail.base,
  };
  const label = nodeTypeLabels[nodeType] ?? `${nodeType[0]?.toUpperCase()}${nodeType.slice(1)}`;
  const body =
    nodeType === "folder" && childCount > 0
      ? fmt(messages.nodeDetail.deleteFolderBody, {
          count: childCount,
          name: nodeName,
          plural: childCount === 1 ? "" : "s",
        })
      : fmt(messages.nodeDetail.deleteBody, { name: nodeName });

  const handleConfirm = async () => {
    try {
      // One request: the endpoint approves and merges inside the same call when
      // the actor may write. The two follow-ups used to re-approve a change
      // request the server had already merged.
      const changeRequest = await createCr.mutateAsync({
        autoMerge: true,
        operations: [{ kind: "delete", nodeId }],
      });
      // `autoMerge` is a wish, not a permission: for somebody who may only
      // propose, the node is still there and waits for a reviewer.
      if (changeRequest.status !== "merged") {
        toast.success(messages.base.deleteFieldRequestSubmitted);
        onOpenChange(false);
        return;
      }
      await Promise.all([
        queryClient.cancelQueries({ queryKey: orpc.nodes.get.key() }),
        queryClient.cancelQueries({ queryKey: orpc.forms.getByNode.key() }),
        queryClient.cancelQueries({ queryKey: orpc.nodes.resolveRouteState.key() }),
      ]);
      // A failed background refetch retains the previous successful `data` in
      // TanStack Query. Remove detail families outright so an archived node can
      // never be painted from that stale value while its tombstone resolves.
      queryClient.removeQueries({ queryKey: orpc.nodes.get.key() });
      queryClient.removeQueries({ queryKey: orpc.forms.getByNode.key() });
      queryClient.removeQueries({ queryKey: orpc.nodes.resolveRouteState.key() });
      queryClient.setQueriesData({ queryKey: orpc.nodes.list.key() }, (tree) =>
        pruneNodeFromTree(tree, nodeId),
      );
      // The delete has already landed, so close right away. Awaiting the node
      // list refetches here kept the dialog open for as long as a big
      // workspace's tree took to reload; the lists refresh in the background.
      void queryClient.invalidateQueries({
        queryKey: orpc.nodes.list.queryOptions({}).queryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: orpc.nodes.list.queryOptions({ input: { status: "archived" } }).queryKey,
      });
      toast.success(fmt(messages.nodeDetail.movedToTrash, { type: label }));
      onOpenChange(false);
      if (navigateHome) setLocation("/");
      onDeleted?.();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : fmt(messages.nodeDetail.failedDelete, { type: label }),
      );
      onOpenChange(false);
    }
  };

  // Escape the detail topbar's stacking context so the document cannot cover
  // the confirmation overlay or intercept its buttons.
  return createPortal(
    <ConfirmActionDialog
      body={body}
      confirmLabel={messages.nodeDetail.moveToTrash}
      onCancel={() => onOpenChange(false)}
      onConfirm={handleConfirm}
      open={open}
      pending={pending}
      returnFocusRef={returnFocusRef}
      title={fmt(messages.nodeDetail.deleteTitle, { type: label })}
    />,
    document.body,
  );
}

export interface SkillTreeNode {
  name: string;
  path: string;
  type: "file" | "folder";
  children: SkillTreeNode[];
}

// Build a nested tree from a flat file list (a file-tree node's files, or a
// `drive` cell's refs — only `path` is read), synthesizing any parent folders
// that have no explicit entry. `emptyFolders` adds folders with no file under
// them yet (the drive field editor's just-created target folder). Folders sort
// before files, then by name.
export function buildFileTree(
  files: ReadonlyArray<{ path: string }>,
  emptyFolders: ReadonlyArray<string> = [],
): SkillTreeNode[] {
  const roots: SkillTreeNode[] = [];
  const byPath = new Map<string, SkillTreeNode>();
  const ensureDir = (dirPath: string): SkillTreeNode[] => {
    if (!dirPath) {
      return roots;
    }
    const existing = byPath.get(dirPath);
    if (existing) {
      return existing.children;
    }
    const segments = dirPath.split("/");
    const node: SkillTreeNode = {
      name: segments[segments.length - 1] ?? dirPath,
      path: dirPath,
      type: "folder",
      children: [],
    };
    byPath.set(dirPath, node);
    ensureDir(segments.slice(0, -1).join("/")).push(node);
    return node.children;
  };
  for (const file of files) {
    const segments = file.path.split("/");
    const name = segments[segments.length - 1] ?? file.path;
    const parentPath = segments.slice(0, -1).join("/");
    ensureDir(parentPath).push({ name, path: file.path, type: "file", children: [] });
  }
  for (const folder of emptyFolders) {
    if (folder) ensureDir(folder);
  }
  const sortNodes = (nodes: SkillTreeNode[]) => {
    nodes.sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === "folder" ? -1 : 1,
    );
    for (const node of nodes) {
      sortNodes(node.children);
    }
  };
  sortNodes(roots);
  return roots;
}

/** One folder as `fileTrees.listEntries` returned it; only the parts the tree needs. */
export interface LoadedFolderEntries {
  folders: ReadonlyArray<{ path: string; name: string }>;
  files: FileTreeNodeVO["files"];
}

/**
 * Build the tree from folders loaded one at a time (a Drive too big to list in
 * one go). A folder that has not been loaded yet appears with no children; it
 * fills in when it is expanded and its entries arrive. Same ordering as
 * `buildFileTree`, so a Drive does not reshuffle when it crosses the size cap.
 */
export function buildFolderEntriesTree(
  loaded: Readonly<Record<string, LoadedFolderEntries | undefined>>,
): SkillTreeNode[] {
  const build = (folder: string): SkillTreeNode[] => {
    const entries = loaded[folder];
    if (!entries) return [];
    const folders = entries.folders
      .map(
        (entry): SkillTreeNode => ({
          name: entry.name,
          path: entry.path,
          type: "folder",
          children: build(entry.path),
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries.files
      .map(
        (file): SkillTreeNode => ({
          name: file.path.split("/").at(-1) ?? file.path,
          path: file.path,
          type: "file",
          children: [],
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...folders, ...files];
  };
  return build("");
}

export const collectFolderPaths = (nodes: SkillTreeNode[]): string[] =>
  nodes.flatMap((node) =>
    node.type === "folder" ? [node.path, ...collectFolderPaths(node.children)] : [],
  );

/** How many files each folder holds, counting its subfolders' files too. */
export const countFolderFiles = (
  nodes: SkillTreeNode[],
  counts = new Map<string, number>(),
): Map<string, number> => {
  for (const node of nodes) {
    if (node.type !== "folder") continue;
    countFolderFiles(node.children, counts);
    counts.set(
      node.path,
      node.children.reduce(
        (sum, child) => sum + (child.type === "folder" ? (counts.get(child.path) ?? 0) : 1),
        0,
      ),
    );
  }
  return counts;
};

export const FILE_TREE_LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  json: "json",
  md: "markdown",
  mdx: "markdown",
  py: "python",
  sh: "bash",
  bash: "bash",
  yml: "yaml",
  yaml: "yaml",
  css: "css",
  html: "html",
  sql: "sql",
  toml: "toml",
};

export const guessFileTreeLanguage = (path: string): SkillCodeLanguage => {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (FILE_TREE_LANGUAGE_BY_EXTENSION[ext] ?? "text") as SkillCodeLanguage;
};

// Glyph only, never color — `DriveFileTreeFile` always renders these in the
// same neutral text-muted-foreground/text-foreground tokens as everything
// else in the tree, so recognizability doesn't cost the tree's flat,
// non-rainbow look.
const FILE_TREE_ICON_BY_EXTENSION: Record<string, LucideIcon> = {
  bash: FileTerminal,
  css: Paintbrush,
  html: FileCode,
  js: FileCode,
  json: FileJson,
  jsx: FileCode,
  md: FileText,
  mdx: FileText,
  py: FileCode,
  sh: FileTerminal,
  sql: Database,
  toml: FileCog,
  ts: FileCode,
  tsx: FileCode,
  yaml: FileCog,
  yml: FileCog,
};

const guessFileTreeIcon = (path: string): LucideIcon => {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return FILE_TREE_ICON_BY_EXTENSION[ext] ?? FileIcon;
};

export function renderFileTree(
  nodes: SkillTreeNode[],
  depth = 0,
  // Decided once for the whole tree, from the root level: any folder anywhere
  // nests under a root-level folder, so this covers the entire tree.
  //
  // Deciding it per level instead breaks the "deeper is further right" rule: a
  // folder whose children are all files would drop the column for them, and
  // since losing the spacer (-22px) outweighs one depth step (+14px), those
  // children rendered 8px LEFT of the root-level files. Reserving the column
  // whenever the tree has folders keeps file names aligned with sibling folder
  // names, and a Drive with no folders at all still avoids the phantom indent.
  reserveChevronColumn = nodes.some((node) => node.type === "folder"),
  // Rendered after a folder's children — the "loading" / "load more" row of a
  // folder whose files arrive one folder at a time.
  folderFooter?: (folderPath: string, depth: number) => ReactNode,
): ReactNode {
  return nodes.map((node) =>
    node.type === "folder" ? (
      <DriveFileTreeFolder depth={depth} key={node.path} name={node.name} path={node.path}>
        {renderFileTree(node.children, depth + 1, reserveChevronColumn, folderFooter)}
        {folderFooter?.(node.path, depth + 1)}
      </DriveFileTreeFolder>
    ) : (
      <DriveFileTreeFile
        alignWithFolders={reserveChevronColumn}
        depth={depth}
        key={node.path}
        name={node.name}
        path={node.path}
      />
    ),
  );
}

/** Past this many visible rows, only the ones near the viewport are mounted. */
const FILE_TREE_VIRTUALIZE_ROW_THRESHOLD = 100;
const FILE_TREE_ROW_HEIGHT = 32;

export type FileTreeRow =
  | {
      kind: "node";
      key: string;
      node: SkillTreeNode;
      depth: number;
      setSize: number;
      posInSet: number;
    }
  | { kind: "footer"; key: string; content: ReactNode };

/** The rows a reader can currently see, top to bottom: collapsed subtrees contribute nothing. */
export function flattenFileTree(
  nodes: SkillTreeNode[],
  expandedPaths: ReadonlySet<string>,
  folderFooter?: (folderPath: string, depth: number) => ReactNode,
): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  const pushFooter = (folderPath: string, depth: number) => {
    const content = folderFooter?.(folderPath, depth);
    if (content) rows.push({ content, key: `${folderPath}\0footer`, kind: "footer" });
  };
  const walk = (level: SkillTreeNode[], depth: number) => {
    level.forEach((node, index) => {
      rows.push({
        depth,
        key: node.path,
        kind: "node",
        node,
        posInSet: index + 1,
        setSize: level.length,
      });
      if (node.type === "folder" && expandedPaths.has(node.path)) {
        walk(node.children, depth + 1);
        pushFooter(node.path, depth + 1);
      }
    });
  };
  walk(nodes, 0);
  pushFooter("", 0);
  return rows;
}

export interface FileTreeRowsProps {
  tree: SkillTreeNode[];
  /** The element that scrolls the tree; a large tree only mounts the rows inside it. */
  scrollElement: HTMLElement | null;
  folderFooter?: (folderPath: string, depth: number) => ReactNode;
}

/**
 * The tree as a flat list of rows, for trees that can run to thousands of files
 * (use inside `DriveFileTree`). Every mounted row reads the selection from
 * context, so a click re-renders all of them: past the threshold only the rows
 * near the viewport are mounted, which keeps that cost constant. A row keeps its
 * key either side of the threshold, so crossing it does not drop keyboard focus.
 */
export function FileTreeRows({ tree, scrollElement, folderFooter }: FileTreeRowsProps) {
  const { expandedPaths, selectedPath } = useContext(DriveFileTreeContext);
  const rows = flattenFileTree(tree, expandedPaths, folderFooter);
  const shouldVirtualize = rows.length > FILE_TREE_VIRTUALIZE_ROW_THRESHOLD;
  const reserveChevronColumn = tree.some((node) => node.type === "folder");
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  // The focused row stays mounted wherever it scrolls to. Unmounting it would drop
  // keyboard focus to <body> — and that includes the render where a large tree
  // starts windowing, when a scroll the focus just caused has not reported yet.
  const focusedRowKey = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!shouldVirtualize || !listRef.current || !scrollElement) return;
    setScrollMargin(
      listRef.current.getBoundingClientRect().top -
        scrollElement.getBoundingClientRect().top +
        scrollElement.scrollTop,
    );
  }, [scrollElement, shouldVirtualize]);

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    estimateSize: () => FILE_TREE_ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.key ?? index,
    getScrollElement: () => scrollElement,
    overscan: 12,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      const focusedIndex = focusedRowKey.current
        ? rows.findIndex((row) => row.key === focusedRowKey.current)
        : -1;
      return focusedIndex < 0 || indexes.includes(focusedIndex)
        ? indexes
        : [...indexes, focusedIndex].sort((a, b) => a - b);
    },
    scrollMargin,
  });

  // The open file can change without a click on its row (an upload, a rename, the
  // entry file), and an unmounted row cannot scroll itself into view. Not keyed
  // on the row's index: expanding a folder above it must not yank the list back.
  const selectedIndex = rows.findIndex((row) => row.key === selectedPath);
  const selectedRowVisible = selectedIndex >= 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new selection, or its row appearing, may scroll
  useEffect(() => {
    if (shouldVirtualize && selectedRowVisible) {
      virtualizer.scrollToIndex(selectedIndex, { align: "auto" });
    }
  }, [selectedPath, selectedRowVisible]);

  const items = shouldVirtualize
    ? virtualizer.getVirtualItems()
    : rows.map((_, index) => ({ index, start: 0 }));

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only tracks focus from the rows inside; not itself interactive
    <div
      onBlur={() => {
        focusedRowKey.current = null;
      }}
      ref={listRef}
      style={
        shouldVirtualize ? { height: virtualizer.getTotalSize(), position: "relative" } : undefined
      }
    >
      {items.map((item) => {
        const row = rows[item.index];
        if (!row) return null;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: only tracks focus from the row inside; not itself interactive
          <div
            data-index={item.index}
            key={row.key}
            onFocus={() => {
              focusedRowKey.current = row.key;
            }}
            ref={shouldVirtualize ? virtualizer.measureElement : undefined}
            style={
              shouldVirtualize
                ? {
                    left: 0,
                    position: "absolute",
                    right: 0,
                    top: 0,
                    transform: `translateY(${item.start - scrollMargin}px)`,
                  }
                : undefined
            }
          >
            {row.kind === "footer" ? (
              row.content
            ) : row.node.type === "folder" ? (
              <DriveFileTreeFolder
                depth={row.depth}
                name={row.node.name}
                path={row.node.path}
                posInSet={row.posInSet}
                setSize={row.setSize}
              />
            ) : (
              <DriveFileTreeFile
                alignWithFolders={reserveChevronColumn}
                depth={row.depth}
                name={row.node.name}
                path={row.node.path}
                posInSet={row.posInSet}
                setSize={row.setSize}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

interface DriveFileTreeContextType {
  expandedPaths: Set<string>;
  togglePath: (path: string) => void;
  selectedPath?: string;
  selectionMode: boolean;
  selectedKeys: ReadonlySet<FileTreeSelectionKey>;
  onToggleSelection?: (kind: FileTreeSelectionKind, path: string) => void;
  onSelect?: (path: string) => void;
  onDownloadFile?: (path: string) => void;
  onDownloadFolder?: (path: string) => void;
  onRemoveFile?: (path: string) => void;
  onRemoveFolder?: (path: string) => void;
  onRenameFile?: (path: string) => void;
  onRenameFolder?: (path: string) => void;
  renameFileLabel?: string;
  renameFolderLabel?: string;
  renderFileIcon?: (path: string) => ReactNode;
  folderFileCounts?: ReadonlyMap<string, number>;
}

// oxlint-disable-next-line eslint(no-empty-function)
const noopTogglePath = () => {};

const DriveFileTreeContext = createContext<DriveFileTreeContextType>({
  // oxlint-disable-next-line eslint-plugin-unicorn(no-new-builtin)
  expandedPaths: new Set(),
  selectionMode: false,
  // oxlint-disable-next-line eslint-plugin-unicorn(no-new-builtin)
  selectedKeys: new Set(),
  togglePath: noopTogglePath,
});
const EMPTY_FILE_TREE_SELECTION: ReadonlySet<FileTreeSelectionKey> = new Set();

export interface DriveFileTreeProps {
  className?: string;
  expanded?: Set<string>;
  defaultExpanded?: Set<string>;
  selectedPath?: string;
  selectionMode?: boolean;
  selectedKeys?: ReadonlySet<FileTreeSelectionKey>;
  onToggleSelection?: (kind: FileTreeSelectionKind, path: string) => void;
  onSelect?: (path: string) => void;
  onDownloadFile?: (path: string) => void;
  onDownloadFolder?: (path: string) => void;
  onRemoveFile?: (path: string) => void;
  onRemoveFolder?: (path: string) => void;
  onRenameFile?: (path: string) => void;
  onRenameFolder?: (path: string) => void;
  /**
   * Menu labels for the rename actions. A Drive node renames in place; a
   * `drive` field's path editor also moves, and says so.
   */
  renameFileLabel?: string;
  renameFolderLabel?: string;
  /**
   * A file row's picture in place of its type glyph — a `drive` column's tree
   * passes each file's thumbnail. Return null to keep the glyph.
   */
  renderFileIcon?: (path: string) => ReactNode;
  /**
   * A number beside each folder name — a `drive` column's tree passes
   * `countFolderFiles`, so a collapsed folder still says how much is inside.
   */
  folderFileCounts?: ReadonlyMap<string, number>;
  onExpandedChange?: (expanded: Set<string>) => void;
  children?: ReactNode;
}

/** Root tree container + expand-state provider. See the module doc comment above
 *  for why this doesn't reuse `kui/ai-elements/file-tree`'s `FileTree`. */
export function DriveFileTree({
  expanded: controlledExpanded,
  defaultExpanded,
  selectedPath,
  selectionMode = false,
  selectedKeys = EMPTY_FILE_TREE_SELECTION,
  onToggleSelection,
  onSelect,
  onDownloadFile,
  onDownloadFolder,
  onRemoveFile,
  onRemoveFolder,
  onRenameFile,
  onRenameFolder,
  renameFileLabel,
  renameFolderLabel,
  renderFileIcon,
  folderFileCounts,
  onExpandedChange,
  className,
  children,
}: DriveFileTreeProps) {
  const [internalExpanded, setInternalExpanded] = useState(
    () => defaultExpanded ?? new Set<string>(),
  );
  const expandedPaths = controlledExpanded ?? internalExpanded;

  const togglePath = useCallback(
    (path: string) => {
      const next = new Set(expandedPaths);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      setInternalExpanded(next);
      onExpandedChange?.(next);
    },
    [expandedPaths, onExpandedChange],
  );

  const contextValue = useMemo(
    () => ({
      expandedPaths,
      folderFileCounts,
      onDownloadFile,
      onDownloadFolder,
      onRemoveFile,
      onRemoveFolder,
      onRenameFile,
      onRenameFolder,
      onSelect,
      onToggleSelection,
      renameFileLabel,
      renameFolderLabel,
      renderFileIcon,
      selectedKeys,
      selectedPath,
      selectionMode,
      togglePath,
    }),
    [
      expandedPaths,
      folderFileCounts,
      onDownloadFile,
      onDownloadFolder,
      onRemoveFile,
      onRemoveFolder,
      onRenameFile,
      onRenameFolder,
      onSelect,
      onToggleSelection,
      renameFileLabel,
      renameFolderLabel,
      renderFileIcon,
      selectedKeys,
      selectedPath,
      selectionMode,
      togglePath,
    ],
  );

  return (
    <DriveFileTreeContext.Provider value={contextValue}>
      <div
        className={cn("rounded-lg border bg-background font-mono text-sm", className)}
        role="tree"
      >
        <div className="p-2">{children}</div>
      </div>
    </DriveFileTreeContext.Provider>
  );
}

// Depth-based left padding instead of nesting each level in its own
// `ml-4 border-l pl-2` wrapper (kui's approach) — a deeply nested tree used
// to draw one vertical guide line per level, which got noisy fast. A flat
// per-row inline padding keeps the indentation without the extra rules.
const driveFileTreeRowStyle = (depth: number): CSSProperties => ({
  paddingLeft: 8 + depth * 14,
});

/**
 * A folder puts this inline padding on its own `<button>`, where it overrides the
 * button's `px-2`. A file row puts it on the wrapper `<div>` instead (so the hover
 * background spans the full row), and the inner button's `px-2` then adds another
 * 8px on top — which left file names 8px to the right of sibling folder names.
 * Drop the base inset here and let `px-2` supply it, so both land at the same x.
 */
const driveFileTreeFileRowStyle = (depth: number): CSSProperties => ({
  paddingLeft: depth * 14,
});

export interface DriveFileTreeFolderProps {
  path: string;
  name: string;
  depth?: number;
  children?: ReactNode;
  /** A flat or windowed list has no nesting to convey these, so rows state them. */
  setSize?: number;
  posInSet?: number;
}

export function DriveFileTreeFolder({
  path,
  name,
  depth = 0,
  children,
  setSize,
  posInSet,
}: DriveFileTreeFolderProps) {
  const messages = useCoreI18n();
  const {
    expandedPaths,
    folderFileCounts,
    togglePath,
    selectedPath,
    selectionMode,
    selectedKeys,
    onToggleSelection,
    onSelect,
    onDownloadFolder,
    onRemoveFolder,
    onRenameFolder,
    renameFolderLabel,
  } = useContext(DriveFileTreeContext);
  const fileCount = folderFileCounts?.get(path);
  const isExpanded = expandedPaths.has(path);
  const isSelected = selectedPath === path;
  const isChecked = selectedKeys.has(fileTreeSelectionKey("folder", path));
  const hasActions = Boolean(onDownloadFolder || onRemoveFolder || onRenameFolder);
  const FolderGlyph = isExpanded ? FolderOpenIcon : FolderIcon;

  return (
    <Collapsible onOpenChange={() => togglePath(path)} open={isExpanded}>
      <div
        className={cn(
          "group/folder-row flex min-h-8 items-center rounded transition-colors duration-150 hover:bg-muted/50 focus-within:bg-muted/50",
          isSelected && "bg-muted",
        )}
        style={driveFileTreeRowStyle(depth)}
      >
        {selectionMode ? (
          <Checkbox
            aria-label={fmt(messages.nodeDetail.selectDriveItem, { name })}
            checked={isChecked}
            className="mr-1"
            onCheckedChange={() => onToggleSelection?.("folder", path)}
            onClick={(event) => event.stopPropagation()}
          />
        ) : null}
        <CollapsibleTrigger asChild>
          <button
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            aria-level={depth + 1}
            aria-posinset={posInSet}
            // Only a tree that tracks a selection says which row is selected.
            aria-selected={selectedPath === undefined ? undefined : isSelected}
            aria-setsize={setSize}
            onClick={() => onSelect?.(path)}
            role="treeitem"
            tabIndex={0}
            type="button"
          >
            <ChevronRightIcon
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform",
                isExpanded && "rotate-90",
              )}
            />
            <FolderGlyph
              className={cn(
                "size-4 shrink-0 text-muted-foreground",
                isSelected && "text-foreground",
              )}
            />
            <span className={cn("truncate", isSelected && "font-medium text-foreground")}>
              {name}
            </span>
            {fileCount === undefined ? null : (
              // A visual summary only: the folder's name stays its accessible name.
              <span
                aria-hidden
                className="shrink-0 font-sans text-muted-foreground text-xs tabular-nums"
                data-folder-file-count={fileCount}
              >
                {fileCount}
              </span>
            )}
          </button>
        </CollapsibleTrigger>
        {hasActions ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={fmt(messages.nodeDetail.folderActionsFor, { name })}
                className="mr-1 flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 outline-none transition-[opacity,color,background-color,transform] duration-150 hover:bg-background/70 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.96] group-hover/folder-row:opacity-100 data-[state=open]:bg-background/70 data-[state=open]:text-foreground data-[state=open]:opacity-100"
                onClick={(event) => event.stopPropagation()}
                type="button"
              >
                <MoreHorizontal aria-hidden className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {onRenameFolder ? (
                <DropdownMenuItem onSelect={() => onRenameFolder(path)}>
                  <Pencil aria-hidden />
                  {renameFolderLabel ?? messages.nodeDetail.renameFolder}
                </DropdownMenuItem>
              ) : null}
              {onDownloadFolder ? (
                <DropdownMenuItem onSelect={() => onDownloadFolder(path)}>
                  <Download aria-hidden />
                  {messages.nodeDetail.downloadFolder}
                </DropdownMenuItem>
              ) : null}
              {onRemoveFolder ? <DropdownMenuSeparator /> : null}
              {onRemoveFolder ? (
                <DropdownMenuItem onSelect={() => onRemoveFolder(path)} variant="destructive">
                  <Trash2 aria-hidden />
                  {messages.nodeDetail.removeFolder}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div>
        <CollapsibleContent>{children}</CollapsibleContent>
      </div>
    </Collapsible>
  );
}

export interface DriveFileTreeFileProps {
  path: string;
  name: string;
  depth?: number;
  /** True when the tree contains folders, i.e. a chevron column exists. */
  alignWithFolders?: boolean;
  setSize?: number;
  posInSet?: number;
}

export function DriveFileTreeFile({
  path,
  name,
  depth = 0,
  alignWithFolders = false,
  setSize,
  posInSet,
}: DriveFileTreeFileProps) {
  const messages = useCoreI18n();
  const {
    selectedPath,
    selectionMode,
    selectedKeys,
    onToggleSelection,
    onSelect,
    onDownloadFile,
    onRemoveFile,
    onRenameFile,
    renameFileLabel,
    renderFileIcon,
  } = useContext(DriveFileTreeContext);
  const isSelected = selectedPath === path;
  const isChecked = selectedKeys.has(fileTreeSelectionKey("file", path));
  const FileGlyph = guessFileTreeIcon(path);
  const fileIcon = renderFileIcon?.(path) ?? (
    <FileGlyph
      aria-hidden
      className={cn("size-4 shrink-0 text-muted-foreground", isSelected && "text-foreground")}
    />
  );
  const hasActions = Boolean(onDownloadFile || onRemoveFile || onRenameFile);

  return (
    <div
      className={cn(
        "group/file-row flex min-h-8 items-center rounded transition-colors duration-150 hover:bg-muted/50 focus-within:bg-muted/50",
        isSelected && "bg-muted",
      )}
      style={driveFileTreeFileRowStyle(depth)}
    >
      {selectionMode ? (
        <Checkbox
          aria-label={fmt(messages.nodeDetail.selectDriveItem, { name })}
          checked={isChecked}
          className="ml-2"
          onCheckedChange={() => onToggleSelection?.("file", path)}
          onClick={(event) => event.stopPropagation()}
        />
      ) : null}
      <button
        aria-level={depth + 1}
        aria-posinset={posInSet}
        aria-selected={selectedPath === undefined ? undefined : isSelected}
        aria-setsize={setSize}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        onClick={() => onSelect?.(path)}
        role="treeitem"
        type="button"
      >
        {/* Reserve the chevron column when the tree has folders, so file names
            line up with sibling folder names; a folder-less Drive skips it and
            avoids indenting every file under a column that is not there. */}
        {alignWithFolders ? <span aria-hidden className="size-4 shrink-0" /> : null}
        {fileIcon}
        <span className={cn("truncate", isSelected && "font-medium text-foreground")}>{name}</span>
      </button>
      {hasActions ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              aria-label={fmt(messages.nodeDetail.fileActionsFor, { name })}
              className="mr-1 flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 outline-none transition-[opacity,color,background-color,transform] duration-150 hover:bg-background/70 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.96] group-hover/file-row:opacity-100 data-[state=open]:bg-background/70 data-[state=open]:text-foreground data-[state=open]:opacity-100"
              onClick={(event) => event.stopPropagation()}
              type="button"
            >
              <MoreHorizontal aria-hidden className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            {onRenameFile ? (
              <DropdownMenuItem onSelect={() => onRenameFile(path)}>
                <Pencil aria-hidden />
                {renameFileLabel ?? messages.nodeDetail.renameFile}
              </DropdownMenuItem>
            ) : null}
            {onDownloadFile ? (
              <DropdownMenuItem onSelect={() => onDownloadFile(path)}>
                <Download aria-hidden />
                {messages.nodeDetail.downloadFile}
              </DropdownMenuItem>
            ) : null}
            {onRemoveFile ? <DropdownMenuSeparator /> : null}
            {onRemoveFile ? (
              <DropdownMenuItem onSelect={() => onRemoveFile(path)} variant="destructive">
                <Trash2 aria-hidden />
                {messages.nodeDetail.removeFromDrive}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
