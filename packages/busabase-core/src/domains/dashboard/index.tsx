"use client";

import { ORPCError } from "@orpc/client";
import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import {
  type BusabaseDashboardApiClient,
  createBusabaseRestApiClient,
} from "busabase-contract/api-client";
import {
  type BusabaseClientOptions,
  createBusabaseQueryUtils,
} from "busabase-contract/api-client/react-query";
import type { AirAppRunnerKind } from "busabase-contract/domains/airapp/contract";
import type {
  AuditEventVO,
  BaseVO,
  ChangeRequestVO,
  CommentMentionInputDTO,
  FieldType,
  NodeVO,
  RecordVO,
  ViewVO,
} from "busabase-contract/types";
import { useSidebar } from "kui/sidebar";
import {
  type FileTooLargeErrorData,
  resolveEffectiveMaxFileSize,
} from "open-domains/attachments/utils";
// Demo-aware navigation (the shared `openlib/ui/dashboard` helpers):
// `SPALink` appends `?demo=1` on <Link> clicks; `useAddDemoParam` wraps
// programmatic `setLocation` targets — together they keep the demo across all
// navigation (the proxy reads `?demo` via Referer and keeps serving the demo router).
import { type iString, iStringParse } from "openlib/i18n/i-string";
import { useAddDemoParam } from "openlib/ui/dashboard";
import {
  type ComponentProps,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useLocation, useSearch } from "wouter";
import { CoreI18nProvider, fmt, useCoreI18n, useCoreLocale } from "../../i18n";
import { fieldVisibilityMessages } from "../../i18n/field-visibility";
import { presentCoreError } from "../../i18n/localize-error";
import { recordFindErrorMessage } from "../../i18n/record-find";
import { attemptKey, type SendAttempt } from "../../logic/comment-mentions";
import { AgentModelScopeProvider } from "../agents/agent-model-scope-context";
import { AgentsAddView } from "../agents/components/agents-add-view";
import { AgentsListView } from "../agents/components/agents-list-view";
import { AirAppKeepAliveHost } from "../airapp/components/AirAppKeepAliveHost";
import { AppsListView } from "../airapp/components/apps-list-view";
import type { AirAppEnginePlanGate } from "../airapp/utils/engine-plan-gate";
import { getPrimaryField } from "../base/utils/primary-field";
import { readPersonPath } from "../people/utils/person-ref";
import { TemplateCenter } from "../templates/components/template-center";
import type { AgentIntegrationTarget } from "./components/agent-install-panel";
import { ArchivedBasesView } from "./components/archived-bases";
import { AssetsView } from "./components/assets";
import { BaseDetailView, BaseSetupView, BaseTopbarActions } from "./components/base-views";
import {
  ChangeRequestDetailPage,
  type ReviewAction,
  ReviewConflictPanel,
  type SendReview,
} from "./components/change-request-review";
import { decodeAgentRouteSlug } from "./helpers/agent-route-slug";
import {
  getChangeRequestReviewMessage,
  getChangeRequestTitle,
  getOperationTitle,
  getRecordTitle,
  getRestoreToastMessage,
} from "./helpers/change-request";
import { invalidateRecordHistory } from "./helpers/record-history-query";
// Side-effect import: registers the skill/doc/folder node-detail renderers.
import "./components/agent-chat-side-panel";
import "./components/node-comments";
import "./components/node-detail-views";
// Side-effect import: registers Whiteboard, Workflow, and HTML renderers.
import "../rich-node/components/register";
import { AirAppEngineAvailabilityProvider } from "../airapp/components/engine-availability-context";
import { AgentIntegrationProvider } from "./agent-integration-context";
import { NodeActivityView, RecordActivityView } from "./components/activity";
import { ActivityView } from "./components/activity-view";
import { ChangeRequestsView } from "./components/change-requests-page";
import { CommentsView } from "./components/comments-page";
import { EmbedLinksAuditView } from "./components/embed-links-audit-view";
import { FileUploadTaskProvider } from "./components/file-upload-tasks";
import { useFolderScope } from "./components/folder-mode-router";
import { HomeView } from "./components/home";
import { InboxView } from "./components/inbox";
import { NodeRouteStateView } from "./components/node-route-state";
import { PlaybooksView } from "./components/playbooks-view";
import type { RecordChoiceUpdate } from "./components/record-choice-field";
import { RecordDetailSurface } from "./components/record-detail-surface";
import { RecordLayoutProvider } from "./components/record-layout";
import { RecordEditorView, type RecordReadingPosition } from "./components/record-views";
import { SearchDialog } from "./components/search-dialog";
import { SearchView } from "./components/search-view";
import { SharedAccessView } from "./components/shared-access-view";
import { SidePanel, SidePanelToggle } from "./components/side-panel";
import {
  isPinnableNode,
  openAgentChatTab,
  pinNodeToSidePanel,
} from "./components/side-panel-sources";
import { BaseTableSkeleton, InboxListSkeleton, NodeDetailSkeleton } from "./components/skeletons";
import {
  SubmitPermissionProvider,
  useWorkspacePermissionLevel,
} from "./components/split-submit-button";
import { BusabaseTopbar, TopbarNodeActionsSlot } from "./components/topbar";
import { TopbarPagePrompts } from "./components/topbar-page-prompts";
import { type AgentEntryContextState, nextAgentEntryContext } from "./helpers/agent-entry-context";
import {
  ancestorFoldersFromTree,
  getNodeActivityBreadcrumbItems,
  getNodeDetailBreadcrumbItems,
  scopeBreadcrumbToFolder,
  withAncestorFolders,
} from "./helpers/breadcrumbs";
import {
  type ChangeQueueContext,
  changeListHref,
  changeQueueFilter,
  getLocationPath,
  inboxNeighborPage,
  readChangeQueue,
  writeChangeQueue,
} from "./helpers/change-request-lists";
import { createChangeRequestQueryKeys } from "./helpers/change-request-query-keys";
import { commentsOn } from "./helpers/comments-client";
import { resolveDashboardDocumentTitle } from "./helpers/document-title";
import { getLinkedRecordIds } from "./helpers/field";
import { agentContextNodeWithFolderFallback } from "./helpers/folder-agent-context";
import {
  createKnownNodeCache,
  type KnownNode,
  knownNodeCacheScope,
  nodeRoutePath,
} from "./helpers/known-node-cache";
import { mergeSearchIntoHref } from "./helpers/link-search";
import { movedTo } from "./helpers/moved-pages";
import { requestDashboardNavigation } from "./helpers/navigation-history";
import {
  shouldMountResidentAirApp,
  shouldShowRouteGuardSkeleton,
} from "./helpers/node-route-guard";
import { retryUnlessNotFound, shouldShowInitialLoadingState } from "./helpers/query-state";
import { hasStaleRecordFind, readRecordFind, writeRecordFind } from "./helpers/record-find-url";
import {
  readRememberedRecordPageSize,
  rememberRecordPageSize,
} from "./helpers/record-page-size-preference";
import {
  type RecordPageSize,
  resolveRecordPagination,
  writeRecordPagination,
} from "./helpers/record-pagination-url";
import { readRecordPreviewId, writeRecordPreviewId } from "./helpers/record-preview-url";
import {
  isFullReadBehind,
  mergeRecordSnapshots,
  resolveActiveRecord,
} from "./helpers/record-snapshots";
import { isConflictErrorMessage } from "./helpers/search";
import { SourceViewProvider } from "./helpers/source-view-context";
import {
  baseCrumbHref,
  resolveCarriedViewSlug,
  withRecordLayout,
  withSourceView,
} from "./helpers/source-view-url";
import { resolveDefaultViewPath, sortViewsByPosition } from "./helpers/view-order";
import type {
  BusabaseBreadcrumbItem,
  CreateBaseFieldPayload,
  RecordSubmitOptions,
  UpdateBaseFieldPatch,
  ViewFormPayload,
  ViewSubmitOptions,
  ViewUpdatePayload,
} from "./helpers/view-types";
import { type AttachmentUploadOptions, useAttachmentUpload } from "./hooks/use-attachment-upload";
import { useBaseCollectionState } from "./hooks/use-base-collection-state";
import { useDashboardDocumentTitle } from "./hooks/use-dashboard-document-title";
import { useDashboardRoutes } from "./hooks/use-dashboard-routes";
import { useKeyboardShortcut } from "./hooks/use-keyboard-shortcut";
import { useLinkedRecords } from "./hooks/use-linked-records";
import { useBusabaseLiveSync } from "./hooks/use-live-sync";
import { useLocalViewGrouping } from "./hooks/use-local-view-grouping";
import { useRecordActions } from "./hooks/use-record-actions";
import { useRecordFind } from "./hooks/use-record-find";
import { useRecordNavigation } from "./hooks/use-record-navigation";
import { useRecordTransitions } from "./hooks/use-record-transitions";
import { useRecordsPageQuery } from "./hooks/use-records-page-query";
import { useReorderView } from "./hooks/use-reorder-view";
import { UploadLimitsProvider } from "./hooks/use-upload-limits";
import { getNodeDetail, type LoadedNode } from "./node-detail-registry";
import { DashboardOrpcProvider } from "./orpc-context";
import { useCurrentNodeStore } from "./store/current-node-store";
import type { WorkbenchLinkResolver } from "./utils/workbench-link";
import { type DashboardVisitorKind, DashboardVisitorProvider } from "./visitor-context";
import { WorkbenchLinkProvider } from "./workbench-link-context";

// The agent page renders chat messages through kui's ai-elements, which bring Streamdown and
// KaTeX (~150 KB gzipped). Most workspace visits never open an agent, so it loads on first use.
const AgentDetailView = lazy(async () => ({
  default: (await import("../agents/components/agent-detail-view")).AgentDetailView,
}));

// Loaded on demand: the graph view is the only user of elkjs (1.4 MB minified),
// and a static import put it in the bundle every workbench page downloads, table
// views included. Only the `/graph` route renders it.
const BaseGraphView = lazy(() =>
  import("./components/graph-view").then((module) => ({ default: module.BaseGraphView })),
);

// Somebody's page, only for the visit that opens `/members/<id>`.
const PersonPage = lazy(async () => ({
  default: (await import("../people/components/person-page")).PersonPage,
}));

// The Schedules page and its form (agent picker, code editor, field pickers)
// are only for the visit that opens `/schedules`.
const SchedulesPage = lazy(async () => ({
  default: (await import("../workflow/components/schedules-page")).SchedulesPage,
}));

// Tasks: the list, one task and the form to ask somebody.
const TasksView = lazy(async () => ({
  default: (await import("../tasks/components/tasks-page")).TasksView,
}));
const TASKS_PATH = /^\/tasks(?:\/([^/]+))?$/;

export type { AirAppEnginePlanGate } from "../airapp/utils/engine-plan-gate";
export { BusabaseTopbar, TopbarNodeActionsSlot } from "./components/topbar";
export type { BusabaseBreadcrumbItem } from "./helpers/view-types";
export {
  resolveWorkbenchLinkUnderBase,
  type WorkbenchLinkResolver,
} from "./utils/workbench-link";

const EMPTY_CHANGE_REQUESTS: ChangeRequestVO[] = [];
const EMPTY_BASES: BaseVO[] = [];
const NO_PAGE_RECORDS: RecordVO[] = [];

/** A Base route names its Base by id, nodeId or slug — the same three `bases.get` accepts. */
const findBaseByRef = (bases: readonly BaseVO[], ref: string): BaseVO | null =>
  bases.find((base) => base.id === ref || base.nodeId === ref || base.slug === ref) ?? null;

// Flattens the (already-fetched, for sidebar-tree rendering) node tree into
// `KnownNode` cache entries — free, no new request: every `nodes.list`
// response (root eager-prefetch + each lazily-expanded folder) already flows
// through this `nodeTree`/`nodes` prop. `path` mirrors the server's
// `toNodeSearchResultVO` (logic/vo.ts) convention (`/${type}/${slug}`) —
// every built-in node type has its own detail route.
const flattenNodesForCache = (nodes: NodeVO[]): KnownNode[] =>
  nodes.flatMap((node) => [
    {
      id: node.id,
      type: node.type,
      name: node.name,
      slug: node.slug,
      path: nodeRoutePath(node.type, node.slug),
      icon: node.icon,
      file: node.file,
    },
    ...flattenNodesForCache(node.children),
  ]);

// Records per "load more" page. Server caps limit at 100; 50 keeps parity with
// the previous single-shot list size while staying paginated.
const RECORDS_PAGE_SIZE = 50;

type RestorableNode = Pick<NodeVO, "id" | "name" | "type">;

function SidebarAwareSearchDialog({
  open,
  ...props
}: Omit<ComponentProps<typeof SearchDialog>, "focusReady">) {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  // Folder mode: search the folder by default (see the shell's folder scope).
  const folderScope = useFolderScope();

  useEffect(() => {
    if (open && isMobile && openMobile) setOpenMobile(false);
  }, [open, isMobile, openMobile, setOpenMobile]);

  return (
    <SearchDialog
      {...props}
      focusReady={!openMobile}
      open={open}
      scope={props.scope ?? folderScope}
    />
  );
}

interface BusabaseDashboardProps {
  nodes: NodeVO[];
  /**
   * Optional seed for the open Base, not a catalog: a seeded Base the route
   * names (by id, nodeId or slug) is used as that Base's initial data, so an
   * SSR host or a public share renders it without a round trip. The dashboard
   * loads every other Base it needs itself.
   */
  bases?: BaseVO[];
  /** The one a public share or embed may show: it never asks the server for another. */
  changeRequests?: ChangeRequestVO[];
  records: RecordVO[];
  views?: ViewVO[];
  auditEvents?: AuditEventVO[];
  currentUserId?: string | null;
  apiBasePath?: string;
  /**
   * Namespaces every dashboard query key so one space's cached reads are never
   * served under another. The cloud passes the active space id; open source (a
   * single space) leaves the default.
   */
  cacheSpaceKey?: string;
  /** Host-owned, space-scoped permission summaries outside the core nodes query family. */
  memberAccessQueryKey?: QueryKey;
  /**
   * Options threaded into the internally-built oRPC clients (e.g. the cloud's
   * per-request `x-busabase-space` header naming the active space so the
   * server can dispatch locally vs through a tunnel). Open source (a single
   * space) leaves the default.
   */
  apiClientOptions?: BusabaseClientOptions;
  apiClient?: BusabaseDashboardApiClient;
  /**
   * Host guidance for the Agent install tab of the Template Center's install
   * dialog — which edition's connection instructions to show and which space to
   * pin them to. Same shape the host already passes to its sidebar
   * `BusabaseAgentSkillButton`; omit and the dialog falls back to Desktop's
   * local guidance.
   */
  agentIntegration?: AgentIntegrationTarget;
  embedded?: boolean;
  /**
   * Full-screen, chrome-free rendering: skips the topbar (SidebarTrigger,
   * breadcrumb, badges, topbar actions), the side panel, and the search
   * dialog, rendering only the current SPA-routed node's detail pane. Distinct
   * from `embedded` (which only swaps the outer wrapper tag/height styling and
   * still shows the full topbar) — this is for hosts with NO chrome of their
   * own around the dashboard at all, e.g. busabase-mobile's WebView embed of a
   * single AirApp's Run/Files/Logs UI, where a sidebar toggle or breadcrumb
   * back to the rest of the workspace makes no sense. Defaults to false so
   * every existing browser consumer is unaffected.
   */
  chromeless?: boolean;
  /**
   * For a chromeless render whose host DOES wrap it in a sidebar (Cloud's
   * public shared-folder page): keep the topbar's sidebar toggle and
   * breadcrumb — nothing else — with this trail in place of the leading
   * Workspace crumb. Needs a `SidebarProvider` above the dashboard.
   */
  chromelessBreadcrumbTrail?: BusabaseBreadcrumbItem[];
  /** Reuses the Change Request detail surface without exposing mutation controls. */
  readOnlyChangeRequestPreview?: boolean;
  /** Reuses the Record detail surface from server-seeded data without broader Base reads. */
  readOnlyRecordPreview?: boolean;
  /**
   * Which AirApp engines this deployment can offer, resolved server-side by
   * `domains/airapp/logic/engine-availability.ts`. Omitted, the dashboard
   * assumes only the in-browser engine — a safe floor, since Nodepod needs
   * nothing configured, rather than an optimistic guess the user pays for.
   */
  availableAirAppEngines?: AirAppRunnerKind[];
  /** Engines an operator could turn on here. Shown disabled, with that reason. */
  notConfiguredAirAppEngines?: AirAppRunnerKind[];
  /**
   * A host's plan gate on top of `availableAirAppEngines` (Busabase Cloud: the
   * remote engine needs Plus). Locked engines are shown as locked with the
   * host's upgrade action, not hidden. Omitted — every open-source, Desktop and
   * self-hosted host — availability is capability only, unchanged.
   */
  airAppEnginePlanGate?: AirAppEnginePlanGate;
  onSearchOpenChange?: (open: boolean) => void;
  /**
   * Leave enabled for standalone consumers. Hosts that already mount an app-wide
   * QueryClientProvider can set this to false so shell and workbench queries
   * share one cache.
   */
  provideQueryClient?: boolean;
  searchOpen?: boolean;
  /** Optional host-provided guide rendered under empty states. */
  emptyGuide?: ReactNode;
  /**
   * Opens the host's "New item" modal. Routed to the Template Center's install
   * dialog, whose Agent install tab is a dead end for a user with no agent set
   * up yet. The host owns that modal, so the callback has to come from it.
   */
  onCreateNode?: () => void;
  /** Refresh host-owned usage after a permanent deletion changes retained files. */
  onStorageChange?: () => void | Promise<void>;
  /**
   * Largest file (bytes) the host accepts per upload. UX only — files over it
   * are refused before any byte is hashed or sent; the server's upload policy
   * stays authoritative. Defaults to (and can never exceed) the 5 GB ceiling.
   */
  maxUploadFileSize?: number;
  /**
   * Called when an upload is refused for size — by the pre-check above or by
   * the server. A host that can unlock a bigger limit (e.g. a plan upgrade)
   * shows its prompt here; `info.upgradeLimit` is set when the server knows one.
   */
  onUploadFileTooLarge?: (info: FileTooLargeErrorData) => void;
  /**
   * Which links in user content (Doc Markdown, whiteboard elements) are routes
   * of this workbench, so following one routes in place instead of reloading
   * the page. Omit it and every such link stays a native navigation.
   */
  resolveWorkbenchLink?: WorkbenchLinkResolver;
  /** Active UI locale (e.g. "en", "zh-CN"). Host-injected; defaults to English. */
  locale?: string;
  /**
   * Who this render is for. `"anonymous"` = a session-less visitor who arrived
   * through a public share link, so the dashboard must confine itself to the
   * ONE shared node it was given and fire only the reads on busabase-core's
   * anonymous allowlist (`bases.get`, `bases.listViews`, `records.list`,
   * `records.get`, `nodes.get`, `nodes.resolveRouteState`).
   *
   * Every space-wide query below is switched off in that mode. That is a
   * correctness fix, not a security one — the server refuses them either way
   * (see `logic/anonymous-allowlist.ts`); asking anyway just yielded a page of
   * 403s and, worse, an EMPTY base, because `activeBase` used to be looked up
   * inside the (refused) `bases.list` result. Anonymous hosts pass the shared
   * base in via the `bases` prop instead, and `activeBase` is read from it.
   *
   * `"embed"` is an Embed Link holder: the same session-less render, served
   * under the link's own capability and `EMBED_READ_ALLOWLIST`.
   *
   * Defaults to `"member"` so every existing consumer is untouched.
   */
  visitorKind?: DashboardVisitorKind;
  /**
   * Host-resolved workspace permission for this render.
   *
   * Omit it and the dashboard INHERITS whatever level is already in scope —
   * normally the one `BusabaseDashboardShell` provides around it — falling back
   * to `"manage"` when nothing does (the open-source single-owner install, and
   * every standalone/embedded consumer that has no shell above it). It used to
   * default to a hard `"manage"`, which meant a dashboard nested inside a
   * correctly-gated shell would silently reset the level back to manager for
   * all of its own content.
   */
  submitPermissionLevel?: ApiKeyPermissionLevel;
}

