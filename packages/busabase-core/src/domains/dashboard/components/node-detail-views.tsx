import {
  keepPreviousData,
  type UseQueryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { ZipWriter } from "@zip.js/zip.js";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  FilePreviewVO,
  FileTreeFileVO,
  FileTreeFolderEntryVO,
  FileTreeNodeVO,
  NodeVO,
} from "busabase-contract/types";
import { CodeBlock } from "kui/ai-elements/code-block";
import { Button } from "kui/button";
import { DropdownMenuItem } from "kui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "kui/tooltip";
import { cn } from "kui/utils";
import {
  AppWindow,
  BookOpen,
  Download,
  ExternalLink,
  File,
  FileDown,
  Files,
  FileText,
  Folder,
  Form,
  HardDrive,
  ListChecks,
  RefreshCw,
  Share2,
  Sparkles,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useLocation, useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { AirAppDetailView } from "../../airapp/components/AirAppDetailView";
import { AirAppSidePanelPreview } from "../../airapp/components/RunPanel";
import {
  useAssetContentUrlResolver,
  useAssetDownloadUrlBuilder,
  useResolvedAssetBody,
} from "../../assets/hooks/asset-content-url-context";
import {
  areDocOutlinesEqual,
  DocEditor,
  type DocEditorHandle,
  type DocOutlineItem,
  DocTableOfContents,
  scrollToDocHeading,
  selectDocTocItems,
} from "../../doc/components";
import { exportDocToPdf } from "../../doc/components/export-doc-pdf";
import { useDocImageUpload } from "../../doc/hooks/use-doc-image-upload";
import { docBodyLeadsWithTitle } from "../../doc/utils/leading-title";
import {
  isBrowserNativeNewTabPreviewMimeType,
  isBuiltinDrivePreviewSufficient,
} from "../../filetree/utils/preview-capability";
import { type FileTreeReadme, findRootReadme } from "../../filetree/utils/readme-path";
import { FormDetailView } from "../../form/components/form-detail-view";
import {
  buildFileTreeFolderRenamePlan,
  type FileTreeSelectionKey,
  type FileTreeSelectionKind,
  fileTreeSelectionKey,
  fileTreeZipEntryPath,
  resolveFileTreeSelectedPaths,
} from "../helpers/file-tree-bulk-actions";
import {
  buildFileTreeRenameOperations,
  buildPreviewFileEmbedUrl,
  fileTreeFileName,
  fileTreeParentPath,
  fileTreeZipFileName,
  inferFileTreeMimeType,
  resolveFileTreePreviewKind,
} from "../helpers/file-tree-files";
import { getFileUploadFolderSegments } from "../helpers/file-upload-task";
import { mergeSearchIntoHref } from "../helpers/link-search";
import type { NodePromptScope } from "../helpers/node-agent-prompts";
import { asNodeDetail } from "../helpers/node-detail";
import { NodeAvatar } from "../helpers/node-icons";
import { useNodeLocator } from "../hooks/use-copy-locator";
import { useNodeAgentPrompts } from "../hooks/use-node-agent-prompts";
import { useNodePermissionLevel } from "../hooks/use-node-permission-level";
import { useRegisterTopbarNodeActions } from "../hooks/use-register-topbar-node-actions";
import { useRegisterTopbarNodeInfo } from "../hooks/use-register-topbar-node-info";
import { useReportLoadedNode } from "../hooks/use-report-loaded-node";
import type { LoadedNode } from "../node-detail-registry";
import { type NodeDetailProps, registerNodeDetail } from "../node-detail-registry";
import { registerSidePanelTab, type SidePanelTabProps } from "../side-panel-registry";
import { useSidePanelStore } from "../store/side-panel-store";
import {
  useDashboardVisitorKind,
  useIsAnonymousVisitor,
  useIsPublicShareVisitor,
} from "../visitor-context";
import { useWorkbenchLinkClickHandler } from "../workbench-link-context";
import { AgentPromptsView } from "./agent-prompts-view";
import { AssetMediaPreview, useAssetHostViewer } from "./assets";
import { DriveParsedTextPanel, type DriveParsedTextPayload } from "./drive-parsed-text-panel";
import { MarkdownFieldPreview } from "./field-preview";
import {
  FileDownloadButton,
  FilePreviewSurface,
  useFileFullscreenAvailable,
} from "./file-preview-surface";
import {
  buildFileTree,
  buildFolderEntriesTree,
  collectFolderPaths,
  DriveFileTree,
  FILE_TREE_LANGUAGE_BY_EXTENSION,
  FileTreeRows,
  guessFileTreeLanguage,
  type LoadedFolderEntries,
  renderFileTree,
  type SkillTreeNode,
} from "./file-tree-browser";
import {
  FileTreeBulkRemoveDialog,
  FileTreeFolderRenameDialog,
  type FileTreeMutationMode,
  FileTreeRemoveDialog,
  FileTreeRenameDialog,
  FileTreeUploadControl,
} from "./file-tree-file-actions";
import { useOptionalFileUploadTasks } from "./file-upload-tasks";
import { FileVersionsButton } from "./file-versions-dialog";
import { FolderReadme, ReadmePage } from "./folder-readme";
import { NodeActionsMenu } from "./node-actions-menu";
import { NodeAgentPromptsButton } from "./node-agent-prompts-button";
import { NodeCommentsButton } from "./node-comments";
import { NodePinButton, nodeSidePanelTabId } from "./node-pin-button";
import { NodeShareDialog } from "./node-share-button";
import { PreviewFullscreenButton, usePreviewFullscreen } from "./preview-fullscreen";
import { EmptyState } from "./primitives";
import { FileContentSkeleton, NodeDetailSkeleton } from "./skeletons";
import { SkillOverviewActionBar } from "./skill-overview-action-bar";
import {
  SplitSubmitButton,
  SubmitPermissionProvider,
  useWorkspacePermissionLevel,
} from "./split-submit-button";

// Re-exported for backward compat — these building blocks moved to
// `./file-tree-browser` so `AirAppDetailView` can reuse them without a
// circular import back into this file.
export {
  buildFileTree,
  collectFolderPaths,
  FILE_TREE_LANGUAGE_BY_EXTENSION,
  guessFileTreeLanguage,
  renderFileTree,
  type SkillTreeNode,
};

/**
 * Files per folder page when a Drive is browsed one folder at a time.
 *
 * Small enough that expanding a folder stays instant over a slow link; a folder
 * holding more shows a "Load more files" row.
 */
const FILE_TREE_FOLDER_PAGE_SIZE = 1_000;

const uniqueByPath = (files: FileTreeFileVO[]): FileTreeFileVO[] => {
  const seen = new Set<string>();
  return files.filter((file) => !seen.has(file.path) && Boolean(seen.add(file.path)));
};

const uniqueFoldersByPath = (folders: FileTreeFolderEntryVO[]): FileTreeFolderEntryVO[] => {
  const seen = new Set<string>();
  return folders.filter((folder) => !seen.has(folder.path) && Boolean(seen.add(folder.path)));
};

/** Later pages of one folder, fetched by "Load more files" in that folder. */
interface FolderExtraPages {
  files: FileTreeFileVO[];
  nextCursor: string | null;
  /** How many "Load more" pages these are, so a refresh re-reads as many. */
  pages: number;
  /**
   * Later pages of the folder's SUBFOLDERS. A folder with more than the
   * server's folder cap (1,000) is paged the same way its files are, or the
   * later subfolders would be unreachable.
   */
  folders: FileTreeFolderEntryVO[];
  foldersNextCursor: string | null;
  folderPages: number;
}

/** One file's content, as the shared `/file-trees` read route answers it. */
export type FileTreeFileContent = Awaited<
  ReturnType<BusabaseQueryUtils["fileTrees"]["readFile"]["call"]>
>;

/**
 * A file tree that is not a node: a `skill` cell of a Base record. The view reads
 * and writes through this instead of the `/file-trees` routes, and everything it
 * draws stays the same component a Skill node uses.
 */
export interface FileTreeSource {
  tree: FileTreeNodeVO;
  readFile: (path: string) => {
    queryKey: readonly unknown[];
    queryFn: () => Promise<FileTreeFileContent>;
    staleTime?: number;
  };
  /** Omit where the visitor cannot change the files. */
  saveFile?: (input: {
    file: FileTreeFileContent;
    content: string;
    mergeImmediately: boolean;
  }) => Promise<{ status: "merged" } | { status: "pending"; changeRequestId: string }>;
}

interface FileTreeDetailViewProps {
  orpc: BusabaseQueryUtils;
  /** Show this tree instead of loading the node named by `slug`. */
  source?: FileTreeSource;
  slug: string | null;
  /** Also the `type` discriminator sent to the shared `/file-trees` endpoints. */
  nodeType: "skill" | "drive";
  onNodeLoaded?: NodeDetailProps["onNodeLoaded"];
  /** Hides Pin/Permissions/Delete — used when rendered inside the side panel
   *  preview (see `registerSidePanelTab` calls below), where those node-level
   *  actions don't apply to a "glance at it while working elsewhere" view. */
  hideActions?: boolean;
  /**
   * Renders AirApp-style tabs with this node as the FIRST one, ahead of the file
   * browser. Omit and the view is exactly what it was: a file browser with no tab
   * strip.
   *
   * A prop rather than a `nodeType === "skill"` branch because the two node types
   * sharing this component want different things. A Skill IS a manual — what you
   * want on opening one is what you can ask an agent to do with it, and the files
   * are the implementation. A Drive is storage; its files ARE the point.
   */
  agentPromptsTab?: ReactNode;
  /**
   * Show the node's root `README.html` / `README.md` as an "Overview" tab, first
   * and opened by default. A Skill's `SKILL.md` is written for agents; the
   * README is the page a person reads. No README, no tab — the view is exactly
   * what it was without this prop.
   */
  readmeTab?: boolean;
  /**
   * Pinned under the Overview tab's README, outside its frame. Gets a callback
   * that switches to the Agent prompts tab, so a Skill can put its prompts one
   * click away from the page that explains it without the README repeating them.
   */
  overviewFooter?: (openPrompts: () => void) => ReactNode;
  labels: {
    notFoundTitle: string;
    notFoundBody: string;
    selectBody: string;
    skeletonVariant: "skill";
  };
}

/** Read one file from wherever this tree lives: its node, or the caller's source. */
const readFileTreeFileOptions = ({
  filePath,
  nodeId,
  nodeType,
  orpc,
  source,
}: {
  filePath: string;
  nodeId: string;
  nodeType: "skill" | "drive";
  orpc: BusabaseQueryUtils;
  source: FileTreeSource | undefined;
}): UseQueryOptions<FileTreeFileContent> => {
  if (source) return source.readFile(filePath);
  const { queryKey, queryFn } = orpc.fileTrees.readFile.queryOptions({
    input: { nodeId, filePath, type: nodeType },
  });
  return { queryKey, queryFn } as unknown as UseQueryOptions<FileTreeFileContent>;
};

export function FileTreeDetailView({
  orpc,
  source,
  slug,
  nodeType,
  onNodeLoaded,
  hideActions = false,
  agentPromptsTab,
  readmeTab = false,
  overviewFooter,
  labels,
}: FileTreeDetailViewProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const queryClient = useQueryClient();
  const [, rawSetLocation] = useLocation();
  const currentSearch = useSearch();
  const setLocation = useCallback(
    (to: string) => rawSetLocation(mergeSearchIntoHref(to, currentSearch)),
    [rawSetLocation, currentSearch],
  );
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState<FileTreeTab | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [fileTreeScroller, setFileTreeScroller] = useState<HTMLDivElement | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const fileEditorRef = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState<null | "save" | "changeRequest">(null);
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<FileTreeFileVO | null>(null);
  const [removeTarget, setRemoveTarget] = useState<FileTreeFileVO | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<FileTreeSelectionKey>>(new Set());
  const [bulkRemoveOpen, setBulkRemoveOpen] = useState(false);
  const [folderRemoveTarget, setFolderRemoveTarget] = useState<string | null>(null);
  const [folderRenameTarget, setFolderRenameTarget] = useState<string | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  // A Drive past the server's inline limit (`nodes.get` embeds at most 1,000
  // files and sets `filesTruncated`) is browsed one folder at a time: each
  // expanded folder reads its own direct entries. Later pages of a folder that
  // holds more than one page live here, keyed by folder path.
  const [folderExtraPages, setFolderExtraPages] = useState<Record<string, FolderExtraPages>>({});
  // Which folder is paging, and which of its two lists: a folder can have more
  // files AND more subfolders than one response carries.
  const [folderPaging, setFolderPaging] = useState<{
    folder: string;
    kind: "files" | "folders";
  } | null>(null);
  const [folderPagingError, setFolderPagingError] = useState<{
    folder: string;
    message: string;
  } | null>(null);
  const [builtinPreviewPath, setBuiltinPreviewPath] = useState<string | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [remotePreview, setRemotePreview] = useState<
    // `attempt` is the retry generation, not decoration: pressing Retry bumps
    // `previewAttempt`, which is what re-runs this effect. Dropping the field
    // would make that dependency look unused.
    | { path: string; status: "loading"; attempt: number }
    | { path: string; status: "resolved"; result: FilePreviewVO }
    | null
  >(null);
  const previewRequestRef = useRef(0);
  const isAnonymous = useIsAnonymousVisitor();
  // Remote previews are on the Embed Link's surface but not a public share's.
  const isPublicShareVisitor = useIsPublicShareVisitor();
  const buildDownloadUrl = useAssetDownloadUrlBuilder();
  const resolveAssetUrl = useAssetContentUrlResolver();
  const uploadTasks = useOptionalFileUploadTasks();

  const fileTreeQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: nodeType } }),
    enabled: Boolean(slug) && !source,
  });
  // `nodes.get` is one route for every node type, so narrow to this view's branch.
  const loadedTree = asNodeDetail(fileTreeQuery.isError ? undefined : fileTreeQuery.data, nodeType);
  const fileTree = source?.tree ?? loadedTree;
  const permissionLevel = useNodePermissionLevel(loadedTree);
  const canPropose = !isAnonymous && hasApiKeyLevel(permissionLevel, "changeRequest");
  const canChangeFiles = nodeType === "drive" && !hideActions && canPropose;
  const canSelectDrive =
    nodeType === "drive" && !hideActions && !isAnonymous && hasApiKeyLevel(permissionLevel, "read");
  useReportLoadedNode(source ? undefined : fileTree?.node, onNodeLoaded);
  // `enabled: !hideActions` keeps the side-panel preview instance of this
  // same component (rendered with `hideActions`) from ever touching the
  // shared topbar slot that the real page's instance owns.
  useRegisterTopbarNodeActions(
    fileTree && !isAnonymous ? (
      <>
        {agentPromptsTab ? null : (
          <NodeAgentPromptsButton
            orpc={orpc}
            nodeId={fileTree.node.id}
            nodeName={fileTree.node.name}
            nodeType={nodeType}
          />
        )}
        <NodeCommentsButton nodeId={fileTree.node.id} nodeName={fileTree.node.name} orpc={orpc} />
        <NodePinButton
          payload={{ nodeId: fileTree.node.id }}
          tabId={nodeSidePanelTabId(nodeType, fileTree.node.id)}
          tabType={`${nodeType}-preview`}
          title={fileTree.node.name}
        />
        <NodeActionsMenu
          nodeId={fileTree.node.id}
          nodeName={fileTree.node.name}
          nodeSlug={fileTree.node.slug}
          nodeType={nodeType}
          orpc={orpc}
        />
      </>
    ) : null,
    !hideActions && !isAnonymous,
  );
  useRegisterTopbarNodeInfo(
    fileTree
      ? {
          description: fileTree.node.description,
          nodeId: fileTree.node.id,
          nodeName: fileTree.node.name,
          nodeSlug: fileTree.node.slug,
          nodeType,
          orpc,
        }
      : null,
    !hideActions,
  );

  // Reset the open file when switching file-tree nodes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on slug change
  useEffect(() => {
    setOpenPath(null);
    setIsEditing(false);
    setDraft("");
    setFileActionError(null);
    setRenameTarget(null);
    setRemoveTarget(null);
    setSelectionMode(false);
    setSelectedKeys(new Set());
    setBulkRemoveOpen(false);
    setFolderRemoveTarget(null);
    setFolderRenameTarget(null);
    setBuiltinPreviewPath(null);
    setRemotePreview(null);
    setFolderExtraPages({});
    setFolderPaging(null);
    setFolderPagingError(null);
  }, [slug]);

  useEffect(() => {
    const completed = uploadTasks?.lastCompleted;
    if (!completed?.merged || completed.nodeId !== fileTree?.node.id) return;
    if (completed.folder) {
      setExpandedPaths((current) => {
        const next = new Set(current);
        for (const segment of getFileUploadFolderSegments(completed.folder)) next.add(segment);
        return next;
      });
    }
    if (completed.firstPath) setOpenPath(completed.firstPath);
  }, [fileTree?.node.id, uploadTasks?.lastCompleted]);

  const fileQuery = useQuery({
    ...readFileTreeFileOptions({
      filePath: openPath ?? "",
      nodeId: fileTree?.node.id ?? "",
      nodeType,
      orpc,
      source,
    }),
    enabled: Boolean(fileTree && openPath),
  });
  const previewConfigQuery = useQuery({
    ...orpc.fileTrees.previewConfig.queryOptions({}),
    enabled: nodeType === "drive" && Boolean(slug) && !isPublicShareVisitor,
  });
  const createCr = useMutation(orpc.fileTrees.createChangeRequest.mutationOptions());
  const { mutateAsync: preparePreviewAsync } = useMutation(
    orpc.fileTrees.preparePreview.mutationOptions(),
  );

  // Only a provider that is actually usable reaches the remote path. A broken
  // or half-finished configuration keeps Drive rendering through the built-in
  // preview instead of turning every file into an error card; the problem stays
  // visible in Settings > File Preview and in the server logs. The server
  // enforces the same rule for the Embed and public API surfaces.
  const remotePreviewEnabled =
    !isPublicShareVisitor &&
    previewConfigQuery.data?.provider === "previewfile" &&
    previewConfigQuery.data.status === "ready";
  // Same predicate the server enforces, so a Markdown/code/image/PDF file never
  // pays for a round trip that could only answer "use the built-in preview".
  // This has to gate BOTH the request below and the render branch further down:
  // skipping only the request leaves the remote panel waiting for an answer that
  // is never coming.
  const builtinPreviewSufficient =
    Boolean(openPath) &&
    Boolean(fileQuery.data) &&
    isBuiltinDrivePreviewSufficient({
      path: openPath ?? "",
      mimeType: fileQuery.data?.mimeType ?? "",
    });

  useEffect(() => {
    const requestId = previewRequestRef.current + 1;
    previewRequestRef.current = requestId;
    if (
      nodeType !== "drive" ||
      !remotePreviewEnabled ||
      !fileTree ||
      !openPath ||
      !fileQuery.data ||
      isEditing ||
      builtinPreviewPath === openPath ||
      builtinPreviewSufficient
    ) {
      setRemotePreview(null);
      return;
    }

    const requestedPath = openPath;
    setRemotePreview({ path: requestedPath, status: "loading", attempt: previewAttempt });
    void preparePreviewAsync({ nodeId: fileTree.node.id, filePath: requestedPath, type: "drive" })
      .then((result) => {
        if (previewRequestRef.current !== requestId) return;
        setRemotePreview({ path: requestedPath, status: "resolved", result });
      })
      .catch(() => {
        if (previewRequestRef.current !== requestId) return;
        setRemotePreview({
          path: requestedPath,
          status: "resolved",
          result: {
            state: "unavailable",
            provider: "previewfile",
            reason: "service_unavailable",
            retryable: true,
          },
        });
      });
  }, [
    builtinPreviewPath,
    fileQuery.data,
    fileTree,
    isEditing,
    nodeType,
    openPath,
    preparePreviewAsync,
    previewAttempt,
    remotePreviewEnabled,
    builtinPreviewSufficient,
  ]);

  // A complete detail is the whole tree in memory, as before. A truncated one
  // switches to folder mode: nothing below the root is read until expanded.
  const folderMode = fileTree?.filesTruncated === true;
  // Every folder whose entries the tree needs: the root, plus what is expanded.
  // Sorted so the query list is stable across renders.
  const wantedFolders = useMemo(
    () => (folderMode ? ["", ...[...expandedPaths].sort()] : []),
    [expandedPaths, folderMode],
  );
  const folderQueries = useQueries({
    queries: wantedFolders.map((folder) => ({
      ...orpc.fileTrees.listEntries.queryOptions({
        input: {
          nodeId: fileTree?.node.id ?? "",
          type: nodeType,
          folder,
          limit: FILE_TREE_FOLDER_PAGE_SIZE,
        },
      }),
      enabled: Boolean(fileTree) && folderMode,
      placeholderData: keepPreviousData,
      // Freshness comes from the detail: a folder only re-reads when `nodes.get`
      // does (see below), so collapsing and re-expanding costs nothing.
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });
  // Folder pages follow the detail: whenever `nodes.get` refetches (a save, an
  // upload, a live-sync reconnect), every open folder re-reads with it — and
  // as far down as the user had paged, so an Agent writing one file does not
  // throw away the 2,000 rows someone just clicked through.
  const detailRevision = fileTreeQuery.dataUpdatedAt;
  const lastDetailRevision = useRef(detailRevision);
  const folderExtraPagesRef = useRef(folderExtraPages);
  folderExtraPagesRef.current = folderExtraPages;
  useEffect(() => {
    const previous = lastDetailRevision.current;
    if (previous === detailRevision) return;
    lastDetailRevision.current = detailRevision;
    // The first arrival is the initial load; the folder queries start on their own.
    if (previous === 0 || !folderMode || !fileTree) return;
    const nodeId = fileTree.node.id;
    const pageOptions = (folder: string, page: { after?: string; foldersAfter?: string } = {}) =>
      orpc.fileTrees.listEntries.queryOptions({
        input: {
          nodeId,
          type: nodeType,
          folder,
          limit: FILE_TREE_FOLDER_PAGE_SIZE,
          after: page.after,
          foldersAfter: page.foldersAfter,
        },
      });
    const rewalk = async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.fileTrees.listEntries.key() });
      const next: Record<string, FolderExtraPages> = {};
      for (const [folder, extra] of Object.entries(folderExtraPagesRef.current)) {
        const first = queryClient.getQueryData(pageOptions(folder).queryKey);
        let cursor = first?.nextCursor ?? null;
        const files: FileTreeFileVO[] = [];
        for (let page = 0; page < extra.pages && cursor; page += 1) {
          const read = await queryClient.fetchQuery({
            ...pageOptions(folder, { after: cursor }),
            staleTime: 0,
          });
          files.push(...read.files);
          cursor = read.nextCursor;
        }
        let folderCursor = first?.foldersNextCursor ?? null;
        const folders: FileTreeFolderEntryVO[] = [];
        for (let page = 0; page < extra.folderPages && folderCursor; page += 1) {
          const read = await queryClient.fetchQuery({
            ...pageOptions(folder, { foldersAfter: folderCursor }),
            staleTime: 0,
          });
          folders.push(...read.folders);
          folderCursor = read.foldersNextCursor;
        }
        next[folder] = {
          files,
          nextCursor: cursor,
          pages: extra.pages,
          folders,
          foldersNextCursor: folderCursor,
          folderPages: extra.folderPages,
        };
      }
      // A newer refresh (or another Drive) owns the state now.
      if (lastDetailRevision.current !== detailRevision) return;
      setFolderExtraPages(next);
      setFolderPagingError(null);
    };
    void rewalk().catch(() => {
      // The visible pages stay as they were; the next refresh tries again.
    });
  }, [detailRevision, fileTree, folderMode, nodeType, orpc, queryClient]);
  const loadedFolders = useMemo(() => {
    const loaded: Record<
      string,
      LoadedFolderEntries & { nextCursor: string | null; foldersNextCursor: string | null }
    > = {};
    wantedFolders.forEach((folder, index) => {
      const data = folderQueries[index]?.data;
      if (!data) return;
      const extra = folderExtraPages[folder];
      loaded[folder] = {
        // Same dedupe for subfolders: a fresh first page can overlap the later
        // folder pages loaded on top of the previous one.
        folders: extra ? uniqueFoldersByPath([...data.folders, ...extra.folders]) : data.folders,
        // Dedupe: for a moment a fresh first page can overlap the later pages
        // loaded on top of the previous one.
        files: extra ? uniqueByPath([...data.files, ...extra.files]) : data.files,
        nextCursor: extra ? extra.nextCursor : data.nextCursor,
        foldersNextCursor: extra ? extra.foldersNextCursor : data.foldersNextCursor,
      };
    });
    return loaded;
  }, [folderExtraPages, folderQueries, wantedFolders]);
  const folderLoading = (folder: string) => {
    const index = wantedFolders.indexOf(folder);
    return index >= 0 && Boolean(folderQueries[index]?.isPending);
  };
  const folderLoadError = (folder: string) => {
    const index = wantedFolders.indexOf(folder);
    return index >= 0 ? folderQueries[index]?.error : null;
  };

  // Everything else in this view (selection, the open file, rename checks)
  // works off `files`: the whole list for a complete detail, or every file in
  // the folders loaded so far.
  const inlineFiles = fileTree?.files;
  const files = useMemo(() => {
    if (!folderMode) return inlineFiles ?? [];
    return Object.values(loadedFolders).flatMap((entries) => entries.files);
  }, [folderMode, inlineFiles, loadedFolders]);
  // Total on the server, never how many happen to be in hand — a Drive showing
  // 1,000 of its 46,188 files must still say 46,188.
  const totalFileCount = Math.max(fileTree?.fileCount ?? 0, files.length);
  const hasMoreFiles = folderMode || files.length < totalFileCount;
  const loadMoreFolderFiles = useCallback(
    async (folder: string) => {
      const cursor = loadedFolders[folder]?.nextCursor;
      if (!fileTree || folderPaging !== null || !cursor) return;
      setFolderPaging({ folder, kind: "files" });
      setFolderPagingError(null);
      try {
        const page = await queryClient.fetchQuery(
          orpc.fileTrees.listEntries.queryOptions({
            input: {
              nodeId: fileTree.node.id,
              type: nodeType,
              folder,
              limit: FILE_TREE_FOLDER_PAGE_SIZE,
              after: cursor,
            },
          }),
        );
        setFolderExtraPages((current) => ({
          ...current,
          [folder]: {
            files: [...(current[folder]?.files ?? []), ...page.files],
            nextCursor: page.nextCursor,
            pages: (current[folder]?.pages ?? 0) + 1,
            folders: current[folder]?.folders ?? [],
            foldersNextCursor: current[folder]?.foldersNextCursor ?? null,
            folderPages: current[folder]?.folderPages ?? 0,
          },
        }));
      } catch (caught) {
        setFolderPagingError({
          folder,
          message: presentCoreError(
            messages,
            locale,
            caught,
            messages.nodeDetail.fileListPartialFailed,
          ),
        });
      } finally {
        setFolderPaging(null);
      }
    },
    [fileTree, folderPaging, loadedFolders, locale, messages, nodeType, orpc, queryClient],
  );
  // Subfolders of one folder, past the server's per-response folder cap.
  const loadMoreFolders = useCallback(
    async (folder: string) => {
      const cursor = loadedFolders[folder]?.foldersNextCursor;
      if (!fileTree || folderPaging !== null || !cursor) return;
      setFolderPaging({ folder, kind: "folders" });
      setFolderPagingError(null);
      try {
        const page = await queryClient.fetchQuery(
          orpc.fileTrees.listEntries.queryOptions({
            input: {
              nodeId: fileTree.node.id,
              type: nodeType,
              folder,
              foldersAfter: cursor,
            },
          }),
        );
        setFolderExtraPages((current) => ({
          ...current,
          [folder]: {
            files: current[folder]?.files ?? [],
            nextCursor: current[folder]?.nextCursor ?? null,
            pages: current[folder]?.pages ?? 0,
            folders: [...(current[folder]?.folders ?? []), ...page.folders],
            foldersNextCursor: page.foldersNextCursor,
            folderPages: (current[folder]?.folderPages ?? 0) + 1,
          },
        }));
      } catch (caught) {
        setFolderPagingError({
          folder,
          message: presentCoreError(
            messages,
            locale,
            caught,
            messages.nodeDetail.fileListPartialFailed,
          ),
        });
      } finally {
        setFolderPaging(null);
      }
    },
    [fileTree, folderPaging, loadedFolders, locale, messages, nodeType, orpc, queryClient],
  );
  // The status row under a folder (or under the root) in folder mode.
  const renderFolderFooter = (folder: string, depth: number): ReactNode => {
    if (!folderMode) return null;
    const style = { paddingLeft: 8 + depth * 14 + 22 };
    if (folderLoading(folder)) {
      return (
        <div className="py-1 text-muted-foreground text-xs" style={style}>
          {messages.common.loading}
        </div>
      );
    }
    const loadError = folderLoadError(folder);
    const pagingError = folderPagingError?.folder === folder ? folderPagingError.message : null;
    const errorText =
      pagingError ??
      (loadError
        ? presentCoreError(messages, locale, loadError, messages.nodeDetail.fileListPartialFailed)
        : null);
    const hasMore = Boolean(loadedFolders[folder]?.nextCursor);
    const hasMoreFolders = Boolean(loadedFolders[folder]?.foldersNextCursor);
    if (!errorText && !hasMore && !hasMoreFolders) return null;
    const pagingFiles = folderPaging?.folder === folder && folderPaging.kind === "files";
    const pagingFolders = folderPaging?.folder === folder && folderPaging.kind === "folders";
    return (
      <div className="flex flex-col items-start gap-1 py-1" style={style}>
        {errorText ? <p className="text-destructive text-xs">{errorText}</p> : null}
        {hasMore ? (
          <Button
            className="h-6 w-fit px-2 text-xs"
            disabled={folderPaging !== null}
            onClick={() => void loadMoreFolderFiles(folder)}
            size="sm"
            type="button"
            variant="outline"
          >
            {pagingFiles ? messages.common.loading : messages.nodeDetail.loadMoreFiles}
          </Button>
        ) : null}
        {hasMoreFolders ? (
          <Button
            className="h-6 w-fit px-2 text-xs"
            disabled={folderPaging !== null}
            onClick={() => void loadMoreFolders(folder)}
            size="sm"
            type="button"
            variant="outline"
          >
            {pagingFolders ? messages.common.loading : messages.nodeDetail.loadMoreFolders}
          </Button>
        ) : null}
      </div>
    );
  };

  const tree = useMemo(
    () => (folderMode ? buildFolderEntriesTree(loadedFolders) : buildFileTree(files)),
    [files, folderMode, loadedFolders],
  );
  const expandedFolders = useMemo(() => new Set(collectFolderPaths(tree)), [tree]);
  const filePaths = useMemo(() => new Set(files.map((file) => file.path)), [files]);
  const filesByPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const parsedTextTabId = fileTree ? `drive-parsed-text-${fileTree.node.id}` : null;
  const parsedTextOpen = useSidePanelStore(
    (state) => state.isOpen && state.activeTabId === parsedTextTabId,
  );

  useEffect(() => {
    if (nodeType !== "drive" || hideActions || isAnonymous || !parsedTextTabId || !fileTree) return;
    const panel = useSidePanelStore.getState();
    if (!panel.tabs.some((tab) => tab.id === parsedTextTabId)) return;
    const file = openPath ? filesByPath.get(openPath) : null;
    if (!file) {
      if (openPath || files.length === 0) panel.closeTab(parsedTextTabId);
      return;
    }
    panel.updateTabPayload(parsedTextTabId, { assetId: file.assetId, filePath: openPath });
  }, [
    fileTree,
    files.length,
    filesByPath,
    hideActions,
    isAnonymous,
    nodeType,
    openPath,
    parsedTextTabId,
  ]);
  const selectedFilePaths = useMemo(
    () => resolveFileTreeSelectedPaths(selectedKeys, files),
    [files, selectedKeys],
  );
  const allFilesSelected = Boolean(files.length) && selectedFilePaths.length === files.length;

  const toggleSelection = useCallback((kind: FileTreeSelectionKind, path: string) => {
    const key = fileTreeSelectionKey(kind, path);
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedKeys(new Set()), []);

  const selectAllFiles = useCallback(() => {
    setSelectedKeys(new Set(files.map((file) => fileTreeSelectionKey("file", file.path))));
  }, [files]);

  useEffect(() => {
    const validKeys = new Set<FileTreeSelectionKey>([
      ...files.map((file) => fileTreeSelectionKey("file", file.path)),
      ...collectFolderPaths(tree).map((path) => fileTreeSelectionKey("folder", path)),
    ]);
    setSelectedKeys((current) => {
      const next = new Set([...current].filter((key) => validKeys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [files, tree]);
  useEffect(() => {
    if (!fileTree || openPath) {
      return;
    }
    const entryFile = files.find((file) => file.path === fileTree.entryFile) ?? files[0];
    if (entryFile) {
      setOpenPath(entryFile.path);
    }
  }, [fileTree, files, openPath]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset expansion only when opening another file-tree node
  useEffect(() => {
    // A Drive opens collapsed: expanding everything costs a row per file (and, when
    // truncated, a read per folder). The effect below reveals the open file. A
    // Skill's handful of files reads better laid out.
    setExpandedPaths(folderMode || nodeType === "drive" ? new Set() : expandedFolders);
  }, [fileTree?.node.id]);

  // Whatever opened the file, its row has to be reachable. Keyed on the path alone
  // so that collapsing the folder of the open file stays collapsed.
  useEffect(() => {
    if (!openPath) return;
    const ancestors = getFileUploadFolderSegments(fileTreeParentPath(openPath));
    setExpandedPaths((current) =>
      ancestors.every((path) => current.has(path)) ? current : new Set([...current, ...ancestors]),
    );
  }, [openPath]);

  const selectFile = useCallback(
    (path: string) => {
      // FileTreeFolder also fires onSelect; only react to real files.
      if (filePaths.has(path)) {
        setOpenPath(path);
        setIsEditing(false);
        setDraft("");
        setFileActionError(null);
        setBuiltinPreviewPath(null);
      }
    },
    [filePaths],
  );

  type FileMutationOperation =
    | {
        kind: "create";
        path: string;
        assetId: string;
        displayName?: string;
        mimeType?: string;
      }
    | { kind: "delete"; path: string; baseContentHash?: string };

  const submitFileOperations = async ({
    message,
    mode,
    nextPath,
    operations,
    successMessage,
  }: {
    message: string;
    mode: FileTreeMutationMode;
    nextPath: string | null;
    operations: FileMutationOperation[];
    successMessage: string;
  }) => {
    if (!fileTree) throw new Error(messages.nodeDetail.couldNotSave);
    const changeRequest = await createCr.mutateAsync({
      autoMerge: mode === "immediate",
      message,
      nodeId: fileTree.node.id,
      operations,
      submittedBy: "web-editor",
      type: nodeType,
    });

    if (changeRequest.status !== "merged") {
      setLocation(`/inbox/${changeRequest.id}`);
      return false;
    }

    const deletedPaths = operations
      .filter(
        (operation): operation is Extract<FileMutationOperation, { kind: "delete" }> =>
          operation.kind === "delete",
      )
      .map((operation) => operation.path);
    await Promise.all(
      deletedPaths.map((path) =>
        queryClient.cancelQueries({
          queryKey: orpc.fileTrees.readFile.queryOptions({
            input: { filePath: path, nodeId: fileTree.node.id, type: nodeType },
          }).queryKey,
        }),
      ),
    );
    for (const path of deletedPaths) {
      queryClient.removeQueries({
        queryKey: orpc.fileTrees.readFile.queryOptions({
          input: { filePath: path, nodeId: fileTree.node.id, type: nodeType },
        }).queryKey,
      });
    }
    setOpenPath(nextPath);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: orpc.nodes.get.queryOptions({
          input: { nodeId: fileTree.node.id, type: nodeType },
        }).queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: orpc.assets.list.key() }),
    ]);
    await fileTreeQuery.refetch();
    setIsEditing(false);
    setDraft("");
    setFileActionError(null);
    toast.success(successMessage);
    return true;
  };

  const readFileForAction = async (path: string) => {
    if (!fileTree) throw new Error(messages.nodeDetail.couldNotReadFile);
    return queryClient.fetchQuery(
      orpc.fileTrees.readFile.queryOptions({
        input: { filePath: path, nodeId: fileTree.node.id, type: nodeType },
      }),
    );
  };

  const uploadFiles = async (
    files: File[],
    folder: string,
    mode: FileTreeMutationMode,
    replacePaths: string[],
  ) => {
    if (!fileTree) return;
    if (!uploadTasks) throw new Error("File uploads require FileUploadTaskProvider");
    // Pin each replaced file to the hash we read now, so the merge rejects the
    // overwrite if someone else changed that file in the meantime.
    const currentFiles = await Promise.all(replacePaths.map((path) => readFileForAction(path)));
    const replace = new Map<string, string | null>(
      replacePaths.map((path, index) => [path, currentFiles[index]?.contentHash || null]),
    );
    uploadTasks.enqueue({
      files,
      folder,
      mode,
      nodeId: fileTree.node.id,
      nodeName: fileTree.node.name,
      nodeType,
      ...(replace.size > 0 ? { replace } : {}),
    });
  };

  const renameFile = async (nextName: string, mode: FileTreeMutationMode) => {
    if (!renameTarget) return;
    const current = await readFileForAction(renameTarget.path);
    const { nextPath, operations } = buildFileTreeRenameOperations(
      renameTarget,
      nextName,
      current.contentHash || undefined,
    );
    await submitFileOperations({
      message: `Rename ${renameTarget.path} to ${nextPath}`,
      mode,
      nextPath,
      operations,
      successMessage: messages.nodeDetail.fileRenamed,
    });
    setRenameTarget(null);
  };

  const removeFile = async (mode: FileTreeMutationMode) => {
    if (!removeTarget) return;
    const current = await readFileForAction(removeTarget.path);
    const fileIndex = files.findIndex((file) => file.path === removeTarget.path);
    const nextFile = files[fileIndex + 1] ?? (fileIndex > 0 ? files[fileIndex - 1] : undefined);
    await submitFileOperations({
      message: `Remove ${removeTarget.path} from ${nodeType}`,
      mode,
      nextPath: nextFile?.path ?? null,
      operations: [
        {
          kind: "delete",
          path: removeTarget.path,
          ...(current.contentHash ? { baseContentHash: current.contentHash } : {}),
        },
      ],
      successMessage: messages.nodeDetail.fileRemoved,
    });
    setRemoveTarget(null);
  };

  const downloadFile = (path: string) => {
    try {
      const current = filesByPath.get(path);
      if (!current?.assetId) throw new Error(messages.nodeDetail.fileDownloadFailed);
      const anchor = document.createElement("a");
      anchor.href = buildDownloadUrl(
        current.assetId,
        current.displayName ?? fileTreeFileName(path),
      );
      anchor.download = current.displayName ?? fileTreeFileName(path);
      anchor.click();
    } catch (caught) {
      toast.error(
        presentCoreError(messages, locale, caught, messages.nodeDetail.fileDownloadFailed),
      );
    }
  };

  const downloadFileTreePaths = async (paths: string[], archiveName: string) => {
    if (paths.length === 0 || zipBusy) return;
    setZipBusy(true);
    let zipWriter: ZipWriter<Blob> | null = null;
    let writerClosed = false;
    try {
      // zip.js (~70 KB gzipped) is only needed when someone downloads files as a zip, so it
      // loads here instead of with every workspace page.
      const { BlobReader, BlobWriter, ZipWriter } = await import("@zip.js/zip.js");
      zipWriter = new ZipWriter(new BlobWriter("application/zip"));
      for (const path of paths) {
        const current = await readFileForAction(path);
        const blob = current.assetUrl
          ? await fetch(current.assetUrl).then((response) => {
              if (!response.ok) throw new Error(messages.nodeDetail.filesDownloadFailed);
              return response.blob();
            })
          : new Blob([current.content], { type: current.mimeType });
        await zipWriter.add(fileTreeZipEntryPath(path), new BlobReader(blob));
      }
      const archive = await zipWriter.close();
      writerClosed = true;
      const url = URL.createObjectURL(archive);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileTreeZipFileName(archiveName);
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(
        fmt(messages.nodeDetail.filesDownloaded, {
          count: paths.length,
        }),
      );
    } catch (caught) {
      if (zipWriter && !writerClosed) {
        await zipWriter.close().catch(() => undefined);
      }
      toast.error(
        presentCoreError(messages, locale, caught, messages.nodeDetail.filesDownloadFailed),
      );
    } finally {
      setZipBusy(false);
    }
  };

  const buildDeleteOperations = async (paths: string[]): Promise<FileMutationOperation[]> => {
    const currentFiles = await Promise.all(paths.map((path) => readFileForAction(path)));
    return currentFiles.map((current, index) => ({
      kind: "delete",
      path: paths[index] as string,
      ...(current.contentHash ? { baseContentHash: current.contentHash } : {}),
    }));
  };

  const removeDrivePaths = async (paths: string[], mode: FileTreeMutationMode, message: string) => {
    if (paths.length === 0) return;
    const pathSet = new Set(paths);
    const nextFile = files.find((file) => !pathSet.has(file.path));
    const operations = await buildDeleteOperations(paths);
    await submitFileOperations({
      message,
      mode,
      nextPath: nextFile?.path ?? null,
      operations,
      successMessage: fmt(messages.nodeDetail.filesRemoved, { count: paths.length }),
    });
    clearSelection();
    setFolderRemoveTarget(null);
  };

  const folderFilePaths = (folderPath: string): string[] =>
    files.filter((file) => file.path.startsWith(`${folderPath}/`)).map((file) => file.path);

  const renameFolder = async (nextName: string, mode: FileTreeMutationMode) => {
    if (!folderRenameTarget || !fileTree) return;
    const currentFolderPath = folderRenameTarget;
    const initialPlan = buildFileTreeFolderRenamePlan({
      existingPaths: filePaths,
      files,
      folderPath: currentFolderPath,
      nextName,
    });
    if (!initialPlan.ok) {
      throw new Error(
        initialPlan.reason === "collision"
          ? messages.nodeDetail.folderRenameConflict.replace("{path}", initialPlan.paths[0] ?? "")
          : messages.nodeDetail.folderRenameFailed,
      );
    }
    const currentFiles = await Promise.all(
      initialPlan.plan.sourcePaths.map((path) => readFileForAction(path)),
    );
    const contentHashes = new Map(
      currentFiles.map((file) => [file.path, file.contentHash] as const),
    );
    const result = buildFileTreeFolderRenamePlan({
      contentHashes,
      existingPaths: filePaths,
      files,
      folderPath: currentFolderPath,
      nextName,
    });
    if (!result.ok) throw new Error(messages.nodeDetail.folderRenameFailed);
    const mappedOpenPath =
      openPath?.startsWith(`${currentFolderPath}/`) === true
        ? `${result.plan.nextFolderPath}/${openPath.slice(currentFolderPath.length + 1)}`
        : (result.plan.targetPaths[0] ?? null);
    const merged = await submitFileOperations({
      message: `Rename folder ${currentFolderPath} to ${result.plan.nextFolderPath}`,
      mode,
      nextPath: mappedOpenPath,
      operations: result.plan.operations,
      successMessage: fmt(messages.nodeDetail.folderRenamed, {
        count: result.plan.sourcePaths.length,
      }),
    });
    if (merged) {
      setExpandedPaths((current) => {
        const next = new Set<string>();
        for (const path of current) {
          next.add(
            path === currentFolderPath || path.startsWith(`${currentFolderPath}/`)
              ? `${result.plan.nextFolderPath}${path.slice(currentFolderPath.length)}`
              : path,
          );
        }
        next.add(result.plan.nextFolderPath);
        return next;
      });
    }
    setFolderRenameTarget(null);
    clearSelection();
  };

  const startEditingFile = () => {
    if (!fileQuery.data || fileQuery.data.encoding !== "utf8") {
      return;
    }
    setDraft(fileQuery.data.content);
    setFileActionError(null);
    setIsEditing(true);
  };

  // Clicking Edit should let the user type straight away — caret at the top,
  // not at the end of a long file.
  useEffect(() => {
    if (!isEditing) return;
    fileEditorRef.current?.setSelectionRange(0, 0);
    fileEditorRef.current?.focus();
  }, [isEditing]);

  const cancelEditingFile = () => {
    setIsEditing(false);
    setDraft("");
    setFileActionError(null);
  };

  const saveFile = async (mode: "save" | "changeRequest") => {
    if (!fileTree || !openPath || !fileQuery.data) {
      return;
    }
    setBusy(mode);
    setFileActionError(null);
    try {
      if (source) {
        if (!source.saveFile) return;
        const saved = await source.saveFile({
          file: fileQuery.data,
          content: draft,
          mergeImmediately: mode === "save",
        });
        if (saved.status === "pending") {
          setLocation(`/inbox/${saved.changeRequestId}`);
          return;
        }
        setIsEditing(false);
        setDraft("");
        return;
      }
      // `autoMerge` carries the button's intent to the endpoint, which decides and
      // applies it in the same request. It used to be omitted, so the endpoint's
      // permission-aware default answered BOTH modes the same way: "Request
      // review" already merged the file for a write-capable user, and the two
      // calls below then re-approved an already-merged change request.
      const changeRequest = await createCr.mutateAsync({
        nodeId: fileTree.node.id,
        type: nodeType,
        message: `Update ${openPath}`,
        autoMerge: mode === "save",
        operations: [
          {
            kind: "update",
            path: openPath,
            content: draft,
            baseContentHash: fileQuery.data.contentHash,
          },
        ],
      });
      // Branch on the result, not the requested mode: `autoMerge: true` is not a
      // permission override, so an actor without write on the node still gets a
      // pending request back and belongs in the inbox rather than in an error.
      if (changeRequest.status !== "merged") {
        setLocation(`/inbox/${changeRequest.id}`);
        return;
      }
      await queryClient.invalidateQueries({
        queryKey: orpc.nodes.get.queryOptions({
          input: { nodeId: fileTree.node.id, type: nodeType },
        }).queryKey,
      });
      await queryClient.invalidateQueries({
        queryKey: orpc.fileTrees.readFile.queryOptions({
          input: { nodeId: fileTree.node.id, filePath: openPath, type: nodeType },
        }).queryKey,
      });
      await Promise.all([fileTreeQuery.refetch(), fileQuery.refetch()]);
      setIsEditing(false);
      setDraft("");
    } catch (caught) {
      setFileActionError(
        presentCoreError(messages, locale, caught, messages.nodeDetail.couldNotSave),
      );
    } finally {
      setBusy(null);
    }
  };

  const previewAssetUrl =
    fileQuery.data?.assetId && resolveAssetUrl
      ? resolveAssetUrl(fileQuery.data.assetId)
      : fileQuery.data?.assetUrl;
  const previewMimeType = fileQuery.data
    ? inferFileTreeMimeType(openPath ?? "", fileQuery.data.mimeType)
    : "application/octet-stream";
  const previewHostViewer = useAssetHostViewer(
    previewAssetUrl && openPath
      ? {
          mimeType: previewMimeType,
          name: fileQuery.data?.displayName ?? openPath,
          url: previewAssetUrl,
        }
      : null,
  );
  // Same full-height frame a PDF gets: host viewers scroll and paginate themselves.
  const previewFillsFrame = previewMimeType === "application/pdf" || Boolean(previewHostViewer);

  if (!fileTree) {
    return fileTreeQuery.isLoading ? (
      <NodeDetailSkeleton variant={labels.skeletonVariant} />
    ) : (
      <EmptyState
        title={labels.notFoundTitle}
        body={slug ? fmt(labels.notFoundBody, { slug }) : labels.selectBody}
      />
    );
  }

  const fileCount = totalFileCount;
  const previewKind = fileQuery.data
    ? resolveFileTreePreviewKind(openPath ?? "", fileQuery.data.mimeType)
    : "code";
  const resolvedRemotePreview =
    remotePreview?.path === openPath && remotePreview.status === "resolved"
      ? remotePreview.result
      : null;
  const shouldRenderRemotePreview =
    nodeType === "drive" &&
    remotePreviewEnabled &&
    !isEditing &&
    !builtinPreviewSufficient &&
    builtinPreviewPath !== openPath &&
    resolvedRemotePreview?.state !== "builtin";
  const previewLocale =
    typeof document === "undefined"
      ? "en"
      : document.documentElement.lang || navigator.language || "en";
  const remotePreviewReason =
    resolvedRemotePreview?.state === "unavailable"
      ? messages.nodeDetail.filePreviewReasons[resolvedRemotePreview.reason]
      : null;

  // The README is read from the files in hand. A Skill's tree is inline (a
  // Drive past 1,000 files is the only paged case), so the root is all there.
  const readme = readmeTab ? findRootReadme(files.map((file) => file.path)) : null;
  const tabs: FileTreeTab[] = [
    ...(readme ? (["overview"] as const) : []),
    ...(agentPromptsTab ? (["prompts"] as const) : []),
  ];
  const hasTabs = tabs.length > 0;
  // Controlled so the open tab survives the README appearing or disappearing
  // under it (an agent writing one while someone is looking): an orphaned
  // choice falls back to the first tab instead of rendering nothing.
  const activeTab: FileTreeTab =
    selectedTab && (selectedTab === "files" || tabs.includes(selectedTab))
      ? selectedTab
      : (tabs[0] ?? "files");

  // One wrapper for both shapes: `Tabs` when there is a tab besides the files,
  // a plain div otherwise — so a Drive renders the identical markup it always did.
  // Every file action below submits through this level, not the workspace one.
  const browserPane = (inTabs: boolean) => (
    <SubmitPermissionProvider permissionLevel={permissionLevel}>
      <FileTreeBrowserPane compactTree={nodeType === "drive" && parsedTextOpen} hasTabs={inTabs}>
        <aside className="min-h-[220px] border-border/60 border-b bg-muted/20 lg:min-h-0 lg:border-r lg:border-b-0">
          <div className="flex h-full min-h-0 flex-col">
            <div className="flex min-h-11 items-center justify-between gap-3 border-border/50 border-b px-4">
              <div className="font-medium text-muted-foreground text-xs">
                {messages.nodeDetail.files}
              </div>
              <div className="flex items-center gap-1">
                {canSelectDrive ? (
                  <Button
                    aria-label={messages.nodeDetail.selectDriveFiles}
                    className={cn(
                      "size-8 shrink-0 text-muted-foreground",
                      selectionMode && "bg-muted text-foreground",
                    )}
                    onClick={() => {
                      setSelectionMode((current) => {
                        if (current) clearSelection();
                        return !current;
                      });
                    }}
                    size="icon-sm"
                    title={messages.nodeDetail.selectDriveFiles}
                    type="button"
                    variant="ghost"
                  >
                    <ListChecks aria-hidden className="size-3.5" />
                  </Button>
                ) : null}
                {canChangeFiles ? (
                  <FileTreeUploadControl
                    availableFolders={collectFolderPaths(tree)}
                    defaultFolder={openPath ? fileTreeParentPath(openPath) : ""}
                    existingPaths={filePaths}
                    onSubmit={uploadFiles}
                  />
                ) : null}
                <div className="rounded-md border border-border/70 bg-card px-1.5 py-0.5 font-mono text-muted-foreground text-[11px] tabular-nums">
                  {fileCount}
                </div>
              </div>
            </div>
            {selectionMode && canSelectDrive ? (
              <div className="flex min-h-11 flex-wrap items-center gap-2 border-border/50 border-b bg-muted/30 px-3 py-2">
                <span
                  aria-live="polite"
                  className="mr-auto font-medium text-foreground text-xs tabular-nums"
                >
                  {fmt(
                    selectedFilePaths.length === 1
                      ? messages.nodeDetail.driveFileSelected
                      : messages.nodeDetail.driveFilesSelected,
                    { count: selectedFilePaths.length },
                  )}
                </span>
                <Button
                  className="h-7 px-2 text-xs"
                  // A partially loaded Drive can only select what it holds, and
                  // "select all" that silently means "select the loaded ones" is
                  // how someone deletes the wrong thing. Load the rest first.
                  disabled={allFilesSelected || hasMoreFiles}
                  onClick={selectAllFiles}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {messages.nodeDetail.selectAllDriveFiles}
                </Button>
                <Button
                  className="h-7 px-2 text-xs"
                  disabled={selectedFilePaths.length === 0}
                  onClick={clearSelection}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <X aria-hidden className="size-3.5" />
                  {messages.nodeDetail.clearDriveSelection}
                </Button>
                <Button
                  aria-label={messages.nodeDetail.downloadSelectedFiles}
                  className="size-7"
                  disabled={selectedFilePaths.length === 0 || zipBusy}
                  onClick={() =>
                    void downloadFileTreePaths(selectedFilePaths, `${fileTree.node.name}-files`)
                  }
                  size="icon-sm"
                  title={messages.nodeDetail.downloadSelectedFiles}
                  type="button"
                  variant="outline"
                >
                  <Download aria-hidden className="size-3.5" />
                </Button>
                {canChangeFiles ? (
                  <Button
                    aria-label={messages.nodeDetail.removeSelectedFiles}
                    className="size-7 text-rejected-strong dark:text-rejected-soft"
                    disabled={selectedFilePaths.length === 0 || isEditing}
                    onClick={() => setBulkRemoveOpen(true)}
                    size="icon-sm"
                    title={messages.nodeDetail.removeSelectedFiles}
                    type="button"
                    variant="outline"
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-auto p-2" ref={setFileTreeScroller}>
              {files.length === 0 && tree.length === 0 && !folderLoading("") ? (
                <div className="px-2 py-3 text-muted-foreground text-sm">
                  {messages.nodeDetail.noFilesYet}
                </div>
              ) : (
                <DriveFileTree
                  className="rounded-none border-0 bg-transparent font-sans text-[13px]"
                  expanded={expandedPaths}
                  key={fileTree.node.id}
                  onDownloadFile={downloadFile}
                  // Folder-level actions act on every path under the folder, so
                  // they are withheld until the whole tree is in hand — a
                  // "remove folder" that only removed the loaded half of it
                  // would be worse than not offering it.
                  onDownloadFolder={
                    canSelectDrive && !hasMoreFiles
                      ? (path) =>
                          void downloadFileTreePaths(folderFilePaths(path), fileTreeFileName(path))
                      : undefined
                  }
                  onRemoveFolder={
                    canChangeFiles && !isEditing && !hasMoreFiles
                      ? setFolderRemoveTarget
                      : undefined
                  }
                  onRemoveFile={
                    canChangeFiles && !isEditing
                      ? (path) => setRemoveTarget(filesByPath.get(path) ?? null)
                      : undefined
                  }
                  onRenameFile={
                    canChangeFiles && !isEditing
                      ? (path) => setRenameTarget(filesByPath.get(path) ?? null)
                      : undefined
                  }
                  onRenameFolder={
                    canChangeFiles && !isEditing && !hasMoreFiles
                      ? setFolderRenameTarget
                      : undefined
                  }
                  onExpandedChange={setExpandedPaths}
                  onSelect={selectFile}
                  onToggleSelection={toggleSelection}
                  selectedKeys={selectedKeys}
                  selectedPath={openPath ?? undefined}
                  selectionMode={selectionMode}
                >
                  <FileTreeRows
                    folderFooter={renderFolderFooter}
                    scrollElement={fileTreeScroller}
                    tree={tree}
                  />
                </DriveFileTree>
              )}
              {folderMode ? (
                <p
                  aria-live="polite"
                  className="mt-2 border-border/50 border-t px-2 pt-2 text-muted-foreground text-xs tabular-nums"
                >
                  {fmt(messages.nodeDetail.filesPagedSummary, {
                    shown: files.length,
                    total: totalFileCount,
                  })}
                </p>
              ) : null}
            </div>
          </div>
        </aside>

        <main className="flex min-h-0 flex-col">
          <div className="flex min-h-11 flex-col gap-2 border-border/60 border-b px-4 py-2 md:flex-row md:items-center md:justify-between">
            <div className="min-w-0 truncate font-mono text-muted-foreground text-xs">
              {openPath ?? messages.nodeDetail.selectFile}
            </div>
            {openPath && fileQuery.data && !fileQuery.isError ? (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {nodeType === "drive" && !hideActions && !isAnonymous && fileQuery.data.assetId ? (
                  <Button
                    className="h-8 gap-1.5 px-2 text-muted-foreground"
                    onClick={() => {
                      if (!parsedTextTabId || !openPath) return;
                      const panel = useSidePanelStore.getState();
                      panel.updateTabPayload(parsedTextTabId, {
                        assetId: fileQuery.data.assetId,
                        filePath: openPath,
                      });
                      panel.openTab({
                        id: parsedTextTabId,
                        type: "drive-parsed-text",
                        title: messages.nodeDetail.parsedText,
                        payload: { assetId: fileQuery.data.assetId, filePath: openPath },
                      });
                      panel.setLayout("split");
                    }}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <FileText aria-hidden className="size-3.5" />
                    {messages.nodeDetail.parsedText}
                  </Button>
                ) : null}
                {fileQuery.data.assetId ? (
                  <Button
                    asChild
                    className="size-8 text-muted-foreground"
                    size="icon-sm"
                    title={messages.nodeDetail.downloadFile}
                    variant="ghost"
                  >
                    <a
                      aria-label={messages.nodeDetail.downloadFile}
                      download={fileQuery.data.displayName ?? fileTreeFileName(openPath)}
                      href={buildDownloadUrl(
                        fileQuery.data.assetId,
                        fileQuery.data.displayName ?? fileTreeFileName(openPath),
                      )}
                    >
                      <Download aria-hidden className="size-3.5" />
                    </a>
                  </Button>
                ) : null}
                {isBrowserNativeNewTabPreviewMimeType(previewMimeType) && previewAssetUrl ? (
                  <TooltipProvider delayDuration={250}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          asChild
                          className="size-8 text-muted-foreground"
                          size="icon-sm"
                          variant="ghost"
                        >
                          <a
                            aria-label={messages.nodeDetail.openFileInNewTab}
                            href={previewAssetUrl}
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            <ExternalLink aria-hidden className="size-3.5" />
                          </a>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        {messages.nodeDetail.openFileInNewTab}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : null}
                {fileQuery.data.encoding === "utf8" &&
                !isAnonymous &&
                (source ? source.saveFile : canPropose) ? (
                  isEditing ? (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        className="rounded-md px-2.5 py-1.5 text-muted-foreground text-xs transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-40"
                        disabled={busy !== null}
                        onClick={cancelEditingFile}
                        type="button"
                      >
                        {messages.common.cancel}
                      </button>
                      <SplitSubmitButton
                        changeRequestAction={{
                          label: messages.nodeDetail.saveAsChangeRequest,
                          loadingLabel: messages.nodeDetail.saving,
                          onSubmit: () => void saveFile("changeRequest"),
                          isLoading: busy === "changeRequest",
                        }}
                        disabled={busy !== null || draft === fileQuery.data.content}
                        dropdownPosition="below"
                        hint={messages.common.mergeImmediatelyHint}
                        immediateAction={{
                          label: messages.nodeDetail.save,
                          loadingLabel: messages.nodeDetail.saving,
                          onSubmit: () => void saveFile("save"),
                          isLoading: busy === "save",
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      className="w-fit shrink-0 rounded-md border border-border/70 bg-card px-2.5 py-1.5 text-xs transition-colors hover:bg-muted/60"
                      onClick={startEditingFile}
                      type="button"
                    >
                      {messages.common.edit}
                    </button>
                  )
                ) : null}
              </div>
            ) : null}
          </div>
          {fileActionError ? (
            <div className="border-border/60 border-b bg-destructive/5 px-4 py-2 text-destructive text-sm">
              {fileActionError}
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-auto" data-file-tree-preview-region="">
            {!openPath ? (
              <div className="grid h-full min-h-[320px] place-items-center p-8 text-center text-muted-foreground text-sm">
                {messages.nodeDetail.selectFile}
              </div>
            ) : fileQuery.isLoading ? (
              <FileContentSkeleton />
            ) : fileQuery.isError ? (
              <div className="border-border/60 border-b bg-destructive/5 p-4 text-destructive text-sm">
                {presentCoreError(
                  messages,
                  locale,
                  fileQuery.error,
                  messages.nodeDetail.couldNotReadFile,
                )}
              </div>
            ) : isEditing ? (
              <textarea
                aria-label={openPath}
                className="min-h-[calc(100vh-15rem)] w-full resize-none border-0 bg-background p-4 font-mono text-sm leading-6 outline-none placeholder:text-muted-foreground"
                onChange={(event) => setDraft(event.target.value)}
                ref={fileEditorRef}
                spellCheck={false}
                value={draft}
              />
            ) : shouldRenderRemotePreview ? (
              !resolvedRemotePreview || remotePreview?.status === "loading" ? (
                <div className="grid h-full min-h-[320px] place-items-center p-8 text-center text-muted-foreground text-sm">
                  <div className="flex flex-col items-center gap-3">
                    <RefreshCw aria-hidden className="size-5 animate-spin" />
                    {messages.nodeDetail.filePreviewPreparing}
                  </div>
                </div>
              ) : resolvedRemotePreview.state === "ready" ? (
                <div className="flex h-full min-h-[520px] flex-col">
                  <div className="flex h-8 shrink-0 items-center justify-end border-border/50 border-b px-3 text-muted-foreground text-[11px]">
                    {messages.nodeDetail.filePreviewPoweredBy}
                  </div>
                  <iframe
                    className="min-h-0 flex-1 border-0 bg-background"
                    referrerPolicy="no-referrer"
                    sandbox="allow-same-origin allow-scripts allow-popups allow-forms"
                    src={buildPreviewFileEmbedUrl(resolvedRemotePreview.previewUrl, previewLocale)}
                    title={messages.nodeDetail.filePreviewTitle}
                  />
                </div>
              ) : (
                <div className="grid h-full min-h-[320px] place-items-center p-8">
                  <div className="max-w-md rounded-lg border border-border bg-card p-5 text-center shadow-sm">
                    <p className="font-medium text-foreground">
                      {messages.nodeDetail.filePreviewUnavailable}
                    </p>
                    <p className="mt-2 text-muted-foreground text-sm">{remotePreviewReason}</p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      {resolvedRemotePreview.retryable ? (
                        <Button
                          onClick={() => setPreviewAttempt((attempt) => attempt + 1)}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <RefreshCw aria-hidden className="size-3.5" />
                          {messages.nodeDetail.filePreviewRetry}
                        </Button>
                      ) : null}
                      <Button
                        onClick={() => setBuiltinPreviewPath(openPath)}
                        size="sm"
                        type="button"
                      >
                        {messages.nodeDetail.filePreviewUseBuiltin}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            ) : fileQuery.data && fileQuery.data.encoding !== "utf8" ? (
              // Media kinds render built in; any other binary (EPUB, Office…) only
              // when a host viewer claims it, else it stays "preview unavailable".
              previewAssetUrl && (previewKind !== "code" || previewHostViewer) ? (
                <div className={previewFillsFrame ? "h-full min-h-0" : "p-5"}>
                  <div
                    className={cn(
                      "grid place-items-center overflow-hidden",
                      previewFillsFrame
                        ? "h-full min-h-0"
                        : "max-h-[55vh] rounded-md border bg-muted",
                    )}
                    data-file-tree-media-frame=""
                  >
                    <AssetMediaPreview
                      mediaClassName={
                        previewFillsFrame
                          ? "h-full max-h-full w-full border-0"
                          : "max-h-[55vh] w-full object-contain"
                      }
                      mimeType={previewMimeType}
                      name={fileQuery.data.displayName ?? openPath}
                      url={previewAssetUrl}
                      viewerOptions={
                        nodeType === "drive" && previewMimeType === "application/pdf"
                          ? { fitToContainer: true, pdfScrollMode: "continuous" }
                          : undefined
                      }
                    />
                  </div>
                </div>
              ) : (
                <div className="grid h-full min-h-[320px] place-items-center p-8 text-center text-muted-foreground text-sm">
                  {messages.nodeDetail.filePreviewUnavailable}
                </div>
              )
            ) : previewKind === "image" && previewAssetUrl ? (
              // An SVG is both text and an image: it arrives with
              // `encoding: "utf8"`, so it never reaches the binary branch above
              // and used to render as source. Preview it as an image here; the
              // Edit button still exposes the markup.
              <div className="p-5">
                <div className="grid max-h-[70vh] place-items-center overflow-hidden rounded-md border bg-muted">
                  <AssetMediaPreview
                    mediaClassName="max-h-[70vh] w-full object-contain"
                    mimeType={previewMimeType}
                    name={fileQuery.data?.displayName ?? openPath}
                    url={previewAssetUrl}
                  />
                </div>
              </div>
            ) : previewKind === "markdown" ? (
              <div className="mx-auto w-full max-w-4xl p-4 md:p-6">
                <MarkdownFieldPreview value={fileQuery.data?.content ?? ""} />
              </div>
            ) : (
              <CodeBlock
                className="min-h-[calc(100vh-15rem)] !rounded-none !border-0 !bg-transparent"
                code={fileQuery.data?.content ?? ""}
                language={guessFileTreeLanguage(openPath)}
                showLineNumbers
              />
            )}
          </div>
        </main>
      </FileTreeBrowserPane>
      <FileTreeRenameDialog
        existingPaths={filePaths}
        file={renameTarget}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        onSubmit={renameFile}
        open={renameTarget !== null}
      />
      <FileTreeRemoveDialog
        file={removeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        onSubmit={removeFile}
        open={removeTarget !== null}
      />
      <FileTreeBulkRemoveDialog
        fileCount={selectedFilePaths.length}
        label={messages.nodeDetail.selectedDriveFiles}
        onOpenChange={setBulkRemoveOpen}
        onSubmit={(mode) =>
          removeDrivePaths(
            selectedFilePaths,
            mode,
            `Remove ${selectedFilePaths.length} selected files from ${nodeType}`,
          )
        }
        open={bulkRemoveOpen}
      />
      <FileTreeBulkRemoveDialog
        fileCount={folderRemoveTarget ? folderFilePaths(folderRemoveTarget).length : 0}
        label={folderRemoveTarget ?? ""}
        onOpenChange={(open) => {
          if (!open) setFolderRemoveTarget(null);
        }}
        onSubmit={(mode) =>
          removeDrivePaths(
            folderRemoveTarget ? folderFilePaths(folderRemoveTarget) : [],
            mode,
            `Remove folder ${folderRemoveTarget ?? ""} from ${nodeType}`,
          )
        }
        open={folderRemoveTarget !== null}
      />
      <FileTreeFolderRenameDialog
        existingPaths={filePaths}
        files={files}
        folderPath={folderRenameTarget}
        onOpenChange={(open) => {
          if (!open) setFolderRenameTarget(null);
        }}
        onSubmit={renameFolder}
        open={folderRenameTarget !== null}
      />
    </SubmitPermissionProvider>
  );

  return hasTabs ? (
    <FileTreeTabsFrame onValueChange={setSelectedTab} value={activeTab}>
      <header className="flex min-h-10 shrink-0 items-center border-border/60 border-b px-3 md:px-4">
        <TabsList className="h-8 shrink-0 gap-1 bg-transparent p-0">
          {readme ? (
            <TabsTrigger className={FILE_TREE_TAB_TRIGGER_CLASS} value="overview">
              <BookOpen className="size-3.5" />
              {messages.nodeDetail.skillOverview}
            </TabsTrigger>
          ) : null}
          {agentPromptsTab ? (
            <TabsTrigger className={FILE_TREE_TAB_TRIGGER_CLASS} value="prompts">
              <Sparkles className="size-3.5" />
              {messages.agentPrompts.title}
            </TabsTrigger>
          ) : null}
          <TabsTrigger className={FILE_TREE_TAB_TRIGGER_CLASS} value="files">
            <Files className="size-3.5" />
            {messages.nodeDetail.files}
          </TabsTrigger>
        </TabsList>
      </header>

      {readme ? (
        <TabsContent className="mt-0 flex min-h-0 flex-1 flex-col" value="overview">
          <div className="flex min-h-0 flex-1 flex-col overflow-auto">
            <FileTreeReadmeTab
              node={fileTree.node}
              nodeType={nodeType}
              orpc={orpc}
              readme={readme}
              source={source}
            />
          </div>
          {overviewFooter && agentPromptsTab
            ? overviewFooter(() => setSelectedTab("prompts"))
            : null}
        </TabsContent>
      ) : null}

      {agentPromptsTab ? (
        <TabsContent
          className="mt-0 flex min-h-0 flex-1 flex-col overflow-auto px-4 pb-4"
          value="prompts"
        >
          {agentPromptsTab}
        </TabsContent>
      ) : null}

      {browserPane(true)}
    </FileTreeTabsFrame>
  ) : (
    <FileTreePlainFrame>{browserPane(false)}</FileTreePlainFrame>
  );
}

/** Shared by both trigger buttons; lifted from `AirAppDetailView`'s tab strip. */
const FILE_TREE_TAB_TRIGGER_CLASS =
  "h-7 gap-1.5 rounded-lg bg-transparent px-2.5 text-muted-foreground shadow-none transition-colors hover:bg-muted/40 hover:text-foreground data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none";

/** No tabs: the exact markup this view had before the Skill node grew a prompts tab. */
const FileTreePlainFrame = ({ children }: { children: ReactNode }) => (
  <div className="flex h-full min-h-0 w-full flex-col bg-background">{children}</div>
);

/**
 * Tabs, with the prompts tab first.
 *
 * `Tabs` wraps the header so its trigger list and content share one state owner.
 */
type FileTreeTab = "overview" | "prompts" | "files";

const isFileTreeTab = (value: string): value is FileTreeTab =>
  value === "overview" || value === "prompts" || value === "files";

const FileTreeTabsFrame = ({
  children,
  onValueChange,
  value,
}: {
  children: ReactNode;
  onValueChange: (value: FileTreeTab) => void;
  value: FileTreeTab;
}) => (
  <Tabs
    className="flex h-full min-h-0 w-full flex-col gap-0 bg-background"
    onValueChange={(next) => {
      if (isFileTreeTab(next)) onValueChange(next);
    }}
    value={value}
  >
    {children}
  </Tabs>
);

/**
 * The README a person reads, given the whole tab. Read through the same
 * `readFile` route the Files tab uses, so it is exactly the stored file —
 * edit `README.html` in Files and this tab shows the edit.
 */
function FileTreeReadmeTab({
  node,
  nodeType,
  orpc,
  readme,
  source,
}: {
  node: NodeVO;
  nodeType: "skill" | "drive";
  orpc: BusabaseQueryUtils;
  readme: FileTreeReadme;
  source?: FileTreeSource;
}) {
  const messages = useCoreI18n();
  const readmeQuery = useQuery(
    readFileTreeFileOptions({
      filePath: readme.path,
      nodeId: node.id,
      nodeType,
      orpc,
      source,
    }),
  );
  if (readmeQuery.isLoading) return <FileContentSkeleton />;
  if (!readmeQuery.data) {
    return (
      <EmptyState
        title={messages.nodeDetail.skillOverview}
        body={readmeQuery.error?.message ?? messages.common.loading}
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="skill-readme">
      <ReadmePage
        allowScripts={!source}
        body={readmeQuery.data.content}
        format={readme.format}
        node={node}
      />
    </div>
  );
}

/**
 * The file browser itself. Inside tabs it is the "files" tab's content;
 * without them it is the whole body, and renders the same grid either way.
 *
 * `forceMount` is deliberate: the browser owns the open file, the edit draft and
 * the expanded folders, and a tab switch must not silently discard someone's
 * half-written edit.
 */
const FileTreeBrowserPane = ({
  hasTabs,
  compactTree,
  children,
}: {
  hasTabs: boolean;
  compactTree: boolean;
  children: ReactNode;
}) => {
  const className = cn(
    "mt-0 grid min-h-0 flex-1 grid-cols-1",
    compactTree ? "lg:grid-cols-[180px_minmax(0,1fr)]" : "lg:grid-cols-[300px_minmax(0,1fr)]",
  );
  if (!hasTabs) return <div className={className}>{children}</div>;
  return (
    <TabsContent className={`${className} data-[state=inactive]:hidden`} forceMount value="files">
      {children}
    </TabsContent>
  );
};

/** What a Skill's prompts act on: the Skill node itself, or one `skill` cell of a Base. */
export interface SkillPromptTarget {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  /** Set for a `skill` cell; a Skill node is the whole target. */
  scope?: NodePromptScope;
  /** The cell's column, whose custom prompts every record in it shares. */
  promptField?: { baseId: string; fieldId: string };
}

/**
 * A Skill opens on its README when it has one, then on what you can ASK for;
 * its files are one tab over for whoever wants to read or edit them — which is
 * also why there is no separate "Source" tab: the Files tab already opens on
 * `SKILL.md` (the entry file), so a third tab would be a second door to the same
 * room.
 *
 * The one surface for a Skill wherever it lives: a Skill node, and a `skill`
 * cell of a Base record (`source` + a cell-scoped `promptTarget`).
 *
 * `promptTarget` is null until a node has loaded, because the prompts need its
 * id and name; the file browser does not wait for it.
 */
export function SkillView({
  orpc,
  slug,
  source,
  promptTarget,
  onNodeLoaded,
  hideActions,
}: NodeDetailProps & {
  hideActions?: boolean;
  source?: FileTreeSource;
  promptTarget: SkillPromptTarget | null;
}) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  // Which prompt the Overview action bar asked the prompts tab to open.
  const [focusPrompt, setFocusPrompt] = useState<{ key: string; nonce: number } | null>(null);

  return (
    <FileTreeDetailView
      readmeTab
      agentPromptsTab={
        isAnonymous ? undefined : promptTarget ? (
          <SkillAgentPromptsTab focusPrompt={focusPrompt} orpc={orpc} target={promptTarget} />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
            {messages.common.loading}
          </div>
        )
      }
      hideActions={hideActions}
      overviewFooter={
        promptTarget
          ? (openPrompts) => (
              <SkillOverviewActionBar
                onOpen={(key) => {
                  if (key) setFocusPrompt((prev) => ({ key, nonce: (prev?.nonce ?? 0) + 1 }));
                  openPrompts();
                }}
                orpc={orpc}
                target={promptTarget}
              />
            )
          : undefined
      }
      labels={{
        notFoundTitle: messages.nodeDetail.skillNotFoundTitle,
        notFoundBody: messages.nodeDetail.skillNotFoundBody,
        selectBody: messages.nodeDetail.selectSkillBody,
        skeletonVariant: "skill",
      }}
      nodeType="skill"
      onNodeLoaded={onNodeLoaded}
      orpc={orpc}
      slug={slug}
      source={source}
    />
  );
}

export function SkillDetailView({
  orpc,
  slug,
  onNodeLoaded,
  hideActions,
}: NodeDetailProps & { hideActions?: boolean }) {
  const [loadedNode, setLoadedNode] = useState<LoadedNode | null>(null);
  const reportLoaded = useCallback(
    (node: LoadedNode) => {
      setLoadedNode(node);
      onNodeLoaded?.(node);
    },
    [onNodeLoaded],
  );
  const promptTarget = useMemo<SkillPromptTarget | null>(
    () =>
      loadedNode ? { nodeId: loadedNode.id, nodeName: loadedNode.name, nodeType: "skill" } : null,
    [loadedNode],
  );
  return (
    <SkillView
      hideActions={hideActions}
      onNodeLoaded={reportLoaded}
      orpc={orpc}
      promptTarget={promptTarget}
      slug={slug}
    />
  );
}

/**
 * The same surface the prompts dialog shows — same component, same hook, same
 * Copy and Ask Agent — rendered inline instead of inside a Dialog.
 *
 * `onHandedOff` is a no-op here: there is no dialog to close once the prompt
 * reaches an agent, and the side panel it opens is its own confirmation.
 *
 * A Skill node's custom prompts are the node's; a `skill` cell's belong to its
 * column, and the note under the list says so before anyone edits them.
 */
export function SkillAgentPromptsTab({
  target,
  orpc,
  focusPrompt,
}: {
  target: SkillPromptTarget;
  orpc: BusabaseQueryUtils;
  focusPrompt: { key: string; nonce: number } | null;
}) {
  const {
    scenarios,
    capabilities,
    customPrompts,
    canSaveCustomPrompts,
    saving,
    saveCustomPrompts,
    loading,
  } = useNodeAgentPrompts({ ...target, orpc });
  const locator = useNodeLocator(target);

  return (
    <AgentPromptsView
      askAgent={{ orpc, sessionScopeId: target.nodeId }}
      capabilities={capabilities}
      focusPrompt={focusPrompt}
      loading={loading}
      locator={locator}
      recents={{
        kind: "node",
        nodeType: target.nodeType,
        scopeKind: target.scope?.kind ?? "node",
      }}
      management={{
        customPrompts,
        canSave: canSaveCustomPrompts,
        saving,
        save: saveCustomPrompts,
        ...(target.promptField ? { sharedBy: "column" as const } : {}),
      }}
      onHandedOff={() => {}}
      scenarios={scenarios}
    />
  );
}

export function DriveDetailView({
  orpc,
  slug,
  onNodeLoaded,
  hideActions,
}: NodeDetailProps & { hideActions?: boolean }) {
  const messages = useCoreI18n();
  return (
    <FileTreeDetailView
      hideActions={hideActions}
      labels={{
        notFoundTitle: messages.nodeDetail.driveNotFoundTitle,
        notFoundBody: messages.nodeDetail.driveNotFoundBody,
        selectBody: messages.nodeDetail.selectDriveBody,
        skeletonVariant: "skill",
      }}
      nodeType="drive"
      onNodeLoaded={onNodeLoaded}
      orpc={orpc}
      slug={slug}
    />
  );
}

registerNodeDetail("skill", SkillDetailView);
registerNodeDetail("drive", DriveDetailView);
registerNodeDetail("airapp", AirAppDetailView);
registerSidePanelTab("airapp-preview", AirAppSidePanelPreview);

function SkillSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const { nodeId } = payload as { nodeId: string };
  return <SkillDetailView hideActions orpc={orpc} slug={nodeId} />;
}
registerSidePanelTab("skill-preview", SkillSidePanelPreview);

function DriveSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const { nodeId } = payload as { nodeId: string };
  return <DriveDetailView hideActions orpc={orpc} slug={nodeId} />;
}
registerSidePanelTab("drive-preview", DriveSidePanelPreview);

function DriveParsedTextSidePanel({ orpc, payload }: SidePanelTabProps) {
  const { assetId, filePath } = payload as DriveParsedTextPayload;
  return <DriveParsedTextPanel assetId={assetId} filePath={filePath} key={assetId} orpc={orpc} />;
}
registerSidePanelTab("drive-parsed-text", DriveParsedTextSidePanel);

export function FileNodeDetailView({
  orpc,
  slug,
  onNodeLoaded,
  hideActions,
}: NodeDetailProps & { hideActions?: boolean }) {
  const messages = useCoreI18n();
  const fullscreenState = usePreviewFullscreen({ syncWithUrl: true });
  const fileQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "file" } }),
    enabled: Boolean(slug),
  });
  const detail = asNodeDetail(fileQuery.isError ? undefined : fileQuery.data, "file");
  const fullscreenAvailable = useFileFullscreenAvailable(
    detail
      ? { mimeType: detail.asset.mimeType, name: detail.asset.name, url: detail.asset.url }
      : null,
  );
  useReportLoadedNode(detail?.node, onNodeLoaded);
  useRegisterTopbarNodeActions(
    detail ? (
      <>
        <NodeAgentPromptsButton
          orpc={orpc}
          nodeId={detail.node.id}
          nodeName={detail.node.name}
          nodeType="file"
        />
        <NodeCommentsButton nodeId={detail.node.id} nodeName={detail.node.name} orpc={orpc} />
        <NodePinButton
          payload={{ nodeId: detail.node.id }}
          tabId={nodeSidePanelTabId("file", detail.node.id)}
          tabType="file-preview"
          title={detail.node.name}
        />
        <FileVersionsButton
          nodeId={detail.node.id}
          orpc={orpc}
          viewerPermissionLevel={detail.viewerPermissionLevel}
        />
        <FileDownloadButton assetId={detail.asset.id} fileName={detail.asset.name} />
        <PreviewFullscreenButton
          available={fullscreenAvailable}
          fullscreenState={fullscreenState}
          label={messages.airapp.enterFullscreen}
        />
        <NodeActionsMenu
          nodeId={detail.node.id}
          nodeName={detail.node.name}
          nodeSlug={detail.node.slug}
          nodeType="file"
          orpc={orpc}
        />
      </>
    ) : null,
    !hideActions,
  );
  useRegisterTopbarNodeInfo(
    detail
      ? {
          description: detail.node.description,
          nodeId: detail.node.id,
          nodeName: detail.node.name,
          nodeSlug: detail.node.slug,
          nodeType: "file",
          orpc,
        }
      : null,
    !hideActions,
  );

  if (!detail) {
    return fileQuery.isLoading ? (
      <NodeDetailSkeleton variant="doc" />
    ) : (
      <EmptyState
        title={messages.nodeDetail.fileNotFoundTitle}
        body={
          slug
            ? fmt(messages.nodeDetail.fileNotFoundBody, { slug })
            : messages.nodeDetail.selectFileNodeBody
        }
      />
    );
  }

  const { asset } = detail;

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="min-h-0 flex-1">
        <FilePreviewSurface
          fullscreenState={fullscreenState}
          mimeType={asset.mimeType}
          name={asset.name}
          textSource={{ orpc, asset }}
          url={asset.url}
        />
      </div>
    </div>
  );
}

registerNodeDetail("file", FileNodeDetailView);

export function FileSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const { nodeId } = payload as { nodeId: string };
  const messages = useCoreI18n();
  const fullscreenState = usePreviewFullscreen();
  const fileQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId, type: "file" } }),
    enabled: Boolean(nodeId),
  });
  const detail = asNodeDetail(fileQuery.isError ? undefined : fileQuery.data, "file");

  if (!detail) {
    return fileQuery.isLoading ? (
      <NodeDetailSkeleton variant="doc" />
    ) : (
      <EmptyState
        title={messages.nodeDetail.fileNotFoundTitle}
        body={messages.nodeDetail.selectFileNodeBody}
      />
    );
  }

  return (
    <FilePreviewSurface
      assetId={detail.asset.id}
      fullscreenState={fullscreenState}
      mimeType={detail.asset.mimeType}
      name={detail.asset.name}
      showToolbar
      textSource={{ orpc, asset: detail.asset }}
      url={detail.asset.url}
    />
  );
}
registerSidePanelTab("file-preview", FileSidePanelPreview);