// Public entry: provides a React Query client so the whole dashboard data layer
// runs on oRPC + TanStack Query. Consumers don't need their own provider; a
// nested QueryClientProvider is harmless if they already have one.
export function BusabaseDashboard({
  locale,
  provideQueryClient = true,
  visitorKind = "member",
  submitPermissionLevel,
  ...props
}: BusabaseDashboardProps) {
  const queryClient = useMemo(() => new QueryClient(), []);
  // No host-stated level = inherit the surrounding one (the shell's) instead of
  // asserting `manage` over it; `useWorkspacePermissionLevel`'s own default
  // covers the case where there is no provider above us at all.
  const inheritedPermissionLevel = useWorkspacePermissionLevel();
  const content = (
    <SubmitPermissionProvider permissionLevel={submitPermissionLevel ?? inheritedPermissionLevel}>
      <CoreI18nProvider locale={locale}>
        {/* Descendants (node-detail views, headers) read this to drop editing and
            permission affordances a session-less visitor can neither use nor be
            shown honestly. */}
        <DashboardVisitorProvider visitorKind={visitorKind}>
          <AirAppEngineAvailabilityProvider
            engines={props.availableAirAppEngines}
            notConfiguredEngines={props.notConfiguredAirAppEngines}
            planGate={props.airAppEnginePlanGate}
          >
            <BusabaseDashboardContent {...props} visitorKind={visitorKind} />
          </AirAppEngineAvailabilityProvider>
        </DashboardVisitorProvider>
      </CoreI18nProvider>
    </SubmitPermissionProvider>
  );
  return provideQueryClient ? (
    <QueryClientProvider client={queryClient}>{content}</QueryClientProvider>
  ) : (
    content
  );
}