export function DocDetailView({
  orpc,
  slug,
  onNodeLoaded,
  hideActions = false,
}: NodeDetailProps & { hideActions?: boolean }) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const [, rawSetLocation] = useLocation();
  const currentSearch = useSearch();
  const setLocation = useCallback(
    (to: string) => rawSetLocation(mergeSearchIntoHref(to, currentSearch)),
    [rawSetLocation, currentSearch],
  );
  const docQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "doc" } }),
    enabled: Boolean(slug),
  });
  const doc = asNodeDetail(docQuery.isError ? undefined : docQuery.data, "doc");
  const permissionLevel = useNodePermissionLevel(doc);
  const canPropose = hasApiKeyLevel(permissionLevel, "changeRequest");
  useReportLoadedNode(doc?.node, onNodeLoaded);
  // Reading only: the editor starts from the stored body, never from this.
  const readingBody = useResolvedAssetBody(doc?.body ?? "");
  const [isEditing, setIsEditing] = useState(false);
  // Reading mode only: while editing, a click on a link places the caret, and
  // the browser never follows links inside contenteditable anyway.
  const handleWorkbenchLinkClick = useWorkbenchLinkClickHandler();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<null | "save" | "changeRequest">(null);
  const [error, setError] = useState<string | null>(null);
  const [outline, setOutline] = useState<DocOutlineItem[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const editorRef = useRef<DocEditorHandle>(null);
  const activeHeadingIdRef = useRef<string | null>(null);
  const docScrollRef = useRef<HTMLDivElement>(null);
  const tocItems = useMemo(() => selectDocTocItems(outline), [outline]);
  const handleOutlineChange = useCallback((next: DocOutlineItem[]) => {
    setOutline((current) => (areDocOutlinesEqual(current, next) ? current : next));
  }, []);
  const setActiveHeading = useCallback((headingId: string | null) => {
    activeHeadingIdRef.current = headingId;
    setActiveHeadingId(headingId);
  }, []);
  const handleTocSelect = useCallback(
    (headingId: string) => {
      setActiveHeading(headingId);
      const scrollContainer = docScrollRef.current;
      if (scrollContainer) scrollToDocHeading(scrollContainer, headingId);
    },
    [setActiveHeading],
  );

  // Keep the current mode's actions in the shared topbar. The document body
  // owns its scroll, so editing controls placed beside the title disappear on
  // long documents exactly when the user needs to finish editing.
  useRegisterTopbarNodeActions(
    doc ? (
      isEditing ? (
        <>
          <button
            className="rounded-button px-3 py-1.5 text-muted-foreground text-sm hover:text-foreground disabled:opacity-40"
            disabled={busy !== null}
            onClick={() => {
              setIsEditing(false);
              setError(null);
            }}
            type="button"
          >
            {messages.common.cancel}
          </button>
          <SplitSubmitButton
            changeRequestAction={{
              label: messages.nodeDetail.saveAsChangeRequest,
              loadingLabel: messages.nodeDetail.saving,
              onSubmit: saveAsChangeRequest,
              isLoading: busy === "changeRequest",
            }}
            disabled={busy !== null}
            dropdownPosition="below"
            hint={messages.common.mergeImmediatelyHint}
            immediateAction={{
              label: messages.nodeDetail.save,
              loadingLabel: messages.nodeDetail.saving,
              onSubmit: save,
              isLoading: busy === "save",
            }}
            permissionLevel={permissionLevel}
          />
        </>
      ) : (
        <>
          {canPropose ? (
            <button
              className="rounded-button border px-3 py-1.5 text-sm hover:bg-muted"
              onClick={() => {
                setDraft(doc.body);
                setError(null);
                setIsEditing(true);
              }}
              type="button"
            >
              {messages.common.edit}
            </button>
          ) : null}
          <NodeAgentPromptsButton
            orpc={orpc}
            nodeId={doc.node.id}
            nodeName={doc.node.name}
            nodeType="doc"
          />
          <NodeCommentsButton nodeId={doc.node.id} nodeName={doc.node.name} orpc={orpc} />
          <NodePinButton
            payload={{ nodeId: doc.node.id }}
            tabId={nodeSidePanelTabId("doc", doc.node.id)}
            tabType="doc-preview"
            title={doc.node.name}
          />
          <NodeActionsMenu
            extraActions={
              <DropdownMenuItem
                disabled={!doc.body.trim()}
                onSelect={() => {
                  void exportDocToPdf(doc.node.name, docScrollRef.current).then((ok) => {
                    if (!ok) toast.error(messages.nodeDetail.emptyDoc);
                  });
                }}
              >
                <FileDown className="mr-2 size-3.5" />
                {messages.nodeDetail.exportPdf}
              </DropdownMenuItem>
            }
            nodeId={doc.node.id}
            nodeName={doc.node.name}
            nodeSlug={doc.node.slug}
            nodeType="doc"
            orpc={orpc}
          />
        </>
      )
    ) : null,
    !hideActions,
  );
  useRegisterTopbarNodeInfo(
    doc
      ? {
          description: doc.node.description,
          nodeId: doc.node.id,
          nodeName: doc.node.name,
          nodeSlug: doc.node.slug,
          nodeType: "doc",
          orpc,
        }
      : null,
    !hideActions,
  );

  // Default to read-only; reset to view mode when switching docs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on slug change
  useEffect(() => {
    setIsEditing(false);
    setDraft("");
    setError(null);
    setOutline([]);
    setActiveHeading(null);
  }, [setActiveHeading, slug]);

  useEffect(() => {
    const scrollContainer = docScrollRef.current;
    if (
      isEditing ||
      tocItems.length === 0 ||
      !scrollContainer ||
      typeof IntersectionObserver === "undefined"
    ) {
      setActiveHeading(null);
      return;
    }

    const headingIds = new Set(tocItems.map((item) => item.id));
    const headings = Array.from(
      scrollContainer.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id]"),
    ).filter((heading) => headingIds.has(heading.id));
    if (headings.length === 0) return;

    const visibleHeadings = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!headingIds.has(entry.target.id)) continue;
          if (entry.isIntersecting) {
            visibleHeadings.set(entry.target.id, entry.boundingClientRect.top);
          } else {
            visibleHeadings.delete(entry.target.id);
          }
        }
        const currentActive = activeHeadingIdRef.current;
        if (currentActive && visibleHeadings.has(currentActive)) return;

        const nextActive = Array.from(visibleHeadings.entries()).sort(
          (left, right) => left[1] - right[1],
        )[0]?.[0];
        if (nextActive) setActiveHeading(nextActive);
      },
      { root: scrollContainer, threshold: 0 },
    );
    for (const heading of headings) observer.observe(heading);
    return () => observer.disconnect();
  }, [isEditing, setActiveHeading, tocItems]);

  const createCr = useMutation(orpc.nodes.updateContent.mutationOptions());
  const uploadImage = useDocImageUpload(orpc);

  if (!doc) {
    return docQuery.isLoading ? (
      <NodeDetailSkeleton variant="doc" />
    ) : (
      <EmptyState
        title={messages.nodeDetail.docNotFoundTitle}
        body={
          slug
            ? fmt(messages.nodeDetail.docNotFoundBody, { slug })
            : messages.nodeDetail.selectDocBody
        }
      />
    );
  }

  // Direct Save: one request. `nodes.updateContent` approves and merges inside the
  // same call when the actor may write, so this used to pay for two extra round
  // trips that re-approved an already-merged change request.
  async function save() {
    if (!doc) return;
    setBusy("save");
    setError(null);
    try {
      await createCr.mutateAsync({
        nodeId: doc.node.id,
        content: { kind: "doc", body: editorRef.current?.getMarkdown() ?? draft },
        autoMerge: true,
      });
      await docQuery.refetch();
      setIsEditing(false);
    } catch (caught) {
      setError(presentCoreError(messages, locale, caught, messages.nodeDetail.couldNotSave));
    } finally {
      setBusy(null);
    }
  }

  // Save as Change Request: propose only, then open it for review. Explicit
  // `autoMerge: false` — the endpoint's permission-aware default otherwise
  // auto-merges for a write-capable actor, silently skipping review.
  async function saveAsChangeRequest() {
    if (!doc) return;
    setBusy("changeRequest");
    setError(null);
    try {
      const changeRequest = await createCr.mutateAsync({
        nodeId: doc.node.id,
        content: { kind: "doc", body: editorRef.current?.getMarkdown() ?? draft },
        autoMerge: false,
      });
      setLocation(`/inbox/${changeRequest.id}`);
    } catch (caught) {
      setError(
        presentCoreError(messages, locale, caught, messages.nodeDetail.couldNotCreateChangeRequest),
      );
      setBusy(null);
    }
  }

  // A body that already opens with `# <node name>` supplies its own title (see
  // below); the editor then drops its top padding so that H1 sits where the
  // page title would have been.
  const bodyLeadsWithTitle = docBodyLeadsWithTitle(doc.body, doc.node.name);

  return (
    <div
      className="doc-reading-viewport relative h-full min-h-0 w-full min-w-0 overflow-hidden bg-background"
      data-doc-reading-viewport
    >
      {!isEditing && tocItems.length > 0 ? (
        <DocTableOfContents
          activeId={activeHeadingId}
          items={tocItems}
          label={messages.nodeDetail.tableOfContents}
          onSelect={handleTocSelect}
        />
      ) : null}
      {/* Keep the reading column capped at 1024px. Left padding is wider than the
       * right because Milkdown's block handle renders to the left of the hovered
       * block and would otherwise be clipped by this scroll container. Narrow
       * containers drop that gutter (it cost a phone a quarter of its width)
       * unless a mouse user is editing, the only case the handle can appear. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: delegated clicks on the Doc's own links; Enter on a focused link dispatches the same click, so keyboard users get it too */}
      <div
        className={cn(
          "mx-auto flex h-full min-h-0 w-full min-w-0 max-w-5xl flex-col overflow-auto border-border border-x bg-card px-4 py-6 @xl:py-10 @xl:pr-6 @xl:pl-24",
          isEditing && "pointer-fine:pl-24",
        )}
        data-dashboard-scroll="doc-detail"
        data-doc-body-leads-with-title={bodyLeadsWithTitle ? "" : undefined}
        data-doc-reading-surface
        onClick={isEditing ? undefined : handleWorkbenchLinkClick}
        ref={docScrollRef}
      >
        {/* A body that already opens with `# <node name>` supplies its own title;
         * rendering the page title too showed the same words twice. Decided from
         * the stored body so the title doesn't flicker while the H1 is edited. */}
        {bodyLeadsWithTitle ? null : (
          <div className="mb-5 min-w-0">
            <h1 className="truncate font-semibold text-3xl text-foreground tracking-tight">
              {doc.node.name}
            </h1>
          </div>
        )}
        {error ? <p className="mb-3 text-destructive text-sm">{error}</p> : null}
        {isEditing || doc.body.trim() ? (
          <DocEditor
            key={`${doc.node.id}:${isEditing}`}
            className="min-h-[60vh] flex-1"
            content={isEditing ? draft : readingBody}
            editable={isEditing}
            editorRef={editorRef}
            onChange={setDraft}
            onImageUpload={uploadImage}
            onOutlineChange={handleOutlineChange}
          />
        ) : (
          <div className="flex-1 text-muted-foreground text-sm">
            {canPropose ? messages.nodeDetail.emptyDoc : messages.spaceWelcome.emptyDoc}
          </div>
        )}
      </div>
    </div>
  );
}