function BusabaseDashboardContent({
  apiBasePath = "/api/rpc",
  cacheSpaceKey = "local",
  memberAccessQueryKey,
  apiClientOptions,
  apiClient,
  agentIntegration,
  auditEvents: initialAuditEvents = [],
  currentUserId = null,
  emptyGuide,
  onCreateNode,
  onStorageChange,
  maxUploadFileSize,
  onUploadFileTooLarge,
  resolveWorkbenchLink,
  bases: initialBases = EMPTY_BASES,
  nodes: nodeTree,
  views: initialViews = [],
  embedded = false,
  chromeless = false,
  chromelessBreadcrumbTrail,
  readOnlyChangeRequestPreview = false,
  readOnlyRecordPreview = false,
  // Normal Base views still load records per page. A read-only record embed is
  // the narrow exception: its one server-authorized record is seeded here.
  changeRequests: seededChangeRequests = EMPTY_CHANGE_REQUESTS,
  records: initialRecords,
  onSearchOpenChange,
  searchOpen,
  visitorKind = "member",
}: BusabaseDashboardProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  // An anonymous (public-link) visitor may reach ONLY the single shared node and
  // only the reads on busabase-core's anonymous allowlist. Every space-wide query
  // below is gated off in that mode: the server refuses them regardless (see
  // logic/anonymous-allowlist.ts), so this is a correctness fix — firing them
  // anyway produced a page of 403s and, because `activeBase` was looked up in the
  // refused `bases.list` result, an empty base. The shared base is seeded via the
  // `bases` prop instead. An Embed Link holder is session-less in the same way.
  const isAnon = visitorKind !== "member";
  const orpc = useMemo(
    () => createBusabaseQueryUtils(apiBasePath, apiClientOptions ?? {}, cacheSpaceKey),
    [apiBasePath, apiClientOptions, cacheSpaceKey],
  );
  const queryClient = useQueryClient();
  const client = useMemo(
    () => apiClient ?? createBusabaseRestApiClient(apiBasePath, apiClientOptions),
    [apiBasePath, apiClient, apiClientOptions],
  );
  const [location, rawSetLocation] = useLocation();
  const search = useSearch();
  const locationPath = getLocationPath(location);
  const {
    isArchivedRoute,
    isGraphRoute,
    isAssetDetailRoute,
    isAgentDetailRoute,
    agentDetailParams,
    isTemplateDetailRoute,
    templateDetailParams,
    isOperationRoute,
    operationParams,
    isChangeRequestRoute,
    isBaseDesignRoute,
    isLegacyBaseSetupRoute,
    isNewRecordRoute,
    isEditRecordRoute,
    editRecordParams,
    isRecordActivityRoute,
    recordActivityParams,
    baseParams,
    isBaseChildRoute,
    baseChildParams,
    isAirappRoute,
    isBaseSetupRoute,
    isBaseActivityRoute,
    selectedBaseSlug,
    selectedAirappSlug,
    nodeDetailRoute,
    nodeActivityRoute,
    routeNodeRef,
    selectedChangeRequestId,
  } = useDashboardRoutes();
  const nodeCache = useMemo(
    () => createKnownNodeCache(knownNodeCacheScope(cacheSpaceKey, currentUserId)),
    [cacheSpaceKey, currentUserId],
  );
  const setCurrentNode = useCurrentNodeStore((state) => state.setNode);
  const agentEntryContext = useRef<AgentEntryContextState | null>(null);
  const [agentOriginNode, setAgentOriginNode] = useState<{
    scopeKey: string;
    node: LoadedNode | null;
  } | null>(null);
  const agentContextScope = JSON.stringify([cacheSpaceKey, currentUserId ?? "anonymous"]);
  // Folder mode: an agent opened with no node behind it works in the folder,
  // and the topbar trail starts at the folder.
  const folderScope = useFolderScope();
  const agentPageContextNode = useMemo(
    () =>
      agentContextNodeWithFolderFallback(
        agentOriginNode?.scopeKey === agentContextScope ? agentOriginNode.node : null,
        folderScope,
      ),
    [agentContextScope, folderScope, agentOriginNode],
  );
  const [loadedDetailNode, setLoadedDetailNode] = useState<{
    node: LoadedNode;
    scopeKey: string;
  } | null>(null);
  const recordLoadedNode = useCallback(
    (node: LoadedNode) => {
      setLoadedDetailNode({ node, scopeKey: cacheSpaceKey });
      nodeCache.recordVisit(
        {
          id: node.id,
          type: node.type,
          name: node.name,
          slug: node.slug,
          path: nodeRoutePath(node.type, node.slug),
          icon: node.icon,
        },
        new Date().toISOString(),
      );
    },
    [cacheSpaceKey, nodeCache],
  );
  // Reads run through oRPC + React Query, seeded by the SSR props as initialData.
  const archivedBasesList = orpc.bases.list.queryOptions({ input: { status: "archived" } });
  const archivedNodesList = orpc.nodes.list.queryOptions({ input: { status: "archived" } });
  const auditEventsList = orpc.auditEvents.list.queryOptions({ input: {} });
  // The open Base is ONE `bases.get` for the Base the route names. Every page
  // used to load every Base in the space with all its fields instead (1.4MB and
  // ~290ms for 880 Bases, `scripts/bench-sidebar.ts`), and with no Base in the
  // route it fell back to the first one, so Home, Inbox and docs also fetched
  // that Base's views and a page of its records for nothing.
  const seededActiveBase = useMemo(
    () => (selectedBaseSlug ? findBaseByRef(initialBases, selectedBaseSlug) : null),
    [initialBases, selectedBaseSlug],
  );
  const activeBaseQuery = useQuery({
    ...orpc.bases.get.queryOptions({ input: { baseId: selectedBaseSlug ?? "" } }),
    initialData: seededActiveBase ?? undefined,
    enabled: !isAnon && Boolean(selectedBaseSlug),
    retry: retryUnlessNotFound,
  });
  // Other Bases, on the two routes that read them. The graph draws every field
  // of every Base, so it takes the whole catalog. The design page only needs
  // how Bases connect (relation targets and lookups, for its relation picker
  // and its cross-Base dependency check), so it asks for `fields: "links"`:
  // ~10x smaller in a large space. A lookup's target fields come from that one
  // Base (`bases.get`, inside BaseSetupView).
  const baseCatalogQuery = useQuery({
    ...orpc.bases.list.queryOptions({ input: isGraphRoute ? {} : { fields: "links" } }),
    // Relation labels are hydrated only for visible target Bases. Their ACL
    // check also needs the links-only catalog on an ordinary record/Grid route.
    enabled:
      !isAnon &&
      (isGraphRoute ||
        isBaseSetupRoute ||
        Boolean(activeBaseQuery.data?.fields.some((field) => field.type === "relation"))),
  });
  // The Trash page is their only reader, so they load there and nowhere else.
  // Every other page used to download the whole Trash on first paint: ~225KB
  // for 250 archived nodes and 88 archived Bases (`scripts/bench-sidebar.ts`).
  const archivedBasesQuery = useQuery({
    ...archivedBasesList,
    enabled: !isAnon && isArchivedRoute,
  });
  const archivedNodesQuery = useQuery({
    ...archivedNodesList,
    enabled: !isAnon && isArchivedRoute,
  });
  const auditEventsQuery = useQuery({
    ...auditEventsList,
    initialData: initialAuditEvents,
    enabled: !isAnon,
  });
  // Anonymous mode reads the seeded prop directly, NOT the disabled query's
  // cache: a query freezes `initialData` at first mount, but the public host
  // resolves the shared base asynchronously (`bases.get`) and passes it in a
  // render later — reading the prop lets that update flow through so
  // `activeBase` (and therefore the records query) actually populates.
  const activeBase = isAnon ? seededActiveBase : (activeBaseQuery.data ?? null);
  const baseCatalog = useMemo(() => {
    const catalog = isAnon ? initialBases : (baseCatalogQuery.data ?? EMPTY_BASES);
    // The open Base is always present and always complete: the design page's
    // dependency scan reads its formulas too, and a `links` catalog carries
    // only its relation and lookup fields (or lacks it entirely, for an
    // archived Base opened by id).
    if (!activeBase) return catalog;
    return [...catalog.filter((base) => base.id !== activeBase.id), activeBase];
  }, [activeBase, baseCatalogQuery.data, initialBases, isAnon]);
  const archivedBases = archivedBasesQuery.data ?? [];
  const archivedNodes = archivedNodesQuery.data ?? [];
  const auditEvents = auditEventsQuery.data ?? [];
  // Stable query keys for cache writes/invalidation (orpc is memoized on apiBasePath).
  const listKeys = useMemo(
    () => ({
      archivedBases: orpc.bases.list.queryOptions({ input: { status: "archived" } })
        .queryKey as QueryKey,
      archivedNodes: orpc.nodes.list.queryOptions({ input: { status: "archived" } })
        .queryKey as QueryKey,
      // Procedure-level page/count/detail keys match every active inbox filter.
      ...createChangeRequestQueryKeys(orpc),
      records: orpc.records.list.key() as QueryKey,
      recordsPage: orpc.records.listPage.key() as QueryKey,
      recordDetail: orpc.records.get.key() as QueryKey,
      recordsCount: orpc.records.count.key() as QueryKey,
      // The grid's own group/summary reads sit under `recordsPage` (so the
      // invalidations above reach them); this covers direct `records.groupBy`.
      recordsGroupBy: orpc.records.groupBy.key() as QueryKey,
      bases: orpc.bases.list.queryOptions({ input: {} }).queryKey as QueryKey,
      // Partial key: one invalidation covers the open Base however the route
      // named it (id, nodeId or slug).
      baseDetail: orpc.bases.get.key() as QueryKey,
      // Partial key, so one invalidation covers every Base's deleted-field list.
      // It was missing entirely, which meant `refresh()` never touched it: a
      // restored field stayed in BOTH lists, and — now that a field can be
      // deleted from the UI — the row would leave Fields while "Deleted fields"
      // stayed stale, hiding the very undo the delete flow promises.
      deletedFields: orpc.bases.listDeletedFields.key() as QueryKey,
      // A rename/move changes descendant trails too. Include `ancestors`,
      // whose cached result is otherwise fresh indefinitely, in node refreshes.
      nodes: orpc.nodes.key() as QueryKey,
      // Partial key so a single invalidation covers `nodes.get` for every
      // nodeId — the rich-node editors (whiteboard/workflow/html) fetch their
      // document via `nodes.get` instead of the tree, so live-sync has to
      // invalidate this alongside `nodes` or their content goes stale across
      // tabs/agents (see `use-live-sync.ts`).
      nodeDetail: orpc.nodes.get.key() as QueryKey,
      nodeRouteState: orpc.nodes.resolveRouteState.key() as QueryKey,
      auditEvents: orpc.auditEvents.list.queryOptions({ input: {} }).queryKey as QueryKey,
      // A procedure-level key, not `queryOptions(...).queryKey`: the gallery is an
      // infinite query now, and an invalidate whose key pins `type: "query"`
      // matches nothing there (see /coder review, PR #8385).
      assets: orpc.assets.list.key() as QueryKey,
    }),
    [orpc],
  );
  // This component renders ABOVE its own UploadLimitsProvider, so the limits
  // are handed to the hook directly (same values the provider exposes below).
  const uploadLimits = useMemo(
    () => ({
      maxFileSize: resolveEffectiveMaxFileSize(maxUploadFileSize),
      onFileTooLarge: onUploadFileTooLarge,
    }),
    [maxUploadFileSize, onUploadFileTooLarge],
  );
  const uploadAttachmentBase = useAttachmentUpload(client, uploadLimits);
  const uploadAttachment = useCallback(
    async (file: File, options?: AttachmentUploadOptions) => {
      const ref = await uploadAttachmentBase(file, undefined, options);
      await queryClient.invalidateQueries({ queryKey: listKeys.assets });
      return ref;
    },
    [listKeys.assets, queryClient, uploadAttachmentBase],
  );
  const [error, setError] = useState<string | null>(null);
  // Wrap every programmatic navigation so it keeps `?demo` in demo mode
  // (applied once at the source instead of per call
  // site) AND carries forward the rest of the current query string — e.g.
  // Busabase Cloud's `?space=tnl_…` selecting a connected Local ↔ Cloud
  // Tunnel remote space, which a bare `setLocation(`/inbox/${id}`)` would
  // otherwise silently drop, bouncing the host app back to its default space.
  const addDemoParam = useAddDemoParam();
  const setLocation = useCallback(
    (to: string, options?: { replace?: boolean; state?: unknown }) =>
      rawSetLocation(addDemoParam(mergeSearchIntoHref(to, search)), options),
    [rawSetLocation, addDemoParam, search],
  );
  // An address from before the change requests and the comments had pages of their own.
  const movedHref = movedTo(`${locationPath}${search ? `?${search}` : ""}`);
  const hasMoved = movedHref !== null;
  useEffect(() => {
    if (movedHref) rawSetLocation(`${movedHref}${window.location.hash}`, { replace: true });
  }, [movedHref, rawSetLocation]);
  const [uncontrolledSearchOpen, setUncontrolledSearchOpen] = useState(false);
  const isSearchOpen = searchOpen ?? uncontrolledSearchOpen;

  const inboxQueueContext =
    selectedChangeRequestId &&
    new URLSearchParams(search).get("inboxItem") === selectedChangeRequestId &&
    (isChangeRequestRoute || isOperationRoute)
      ? readChangeQueue(search)
      : null;
  const inboxQueueQuery = useQuery({
    ...orpc.changeRequests.inboxSnapshot.queryOptions({
      input: {
        ...changeQueueFilter(inboxQueueContext ?? { list: "review" }),
        page: inboxQueueContext?.page ?? 1,
        pageSize: inboxQueueContext?.pageSize ?? 50,
      },
    }),
    enabled: Boolean(inboxQueueContext && (isChangeRequestRoute || isOperationRoute)),
  });
  const nodeRouteStateQuery = useQuery({
    ...orpc.nodes.resolveRouteState.queryOptions({
      input: {
        nodeId: routeNodeRef?.slug ?? "",
        type: routeNodeRef?.type,
      },
    }),
    enabled: Boolean(routeNodeRef),
  });
  const nodeRouteState = nodeRouteStateQuery.isError
    ? ({ status: "unavailable" } as const)
    : nodeRouteStateQuery.data;
  // Same query the sidebar uses to expand a deep node. The response also
  // carries each visible ancestor's name and slug, which the depth-bounded
  // tree does not have yet on a cold load. Anonymous visitors are not on
  // that procedure's allowlist; they get the path from the shared tree only.
  const breadcrumbAncestorsQuery = useQuery(
    !isAnon &&
      routeNodeRef &&
      nodeRouteState?.status !== "archived" &&
      nodeRouteState?.status !== "unavailable"
      ? {
          ...orpc.nodes.ancestors.queryOptions({
            input: { nodeId: routeNodeRef.slug, type: routeNodeRef.type },
          }),
          staleTime: Number.POSITIVE_INFINITY,
        }
      : {
          queryKey: ["busabase-dashboard", "breadcrumb-ancestors-disabled"],
          queryFn: async () => ({ ancestorIds: [] as string[], ancestors: [] }),
          enabled: false,
        },
  );
  const agentDetailSlug = isAgentDetailRoute
    ? decodeAgentRouteSlug(agentDetailParams?.agentSlug ?? "")
    : null;
  const agentConnectionsQuery = useQuery({
    ...orpc.agents.connections.list.queryOptions({ input: { scope: "space" } }),
    enabled: !isAnon && agentDetailSlug !== null,
    staleTime: 60_000,
  });
  const agentDetailName =
    agentConnectionsQuery.data?.find((connection) => connection.slug === agentDetailSlug)
      ?.agentName ?? agentDetailSlug;
  const activeDetailNode = useMemo(() => {
    if (!nodeDetailRoute) return null;
    const treeNode = flattenNodesForCache(nodeTree).find(
      (node) =>
        node.type === nodeDetailRoute.type &&
        (node.id === nodeDetailRoute.slug || node.slug === nodeDetailRoute.slug),
    );
    if (treeNode) return treeNode;
    const loadedNode = loadedDetailNode?.node;
    return loadedDetailNode?.scopeKey === cacheSpaceKey &&
      loadedNode?.type === nodeDetailRoute.type &&
      (loadedNode.id === nodeDetailRoute.slug || loadedNode.slug === nodeDetailRoute.slug)
      ? loadedNode
      : null;
  }, [cacheSpaceKey, loadedDetailNode, nodeDetailRoute, nodeTree]);
  // Same resolution as `activeDetailNode` above, but for `/{type}/:slug/activity`.
  const activeActivityNode = useMemo(() => {
    if (!nodeActivityRoute) return null;
    const treeNode = flattenNodesForCache(nodeTree).find(
      (node) =>
        node.type === nodeActivityRoute.type &&
        (node.id === nodeActivityRoute.slug || node.slug === nodeActivityRoute.slug),
    );
    if (treeNode) return treeNode;
    const loadedNode = loadedDetailNode?.node;
    return loadedDetailNode?.scopeKey === cacheSpaceKey &&
      loadedNode?.type === nodeActivityRoute.type &&
      (loadedNode.id === nodeActivityRoute.slug || loadedNode.slug === nodeActivityRoute.slug)
      ? loadedNode
      : null;
  }, [cacheSpaceKey, loadedDetailNode, nodeActivityRoute, nodeTree]);
  useBusabaseLiveSync({
    activeBaseId: activeBase?.id,
    memberAccessQueryKey,
    listKeys,
    orpc,
    queryClient,
    enabled: !isAnon,
    currentUserId,
    notificationTitle: messages.shell.changeRequestPendingReviewTitle,
    notificationBody: messages.shell.changeRequestPendingReviewBody,
  });
  // Deleted fields scoped to the active base (for the Design tab).
  const deletedFieldsQuery = useQuery({
    ...orpc.bases.listDeletedFields.queryOptions({ input: { baseId: activeBase?.id ?? "" } }),
    enabled: Boolean(activeBase?.id && isBaseSetupRoute) && !isAnon,
  });
  const deletedFields = deletedFieldsQuery.data ?? [];
  // Archived views/records for the active base (for restore UI in the table).
  const isBaseDetailRoute = Boolean(
    activeBase?.id && locationPath.startsWith("/base/") && !isBaseSetupRoute,
  );
  const archivedViewsQuery = useQuery({
    ...orpc.bases.listViews.queryOptions({
      input: { baseId: activeBase?.id ?? "", status: "archived" },
    }),
    // Not on the anonymous allowlist, and a public visitor has no "restore"
    // affordance to feed anyway.
    enabled: Boolean(activeBase?.id && isBaseDetailRoute) && !isAnon,
  });
  const archivedViewsForBase = archivedViewsQuery.data ?? [];
  // Archived ("trash") records keyset-paginate too, so a Base with a large
  // soft-deleted history doesn't load it all at once when the section expands.
  const archivedRecordsInfiniteQuery = useInfiniteQuery({
    ...orpc.records.list.infiniteOptions({
      input: (pageParam: string | undefined) => ({
        baseId: activeBase?.id ?? "",
        status: "archived" as const,
        cursor: pageParam,
        limit: RECORDS_PAGE_SIZE,
      }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
    enabled: Boolean(activeBase?.id && isBaseDetailRoute) && !isAnon,
  });
  const archivedRecordsForBase = useMemo(
    () => archivedRecordsInfiniteQuery.data?.pages.flatMap((page) => page.records) ?? [],
    [archivedRecordsInfiniteQuery.data],
  );
  const archivedRecordsPagination = useMemo(
    () => ({
      hasMore: archivedRecordsInfiniteQuery.hasNextPage,
      isLoadingMore: archivedRecordsInfiniteQuery.isFetchingNextPage,
      loadMore: () => {
        void archivedRecordsInfiniteQuery.fetchNextPage();
      },
    }),
    [
      archivedRecordsInfiniteQuery.hasNextPage,
      archivedRecordsInfiniteQuery.isFetchingNextPage,
      archivedRecordsInfiniteQuery.fetchNextPage,
    ],
  );
  // Views are scoped to the active base (the oRPC endpoint is per-base).
  const viewsList = orpc.bases.listViews.queryOptions({
    input: { baseId: activeBase?.id ?? "" },
  });
  // Host-seeded views count as loaded only when the seed actually has this
  // Base's views: an empty seed used to be handed over as `initialData: []`,
  // which a host with a non-zero staleTime (Busabase Cloud: 30s) treats as a
  // fresh answer and never fetches — and "no views" now means something (the
  // bare Base route waits for them to pick the view it opens on).
  const seededBaseViews = useMemo(
    () => (activeBase ? initialViews.filter((view) => view.baseId === activeBase.id) : []),
    [activeBase, initialViews],
  );
  const viewsQuery = useQuery({
    ...viewsList,
    enabled: Boolean(activeBase?.id),
    initialData: seededBaseViews.length > 0 ? seededBaseViews : undefined,
  });
  const views = useMemo(() => sortViewsByPosition(viewsQuery.data ?? []), [viewsQuery.data]);
  const baseViews = useMemo(
    () => views.filter((view) => view.baseId === activeBase?.id),
    [activeBase?.id, views],
  );
  // Whether the active Base's view list is known. Until it is, a
  // `/base/:slug/:childId` segment cannot be told apart from a record id (a
  // view slug and a record id share the same alphabet), and a bare
  // `/base/:slug` does not know which view to open. A failed fetch settles it
  // too (on the first failure, not after retries) so the page falls back to
  // the plain grid instead of spinning. A read-only record preview only ever
  // shows a record.
  const baseViewsSettled =
    readOnlyRecordPreview ||
    baseViews.length > 0 ||
    viewsQuery.isFetched ||
    viewsQuery.failureCount > 0;
  // Bare `/base/:slug` opens the Base's leftmost view.
  // Every link in the app keeps pointing at the bare route; it is resolved
  // here, once the views are known, with a history replace so Back skips it.
  const defaultViewPath =
    baseParams?.slug && activeBase && baseViewsSettled
      ? resolveDefaultViewPath({ baseSlug: activeBase.slug, search, views: baseViews })
      : null;
  useEffect(() => {
    if (defaultViewPath) {
      setLocation(defaultViewPath, { replace: true });
    }
  }, [defaultViewPath, setLocation]);
  const selectedBaseView = useMemo(() => {
    const childId = baseChildParams?.childId;
    if (!childId || childId === "new" || childId === "design" || childId === "setup") {
      return null;
    }
    return baseViews.find((view) => view.slug === childId || view.id === childId) ?? null;
  }, [baseChildParams?.childId, baseViews]);
  const workspaceLevel = useWorkspacePermissionLevel();
  const {
    effectiveView: effectiveBaseView,
    setGrouping: setLocalGrouping,
    canGroupLocally,
  } = useLocalViewGrouping(
    selectedBaseView,
    activeBase?.id,
    activeBase?.viewerPermissionLevel ?? workspaceLevel,
    isAnon,
  );
  const fieldCreationOriginView = useMemo(() => {
    const originViewId = new URLSearchParams(search).get("originViewId");
    return baseViews.find((view) => view.id === originViewId) ?? null;
  }, [baseViews, search]);
  // The Base page is still working out what to show: which view a bare
  // `/base/:slug` opens (or it is about to redirect there), or whether a child
  // segment is a view or a record. The page shows a skeleton meanwhile — no
  // flash of the plain grid or of "record not found" — and does not fetch a
  // records page for a view it has not picked yet.
  const isResolvingBaseRoute = Boolean(
    activeBase &&
      (defaultViewPath !== null ||
        (!baseViewsSettled &&
          (Boolean(baseParams?.slug) ||
            (isBaseChildRoute &&
              !selectedBaseView &&
              !isBaseSetupRoute &&
              !isBaseActivityRoute &&
              baseChildParams?.childId !== "new")))),
  );
  const pageSizeScope = JSON.stringify([cacheSpaceKey, currentUserId ?? "anonymous"]);
  const recordPaginationUrl = useMemo(
    () =>
      resolveRecordPagination(
        search,
        activeBase ? readRememberedRecordPageSize(pageSizeScope, activeBase.id) : null,
      ),
    [activeBase, pageSizeScope, search],
  );
  // Table and Gallery render the parent page. Calendar and Gantt read their
  // own date windows; Kanban owns its bounded column reads and their totals.
  // No view drains the entire Base.
  // The Table/Grid is a dense preview surface. Gallery, Kanban and Calendar
  // keep full rows because they render covers and cards rather than cells.
  const usesCompactRecordList = selectedBaseView === null || selectedBaseView.type === "table";
  const supportsRecordFind =
    usesCompactRecordList ||
    selectedBaseView?.type === "gallery" ||
    selectedBaseView?.type === "kanban" ||
    selectedBaseView?.type === "calendar" ||
    selectedBaseView?.type === "gantt";
  const setRecordPaginationUrl = useCallback(
    (page: number, pageSize = recordPaginationUrl.pageSize, replace = false) => {
      const nextSearch = writeRecordPagination(search, { page, pageSize });
      rawSetLocation(`${locationPath}${nextSearch ? `?${nextSearch}` : ""}`, { replace });
    },
    [locationPath, rawSetLocation, recordPaginationUrl.pageSize, search],
  );
  // A record id is not a view switch. Only resolved collection routes own
  // pagination resets; record/editor routes retain their source view state.
  const collectionScope =
    activeBase && !isResolvingBaseRoute && (selectedBaseView || baseParams?.slug)
      ? `${activeBase.id}:${selectedBaseView?.id ?? "all"}`
      : null;
  const recordFindValue = useMemo(
    () => readRecordFind(search, collectionScope),
    [search, collectionScope],
  );
  const commitRecordFind = useCallback(
    (value: { query: string; fieldId: string }) => {
      if (!collectionScope) return;
      const nextSearch = writeRecordFind(search, value, collectionScope);
      rawSetLocation(`${locationPath}?${nextSearch}`, { replace: true });
      document.querySelector<HTMLElement>("[data-base-detail-scroll]")?.scrollTo({ top: 0 });
    },
    [collectionScope, locationPath, rawSetLocation, search],
  );
  useEffect(() => {
    if (hasStaleRecordFind(search, collectionScope)) commitRecordFind({ query: "", fieldId: "" });
  }, [search, collectionScope, commitRecordFind]);
  const recordFind = useRecordFind({
    value: recordFindValue,
    scope: collectionScope,
    onCommit: commitRecordFind,
  });
  const recordFindInput = supportsRecordFind ? recordFind.input : undefined;
  const collectionSearch = useMemo(() => writeRecordPreviewId(search, null), [search]);
  const baseTableViewState = useBaseCollectionState({
    identity: JSON.stringify([cacheSpaceKey, currentUserId ?? "anonymous"]),
    scope: collectionScope,
    // Opening or closing the record dialog is not a new query: keep selection
    // and scroll when only `?record=` changes.
    search: collectionSearch,
    pagination: recordPaginationUrl,
    onPaginationChange: setRecordPaginationUrl,
  });
  // Kanban columns, grouped tables, and date views read their own records, so
  // the parent page read stays off for them (`recordsLoadedByView`).
  const recordPages = useRecordsPageQuery({
    orpc,
    base: activeBase,
    view: effectiveBaseView,
    blocked: readOnlyRecordPreview || isResolvingBaseRoute,
    input: {
      baseId: activeBase?.id,
      viewId: selectedBaseView?.id,
      listMode: usesCompactRecordList ? "table" : undefined,
      find: recordFindInput,
      page: recordPaginationUrl.page,
      pageSize: recordPaginationUrl.pageSize,
    },
  });
  const { query: recordsPageQuery, readsOwnRecords: recordsLoadedByView } = recordPages;
  // A disabled query can still hold the page cached before the view was
  // grouped (same key); it is not what the screen shows, so it never feeds
  // linked-record loads, previews or the record list.
  const pageRecords = recordsPageQuery.data?.records;
  const baseRecords = useMemo(
    () => (recordsLoadedByView ? NO_PAGE_RECORDS : (pageRecords ?? NO_PAGE_RECORDS)),
    [recordsLoadedByView, pageRecords],
  );
  const recordsPagination = useMemo(() => {
    if (recordsLoadedByView) return undefined;
    const pageData = recordsPageQuery.data;
    const changePage = (page: number) => {
      setRecordPaginationUrl(page);
      document.querySelector<HTMLElement>("[data-base-detail-scroll]")?.scrollTo({ top: 0 });
    };
    return {
      page: pageData?.page ?? recordPaginationUrl.page,
      pageSize: recordPaginationUrl.pageSize,
      total: pageData?.total ?? 0,
      totalPages: pageData?.totalPages ?? 0,
      totalCapped: pageData?.totalCapped,
      pagesCapped: pageData?.pagesCapped,
      isLoading: recordsPageQuery.isLoading,
      isFetching: recordsPageQuery.isFetching,
      error: recordsPageQuery.error
        ? (recordFindErrorMessage(locale, recordsPageQuery.error) ??
          presentCoreError(
            messages,
            locale,
            recordsPageQuery.error,
            messages.shell.operationFailed,
          ))
        : null,
      onPageChange: changePage,
      onPageSizeChange: (pageSize: RecordPageSize) => {
        if (activeBase) rememberRecordPageSize(pageSizeScope, activeBase.id, pageSize);
        setRecordPaginationUrl(1, pageSize, true);
        document.querySelector<HTMLElement>("[data-base-detail-scroll]")?.scrollTo({ top: 0 });
      },
      onRetry: () => {
        void recordsPageQuery.refetch();
      },
      getPageHref: (page: number) => {
        const nextSearch = writeRecordPagination(collectionSearch, {
          page,
          pageSize: recordPaginationUrl.pageSize,
        });
        return `${locationPath}${nextSearch ? `?${nextSearch}` : ""}`;
      },
    };
  }, [
    activeBase,
    collectionSearch,
    locale,
    locationPath,
    messages,
    pageSizeScope,
    recordPaginationUrl.page,
    recordPaginationUrl.pageSize,
    recordsLoadedByView,
    recordsPageQuery.data,
    recordsPageQuery.error,
    recordsPageQuery.isFetching,
    recordsPageQuery.isLoading,
    recordsPageQuery.refetch,
    setRecordPaginationUrl,
  ]);
  const isBaseViewRoute = Boolean(isBaseChildRoute && selectedBaseView);
  // A record deletion can make the current page disappear. Converge to the new
  // last page rather than leaving an empty, out-of-range table.
  useEffect(() => {
    // A view that pages its own records has no page number to correct.
    if (!collectionScope || recordsLoadedByView) return;
    const totalPages = recordsPageQuery.data?.totalPages;
    if (totalPages !== undefined && recordPaginationUrl.page > Math.max(1, totalPages)) {
      setRecordPaginationUrl(Math.max(1, totalPages), recordPaginationUrl.pageSize, true);
    }
  }, [
    recordPaginationUrl.page,
    recordPaginationUrl.pageSize,
    recordsLoadedByView,
    collectionScope,
    recordsPageQuery.data?.totalPages,
    setRecordPaginationUrl,
  ]);
  const isRecordRoute = Boolean(
    isBaseChildRoute &&
      !selectedBaseView &&
      !isBaseSetupRoute &&
      !isBaseActivityRoute &&
      // A view slug must not be misread as a record id while views load.
      (baseViewsSettled || baseChildParams?.childId === "new"),
  );

  // Calendar range reads can contain records outside the Base's first page.
  // Keep the clicked snapshot while the normal detail query hydrates it.
  const recordPreviewScope = `${cacheSpaceKey}:${currentUserId ?? "anonymous"}:${locationPath}`;
  const [recordPreview, setRecordPreview] = useState<{
    recordId: string;
    /** The clicked snapshot; null when the dialog was opened from the URL. */
    record: RecordVO | null;
    scope: string;
    openedAt: number;
    trigger: HTMLElement | null;
    navigated?: boolean;
  } | null>(null);
  const previewRecordId =
    recordPreview?.scope === recordPreviewScope ? recordPreview.recordId : null;
  const previewRecord = recordPreview?.scope === recordPreviewScope ? recordPreview.record : null;
  // The open dialog is mirrored into `?record=` with replace, so the address
  // bar can be copied and reopened without adding a history entry per preview.
  // Hosts on a locked location ignore the write and keep the state alone.
  const writeRecordPreviewUrl = useCallback(
    (recordId: string | null) => {
      if (readOnlyRecordPreview || readRecordPreviewId(search) === recordId) return;
      const nextSearch = writeRecordPreviewId(search, recordId);
      rawSetLocation(`${locationPath}${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
    },
    [locationPath, rawSetLocation, readOnlyRecordPreview, search],
  );
  const openRecordPreview = useCallback(
    (record: RecordVO) => {
      setRecordPreview({
        recordId: record.id,
        record,
        scope: recordPreviewScope,
        openedAt: Date.now(),
        trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      });
      writeRecordPreviewUrl(record.id);
    },
    [recordPreviewScope, writeRecordPreviewUrl],
  );
  const dismissRecordPreview = useCallback(() => {
    setRecordPreview(null);
    writeRecordPreviewUrl(null);
  }, [writeRecordPreviewUrl]);
  // After a cross-page preview, wait for the destination rows before moving
  // focus, just as when returning from the full page.
  const focusOnReturn = useRef<string | null>(null);
  const closeRecordPreview = useCallback(() => {
    if (recordPreview && (recordPreview.navigated || !recordPreview.trigger)) {
      focusOnReturn.current = recordPreview.recordId;
    }
    dismissRecordPreview();
  }, [recordPreview, dismissRecordPreview]);
  // A different route/workspace closes the preview permanently, including when
  // returning with Back. The underlying calendar stays mounted while it is open.
  useEffect(() => {
    setRecordPreview((current) => (current?.scope === recordPreviewScope ? current : null));
  }, [recordPreviewScope]);
  // The URL drives the dialog whenever it changes on a collection: a pasted
  // link, a refresh, Back to an entry that had a dialog open, or the bare Base
  // route redirecting to its default view. Our own writes land here as no-ops.
  const urlPreviewRecordId =
    collectionScope && !readOnlyRecordPreview ? readRecordPreviewId(search) : null;
  const syncedUrlPreview = useRef<{ scope: string; recordId: string | null } | null>(null);
  useEffect(() => {
    // Off the collection (e.g. its full record page) the next return re-syncs,
    // so Back to `?record=…` reopens the dialog the address still names.
    if (!collectionScope) {
      syncedUrlPreview.current = null;
      return;
    }
    const previous = syncedUrlPreview.current;
    if (previous?.scope === recordPreviewScope && previous.recordId === urlPreviewRecordId) return;
    syncedUrlPreview.current = { scope: recordPreviewScope, recordId: urlPreviewRecordId };
    if (!urlPreviewRecordId) {
      // Only an address that dropped the param closes the dialog; a host that
      // cannot write the URL never had it, and keeps its click-opened dialog.
      if (previous?.recordId) setRecordPreview(null);
      return;
    }
    setRecordPreview((current) =>
      current?.scope === recordPreviewScope && current.recordId === urlPreviewRecordId
        ? current
        : {
            recordId: urlPreviewRecordId,
            record: null,
            scope: recordPreviewScope,
            openedAt: Date.now(),
            trigger: null,
          },
    );
  }, [collectionScope, recordPreviewScope, urlPreviewRecordId]);

  const selectedRecordId =
    isEditRecordRoute && editRecordParams?.recordId
      ? editRecordParams.recordId
      : isRecordRoute && baseChildParams?.childId !== "new"
        ? baseChildParams?.childId
        : previewRecordId;
  const compactPageContainsSelectedRecord =
    usesCompactRecordList &&
    Boolean(selectedRecordId) &&
    baseRecords.some((item) => item.id === selectedRecordId);
  const shouldReadFullRecordForRoute =
    compactPageContainsSelectedRecord && (isRecordRoute || isEditRecordRoute);
  // Records reached by a direct link (not in the list query) are loaded through
  // React Query and folded into `records`, as are the records they link to.
  const fallbackRecordQuery = useQuery({
    ...orpc.records.get.queryOptions({ input: { recordId: selectedRecordId ?? "" } }),
    // A shared link can name a record deleted since; say so at once.
    retry: retryUnlessNotFound,
    // Hosts can keep ordinary reads fresh for tens of seconds. A reopened
    // preview must still re-read the record, even when its cache is that young.
    // Arrow navigation already fetched a fresh detail to make the transition atomic.
    ...(previewRecordId ? { staleTime: recordPreview?.navigated ? 1000 : 0 } : {}),
    // A previewed table row is bounded, so it never seeds the detail read. Host
    // seeds are full records, and read-only embeds have nothing else to render.
    initialData:
      (usesCompactRecordList ? null : previewRecord) ??
      initialRecords.find((record) => record.id === selectedRecordId),
    // The initial page snapshot is not a new read of cross-record dependencies.
    initialDataUpdatedAt: 0,
    enabled:
      !readOnlyRecordPreview &&
      Boolean(selectedRecordId) &&
      (Boolean(previewRecordId) ||
        shouldReadFullRecordForRoute ||
        !baseRecords.some((item) => item.id === selectedRecordId)),
  });
  // Linked records are loaded ONE level deep and only for what is on screen:
  // the current page of the Base plus the open/previewed record. The id set is
  // derived on every render (not accumulated), so leaving a page drops its
  // links; `useLinkedRecords` sorts and chunks ids so the batch keys stay
  // stable while the set is unchanged. Records fetched here never contribute
  // ids themselves — a lookup-of-a-relation is covered by the ids the server
  // already put in `computedFields` (see `getLinkedRecordIds`).
  const linkedRecordIds = useMemo(() => {
    const sources = [
      ...baseRecords,
      ...(previewRecord ? [previewRecord] : []),
      ...(fallbackRecordQuery.data ? [fallbackRecordQuery.data] : []),
    ];
    const loadedIds = new Set(sources.map((record) => record.id));
    return getLinkedRecordIds(sources, new Set(baseCatalog.map((base) => base.id))).filter(
      (recordId) => !loadedIds.has(recordId),
    );
  }, [baseCatalog, baseRecords, fallbackRecordQuery.data, previewRecord]);
  const linkedRecords = useLinkedRecords({
    enabled: !readOnlyRecordPreview,
    ids: linkedRecordIds,
    orpc,
  });
  const records = useMemo(() => {
    const listFetchedAt = recordsPageQuery.dataUpdatedAt;
    return mergeRecordSnapshots([
      { record: previewRecord ?? undefined, fetchedAt: recordPreview?.openedAt ?? 0 },
      { record: fallbackRecordQuery.data, fetchedAt: fallbackRecordQuery.dataUpdatedAt },
      // A Base that left the catalog (access revoked, archived) never renders
      // a record it linked to, even one still in the cache.
      ...linkedRecords.snapshots.filter((snapshot) =>
        baseCatalog.some((base) => base.id === snapshot.record.baseId),
      ),
      ...baseRecords.map((record) => ({ record, fetchedAt: listFetchedAt })),
    ]);
  }, [
    baseRecords,
    previewRecord,
    recordPreview?.openedAt,
    baseCatalog,
    fallbackRecordQuery.data,
    fallbackRecordQuery.dataUpdatedAt,
    linkedRecords.snapshots,
    recordsPageQuery.dataUpdatedAt,
  ]);
  const requiresFullRecordRead = Boolean(previewRecordId) || shouldReadFullRecordForRoute;
  const fullRecordRead =
    fallbackRecordQuery.data?.id === selectedRecordId ? fallbackRecordQuery.data : null;
  const listedRecord = records.find((record) => record.id === selectedRecordId);
  // A detail read sent before an edit can land after the list that saw the edit.
  // Re-read once per listed version, and only when the record needs a full read.
  const staleFullReadVersion =
    requiresFullRecordRead && isFullReadBehind(fullRecordRead, listedRecord)
      ? `${listedRecord?.id}:${listedRecord?.headCommitId}:${listedRecord?.updatedAt}`
      : null;
  const [rereadFullVersion, setRereadFullVersion] = useState<string | null>(null);
  const refetchFullRecord = fallbackRecordQuery.refetch;
  useEffect(() => {
    if (!staleFullReadVersion || rereadFullVersion === staleFullReadVersion) return;
    setRereadFullVersion(staleFullReadVersion);
    void refetchFullRecord();
  }, [refetchFullRecord, rereadFullVersion, staleFullReadVersion]);
  const fullReadSettled =
    rereadFullVersion === staleFullReadVersion &&
    !fallbackRecordQuery.isFetching &&
    !fallbackRecordQuery.error;
  const isRecordReadPending =
    fallbackRecordQuery.isLoading ||
    (Boolean(staleFullReadVersion) && !fullReadSettled && !fallbackRecordQuery.error);
  const shownRecordRef = useRef<RecordVO | null>(null);
  const activeRecord = useMemo(
    () =>
      resolveActiveRecord({
        fullRecord: fullRecordRead,
        listedRecord,
        requiresFullRead: requiresFullRecordRead,
        shownRecord:
          shownRecordRef.current?.id === selectedRecordId ? shownRecordRef.current : null,
        fullReadSettled,
      }),
    [fullReadSettled, fullRecordRead, listedRecord, requiresFullRecordRead, selectedRecordId],
  );
  useEffect(() => {
    shownRecordRef.current = activeRecord;
  }, [activeRecord]);
  const recordNavigation = useRecordNavigation({
    scope: `${recordPreviewScope}?${search}`,
    recordId:
      usesCompactRecordList &&
      activeRecord &&
      activeRecord.base.id === activeBase?.id &&
      !fallbackRecordQuery.error
        ? previewRecordId
        : null,
    orpc,
    pages: recordPages,
    onNavigate: (record, page) => {
      const nextSearch = writeRecordPreviewId(search, record.id);
      const query =
        page === recordPaginationUrl.page
          ? nextSearch
          : writeRecordPagination(nextSearch, { page, pageSize: recordPaginationUrl.pageSize });
      setRecordPreview({
        recordId: record.id,
        record,
        scope: recordPreviewScope,
        openedAt: Date.now(),
        trigger: null,
        navigated: true,
      });
      rawSetLocation(`${locationPath}?${query}`, { replace: true });
    },
  });
  // The row exists but its full read failed: say so instead of "not found".
  const recordRouteError =
    shouldReadFullRecordForRoute && !activeRecord && fallbackRecordQuery.error
      ? presentCoreError(
          messages,
          locale,
          fallbackRecordQuery.error,
          messages.recordView.recordNotFoundBody,
        )
      : null;
  // The list query caps each CR's `operations` (see LIST_MAX_OPERATIONS_PER_CHANGE_REQUEST)
  // and strips `reviews[].visibleOperationHeads` for payload size — fine for inbox
  // rows, but the single-CR detail view needs the uncapped, un-stripped shape
  // (full diffs past 5 operations; `changedSinceReview` staleness detection).
  // It also covers a change request opened by direct link that isn't in the
  // list query at all (e.g. a merged/closed CR).
  const isChangeRequestDetailRoute = isChangeRequestRoute || isOperationRoute;
  const fallbackChangeRequestQuery = useQuery({
    ...orpc.changeRequests.get.queryOptions({
      input: { changeRequestId: selectedChangeRequestId ?? "" },
    }),
    // Public embed hosts seed the one permitted Change Request server-side;
    // never fall back to a space-scoped read from an anonymous iframe.
    enabled: Boolean(selectedChangeRequestId) && isChangeRequestDetailRoute && !isAnon,
  });
  const selectedChangeRequest = useMemo(
    () =>
      fallbackChangeRequestQuery.data ??
      seededChangeRequests.find((changeRequest) => changeRequest.id === selectedChangeRequestId) ??
      null,
    [seededChangeRequests, selectedChangeRequestId, fallbackChangeRequestQuery.data],
  );
  const selectedOperation = useMemo(
    () =>
      selectedChangeRequest?.operations.find(
        (operation) => operation.id === operationParams?.operationId,
      ) ?? null,
    [operationParams?.operationId, selectedChangeRequest],
  );
  const titlebar = useMemo(() => {
    if (
      routeNodeRef &&
      (nodeRouteState?.status === "archived" || nodeRouteState?.status === "unavailable")
    ) {
      return {
        badge: null,
        title:
          nodeRouteState?.status === "archived"
            ? messages.nodeDetail.archivedTitle
            : messages.nodeDetail.unavailableTitle,
      };
    }

    if (isOperationRoute) {
      return {
        badge: selectedChangeRequest ? (
          <span className="rounded-md border bg-muted/30 px-2.5 py-1 text-muted-foreground text-xs">
            {selectedOperation
              ? `${selectedOperation.position + 1} / ${selectedChangeRequest.operationCount}`
              : messages.activity.operation}
          </span>
        ) : null,
        title: selectedOperation
          ? getOperationTitle(
              selectedOperation,
              selectedChangeRequest?.base,
              messages,
              selectedChangeRequest?.node,
            )
          : messages.activity.operation,
      };
    }

    if (isChangeRequestRoute) {
      return {
        badge: null,
        title: selectedChangeRequest
          ? getChangeRequestTitle(selectedChangeRequest, messages)
          : messages.activity.changeRequest,
      };
    }

    if (isBaseSetupRoute) {
      return {
        badge: null,
        title: `${activeBase?.name ?? messages.nav.base} ${messages.base.designTab}`,
      };
    }

    if (isNewRecordRoute) {
      return {
        badge: null,
        title: fmt(messages.recordView.newRecordTitle, {
          base: activeBase?.name ?? messages.common.record,
        }),
      };
    }

    if (isEditRecordRoute) {
      return {
        badge: null,
        title: `${messages.common.edit} ${getRecordTitle(activeRecord, messages)}`,
      };
    }

    if (isRecordRoute) {
      return { badge: null, title: getRecordTitle(activeRecord, messages) };
    }

    if (isBaseViewRoute) {
      return { badge: null, title: selectedBaseView?.name ?? messages.recordView.view };
    }

    if (locationPath.startsWith("/base/")) {
      return { badge: null, title: activeBase?.name ?? messages.nav.base };
    }

    if (locationPath === "/activity") {
      return { badge: null, title: messages.nav.activity };
    }

    if (TASKS_PATH.test(locationPath)) {
      return { badge: null, title: messages.nav.tasks };
    }

    if (locationPath === "/schedules") {
      return { badge: null, title: messages.nav.schedules };
    }

    if (locationPath === "/assets") {
      return { badge: null, title: messages.nav.assets };
    }

    if (locationPath === "/embed-links") {
      return { badge: null, title: messages.nav.embedLinks };
    }

    if (isAssetDetailRoute) {
      return { badge: null, title: messages.nav.assets };
    }

    if (locationPath === "/shared") {
      return { badge: null, title: messages.nav.shared };
    }

    if (locationPath === "/playbooks") {
      return { badge: null, title: messages.nav.playbooks };
    }

    // Catch-all: name the landing page, not one particular feature page. (This
    // used to say "Reviews" back when Inbox was where an unqualified visit landed.)
    return {
      badge: null,
      title: messages.nav.home,
    };
  }, [
    activeBase,
    activeRecord,
    isBaseSetupRoute,
    isChangeRequestRoute,
    isEditRecordRoute,
    isAssetDetailRoute,
    isNewRecordRoute,
    isOperationRoute,
    isBaseViewRoute,
    isRecordRoute,
    locationPath,
    selectedBaseView,
    selectedChangeRequest,
    selectedOperation,
    messages,
    nodeRouteState,
    routeNodeRef,
  ]);

  const isBaseRoute = locationPath.startsWith("/base/");
  const currentPageTitle = resolveDashboardDocumentTitle({
    baseName: activeBase?.name,
    fallbackTitle: titlebar.title,
    isBaseRoute,
    nodeActivityName: activeActivityNode?.name,
    nodeName: activeDetailNode?.name,
  });
  const isUnresolvedNodeRoute =
    (Boolean(nodeDetailRoute) && !activeDetailNode) ||
    (Boolean(nodeActivityRoute) && !activeActivityNode);
  const isCurrentRouteTitleLoading =
    (isBaseRoute && !activeBase) ||
    (isUnresolvedNodeRoute &&
      nodeRouteState?.status !== "archived" &&
      nodeRouteState?.status !== "unavailable");
  useDashboardDocumentTitle({
    formNodeId: nodeDetailRoute?.type === "form" ? nodeDetailRoute.slug : null,
    isLoading: isCurrentRouteTitleLoading,
    isPublicViewer: isAnon,
    orpc,
    pageTitle: currentPageTitle,
  });

  const breadcrumbAncestors = useMemo(() => {
    const fromApi = breadcrumbAncestorsQuery.data?.ancestors;
    if (fromApi) return fromApi;
    if (!routeNodeRef) return [];
    return ancestorFoldersFromTree(nodeTree, routeNodeRef);
  }, [breadcrumbAncestorsQuery.data, nodeTree, routeNodeRef]);

  // Record pages carry `fromView` so the Base crumb returns to the view the
  // record was opened from. A slug that is no longer an active view falls
  // back to the bare Base, which opens on its leftmost view.
  const carriedViewSlug = baseViewsSettled ? resolveCarriedViewSlug(search, baseViews) : null;
  // The same view, for the new-record form's prefill and the record page's
  // "not in this view" notice.
  const carriedView = useMemo(
    () =>
      carriedViewSlug ? (baseViews.find((view) => view.slug === carriedViewSlug) ?? null) : null,
    [baseViews, carriedViewSlug],
  );
  const unscopedBreadcrumbItems = useMemo<BusabaseBreadcrumbItem[]>(() => {
    const withFolders = (items: BusabaseBreadcrumbItem[]): BusabaseBreadcrumbItem[] =>
      withAncestorFolders(items, breadcrumbAncestors);

    if (
      routeNodeRef &&
      (nodeRouteState?.status === "archived" || nodeRouteState?.status === "unavailable")
    ) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        {
          isNode: true,
          label:
            nodeRouteState?.status === "archived"
              ? nodeRouteState.name
              : messages.nodeDetail.unavailableTitle,
        },
      ]);
    }

    if (isOperationRoute) {
      return [
        { href: "/change-requests", label: messages.nav.changeRequests },
        {
          href: selectedChangeRequest ? `/inbox/${selectedChangeRequest.id}` : undefined,
          label: selectedChangeRequest
            ? getChangeRequestTitle(selectedChangeRequest, messages)
            : messages.activity.changeRequest,
        },
        {
          label: selectedOperation
            ? getOperationTitle(
                selectedOperation,
                selectedChangeRequest?.base,
                messages,
                selectedChangeRequest?.node,
              )
            : messages.activity.operation,
        },
      ];
    }

    if (isChangeRequestRoute) {
      return [
        { href: "/change-requests", label: messages.nav.changeRequests },
        {
          label: selectedChangeRequest
            ? getChangeRequestTitle(selectedChangeRequest, messages)
            : messages.activity.changeRequest,
        },
      ];
    }

    // Home before the catch-all below, which falls through to Home for every
    // unlabelled route.
    if (locationPath === "/" || locationPath === "/home") {
      return [{ label: messages.nav.home }];
    }

    if (locationPath === "/inbox") {
      return [{ label: messages.inbox.title }];
    }

    if (locationPath === "/change-requests") {
      return [{ label: messages.nav.changeRequests }];
    }

    if (locationPath === "/comments") {
      return [{ label: messages.nav.comments }];
    }

    if (locationPath === "/activity") {
      return [{ label: messages.nav.activity }];
    }

    if (TASKS_PATH.test(locationPath)) {
      return [{ label: messages.nav.tasks }];
    }

    if (readPersonPath(locationPath)) {
      return [{ label: messages.identity.memberDetail }];
    }

    if (locationPath === "/schedules") {
      return [{ label: messages.nav.schedules }];
    }

    if (locationPath === "/agents") {
      return [{ label: messages.nav.agents }];
    }

    if (locationPath === "/agents/new") {
      return [{ href: "/agents", label: messages.nav.agents }, { label: messages.agents.addAgent }];
    }

    if (isAgentDetailRoute) {
      return [
        { href: "/agents", label: messages.nav.agents },
        { label: agentDetailName ?? messages.nav.agents },
      ];
    }

    if (locationPath === "/apps") {
      return [{ label: messages.nav.apps }];
    }

    if (locationPath === "/templates") {
      return [{ label: messages.nav.templates }];
    }

    if (isArchivedRoute) {
      return [{ label: messages.trash.title }];
    }

    if (isGraphRoute) {
      return [{ label: messages.nav.graph }];
    }

    if (locationPath === "/assets") {
      return [{ label: messages.nav.assets }];
    }

    if (locationPath === "/embed-links") {
      return [{ label: messages.nav.embedLinks }];
    }

    if (isAssetDetailRoute) {
      return [{ href: "/assets", label: messages.nav.assets }, { label: messages.nav.assets }];
    }

    if (locationPath === "/shared") {
      return [{ label: messages.nav.shared }];
    }

    if (locationPath === "/playbooks") {
      return [{ label: messages.nav.playbooks }];
    }

    const nodeActivityBreadcrumbItems = getNodeActivityBreadcrumbItems(
      nodeActivityRoute,
      activeActivityNode,
      messages,
      breadcrumbAncestors,
    );
    if (nodeActivityBreadcrumbItems) return nodeActivityBreadcrumbItems;

    const nodeDetailBreadcrumbItems = getNodeDetailBreadcrumbItems(
      nodeDetailRoute,
      activeDetailNode,
      messages,
      breadcrumbAncestors,
    );
    if (nodeDetailBreadcrumbItems) return nodeDetailBreadcrumbItems;

    if (isBaseSetupRoute) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        {
          href: activeBase ? `/base/${activeBase.slug}` : undefined,
          isNode: true,
          label: activeBase?.name ?? messages.nav.base,
        },
        { label: messages.base.designTab },
      ]);
    }

    if (isNewRecordRoute) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        {
          href: activeBase ? baseCrumbHref(activeBase.slug, carriedViewSlug) : undefined,
          isNode: true,
          label: activeBase?.name ?? messages.nav.base,
        },
        { label: messages.base.newRecord },
      ]);
    }

    if (isEditRecordRoute) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        {
          href: activeRecord
            ? baseCrumbHref(activeRecord.base.slug, carriedViewSlug)
            : activeBase
              ? baseCrumbHref(activeBase.slug, carriedViewSlug)
              : undefined,
          isNode: true,
          label: activeBase?.name ?? activeRecord?.base.name ?? messages.nav.base,
        },
        {
          href: activeRecord
            ? withRecordLayout(
                withSourceView(
                  `/base/${activeRecord.base.slug}/${activeRecord.id}`,
                  carriedViewSlug,
                ),
                search,
              )
            : undefined,
          label: activeRecord ? getRecordTitle(activeRecord, messages) : messages.common.record,
        },
        { label: messages.common.edit },
      ]);
    }

    if (isRecordRoute) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        {
          href: activeRecord
            ? baseCrumbHref(activeRecord.base.slug, carriedViewSlug)
            : activeBase
              ? baseCrumbHref(activeBase.slug, carriedViewSlug)
              : undefined,
          isNode: true,
          label: activeBase?.name ?? activeRecord?.base.name ?? messages.nav.base,
        },
        { label: activeRecord ? getRecordTitle(activeRecord, messages) : messages.common.record },
      ]);
    }

    if (isBaseViewRoute) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        {
          href: activeBase ? `/base/${activeBase.slug}` : undefined,
          isNode: true,
          label: activeBase?.name ?? messages.nav.base,
        },
        { label: selectedBaseView?.name ?? messages.recordView.view },
      ]);
    }

    if (locationPath.startsWith("/base/")) {
      return withFolders([
        { href: "/home", label: messages.nav.workspace },
        { isNode: true, label: activeBase?.name ?? messages.nav.base },
      ]);
    }

    // Catch-all, same reasoning as the page-title fallback above.
    return [{ label: messages.nav.home }];
  }, [
    activeActivityNode,
    activeBase,
    activeDetailNode,
    activeRecord,
    breadcrumbAncestors,
    carriedViewSlug,
    search,
    agentDetailName,
    isAgentDetailRoute,
    isArchivedRoute,
    isBaseSetupRoute,
    isChangeRequestRoute,
    isEditRecordRoute,
    isAssetDetailRoute,
    isGraphRoute,
    isNewRecordRoute,
    isOperationRoute,
    isBaseViewRoute,
    isRecordRoute,
    locationPath,
    nodeActivityRoute,
    nodeDetailRoute,
    selectedBaseView,
    selectedChangeRequest,
    selectedOperation,
    messages,
    nodeRouteState,
    routeNodeRef,
  ]);
  const breadcrumbItems = useMemo(
    () =>
      scopeBreadcrumbToFolder(unscopedBreadcrumbItems, folderScope, {
        // In folder mode the folder's own page IS its home.
        isHome:
          locationPath === "/" ||
          locationPath === "/home" ||
          (routeNodeRef?.type === "folder" && routeNodeRef.slug === folderScope?.slug),
      }),
    [folderScope, locationPath, routeNodeRef, unscopedBreadcrumbItems],
  );

  const refreshChangeRequests = useCallback(
    async (historyRecordIds?: readonly string[]) => {
      await Promise.all([
        invalidateRecordHistory(queryClient, orpc, historyRecordIds),
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequests }),
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequestsPaged }),
        queryClient.invalidateQueries({ queryKey: listKeys.inboxSnapshot }),
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequestCounts }),
        queryClient.invalidateQueries({ queryKey: orpc.waiting.key() }),
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequestDetail }),
      ]);
    },
    [listKeys, orpc, queryClient],
  );

  const refresh = useCallback(
    async (historyRecordIds?: readonly string[]) => {
      await Promise.all([
        refreshChangeRequests(historyRecordIds),
        queryClient.invalidateQueries({ queryKey: listKeys.records }),
        queryClient.invalidateQueries({ queryKey: listKeys.recordsPage }),
        queryClient.invalidateQueries({ queryKey: listKeys.recordDetail }),
        queryClient.invalidateQueries({ queryKey: ["busabase", "relation-options"] }),
        queryClient.invalidateQueries({ queryKey: ["busabase", "relation-selected"] }),
        queryClient.invalidateQueries({ queryKey: ["busabase", "relation-bases"] }),
        queryClient.invalidateQueries({ queryKey: listKeys.recordsCount }),
        queryClient.invalidateQueries({ queryKey: listKeys.recordsGroupBy }),
        queryClient.invalidateQueries({ queryKey: listKeys.recordDetail }),
        queryClient.invalidateQueries({ queryKey: listKeys.bases }),
        queryClient.invalidateQueries({ queryKey: listKeys.baseDetail }),
        queryClient.invalidateQueries({ queryKey: listKeys.deletedFields }),
        queryClient.invalidateQueries({ queryKey: listKeys.nodes }),
        queryClient.invalidateQueries({ queryKey: listKeys.archivedNodes }),
        queryClient.invalidateQueries({ queryKey: listKeys.archivedBases }),
        queryClient.invalidateQueries({ queryKey: listKeys.nodeDetail }),
        queryClient.invalidateQueries({ queryKey: listKeys.nodeRouteState }),
        // The board's per-column reads and its header aggregate use hand-written
        // keys, so the orpc-derived keys above do not cover them. Without this a
        // dragged card lands in its new column while both counts stay stale.
        queryClient.invalidateQueries({ queryKey: ["busabase", "kanban-column"] }),
        queryClient.invalidateQueries({ queryKey: ["busabase", "kanban-counts"] }),
        // Same reasoning for Calendar's month-scoped and per-day reads.
        queryClient.invalidateQueries({ queryKey: ["busabase", "calendar-range"] }),
        queryClient.invalidateQueries({ queryKey: ["busabase", "calendar-day"] }),
        queryClient.invalidateQueries({ queryKey: listKeys.auditEvents }),
        queryClient.invalidateQueries({ queryKey: orpc.bases.listRecordLayouts.key() }),
        queryClient.invalidateQueries({
          queryKey: orpc.bases.listViews.queryOptions({ input: { baseId: activeBase?.id ?? "" } })
            .queryKey,
        }),
      ]);
    },
    [activeBase?.id, listKeys, orpc, queryClient, refreshChangeRequests],
  );

  const fetchInboxQueuePage = useCallback(
    (context: ChangeQueueContext, page: number) =>
      queryClient.fetchQuery(
        orpc.changeRequests.inboxSnapshot.queryOptions({
          input: { ...changeQueueFilter(context), page, pageSize: context.pageSize },
        }),
      ),
    [orpc, queryClient],
  );
  const goToInboxQueue = useCallback(
    (context: ChangeQueueContext, id: string | null, page: number) => {
      const path = id ? `/inbox/${id}` : "/change-requests";
      const params = new URLSearchParams(writeChangeQueue(search, { ...context, page }));
      if (id) params.set("inboxItem", id);
      rawSetLocation(addDemoParam(`${path}?${params.toString()}`));
    },
    [addDemoParam, rawSetLocation, search],
  );
  const navigateInboxQueue = useCallback(
    async (direction: "previous" | "next") => {
      if (!inboxQueueContext || !selectedChangeRequestId) return;
      try {
        const current = await fetchInboxQueuePage(inboxQueueContext, inboxQueueContext.page);
        const neighbor = inboxNeighborPage(
          current.changeRequests.map((item) => item.id),
          selectedChangeRequestId,
          direction,
          current.page,
          current.totalPages,
        );
        if (!neighbor) return;
        if ("id" in neighbor) {
          goToInboxQueue(inboxQueueContext, neighbor.id, neighbor.page);
          return;
        }
        const adjacent = await fetchInboxQueuePage(inboxQueueContext, neighbor.page);
        const item =
          direction === "next" ? adjacent.changeRequests[0] : adjacent.changeRequests.at(-1);
        if (item) goToInboxQueue(inboxQueueContext, item.id, adjacent.page);
      } catch (navigationError) {
        setError(
          presentCoreError(messages, locale, navigationError, messages.inbox.loadFailedBody),
        );
      }
    },
    [
      fetchInboxQueuePage,
      goToInboxQueue,
      inboxQueueContext,
      locale,
      messages,
      selectedChangeRequestId,
    ],
  );

  const reviewAttempt = useRef<SendAttempt["current"]>(null);
  const reviewMutation = useMutation({
    mutationFn: async (variables: {
      action: "approve" | "reject" | "merge" | "close";
      changeRequestId: string;
      reason?: string;
      mentions?: CommentMentionInputDTO[];
    }): Promise<
      | { action: "approve"; changeRequest: ChangeRequestVO }
      | { action: "merge"; record: RecordVO | null }
      | undefined
    > => {
      const naming = variables.mentions?.length
        ? {
            mentions: variables.mentions,
            idempotencyKey: attemptKey(reviewAttempt, variables),
          }
        : undefined;
      if (variables.action === "approve") {
        const changeRequest = await client.approveChangeRequest(
          variables.changeRequestId,
          variables.reason,
          naming,
        );
        return { action: "approve", changeRequest };
      }
      if (variables.action === "reject") {
        await client.rejectChangeRequest(variables.changeRequestId, variables.reason, naming);
        return undefined;
      }
      if (variables.action === "close") {
        await client.closeChangeRequest(variables.changeRequestId, variables.reason);
        return undefined;
      }
      const merged = await client.mergeChangeRequest(variables.changeRequestId);
      return { action: "merge", record: merged.record };
    },
    onMutate: () => setError(null),
    onError: (mutationError) =>
      setError(presentCoreError(messages, locale, mutationError, messages.shell.operationFailed)),
    onSuccess: (result) => {
      reviewAttempt.current = null;
      if (!result) {
        return;
      }
      if (result.action === "approve") {
        // Approving used to leave the reviewer without any feedback beyond a
        // silent background refresh — surface the same "ready to merge"
        // status message the review panel itself shows.
        toast.success(getChangeRequestReviewMessage(result.changeRequest, messages));
        return;
      }
      const record = result.record;
      if (record) {
        setLocation(`/base/${record.base.slug}/${record.id}`);
      }
    },
    onSettled: (_result, _error, { changeRequestId, mentions }) => {
      if (mentions?.length) {
        void queryClient.invalidateQueries({ queryKey: orpc.comments.key() });
        void queryClient.invalidateQueries({
          queryKey: commentsOn(client, "change_request", changeRequestId).queryKey,
        });
      }
      return refresh();
    },
  });
  const reviewInFlightRef = useRef(false);
  const [preparingReviewAction, setPreparingReviewAction] = useState<ReviewAction | null>(null);
  const pendingReviewAction: ReviewAction | null = reviewMutation.isPending
    ? (reviewMutation.variables?.action ?? null)
    : preparingReviewAction;

  const reviewAndAdvance = useCallback(
    async (
      action: "approve" | "reject",
      changeRequestId: string,
      reason?: string,
      mentions?: CommentMentionInputDTO[],
    ) => {
      if (reviewInFlightRef.current) return;
      reviewInFlightRef.current = true;
      setPreparingReviewAction(action);
      try {
        const context =
          inboxQueueContext?.list === "review" && selectedChangeRequestId === changeRequestId
            ? inboxQueueContext
            : null;
        let position = -1;
        let nextId: string | null = null;
        let nextPage = context?.page ?? 1;
        let hasNext = false;
        if (context) {
          try {
            const before = await fetchInboxQueuePage(context, context.page);
            position = before.changeRequests.findIndex((item) => item.id === changeRequestId);
            hasNext =
              position >= 0 && (before.page - 1) * context.pageSize + position + 1 < before.total;
            if (hasNext) {
              const neighbor = inboxNeighborPage(
                before.changeRequests.map((item) => item.id),
                changeRequestId,
                "next",
                before.page,
                before.totalPages,
              );
              if (neighbor) {
                nextPage = neighbor.page;
                nextId =
                  "id" in neighbor
                    ? neighbor.id
                    : ((await fetchInboxQueuePage(context, neighbor.page)).changeRequests[0]?.id ??
                      null);
              }
            }
          } catch {
            // A queue read must never block the review itself.
          }
        }

        try {
          await reviewMutation.mutateAsync({ action, changeRequestId, reason, mentions });
        } catch {
          return;
        }
        if (!context || position < 0) return;
        if (!hasNext) {
          goToInboxQueue(context, null, context.page);
          return;
        }
        try {
          await queryClient.invalidateQueries({ queryKey: listKeys.inboxSnapshot });
          const current = await fetchInboxQueuePage(context, context.page);
          let target = current.changeRequests.find((item) => item.id === nextId);
          let targetPage = current.page;
          if (!target && nextId && nextPage !== current.page) {
            const adjacent = await fetchInboxQueuePage(context, nextPage);
            target = adjacent.changeRequests.find((item) => item.id === nextId);
            targetPage = adjacent.page;
          }
          // Another reviewer may have resolved the original successor. Continue
          // from the same slot in the freshly filtered queue instead.
          if (!target) {
            target = current.changeRequests[position];
            targetPage = current.page;
          }
          if (target) {
            goToInboxQueue(context, target.id, targetPage);
          } else {
            goToInboxQueue(context, null, current.page);
          }
        } catch {
          goToInboxQueue(context, null, context.page);
        }
      } finally {
        reviewInFlightRef.current = false;
        setPreparingReviewAction(null);
      }
    },
    [
      fetchInboxQueuePage,
      goToInboxQueue,
      inboxQueueContext,
      listKeys.inboxSnapshot,
      queryClient,
      reviewMutation,
      selectedChangeRequestId,
    ],
  );

  const approveChangeRequest = useCallback<SendReview>(
    (changeRequestId, reason, mentions) => {
      void reviewAndAdvance("approve", changeRequestId, reason, mentions);
    },
    [reviewAndAdvance],
  );

  const rejectChangeRequest = useCallback<SendReview>(
    (changeRequestId, reason, mentions) => {
      void reviewAndAdvance("reject", changeRequestId, reason, mentions);
    },
    [reviewAndAdvance],
  );

  const mergeChangeRequest = useCallback(
    (changeRequestId: string) => reviewMutation.mutate({ action: "merge", changeRequestId }),
    [reviewMutation],
  );

  const closeChangeRequest = useCallback(
    (changeRequestId: string, reason?: string) =>
      reviewMutation.mutate({ action: "close", changeRequestId, reason }),
    [reviewMutation],
  );

  // (There used to be an `approveAndMergeChangeRequest` helper here. Every write
  // in this file paired it with a pinned `autoMerge: false` to fake a one-step
  // action out of three requests; they now send the intent to the endpoint and
  // read the result. Reviewing someone else's proposal from the inbox is a
  // different thing and still goes through `batchMutation` / `reviewMutation`.)

  // Batch review from the inbox. "approveMerge" approves the selected change
  // requests, then merges only the ones that approved cleanly; failures are
  // isolated per item (the server never aborts the whole batch).
  const batchMutation = useMutation({
    mutationFn: async (variables: {
      action: "approveMerge" | "reject";
      changeRequestIds: string[];
      /** Those of them that are approved already and only have to be merged. */
      approvedIds?: string[];
      reason?: string;
    }) => {
      if (variables.action === "reject") {
        return client.reviewChangeRequestsMany(
          variables.changeRequestIds,
          "rejected",
          variables.reason,
        );
      }
      const already = variables.approvedIds ?? [];
      const toApprove = variables.changeRequestIds.filter((id) => !already.includes(id));
      const approveResult = toApprove.length
        ? await client.reviewChangeRequestsMany(toApprove, "approved")
        : { results: [] };
      const approvedIds = [
        ...already,
        ...approveResult.results.filter((item) => item.ok).map((item) => item.changeRequestId),
      ];
      const mergeResult = approvedIds.length
        ? await client.mergeChangeRequestsMany(approvedIds)
        : { results: [] };
      const mergedOk = new Set(
        mergeResult.results.filter((item) => item.ok).map((item) => item.changeRequestId),
      );
      // A change request counts as done only if it both approved and merged.
      return {
        results: [
          ...already.map((changeRequestId) => ({ changeRequestId, ok: true })),
          ...approveResult.results,
        ].map((item) => (item.ok ? { ...item, ok: mergedOk.has(item.changeRequestId) } : item)),
      };
    },
    onMutate: () => setError(null),
    onError: (mutationError) =>
      setError(presentCoreError(messages, locale, mutationError, messages.shell.operationFailed)),
    onSuccess: (result) => {
      const ok = result.results.filter((item) => item.ok).length;
      const failed = result.results.length - ok;
      const summary = fmt(messages.inbox.batchResult, { ok, failed });
      if (failed > 0) {
        toast.error(summary);
      } else {
        toast.success(summary);
      }
    },
    onSettled: () => refresh(),
  });
  const isBatchPending = batchMutation.isPending;
  const runBatchReview = useCallback(
    (action: "approveMerge" | "reject", changeRequestIds: string[], approvedIds?: string[]) =>
      batchMutation.mutate({ action, changeRequestIds, approvedIds }),
    [batchMutation],
  );

  const submitCreateRecord = useCallback(
    async (base: BaseVO, fields: Record<string, unknown>, options?: RecordSubmitOptions) => {
      setError(null);
      // `autoMerge` carries the button's intent straight to the endpoint, which
      // decides and reports back — one request instead of create + approve +
      // merge. Branch on the RESULT, not on the requested mode: `autoMerge: true`
      // is not a permission override, so an actor without write on the Base's
      // node lands on their pending request rather than an approve-failed error.
      const result = await client.createChangeRequest(base.id, {
        fields,
        message: fmt(messages.createNode.createRecordMessage, { base: base.name }),
        submittedBy: "local-editor",
        autoMerge: options?.mergeImmediately === true,
      });
      if (result.materialized) {
        await refresh();
        toast.success(messages.nodeSettings.saved);
        setLocation(withSourceView(`/base/${result.base.slug}/${result.id}`, carriedViewSlug));
        return;
      }
      toast.success(messages.nodeSettings.changeRequestSubmitted);
      setLocation(`/inbox/${result.id}`);
      await refresh();
    },
    [carriedViewSlug, client, messages, refresh, setLocation],
  );

  // The one "update these fields of a record" request, shared by the record edit
  // form and the grid's in-cell editing: a partial delta pinned to the head the
  // editor opened on (a concurrent edit to another field merges; one to the same
  // field is refused instead of overwritten), with the same author and message.
  const requestRecordUpdate = useCallback(
    (
      record: RecordVO,
      fields: Record<string, unknown>,
      options: { autoMerge: boolean; baseCommitId: string },
    ) =>
      client.createUpdateChangeRequest(record.id, {
        author: "local-editor",
        autoMerge: options.autoMerge,
        baseCommitId: options.baseCommitId,
        fields,
        message: fmt(messages.createNode.updateRecordMessage, {
          record: getRecordTitle(record, messages),
        }),
      }),
    [client, messages],
  );

  const recordActions = useRecordActions({
    orpc,
    scope: pageSizeScope,
    recordId: isAnon ? null : selectedRecordId,
    requestRecordUpdate,
    refresh,
    refreshChangeRequests,
    navigate: setLocation,
  });

  // Kanban drag-to-move: set one field on a record and auto-merge the resulting
  // ChangeRequest (an instant change that still leaves an audit trail, per the
  // approval model). Unlike the full editor it does NOT navigate — the user
  // stays on the board — and refreshes in place so the card lands in its column.
  const submitMoveRecord = useCallback(
    async (record: RecordVO, fieldSlug: string, value: string | null) => {
      setError(null);
      // Dragging a card has no "propose it" affordance — it always lands — so
      // this is one call, not create + approve + merge on every drop.
      const result = await client.createUpdateChangeRequest(record.id, {
        author: "local-editor",
        autoMerge: true,
        fields: { ...record.headCommit.payload, [fieldSlug]: value },
        message: fmt(messages.createNode.updateRecordMessage, {
          record: getRecordTitle(record, messages),
        }),
      });
      await refresh();
      // A `changeRequest`-level viewer is not auto-merged: the board tells them
      // the move is pending review and links to it.
      return result.materialized
        ? { materialized: true as const }
        : { materialized: false as const, changeRequestId: result.id };
    },
    [client, messages, messages.createNode.updateRecordMessage, refresh],
  );

  // Gantt drag-to-reschedule: patch several fields at once (start/end dates) via
  // one auto-merged ChangeRequest, staying on the timeline. `patch` is the full
  // fields object the caller already merged, matching submitMoveRecord's shape.
  const submitPatchRecord = useCallback(
    async (record: RecordVO, patch: Record<string, unknown>) => {
      setError(null);
      const result = await client.createUpdateChangeRequest(record.id, {
        author: "local-editor",
        autoMerge: true,
        fields: patch,
        message: fmt(messages.createNode.updateRecordMessage, {
          record: getRecordTitle(record, messages),
        }),
      });
      await refresh();
      return result.materialized
        ? { materialized: true as const }
        : { materialized: false as const, changeRequestId: result.id };
    },
    [client, messages, messages.createNode.updateRecordMessage, refresh],
  );

  // In-cell editing from the table: the record edit form's request
  // (`requestRecordUpdate`) for ONE field. `autoMerge` carries "save it" to the
  // server, which decides: a viewer who may write gets it merged, one who may
  // only propose gets a pending change request — the grid then shows that state
  // rather than the new value. No navigation: the user stays on the grid; the
  // refresh runs in the background behind the grid's optimistic value.
  const submitCellEdit = useCallback(
    async (
      record: RecordVO,
      fieldSlug: string,
      value: unknown,
      options: { baseCommitId: string; mergeImmediately: boolean },
    ) => {
      const result = await requestRecordUpdate(
        record,
        { [fieldSlug]: value },
        { autoMerge: options.mergeImmediately, baseCommitId: options.baseCommitId },
      );
      void refresh([record.id]);
      return result.materialized
        ? { materialized: true as const, headCommitId: result.headCommitId }
        : { materialized: false as const, changeRequestId: result.id };
    },
    [refresh, requestRecordUpdate],
  );

  const submitRecordChoice = useCallback<RecordChoiceUpdate>(
    async (record, fieldSlug, value, options) => {
      try {
        return await submitCellEdit(record, fieldSlug, value, options);
      } catch (error) {
        if (!(error instanceof ORPCError) || error.code !== "CONFLICT") throw error;
        // Reopen on the winning version, even when live sync hasn't caught up.
        await refresh([record.id]);
        const conflicts = error.data?.conflicts;
        if (Array.isArray(conflicts) && conflicts.includes(fieldSlug)) {
          throw new Error(messages.review.mergeConflictTitle, { cause: error });
        }
        throw error;
      }
    },
    [messages.review.mergeConflictTitle, refresh, submitCellEdit],
  );

  // Bulk delete from the table's multi-select toolbar. There is no batch
  // delete endpoint (createBulkChangeRequest only supports batch *create*),
  // so this loops the same single-record delete call per selected record.
  // Deliberately serial rather than Promise.all: bulk deletes run against a
  // local PGLite DB and write an audit-log entry per Change Request, and
  // concurrent writes there have been flaky in other flows in this codebase
  // — sequential is slower but safe. Each record's outcome is isolated so a
  // failure partway through doesn't abort the rest, matching the batch
  // Change-Request review flow above. One request per record now, not two:
  // "delete now" used to be create-CR + approve + merge, i.e. 2N serial round
  // trips for N selected rows.
  const bulkDeleteRecordsMutation = useMutation({
    mutationFn: async (variables: { records: RecordVO[]; options?: RecordSubmitOptions }) => {
      let ok = 0;
      let failed = 0;
      let materialized = 0;
      for (const record of variables.records) {
        try {
          const result = await client.createDeleteChangeRequest(record.id, {
            autoMerge: variables.options?.mergeImmediately === true,
          });
          if (result.materialized) materialized += 1;
          ok += 1;
        } catch {
          failed += 1;
        }
      }
      return { ok, failed, materialized };
    },
    onMutate: () => setError(null),
    onSuccess: (result) => {
      // The tally means something different depending on what actually happened:
      // materialized records are really gone, the rest are only Change Requests
      // waiting for review — the rows are still there until someone approves.
      // Keyed on the OUTCOME, not on the requested mode: an actor without write
      // who presses "delete now" gets pending requests back, and telling them
      // "N deleted" would be a plain lie.
      const allMaterialized = result.ok > 0 && result.materialized === result.ok;
      const summary = allMaterialized
        ? fmt(messages.base.bulkDeleteResult, { ok: result.ok, failed: result.failed })
        : fmt(messages.base.bulkDeleteRequestResult, {
            ok: result.ok,
            failed: result.failed,
            plural: result.ok === 1 ? "" : "s",
          });
      if (result.failed > 0) {
        toast.error(summary);
      } else {
        toast.success(summary);
      }
    },
    onError: (mutationError) =>
      setError(presentCoreError(messages, locale, mutationError, messages.shell.operationFailed)),
    onSettled: () => refresh(),
  });
  const submitDeleteRecords = useCallback(
    (recordsToDelete: RecordVO[], options?: RecordSubmitOptions) =>
      bulkDeleteRecordsMutation.mutateAsync({ records: recordsToDelete, options }),
    [bulkDeleteRecordsMutation],
  );

  /**
   * Bulk edit — ONE call, not the N-call loop above. `bases.createBulkUpdateChangeRequest`
   * is atomic (a single stale or archived row refuses the whole batch), so unlike
   * `submitDeleteRecords` there is no partial tally to report: it either happened
   * or it threw.
   */
  const submitUpdateRecords = useCallback(
    async (
      base: BaseVO,
      recordsToUpdate: RecordVO[],
      fields: Record<string, unknown>,
      options?: RecordSubmitOptions,
    ) => {
      setError(null);
      const changeRequest = await client.createBulkUpdateRecordChangeRequest(base.id, {
        updates: recordsToUpdate.map((record) => ({
          recordId: record.id,
          fields,
          // Pinning the commit the user was looking at turns the merge into a
          // real three-way merge: a concurrent edit to a DIFFERENT field merges
          // cleanly, and a genuinely conflicting one is refused by name instead
          // of being blindly overwritten.
          baseCommitId: record.headCommitId,
        })),
        submittedBy: "local-editor",
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      if (changeRequest.status === "merged") {
        toast.success(
          fmt(messages.base.bulkUpdateResult, {
            count: recordsToUpdate.length,
            plural: recordsToUpdate.length === 1 ? "" : "s",
          }),
        );
        return;
      }
      toast.success(messages.base.bulkUpdateRequestResult);
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [
      client,
      messages.base.bulkUpdateRequestResult,
      messages.base.bulkUpdateResult,
      refresh,
      setLocation,
    ],
  );

  const submitImportRecords = useCallback(
    async (base: BaseVO, rows: Array<Record<string, unknown>>, options?: RecordSubmitOptions) => {
      setError(null);
      const changeRequest = await client.createBulkRecordChangeRequest(base.id, {
        records: rows,
        submittedBy: "local-editor",
        message: fmt(messages.base.importMerged, {
          count: rows.length,
          plural: rows.length === 1 ? "" : "s",
        }),
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      if (changeRequest.status === "merged") {
        toast.success(
          fmt(messages.base.importMerged, {
            count: rows.length,
            plural: rows.length === 1 ? "" : "s",
          }),
        );
        return;
      }
      toast.success(messages.base.importRequestSubmitted);
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [
      client,
      messages.base.importMerged,
      messages.base.importRequestSubmitted,
      refresh,
      setLocation,
    ],
  );

  /**
   * Two-way relation: create the reverse column of `forwardFieldId` (on `base`)
   * on the field's target Base, the way Notion's "Show on" and Airtable's
   * linked field do. Its slug follows this Base's slug, made unique there.
   */
  const createReverseColumn = useCallback(
    async (
      base: BaseVO,
      forwardFieldId: string,
      name: string,
      options?: { mergeImmediately?: boolean },
    ) => {
      const forwardField = base.fields.find((field) => field.id === forwardFieldId);
      const targetBaseId = forwardField?.options.targetBaseId;
      if (!forwardField || !targetBaseId) return;
      const targetBase = await client.getBase(targetBaseId);
      const taken = new Set(targetBase.fields.map((field) => field.slug));
      const stem =
        base.slug
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "") || "linked";
      let slug = stem;
      for (let suffix = 2; taken.has(slug); suffix += 1) slug = `${stem}_${suffix}`;
      const payload = {
        name,
        options: { reverseOfFieldId: forwardField.id, targetBaseId: base.id },
        required: false,
        slug,
        type: "relation" as const,
      };
      if (options?.mergeImmediately) {
        await client.createBaseField(targetBase.id, payload);
      } else {
        await client.createFieldChangeRequest(targetBase.id, {
          ...payload,
          message: fmt(messages.createNode.addFieldMessage, { field: name }),
          submittedBy: "local-editor",
        });
      }
    },
    [client, messages.createNode.addFieldMessage],
  );

  const submitCreateBaseField = useCallback(
    async (
      base: BaseVO,
      payload: CreateBaseFieldPayload,
      options?: { mergeImmediately?: boolean; reverse?: { name: string }; requestId?: string },
    ) => {
      setError(null);
      // Persist the relationship intent in the same command as the field.
      // The server applies both sides atomically, including review-first saves.
      const fieldPayload = {
        ...payload,
        ...(options?.reverse ? { reverse: options.reverse } : {}),
        ...(options?.requestId ? { requestId: options.requestId } : {}),
      };
      const showCreatedField = () => {
        if (!payload.originViewId) return;
        toast.success(fieldVisibilityMessages[locale].created);
        // Stay in Design so another field (or a chained lookup) can be created.
        // The Records tab returns to the source view and locates this column.
        setLocation(`${locationPath}?highlightField=${encodeURIComponent(payload.slug)}`, {
          replace: true,
        });
      };
      // A relation may need the target Base's approval policy even when the
      // source permits an immediate write. Keep its returned review request
      // available instead of treating that valid pending state as a failure.
      if (options?.mergeImmediately && payload.type !== "relation") {
        await client.createBaseField(base.id, fieldPayload);
        await refresh();
        showCreatedField();
        return;
      }
      const changeRequest = await client.createFieldChangeRequest(base.id, {
        ...fieldPayload,
        autoMerge: options?.mergeImmediately === true,
        message: fmt(messages.createNode.addFieldMessage, {
          field: iStringParse(payload.name),
        }),
        submittedBy: "local-editor",
      });
      await refresh();
      if (!options?.mergeImmediately || changeRequest.status !== "merged") {
        toast.success(fieldVisibilityMessages[locale].pending);
        setLocation(`/inbox/${changeRequest.id}`);
      } else {
        showCreatedField();
      }
    },
    [client, locale, locationPath, messages.createNode.addFieldMessage, refresh, setLocation],
  );

  const submitCreateReverseField = useCallback(
    async (
      base: BaseVO,
      forwardFieldId: string,
      name: string,
      options?: { mergeImmediately?: boolean },
    ) => {
      setError(null);
      await createReverseColumn(base, forwardFieldId, name, options);
      await refresh();
    },
    [createReverseColumn, refresh],
  );

  const submitUpdateField = useCallback(
    async (
      base: BaseVO,
      fieldId: string,
      patch: UpdateBaseFieldPatch,
      options?: { mergeImmediately?: boolean },
    ) => {
      setError(null);
      const field = base.fields.find((item) => item.id === fieldId);
      // Guidance has its own patch so unrelated settings cannot restore an old
      // help snapshot. The merge handler retains the current help metadata.
      const fieldOptions = { ...field?.options };
      delete fieldOptions.help;
      // A choices edit rides in the same update as a rename, so both land (or
      // wait for review) together. `options` replaces the stored object, so
      // keep whatever else a select field carries alongside `choices`.
      // A date field's time settings ride along the same way.
      const nextOptions =
        patch.choices !== undefined ||
        patch.date !== undefined ||
        patch.lookup !== undefined ||
        patch.formula !== undefined
          ? {
              ...fieldOptions,
              ...(patch.choices !== undefined ? { choices: patch.choices } : {}),
              ...(patch.date !== undefined ? { date: patch.date } : {}),
              ...(patch.lookup !== undefined ? { lookup: patch.lookup } : {}),
              ...(patch.formula !== undefined ? { formula: patch.formula } : {}),
            }
          : undefined;
      const renameOnly =
        patch.choices === undefined &&
        patch.date === undefined &&
        patch.lookup === undefined &&
        patch.formula === undefined &&
        patch.help === undefined;
      const displayName = iStringParse(patch.name ?? field?.name ?? fieldId);
      // `autoMerge` was not being sent at all, so the endpoint's permission-aware
      // default applied to BOTH modes: a write-capable user pressing "submit for
      // review" got the rename merged and was then told a request was waiting.
      // Send the intent, and report what actually happened.
      const changeRequest = await client.createUpdateFieldChangeRequest(base.id, {
        fieldId,
        patch: {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.help !== undefined ? { help: patch.help } : {}),
          ...(nextOptions ? { options: nextOptions } : {}),
          ...(patch.formula !== undefined ? { required: false } : {}),
        },
        message: fmt(
          renameOnly
            ? messages.createNode.renameFieldMessage
            : messages.createNode.updateFieldMessage,
          { field: displayName },
        ),
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      if (changeRequest.status === "merged") {
        toast.success(
          renameOnly ? messages.createNode.fieldRenamed : messages.createNode.fieldUpdated,
        );
        return;
      }
      toast.success(
        renameOnly
          ? messages.createNode.renameRequestSubmitted
          : messages.createNode.fieldUpdateRequestSubmitted,
      );
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [
      client,
      messages.createNode.fieldRenamed,
      messages.createNode.fieldUpdated,
      messages.createNode.fieldUpdateRequestSubmitted,
      messages.createNode.renameFieldMessage,
      messages.createNode.renameRequestSubmitted,
      messages.createNode.updateFieldMessage,
      refresh,
      setLocation,
    ],
  );

  const submitSetPrimaryField = useCallback(
    async (base: BaseVO, fieldId: string, options?: { mergeImmediately?: boolean }) => {
      setError(null);
      const field = base.fields.find((candidate) => candidate.id === fieldId);
      if (!field || getPrimaryField(base)?.id === fieldId) return;
      const fieldIds = [
        fieldId,
        ...base.fields
          .slice()
          .sort((left, right) => left.position - right.position)
          .filter((candidate) => candidate.id !== fieldId)
          .map((candidate) => candidate.id),
      ];
      const changeRequest = await client.createReorderFieldsChangeRequest(base.id, {
        fieldIds,
        message: fmt(messages.base.setRecordTitleMessage, {
          field: iStringParse(field.name),
        }),
        submittedBy: "local-editor",
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      if (changeRequest.status === "merged") {
        toast.success(messages.base.recordTitleUpdated);
        return;
      }
      toast.success(messages.base.recordTitleRequestSubmitted);
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [
      client,
      messages.base.recordTitleRequestSubmitted,
      messages.base.recordTitleUpdated,
      messages.base.setRecordTitleMessage,
      refresh,
      setLocation,
    ],
  );

  const submitConvertFieldType = useCallback(
    async (
      base: BaseVO,
      fieldId: string,
      newType: FieldType,
      selectChoiceMode: "auto_create" | "null_on_missing",
      options?: { mergeImmediately?: boolean; name?: iString },
    ) => {
      setError(null);
      const field = base.fields.find((candidate) => candidate.id === fieldId);
      // A conversion can carry the edited name atomically; the ordinary
      // update endpoint cannot accept type changes.
      const changeRequest = await client.createConvertFieldChangeRequest(base.id, {
        fieldId,
        newType,
        name: options?.name,
        selectChoiceMode,
        submittedBy: "local-editor",
        message: fmt(messages.base.convertFieldMessage, {
          field: field ? iStringParse(field.name) : fieldId,
          type: messages.fieldTypes[newType],
        }),
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      // Keyed on the OUTCOME, not on the mode that was asked for: an actor
      // without write who pressed "Change type now" gets a pending request back.
      if (changeRequest.status === "merged") {
        toast.success(messages.base.fieldTypeChanged);
        return;
      }
      toast.success(messages.base.convertRequestSubmitted);
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [
      client,
      messages.base.convertFieldMessage,
      messages.base.convertRequestSubmitted,
      messages.base.fieldTypeChanged,
      messages.fieldTypes,
      refresh,
      setLocation,
    ],
  );

  const submitDeleteField = useCallback(
    async (base: BaseVO, fieldId: string, options?: { mergeImmediately?: boolean }) => {
      setError(null);
      const field = base.fields.find((candidate) => candidate.id === fieldId);
      const changeRequest = await client.createDeleteFieldChangeRequest(base.id, {
        fieldId,
        submittedBy: "local-editor",
        message: fmt(messages.base.deleteFieldMessage, {
          field: field ? iStringParse(field.name) : fieldId,
        }),
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      if (changeRequest.status === "merged") {
        toast.success(messages.base.fieldDeleted);
        return;
      }
      toast.success(messages.base.deleteFieldRequestSubmitted);
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [
      client,
      messages.base.deleteFieldMessage,
      messages.base.deleteFieldRequestSubmitted,
      messages.base.fieldDeleted,
      refresh,
      setLocation,
    ],
  );

  const submitRestoreBase = useCallback(
    async (base: BaseVO) => {
      setError(null);
      // Restore has no "propose it" affordance anywhere in the UI — it is the undo
      // of an archive — so it asks for the merge directly, in one request.
      const changeRequest = await client.createRestoreBaseChangeRequest(base.id, {
        submittedBy: "local-editor",
        message: fmt(messages.base.restoreBaseMessage, { base: base.name }),
        autoMerge: true,
      });
      await queryClient.invalidateQueries({ queryKey: listKeys.bases });
      await queryClient.invalidateQueries({ queryKey: listKeys.baseDetail });
      await queryClient.invalidateQueries({
        queryKey: orpc.bases.list.queryOptions({ input: { status: "archived" } }).queryKey,
      });
      // The sidebar tree is `nodes.list`, not `bases.list` — without this the
      // restored Base only showed up in the sidebar after a page reload.
      await queryClient.invalidateQueries({ queryKey: listKeys.nodes });
      // Somebody who may only propose has asked for it back, not got it back.
      if (changeRequest.status !== "merged") {
        toast.success(messages.nodeSettings.changeRequestSubmitted);
        return;
      }
      toast.success(
        getRestoreToastMessage(changeRequest, messages.base, messages.base.baseRestored),
      );
      // Re-read the slug: if another base took it while this one was in the
      // Trash, the restore moved this one to `slug-2`, and the old slug would
      // open the other base.
      const restored = await client.getBase(base.id);
      setLocation(`/base/${restored.slug}`);
    },
    [
      client,
      messages.nodeSettings.changeRequestSubmitted,
      listKeys.baseDetail,
      listKeys.bases,
      listKeys.nodes,
      messages.base,
      orpc,
      queryClient,
      setLocation,
    ],
  );

  const submitRestoreNode = useCallback(
    async (node: RestorableNode) => {
      setError(null);
      const changeRequest = await client.createNodeChangeRequest({
        submittedBy: "local-editor",
        message: fmt(messages.base.restoreNodeMessage, {
          name: node.name,
          type: node.type,
        }),
        operations: [{ kind: "restore", nodeId: node.id }],
        autoMerge: true,
      });
      await queryClient.invalidateQueries({
        queryKey: orpc.nodes.list.queryOptions({ input: { status: "archived" } }).queryKey,
      });
      await queryClient.invalidateQueries({
        queryKey: orpc.nodes.list.queryOptions({}).queryKey,
      });
      await queryClient.invalidateQueries({ queryKey: listKeys.nodeRouteState });
      await queryClient.invalidateQueries({ queryKey: listKeys.nodeDetail });
      if (node.type === "base") {
        await queryClient.invalidateQueries({ queryKey: listKeys.bases });
        await queryClient.invalidateQueries({ queryKey: listKeys.baseDetail });
        await queryClient.invalidateQueries({ queryKey: listKeys.archivedBases });
      }
      if (changeRequest.status !== "merged") {
        toast.success(messages.nodeSettings.changeRequestSubmitted);
        return;
      }
      toast.success(
        getRestoreToastMessage(
          changeRequest,
          messages.base,
          fmt(messages.base.nodeRestored, { type: node.type }),
        ),
      );
    },
    [
      client,
      messages.nodeSettings.changeRequestSubmitted,
      messages.base,
      listKeys.archivedBases,
      listKeys.baseDetail,
      listKeys.bases,
      listKeys.nodeDetail,
      listKeys.nodeRouteState,
      orpc,
      queryClient,
    ],
  );

  const refreshAfterPurge = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: listKeys.archivedNodes }),
      queryClient.invalidateQueries({ queryKey: listKeys.archivedBases }),
      queryClient.invalidateQueries({ queryKey: orpc.assets.list.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.assets.get.key() }),
      queryClient.invalidateQueries({ queryKey: listKeys.auditEvents }),
      onStorageChange?.(),
    ]);
  }, [
    listKeys.archivedBases,
    listKeys.archivedNodes,
    listKeys.auditEvents,
    onStorageChange,
    orpc,
    queryClient,
  ]);

  const submitPurgeNode = useCallback(
    async (node: NodeVO) => {
      setError(null);
      await client.purgeNode(node.id);
      await refreshAfterPurge();
      toast.success(fmt(messages.base.nodeDeletedPermanently, { type: node.type }));
    },
    [client, messages.base.nodeDeletedPermanently, refreshAfterPurge],
  );

  // Same `nodes.purge` endpoint as submitPurgeNode — a Base's `nodeId` (1:1
  // with its `busabase_bases` row) is what purge actually targets, so this is
  // the Trash "Bases" section's counterpart to the folders/docs/skills purge.
  const submitPurgeBase = useCallback(
    async (base: BaseVO) => {
      setError(null);
      await client.purgeNode(base.nodeId);
      await refreshAfterPurge();
      toast.success(fmt(messages.base.nodeDeletedPermanently, { type: "base" }));
    },
    [client, messages.base.nodeDeletedPermanently, refreshAfterPurge],
  );

  const submitRestoreField = useCallback(
    async (base: BaseVO, fieldId: string) => {
      setError(null);
      const changeRequest = await client.createRestoreFieldChangeRequest(base.id, {
        fieldId,
        submittedBy: "local-editor",
        message: messages.base.restoreFieldMessage,
        autoMerge: true,
      });
      await refresh();
      toast.success(
        changeRequest.status === "merged"
          ? messages.base.fieldRestored
          : messages.nodeSettings.changeRequestSubmitted,
      );
    },
    [
      client,
      messages.nodeSettings.changeRequestSubmitted,
      messages.base.fieldRestored,
      messages.base.restoreFieldMessage,
      refresh,
    ],
  );

  const submitCreateView = useCallback(
    async (base: BaseVO, payload: ViewFormPayload, options?: ViewSubmitOptions) => {
      setError(null);
      if (!payload.slug) {
        throw new Error(messages.base.viewSlugRequired);
      }
      const changeRequest = await client.createViewChangeRequest(base.id, {
        config: payload.config,
        description: payload.description,
        message: payload.message ?? fmt(messages.base.createViewMessage, { view: payload.name }),
        name: payload.name,
        slug: payload.slug,
        submittedBy: payload.submittedBy ?? "local-editor",
        type: payload.type,
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      if (changeRequest.materialized) {
        setLocation(`/base/${base.slug}/${changeRequest.slug}`);
        return;
      }
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [client, messages.base.createViewMessage, messages.base.viewSlugRequired, refresh, setLocation],
  );

  const submitUpdateView = useCallback(
    async (view: ViewVO, payload: ViewUpdatePayload, options?: ViewSubmitOptions) => {
      setError(null);
      const changeRequest = await client.createUpdateViewChangeRequest(view.id, {
        config: payload.config,
        description: payload.description,
        message:
          payload.message ??
          fmt(messages.base.updateViewMessage, { view: payload.name || view.name }),
        name: payload.name,
        submittedBy: payload.submittedBy ?? "local-editor",
        type: payload.type,
        autoMerge: options?.mergeImmediately === true,
      });
      await refresh();
      // Row-height controls remain in the table for saved/pending feedback.
      // Keeping the exact route also preserves pagination and scroll state.
      if (options?.preserveLocation) return;
      if (changeRequest.materialized) {
        // Views are edited from their own Base's page, so this is the open
        // Base; a Base route also accepts the id if it ever is not.
        const viewBaseRef = activeBase?.id === view.baseId ? activeBase.slug : view.baseId;
        setLocation(`/base/${viewBaseRef}/${changeRequest.slug}`);
        return;
      }
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [activeBase, client, messages.base.updateViewMessage, refresh, setLocation],
  );

  const submitDeleteView = useCallback(
    async (view: ViewVO) => {
      setError(null);
      const changeRequest = await client.createDeleteViewChangeRequest(view.id);
      await refresh();
      setLocation(`/inbox/${changeRequest.id}`);
    },
    [client, refresh, setLocation],
  );

  // Dragging a view tab persists the shared order straight away (merged in the
  // same call when the actor can write) — no navigation, unlike the dialog's
  // update path above. Only the views and the change-request/activity lists
  // move, so this does not reload the records the way `refresh` does.
  const reorderViewMutation = useReorderView({
    apiClient: client,
    queryClient,
    viewsQueryKey: viewsList.queryKey,
    messages: {
      changeRequestMessage: ({ view, position }) =>
        fmt(messages.base.moveViewMessage, { view: view.name, position: position + 1 }),
      failed: messages.base.reorderViewFailed,
      proposed: messages.base.reorderViewProposed,
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequests }),
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequestsPaged }),
        queryClient.invalidateQueries({ queryKey: listKeys.inboxSnapshot }),
        queryClient.invalidateQueries({ queryKey: listKeys.changeRequestCounts }),
        queryClient.invalidateQueries({ queryKey: listKeys.auditEvents }),
      ]),
  });
  const reorderView = reorderViewMutation.mutate;
  const submitReorderView = useCallback(
    (view: ViewVO, position: number) => reorderView({ view, position }),
    [reorderView],
  );

  const submitRestoreView = useCallback(
    async (view: ViewVO) => {
      setError(null);
      const result = await client.createRestoreViewChangeRequest(view.id, {
        submittedBy: "local-editor",
        message: fmt(messages.base.restoreViewMessage, { view: view.name }),
        autoMerge: true,
      });
      await queryClient.invalidateQueries({
        queryKey: orpc.bases.listViews.queryOptions({
          input: { baseId: view.baseId, status: "archived" },
        }).queryKey,
      });
      await refresh();
      toast.success(
        result.materialized
          ? messages.base.viewRestored
          : messages.nodeSettings.changeRequestSubmitted,
      );
    },
    [
      client,
      messages.nodeSettings.changeRequestSubmitted,
      messages.base.restoreViewMessage,
      messages.base.viewRestored,
      orpc,
      queryClient,
      refresh,
    ],
  );

  const submitRestoreRecord = useCallback(
    async (record: RecordVO) => {
      setError(null);
      const result = await client.createRestoreRecordChangeRequest(record.id, {
        submittedBy: "local-editor",
        message: messages.recordView.restoreRecordMessage,
        autoMerge: true,
      });
      await queryClient.invalidateQueries({
        queryKey: orpc.records.list.key(),
      });
      await refresh();
      toast.success(
        result.materialized
          ? messages.recordView.recordRestored
          : messages.nodeSettings.changeRequestSubmitted,
      );
    },
    [
      client,
      messages.nodeSettings.changeRequestSubmitted,
      messages.recordView.recordRestored,
      messages.recordView.restoreRecordMessage,
      orpc,
      queryClient,
      refresh,
    ],
  );

  const viewedRecordIds = useRef(new Set<string>());
  useEffect(() => {
    if (isAnon || readOnlyRecordPreview || !isRecordRoute || isEditRecordRoute || !activeRecord) {
      return;
    }
    if (viewedRecordIds.current.has(activeRecord.id)) {
      return;
    }
    viewedRecordIds.current.add(activeRecord.id);
    client
      .createAuditEvent({
        action: "record.viewed",
        actorId: "local-viewer",
        baseId: activeRecord.baseId,
        commitId: activeRecord.headCommitId,
        metadata: { title: getRecordTitle(activeRecord, messages) },
        recordId: activeRecord.id,
      })
      .then((event) => {
        queryClient.setQueryData<AuditEventVO[]>(listKeys.auditEvents, (current = []) => [
          event,
          ...current.filter((item) => item.id !== event.id),
        ]);
      })
      .catch(() => {
        viewedRecordIds.current.delete(activeRecord.id);
      });
  }, [
    activeRecord,
    client,
    isAnon,
    isEditRecordRoute,
    isRecordRoute,
    listKeys.auditEvents,
    messages,
    queryClient,
    readOnlyRecordPreview,
  ]);

  const setSearchOpen = useCallback(
    (open: boolean) => {
      if (searchOpen === undefined) {
        setUncontrolledSearchOpen(open);
      }
      onSearchOpenChange?.(open);
    },
    [onSearchOpenChange, searchOpen],
  );

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
  }, [setSearchOpen]);

  // Feed the quick-jump cache from fetched sidebar nodes without treating a
  // mere tree load/expand as a visit. Detail renderers report successful opens.
  useEffect(() => {
    nodeCache.merge(flattenNodesForCache(nodeTree));
  }, [nodeCache, nodeTree]);

  // Opening a node that has since been archived is proof it should leave the
  // quick-jump cache, or search keeps offering it as a dead end.
  const archivedRouteNodeId =
    nodeRouteState?.status === "archived" ? nodeRouteState.nodeId : undefined;
  useEffect(() => {
    if (archivedRouteNodeId) nodeCache.forget([archivedRouteNodeId]);
  }, [archivedRouteNodeId, nodeCache]);

  // Bases render from the already-resolved bases query rather than the generic
  // node-detail registry, so report their successful route resolution here.
  useEffect(() => {
    if (
      locationPath.startsWith("/base/") &&
      (activeBase?.id === selectedBaseSlug ||
        activeBase?.nodeId === selectedBaseSlug ||
        activeBase?.slug === selectedBaseSlug)
    ) {
      recordLoadedNode({
        id: activeBase.nodeId,
        type: "base",
        name: activeBase.name,
        slug: activeBase.slug,
      });
    }
  }, [activeBase, locationPath, recordLoadedNode, selectedBaseSlug]);

  // Current-page context and an explicit Agent-entry origin are distinct:
  // entering /agents clears the side-panel source but retains its entry node.
  useEffect(() => {
    const node: LoadedNode | null = activeDetailNode
      ? {
          id: activeDetailNode.id,
          type: activeDetailNode.type,
          name: activeDetailNode.name,
          slug: activeDetailNode.slug,
          icon: activeDetailNode.icon,
        }
      : locationPath.startsWith("/base/") && activeBase
        ? {
            id: activeBase.nodeId,
            type: "base",
            name: activeBase.name,
            slug: activeBase.slug,
            icon: flattenNodesForCache(nodeTree).find((item) => item.id === activeBase.nodeId)
              ?.icon,
          }
        : null;
    const next = nextAgentEntryContext(agentEntryContext.current, {
      path: locationPath,
      scopeKey: agentContextScope,
      node,
    });
    if (
      agentEntryContext.current?.origin !== next.origin ||
      agentEntryContext.current?.scopeKey !== next.scopeKey
    ) {
      setAgentOriginNode({ scopeKey: next.scopeKey, node: next.origin });
    }
    agentEntryContext.current = next;
    setCurrentNode(node, agentContextScope);
  }, [activeBase, activeDetailNode, agentContextScope, locationPath, nodeTree, setCurrentNode]);

  // Global Cmd+K (Mac) / Ctrl+K (Windows/Linux) quick-jump shortcut — opens the
  // search dialog from anywhere in the dashboard. Registered as two separate
  // bindings (not one "meta-or-ctrl" combo) since `useKeyboardShortcut` treats
  // each modifier exactly, matching how this repo's other cross-platform
  // shortcuts are declared (e.g. the GM-panel toggle's `["meta.shift.m",
  // "ctrl.alt.m"]` pair in apps/*/keyboard-shortcuts-provider.tsx).
  const openSearch = useCallback(() => setSearchOpen(true), [setSearchOpen]);

  /**
   * Whether the next search selection pins instead of navigating.
   *
   * The dialog is a singleton shared with Cmd-K, so "pin mode" has to be state
   * here rather than a second mounted instance — and it has to be cleared on
   * close, or a Cmd-K right after using the panel's "Search…" would still pin.
   */
  const [searchPinsResult, setSearchPinsResult] = useState(false);
  const openSearchToPin = useCallback(() => {
    setSearchPinsResult(true);
    setSearchOpen(true);
  }, [setSearchOpen]);
  const closeSearchAndClearMode = useCallback(() => {
    setSearchPinsResult(false);
    closeSearch();
  }, [closeSearch]);

  /**
   * The node the side panel's "+" offers to pin, or null when the current page
   * isn't a node at all (`/home`, `/agents`, settings…).
   *
   * Bases need their own branch for two reasons: `nodeDetailRoute` excludes
   * `base` on purpose, and `activeBase` falls back to `bases[0]` when no base
   * is selected — so it is non-null on pages that have nothing to do with a
   * base. Gating on `selectedBaseSlug` is what keeps this honest. A base is
   * also pinned by its `nodeId`, not its `id`.
   */
  const sidePanelCurrentNode = useMemo(() => {
    if (routeNodeRef && nodeRouteState?.status !== "active") {
      return null;
    }
    if (activeDetailNode) {
      return {
        id: activeDetailNode.id,
        type: activeDetailNode.type,
        name: activeDetailNode.name,
      };
    }
    if (selectedBaseSlug && activeBase) {
      return { id: activeBase.nodeId, type: "base", name: activeBase.name };
    }
    return null;
  }, [activeBase, activeDetailNode, nodeRouteState?.status, routeNodeRef, selectedBaseSlug]);
  useKeyboardShortcut({ keys: "cmd+k", handler: openSearch });
  useKeyboardShortcut({ keys: "ctrl+k", handler: openSearch });

  const AirAppDetail = chromeless ? undefined : getNodeDetail("airapp");
  const keepAirAppsMounted = Boolean(AirAppDetail);
  const activeAirappSlug = shouldMountResidentAirApp(isAirappRoute, nodeRouteState)
    ? selectedAirappSlug
    : null;
  const airAppKeepAliveScopeKey = `${cacheSpaceKey}:${currentUserId ?? "anonymous"}`;

  const topbarActions = useMemo(() => {
    if (routeNodeRef && nodeRouteState?.status !== "active") {
      return null;
    }

    const showBaseTabs =
      Boolean(activeBase) &&
      // A Base now always opens on one of its views, so the view route is
      // where the Records/Design switch lives most of the time.
      (Boolean(baseParams?.slug) ||
        isBaseViewRoute ||
        isBaseSetupRoute ||
        isBaseDesignRoute ||
        isLegacyBaseSetupRoute) &&
      !isRecordRoute &&
      !isNewRecordRoute &&
      !isEditRecordRoute;

    if (!showBaseTabs || !activeBase) {
      return null;
    }

    return (
      <BaseTopbarActions
        activeTab={isBaseSetupRoute ? "design" : "records"}
        activeView={selectedBaseView}
        base={activeBase}
        originView={fieldCreationOriginView}
      />
    );
  }, [
    activeBase,
    fieldCreationOriginView,
    baseParams?.slug,
    isBaseDesignRoute,
    isBaseSetupRoute,
    isBaseViewRoute,
    isEditRecordRoute,
    isLegacyBaseSetupRoute,
    isNewRecordRoute,
    isRecordRoute,
    nodeRouteState?.status,
    routeNodeRef,
    selectedBaseView,
  ]);

  const queuePosition =
    inboxQueueQuery.data?.changeRequests.findIndex((item) => item.id === selectedChangeRequestId) ??
    -1;
  const queueNavigation = inboxQueueContext
    ? {
        onBack: () => goToInboxQueue(inboxQueueContext, null, inboxQueueContext.page),
        canPrevious:
          queuePosition >= 0 && (queuePosition > 0 || (inboxQueueQuery.data?.page ?? 1) > 1),
        canNext:
          queuePosition >= 0 &&
          (queuePosition < (inboxQueueQuery.data?.changeRequests.length ?? 0) - 1 ||
            (inboxQueueQuery.data?.page ?? 1) < (inboxQueueQuery.data?.totalPages ?? 0)),
        isLoading: inboxQueueQuery.isFetching || pendingReviewAction !== null,
        onPrevious: () => void navigateInboxQueue("previous"),
        onNext: () => void navigateInboxQueue("next"),
      }
    : undefined;

  const activeView = useMemo(() => {
    // Home is the landing page; Inbox keeps its own route but is no longer what
    // an unqualified visit resolves to.
    if (locationPath === "/" || locationPath === "/home") {
      return (
        <HomeView
          emptyGuide={emptyGuide}
          nodeCache={nodeCache}
          onOpenSearch={openSearch}
          orpc={orpc}
        />
      );
    }

    // The full-page search the dialog escalates into. Its own route so a
    // narrowed search is a URL someone can share or keep in a tab — which is
    // the whole reason the filter state lives in the query string.
    if (locationPath === "/search") {
      return <SearchView orpc={orpc} />;
    }

    const changeRequests = (
      <ChangeRequestsView
        emptyGuide={emptyGuide}
        isBatchPending={isBatchPending}
        onBatchReview={runBatchReview}
        orpc={orpc}
      />
    );
    if (hasMoved) return <InboxListSkeleton />;
    if (locationPath === "/inbox") return <InboxView orpc={orpc} otherwise={changeRequests} />;
    if (locationPath === "/change-requests") return changeRequests;
    if (locationPath === "/comments") return <CommentsView orpc={orpc} />;

    if (isOperationRoute || isChangeRequestRoute) {
      if (
        shouldShowInitialLoadingState(selectedChangeRequest, fallbackChangeRequestQuery.isLoading)
      ) {
        return <NodeDetailSkeleton variant="doc" />;
      }
      // A change request is the single review surface; an operation route just
      // deep-links / focuses one of its sections within the same page.
      return (
        <ChangeRequestDetailPage
          auditEvents={auditEvents}
          changeRequest={selectedChangeRequest}
          client={client}
          currentUserId={currentUserId}
          focusOperationId={isOperationRoute ? (operationParams?.operationId ?? null) : null}
          pendingAction={pendingReviewAction}
          onApprove={approveChangeRequest}
          onClose={closeChangeRequest}
          onMerge={mergeChangeRequest}
          onReject={rejectChangeRequest}
          onRevised={refresh}
          queueNavigation={queueNavigation}
          readOnly={readOnlyChangeRequestPreview}
        />
      );
    }

    if (locationPath === "/activity") {
      return <ActivityView orpc={orpc} emptyGuide={emptyGuide} />;
    }

    const tasksPath = TASKS_PATH.exec(locationPath);
    if (tasksPath) {
      return (
        <Suspense fallback={<NodeDetailSkeleton variant="doc" />}>
          <TasksView id={tasksPath[1] ?? null} orpc={orpc} />
        </Suspense>
      );
    }

    const personId = readPersonPath(locationPath);
    if (personId) {
      return (
        <Suspense fallback={<NodeDetailSkeleton variant="doc" />}>
          <PersonPage id={personId} key={personId} orpc={orpc} />
        </Suspense>
      );
    }

    if (locationPath === "/schedules") {
      return (
        <Suspense fallback={<NodeDetailSkeleton variant="doc" />}>
          <SchedulesPage orpc={orpc} />
        </Suspense>
      );
    }

    if (locationPath === "/embed-links") {
      return <EmbedLinksAuditView orpc={orpc} />;
    }

    if (locationPath === "/agents") {
      return (
        <AgentsListView
          orpc={orpc}
          onSelectAgent={(slug) => setLocation(`/agents/${slug}`)}
          onAddAgent={() => setLocation("/agents/new")}
        />
      );
    }

    if (locationPath === "/apps") {
      return <AppsListView orpc={orpc} />;
    }

    if (locationPath === "/templates" || isTemplateDetailRoute) {
      return (
        <TemplateCenter
          orpc={orpc}
          apiClient={apiClient}
          agentIntegration={agentIntegration}
          onCreateNode={onCreateNode}
          selectedName={isTemplateDetailRoute ? (templateDetailParams?.templateName ?? null) : null}
          onSelect={(template) => setLocation(`/templates/${template.name}`)}
          onBack={() => setLocation("/templates")}
          onReviewChangeRequests={() => setLocation(changeListHref("review"))}
          onInstalled={() => {
            // Structure is created immediately, so the tree on screen is
            // already out of date by the time this fires.
            void queryClient.invalidateQueries();
          }}
        />
      );
    }

    if (locationPath === "/agents/new") {
      return (
        <AgentsAddView
          orpc={orpc}
          onBack={() => setLocation("/agents")}
          onConnected={(slug) => setLocation(`/agents/${slug}`)}
          spaceId={cacheSpaceKey}
        />
      );
    }

    if (isAgentDetailRoute) {
      return (
        <Suspense fallback={<NodeDetailSkeleton variant="doc" />}>
          <AgentDetailView
            orpc={orpc}
            agentSlug={decodeAgentRouteSlug(agentDetailParams?.agentSlug ?? "")}
            contextNode={agentPageContextNode}
            onBack={() => setLocation("/agents")}
            // Moving the conversation to the panel means leaving this page — the
            // point is to have it beside something else — so this navigates away
            // rather than leaving the same chat mounted twice on screen.
            onOpenInSidePanel={(sessionId, agentName) => {
              openAgentChatTab(
                decodeAgentRouteSlug(agentDetailParams?.agentSlug ?? ""),
                agentName,
                {
                  sessionId,
                },
              );
              setLocation("/home");
            }}
          />
        </Suspense>
      );
    }

    if (locationPath === "/shared") {
      return <SharedAccessView orpc={orpc} />;
    }

    if (locationPath === "/playbooks") {
      return <PlaybooksView orpc={orpc} />;
    }

    if (locationPath === "/assets" || locationPath.startsWith("/assets/")) {
      const assetId = locationPath.startsWith("/assets/")
        ? locationPath.slice("/assets/".length)
        : null;
      return (
        <AssetsView
          assetId={assetId}
          onBack={() => setLocation("/assets")}
          onOpenAsset={(id) => setLocation(`/assets/${id}`)}
          onOpenNode={(nodeType, nodeSlug) => setLocation(`/${nodeType}/${nodeSlug}`)}
          orpc={orpc}
          emptyGuide={emptyGuide}
        />
      );
    }

    if (routeNodeRef) {
      if (shouldShowRouteGuardSkeleton(nodeRouteState)) {
        return <NodeDetailSkeleton variant={routeNodeRef.type === "base" ? "folder" : "doc"} />;
      }
      if (nodeRouteState?.status === "archived") {
        return (
          <NodeRouteStateView
            onNavigate={setLocation}
            onRestore={
              nodeRouteState.canRestore
                ? () =>
                    submitRestoreNode({
                      id: nodeRouteState.nodeId,
                      name: nodeRouteState.name,
                      type: nodeRouteState.type,
                    })
                : undefined
            }
            state={nodeRouteState}
          />
        );
      }
      if (nodeRouteState?.status === "unavailable") {
        return <NodeRouteStateView onNavigate={setLocation} state={nodeRouteState} />;
      }
    }

    if (
      locationPath.startsWith("/base/") &&
      shouldShowInitialLoadingState(activeBase, activeBaseQuery.isFetching)
    ) {
      return <BaseTableSkeleton />;
    }

    if (isArchivedRoute) {
      if (archivedBasesQuery.isPending || archivedNodesQuery.isPending) {
        return <NodeDetailSkeleton variant="folder" />;
      }
      return (
        <ArchivedBasesView
          archivedBases={archivedBases}
          archivedNodes={archivedNodes}
          onPurgeBase={submitPurgeBase}
          onPurgeNode={submitPurgeNode}
          onRestoreBase={submitRestoreBase}
          onRestoreNode={submitRestoreNode}
        />
      );
    }

    if (isGraphRoute) {
      if (!isAnon && baseCatalogQuery.isPending) {
        return <NodeDetailSkeleton variant="folder" />;
      }
      return (
        <Suspense fallback={<NodeDetailSkeleton variant="folder" />}>
          <BaseGraphView bases={baseCatalog} nodes={nodeTree} />
        </Suspense>
      );
    }

    if (isBaseSetupRoute) {
      // Wait for the catalog rather than render without it: the delete-field
      // warning reads cross-Base dependencies from it and would silently list
      // none.
      if (!isAnon && baseCatalogQuery.isPending) {
        return <BaseTableSkeleton />;
      }
      return (
        <BaseSetupView
          draftScope={`${cacheSpaceKey}:${currentUserId ?? "anonymous"}`}
          base={activeBase}
          bases={baseCatalog}
          originViewId={fieldCreationOriginView?.id}
          deletedFields={deletedFields}
          orpc={orpc}
          onConvertFieldType={submitConvertFieldType}
          onCreateField={submitCreateBaseField}
          onCreateReverseField={submitCreateReverseField}
          onDeleteField={submitDeleteField}
          onRestoreField={submitRestoreField}
          onSetPrimaryField={submitSetPrimaryField}
          onUpdateField={submitUpdateField}
        />
      );
    }

    if (isBaseActivityRoute) {
      // Must be checked BEFORE isNewRecordRoute/isEditRecordRoute/isRecordRoute
      // below — those all derive from the same `/base/:slug/:childId` match
      // (`isBaseChildRoute`) that "activity" also satisfies, and would
      // otherwise treat "activity" as a nonexistent record id.
      return (
        <NodeActivityView
          breadcrumb={activeBase?.name ?? messages.nav.base}
          nodeId={activeBase?.nodeId ?? ""}
          orpc={orpc}
        />
      );
    }

    if (isRecordActivityRoute) {
      // Unlike `isBaseActivityRoute` above, this is a 4-segment path
      // (`/base/:slug/:recordId/activity`) that can't be shadowed by the
      // single-segment `isBaseChildRoute` match `isRecordRoute` derives
      // from, so — unlike that one — its position in this chain isn't
      // load-bearing. Kept next to the Base-level branch for readability.
      return (
        <RecordActivityView
          breadcrumb={activeBase?.name ?? messages.nav.base}
          orpc={orpc}
          recordId={recordActivityParams?.recordId ?? ""}
        />
      );
    }

    if (isNewRecordRoute) {
      return (
        <RecordEditorView
          client={client}
          base={activeBase}
          mode="new"
          onSubmitCreate={submitCreateRecord}
          onSubmitError={setError}
          onUploadAttachment={uploadAttachment}
          records={records}
          record={null}
          sourceView={carriedView}
        />
      );
    }

    if (isResolvingBaseRoute && !isEditRecordRoute) return <BaseTableSkeleton />;
    // Record routes render the shared surface below, inside the same providers as the dialog.
    if (isEditRecordRoute || isRecordRoute) return null;

    if (locationPath.startsWith("/base/")) {
      return (
        <BaseDetailView
          key={JSON.stringify([cacheSpaceKey, currentUserId, collectionScope])}
          viewState={baseTableViewState}
          client={client}
          activeView={effectiveBaseView}
          onLocalGroupingChange={canGroupLocally ? setLocalGrouping : undefined}
          archivedViews={archivedViewsForBase}
          archivedRecords={archivedRecordsForBase}
          archivedPagination={archivedRecordsPagination}
          records={records}
          orderedRecords={baseRecords}
          orpc={orpc}
          pagination={recordsPagination}
          recordFind={
            supportsRecordFind && !readOnlyRecordPreview
              ? {
                  ...recordFind,
                  isFetching: !recordsLoadedByView && recordsPageQuery.isFetching,
                }
              : undefined
          }
          base={activeBase}
          onCreateView={submitCreateView}
          onDeleteView={submitDeleteView}
          onDeleteRecords={submitDeleteRecords}
          onImportRecords={submitImportRecords}
          onUpdateRecords={submitUpdateRecords}
          onRestoreView={submitRestoreView}
          onRestoreRecord={submitRestoreRecord}
          onMoveRecord={submitMoveRecord}
          onOpenRecord={openRecordPreview}
          onPatchRecord={submitPatchRecord}
          onReorderView={submitReorderView}
          onUpdateRecordCell={submitCellEdit}
          onUploadAttachment={uploadAttachment}
          onUpdateView={submitUpdateView}
          views={views}
        />
      );
    }

    if (nodeActivityRoute) {
      return (
        <NodeActivityView
          breadcrumb={activeActivityNode?.name ?? nodeActivityRoute.type}
          nodeId={activeActivityNode?.id ?? ""}
          orpc={orpc}
        />
      );
    }

    // Node-detail routes resolve their view from the per-platform renderer registry
    // (each domain registers via registerNodeDetail) instead of a hardcoded branch.
    const activeNodeDetailRoute =
      nodeDetailRoute?.type === "airapp" && keepAirAppsMounted && nodeDetailRoute.slug
        ? null
        : nodeDetailRoute;
    if (activeNodeDetailRoute) {
      const RenderDetail = getNodeDetail(activeNodeDetailRoute.type);
      if (RenderDetail) {
        return (
          <RenderDetail
            key={`${activeNodeDetailRoute.type}:${activeNodeDetailRoute.slug}`}
            nodes={nodeTree}
            onNodeLoaded={recordLoadedNode}
            orpc={orpc}
            slug={activeNodeDetailRoute.slug}
          />
        );
      }
    }

    return <InboxView orpc={orpc} otherwise={changeRequests} />;
  }, [
    activeBase,
    agentDetailParams,
    agentPageContextNode,
    approveChangeRequest,
    closeChangeRequest,
    auditEvents,
    carriedView,
    archivedBasesQuery.isPending,
    archivedNodesQuery.isPending,
    activeBaseQuery.isFetching,
    baseCatalog,
    baseCatalogQuery.isPending,
    isAnon,
    client,
    emptyGuide,
    onCreateNode,
    isAgentDetailRoute,
    isChangeRequestRoute,
    isEditRecordRoute,
    isGraphRoute,
    isOperationRoute,
    isRecordRoute,
    keepAirAppsMounted,
    messages,
    nodeTree,
    orpc,
    nodeDetailRoute,
    nodeActivityRoute,
    activeActivityNode,
    isBaseActivityRoute,
    isRecordActivityRoute,
    recordActivityParams,
    effectiveBaseView,
    setLocalGrouping,
    canGroupLocally,
    isNewRecordRoute,
    fieldCreationOriginView,
    pendingReviewAction,
    isBatchPending,
    runBatchReview,
    locationPath,
    hasMoved,
    queueNavigation,
    mergeChangeRequest,
    records,
    readOnlyChangeRequestPreview,
    refresh,
    rejectChangeRequest,
    isBaseSetupRoute,
    selectedChangeRequest,
    fallbackChangeRequestQuery.isLoading,
    operationParams,
    submitCreateRecord,
    submitCreateBaseField,
    submitCreateView,
    submitDeleteView,
    submitRestoreBase,
    submitRestoreNode,
    submitPurgeNode,
    submitPurgeBase,
    submitRestoreField,
    submitSetPrimaryField,
    submitRestoreView,
    submitRestoreRecord,
    submitMoveRecord,
    openRecordPreview,
    submitPatchRecord,
    submitCellEdit,
    submitUpdateField,
    submitUpdateView,
    submitReorderView,
    isResolvingBaseRoute,
    uploadAttachment,
    views,
    archivedBases,
    archivedNodes,
    archivedViewsForBase,
    archivedRecordsForBase,
    archivedRecordsPagination,
    deletedFields,
    isArchivedRoute,
    setLocation,
    recordsPagination,
    recordLoadedNode,
    baseRecords,
    baseTableViewState,
    collectionScope,
    recordFind,
    recordsPageQuery.isFetching,
    supportsRecordFind,
    recordsLoadedByView,
    readOnlyRecordPreview,
    submitDeleteRecords,
    submitUpdateRecords,
    submitImportRecords,
    submitConvertFieldType,
    submitDeleteField,
    submitCreateReverseField,
    nodeCache,
    openSearch,
    cacheSpaceKey,
    apiClient,
    currentUserId,
    agentIntegration,
    queryClient,
    isTemplateDetailRoute,
    templateDetailParams,
    routeNodeRef,
    nodeRouteState,
  ]);

  const recordPage =
    (isEditRecordRoute || (isRecordRoute && !isNewRecordRoute)) && activeView === null;
  const previewing = Boolean(previewRecordId);
  const sameBase = activeRecord?.base.id === activeBase?.id;
  const otherBase = useQuery({
    ...orpc.bases.get.queryOptions({ input: { baseId: activeRecord?.baseId ?? "" } }),
    enabled: !isAnon && !!activeRecord && !!activeBase && !sameBase,
    retry: retryUnlessNotFound,
  });
  const ownerQuery = sameBase ? activeBaseQuery : otherBase;
  const owner = ownerQuery.isError ? null : ownerQuery.data;
  const permission =
    owner && !isAnon && (owner.viewerPermissionLevel || ownerQuery.isFetched)
      ? (owner.viewerPermissionLevel ?? workspaceLevel)
      : "read";
  const source = sameBase ? (previewing ? selectedBaseView : carriedView) : null;
  const transitions = useRecordTransitions({
    identity: pageSizeScope,
    record: activeRecord,
    base: activeBase,
    source,
    preview: previewing,
    canReturn: !readOnlyRecordPreview && !chromeless && !!owner && baseViewsSettled,
  });
  const readingPosition = useRef<RecordReadingPosition | null>(null);
  useEffect(() => {
    if (recordPage || previewing || readRecordPreviewId(search)) return;
    readingPosition.current = null;
    if (
      !focusOnReturn.current ||
      !collectionScope ||
      recordsPageQuery.isFetching ||
      recordFind.isPending
    )
      return;
    baseTableViewState?.focusRecord?.(focusOnReturn.current);
    focusOnReturn.current = null;
  }, [
    recordPage,
    previewing,
    search,
    baseTableViewState,
    collectionScope,
    recordsPageQuery.isFetching,
    recordFind.isPending,
  ]);
  const returnToView =
    transitions.onReturn &&
    (() => {
      focusOnReturn.current = activeRecord?.id ?? null;
      transitions.onReturn?.();
    });
  const detailError =
    previewing && fallbackRecordQuery.error
      ? presentCoreError(
          messages,
          locale,
          fallbackRecordQuery.error,
          messages.recordView.recordNotFoundBody,
        )
      : recordRouteError;

  const dashboardActiveView = (
    <>
      <AirAppKeepAliveHost
        activeSlug={activeAirappSlug}
        enabled={keepAirAppsMounted}
        fallback={activeView}
        onNodeLoaded={recordLoadedNode}
        orpc={orpc}
        renderer={AirAppDetail}
        scopeKey={airAppKeepAliveScopeKey}
      />
      {previewing || recordPage ? (
        <SourceViewProvider slug={source?.slug}>
          <RecordDetailSurface
            key={
              previewing ? recordPreviewScope : JSON.stringify([pageSizeScope, selectedRecordId])
            }
            page={
              recordPage
                ? {
                    editing: isEditRecordRoute,
                    onEdit: () => transitions.onPageEdit?.(),
                    onRead: () => transitions.onPageRead?.(),
                    onReturn: returnToView,
                    returnLabel: transitions.returnLabel,
                    breadcrumbs: breadcrumbItems,
                    renderToolbar: (toolbar) =>
                      chromeless ? null : (
                        <BusabaseTopbar items={breadcrumbItems} recordToolbar={toolbar} />
                      ),
                  }
                : undefined
            }
            basePermissionLevel={permission}
            baseSlug={activeRecord?.base.slug ?? activeBase?.slug ?? ""}
            client={client}
            error={detailError}
            isLoading={isRecordReadPending}
            navigation={previewing ? recordNavigation : undefined}
            readingPosition={readingPosition}
            onTogglePresentation={transitions.onTogglePresentation}
            onArchived={previewing ? dismissRecordPreview : () => transitions.onReturn?.()}
            {...recordActions}
            onClose={closeRecordPreview}
            onUploadAttachment={uploadAttachment}
            onUpdateRecordCell={submitRecordChoice}
            onReverted={refresh}
            record={activeRecord}
            records={records}
            returnFocusTo={recordPreview?.trigger ?? null}
            sourceView={source}
          />
        </SourceViewProvider>
      ) : null}
    </>
  );

  const layoutProviderProps = {
    scope: pageSizeScope,
    baseId: activeRecord?.base.id,
    orpc,
  };

  // Chrome-free: no topbar, no side panel, no search dialog — just the current
  // node-detail pane (still preceded by the error banner, since that reflects
  // the current view's own state rather than app-wide navigation chrome).
  if (chromeless) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        {chromelessBreadcrumbTrail ? (
          // Every node route's trail opens with the Workspace crumb; the host's
          // trail takes its place, so record titles and view names still come
          // from the same per-route logic the member topbar uses.
          <BusabaseTopbar
            items={[...chromelessBreadcrumbTrail, ...unscopedBreadcrumbItems.slice(1)]}
            showNodeInfo={false}
          />
        ) : null}
        {error ? (
          isConflictErrorMessage(error) ? (
            <ReviewConflictPanel message={error} />
          ) : (
            <div className="border-rejected/35 border-b bg-rejected/17 px-4 py-2 text-rejected-strong text-sm">
              {error}
            </div>
          )
        ) : null}
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden" data-dashboard-active-view>
          {/* A Skill cell opens from inside a table, a card or a record page, and
            reaches the API through this context like every other leaf. */}
          <DashboardOrpcProvider orpc={orpc}>
            <RecordLayoutProvider {...layoutProviderProps}>
              {dashboardActiveView}
            </RecordLayoutProvider>
          </DashboardOrpcProvider>
        </div>
      </div>
    );
  }

  // One guard for both per-node topbar slots (the breadcrumb's Info button and
  // the action cluster): a still-mounted view must not advertise a node whose
  // route has gone archived/unavailable.
  const showNodeTopbarSlots = !(routeNodeRef && nodeRouteState?.status !== "active");

  const content = (
    <div className="flex h-full min-h-0 bg-background">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!recordPage && (
          <BusabaseTopbar items={breadcrumbItems} showNodeInfo={showNodeTopbarSlots}>
            {titlebar.badge ? <div className="ml-1 shrink-0">{titlebar.badge}</div> : null}
            {topbarActions ? <div className="shrink-0">{topbarActions}</div> : null}
            {showNodeTopbarSlots ? <TopbarNodeActionsSlot /> : null}
            <TopbarPagePrompts
              changeRequestTitle={
                selectedChangeRequest
                  ? getChangeRequestTitle(selectedChangeRequest, messages)
                  : undefined
              }
              orpc={orpc}
              path={locationPath}
            />
            <SidePanelToggle />
          </BusabaseTopbar>
        )}
        {error ? (
          isConflictErrorMessage(error) ? (
            <ReviewConflictPanel message={error} />
          ) : (
            <div className="border-rejected/35 border-b bg-rejected/17 px-4 py-2 text-rejected-strong text-sm">
              {error}
            </div>
          )
        ) : null}

        <div className="min-h-0 min-w-0 flex-1 overflow-hidden" data-dashboard-active-view>
          {dashboardActiveView}
        </div>
      </div>
      <SidePanel
        currentNode={sidePanelCurrentNode}
        scopeKey={knownNodeCacheScope(cacheSpaceKey, currentUserId)}
        nodeCache={nodeCache}
        onNavigate={setLocation}
        onOpenSearch={openSearchToPin}
        orpc={orpc}
      />
      <SidebarAwareSearchDialog
        nodeCache={nodeCache}
        onClose={closeSearchAndClearMode}
        onSelect={
          searchPinsResult
            ? (result) => {
                // Content results (records, files, change requests) live inside
                // a node and carry no node type, so there is nothing to pin —
                // fall back to navigating rather than doing nothing.
                if (result.nodeType && isPinnableNode(result.nodeType)) {
                  pinNodeToSidePanel({
                    id: result.id,
                    type: result.nodeType,
                    name: result.title,
                  });
                  return;
                }
                requestDashboardNavigation(() => setLocation(result.href));
              }
            : undefined
        }
        open={isSearchOpen}
        orpc={orpc}
      />
    </div>
  );

  // Every dashboard route renders this component (see `routes.tsx`), so this is
  // the one place that reaches every node toolbar, base view, record view and
  // side-panel tab at once — which is what the leaf-level Ask Agent action needs.
  const provided = (
    <UploadLimitsProvider maxFileSize={maxUploadFileSize} onFileTooLarge={onUploadFileTooLarge}>
      <DashboardOrpcProvider orpc={orpc}>
        <FileUploadTaskProvider orpc={orpc}>
          {/* Same reach, same reason as the orpc provider above: the Agent-prompts
            dialog hangs off node toolbars nine components down, and it needs to
            know which edition/space to point an agent at. */}
          <AgentIntegrationProvider agentIntegration={agentIntegration}>
            {/* Scopes the agent model-list cache to this host+workspace+actor,
              reaching both the full-page AgentDetailView below and the
              side-panel's AgentChatSidePanelTab, which otherwise has no route
              to this information through the generic SidePanelTabProps. */}
            <AgentModelScopeProvider workspaceKey={cacheSpaceKey} actorId={currentUserId}>
              {/* Same reach again: the Doc reader and whiteboards render user
                links from deep inside node detail and side-panel views. */}
              <WorkbenchLinkProvider resolveWorkbenchLink={resolveWorkbenchLink}>
                <RecordLayoutProvider {...layoutProviderProps}>{content}</RecordLayoutProvider>
              </WorkbenchLinkProvider>
            </AgentModelScopeProvider>
          </AgentIntegrationProvider>
        </FileUploadTaskProvider>
      </DashboardOrpcProvider>
    </UploadLimitsProvider>
  );

  if (embedded) {
    return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{provided}</div>;
  }

  return (
    <main className="flex min-h-screen flex-col bg-background text-foreground">{provided}</main>
  );
}