registerNodeDetail("doc", DocDetailView);

function DocSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const { nodeId } = payload as { nodeId: string };
  return <DocDetailView hideActions orpc={orpc} slug={nodeId} />;
}
registerSidePanelTab("doc-preview", DocSidePanelPreview);

export function FolderDetailView({
  orpc,
  slug,
  onNodeLoaded,
  hideActions,
}: NodeDetailProps & { hideActions?: boolean }) {
  const messages = useCoreI18n();
  const currentSearch = useSearch();
  const [location] = useLocation();
  // An Embed Link shares this folder's page, not the nodes under it: the list
  // reads as a list there rather than as links that lead nowhere.
  const childrenAreLinks = useDashboardVisitorKind() !== "embed";
  const folderQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "folder" } }),
    enabled: Boolean(slug),
  });
  const folder = asNodeDetail(folderQuery.isError ? undefined : folderQuery.data, "folder");
  useReportLoadedNode(folder?.node, onNodeLoaded);
  useRegisterTopbarNodeActions(
    folder ? (
      <>
        <NodeAgentPromptsButton
          orpc={orpc}
          nodeId={folder.node.id}
          nodeName={folder.node.name}
          nodeType="folder"
        />
        <NodeCommentsButton nodeId={folder.node.id} nodeName={folder.node.name} orpc={orpc} />
        <NodePinButton
          payload={{ nodeId: folder.node.id }}
          tabId={nodeSidePanelTabId("folder", folder.node.id)}
          tabType="folder-preview"
          title={folder.node.name}
        />
        <NodeActionsMenu
          childCount={folder.children.length}
          nodeId={folder.node.id}
          nodeName={folder.node.name}
          nodeSlug={folder.node.slug}
          nodeType="folder"
          orpc={orpc}
        />
      </>
    ) : null,
    !hideActions,
  );
  useRegisterTopbarNodeInfo(
    folder
      ? {
          description: folder.node.description,
          nodeId: folder.node.id,
          nodeName: folder.node.name,
          nodeSlug: folder.node.slug,
          nodeType: "folder",
          orpc,
        }
      : null,
    !hideActions,
  );

  if (!folder) {
    return folderQuery.isLoading ? (
      <NodeDetailSkeleton variant="folder" />
    ) : (
      <EmptyState
        title={messages.nodeDetail.folderNotFoundTitle}
        body={
          slug
            ? fmt(messages.nodeDetail.folderNotFoundBody, { slug })
            : messages.nodeDetail.selectFolderBody
        }
      />
    );
  }

  // The readme sits above the children, not in place of them: it says how to
  // use the folder, the list is still what is in it.
  const hasReadme = folder.body.trim() !== "";
  return (
    <div
      className="mx-auto h-full min-h-0 w-full min-w-0 max-w-5xl overflow-auto px-6 py-5"
      data-dashboard-scroll="folder-detail"
    >
      {hasReadme ? (
        <FolderReadme body={folder.body} bodyFormat={folder.bodyFormat} node={folder.node} />
      ) : null}
      {folder.children.length === 0 ? (
        hasReadme ? (
          <p className="text-muted-foreground text-sm">{messages.nodeDetail.emptyFolderBody}</p>
        ) : (
          <EmptyState
            title={messages.nodeDetail.emptyFolderTitle}
            body={messages.nodeDetail.emptyFolderBody}
          />
        )
      ) : (
        <>
          <p className="mb-2 font-medium text-muted-foreground text-xs">
            {folder.children.length}{" "}
            {folder.children.length === 1 ? messages.nodeDetail.item : messages.nodeDetail.items}
          </p>
          <div className="-mx-2 flex flex-col gap-1">
            {folder.children.map((child) => {
              const Icon = FOLDER_CHILD_ICONS[child.type] ?? FileText;
              const isActive = location === `/${child.type}/${child.slug}`;
              const content = (
                <>
                  {child.type === "file" && (child.file || child.icon) ? (
                    // Same order as the sidebar: custom icon, then the file's format.
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      <NodeAvatar node={child} />
                    </span>
                  ) : (
                    <Icon
                      className={cn(
                        "size-4 shrink-0 text-muted-foreground",
                        isActive && "text-foreground",
                      )}
                    />
                  )}
                  <span
                    className={cn(
                      "flex-1 truncate text-sm",
                      isActive && "font-medium text-foreground",
                    )}
                  >
                    {child.name}
                  </span>
                  <span className="text-[11px] text-muted-foreground/70">{child.type}</span>
                </>
              );
              return childrenAreLinks ? (
                <Link
                  key={child.id}
                  className={cn(
                    "group flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-muted/50",
                    isActive && "bg-muted hover:bg-muted",
                  )}
                  href={mergeSearchIntoHref(`/${child.type}/${child.slug}`, currentSearch)}
                >
                  {content}
                </Link>
              ) : (
                <div key={child.id} className="flex items-center gap-3 rounded-md px-2 py-2">
                  {content}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

const FOLDER_CHILD_ICONS: Record<string, typeof Folder> = {
  folder: Folder,
  form: Form,
  base: Table2,
  doc: FileText,
  file: File,
  skill: Sparkles,
  drive: HardDrive,
  airapp: AppWindow,
};

registerNodeDetail("folder", FolderDetailView);
const findNodeBySlug = (nodes: NodeVO[], type: string, slug: string): NodeVO | null => {
  for (const node of nodes) {
    if (node.type === type && node.slug === slug) return node;
    const match = findNodeBySlug(node.children, type, slug);
    if (match) return match;
  }
  return null;
};

function FormShareButton({
  node,
  orpc,
  viewerPermissionLevel,
}: {
  node: NodeVO;
  orpc: BusabaseQueryUtils;
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}) {
  const messages = useCoreI18n();
  const [open, setOpen] = useState(false);
  const isAnonymous = useIsAnonymousVisitor();
  const workspacePermissionLevel = useWorkspacePermissionLevel();
  const permissionLevel = viewerPermissionLevel ?? workspacePermissionLevel;
  const canManage = !isAnonymous && hasApiKeyLevel(permissionLevel, "manage");

  if (!canManage) return null;

  return (
    <>
      <Button
        aria-label={messages.share.title}
        className="h-8 gap-1.5"
        onClick={() => setOpen(true)}
        size="sm"
        variant="outline"
      >
        <Share2 className="size-3.5" />
        <span className="hidden sm:inline">{messages.share.title}</span>
      </Button>
      <NodeShareDialog
        nodeId={node.id}
        nodeName={node.name}
        nodeSlug={node.slug}
        nodeType="form"
        viewerPermissionLevel={viewerPermissionLevel}
        onOpenChange={setOpen}
        open={open}
        orpc={orpc}
      />
    </>
  );
}

function FormNodeDetailView({ nodes = [], onNodeLoaded, orpc, slug }: NodeDetailProps) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  const fullscreenState = usePreviewFullscreen({ syncWithUrl: true });
  const nodeQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "form" } }),
    enabled: Boolean(slug && !isAnonymous),
    retry: false,
  });
  const nodeDetail = asNodeDetail(nodeQuery.isError ? undefined : nodeQuery.data, "form");
  const node = nodeDetail?.node ?? (slug ? findNodeBySlug(nodes, "form", slug) : null);
  const viewerPermissionLevel = nodeDetail?.viewerPermissionLevel;
  const formQuery = useQuery({
    ...orpc.forms.getByNode.queryOptions({ input: { nodeId: slug ?? "" } }),
    enabled: Boolean(slug),
    retry: false,
  });
  const form = formQuery.isError ? null : (formQuery.data ?? null);
  useReportLoadedNode(node, onNodeLoaded);

  // Form used to register ONLY the Share button — no Agent prompts, no Pin, no
  // "•••" (so no Rename / Permissions / Delete either), which made it the one
  // node type whose header didn't match any other. It is also the type that
  // needs Agent prompts most: the page is agent-authored HTML and there is no
  // GUI form builder, so without this button there is no discoverable way to
  // change a form's layout at all.
  useRegisterTopbarNodeActions(
    node && !isAnonymous ? (
      <>
        <NodeCommentsButton nodeId={node.id} nodeName={node.name} orpc={orpc} />
        <NodePinButton
          payload={{ nodeId: node.id }}
          tabId={nodeSidePanelTabId("form", node.id)}
          tabType="form-preview"
          title={node.name}
        />
        <PreviewFullscreenButton
          available={Boolean(form)}
          fullscreenState={fullscreenState}
          label={messages.airapp.enterFullscreen}
        />
        <NodeAgentPromptsButton orpc={orpc} nodeId={node.id} nodeName={node.name} nodeType="form" />
        {form ? (
          <FormShareButton node={node} orpc={orpc} viewerPermissionLevel={viewerPermissionLevel} />
        ) : null}
        <NodeActionsMenu
          nodeId={node.id}
          nodeName={node.name}
          nodeSlug={node.slug}
          nodeType="form"
          viewerPermissionLevel={viewerPermissionLevel}
          orpc={orpc}
        />
      </>
    ) : null,
  );
  // Registered from the page wrapper, not from `FormDetailView` itself: the
  // side-panel instance renders that component directly (`previewOnly`) and
  // must not take over the topbar slot.
  useRegisterTopbarNodeInfo(
    node
      ? {
          description: node.description,
          nodeId: node.id,
          nodeName: node.name,
          nodeSlug: node.slug,
          nodeType: "form",
          orpc,
        }
      : null,
  );

  return (
    <FormDetailView
      fullscreenState={fullscreenState}
      orpc={orpc}
      slug={slug}
      viewerPermissionLevel={viewerPermissionLevel}
    />
  );
}

registerNodeDetail("form", FormNodeDetailView);

// Backs the Pin button the Form header now has; `getFormByNodeId` accepts an id
// or a slug, so the pinned payload's node id resolves the same form the page does.
function FormSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const { nodeId } = payload as { nodeId: string };
  const fullscreenState = usePreviewFullscreen();
  return <FormDetailView fullscreenState={fullscreenState} orpc={orpc} previewOnly slug={nodeId} />;
}
registerSidePanelTab("form-preview", FormSidePanelPreview);

function FolderSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const { nodeId } = payload as { nodeId: string };
  return <FolderDetailView hideActions orpc={orpc} slug={nodeId} />;
}
registerSidePanelTab("folder-preview", FolderSidePanelPreview);
