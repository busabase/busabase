"use client";

import { AGENT_PROMPT_CONTEXT_TEXT_FALLBACK_NOTE } from "@acp-ui/core/prompt";
import type { AcpAttachment, AcpBlock, AcpResourceContext } from "@acp-ui/core/reduce";
import {
  AcpComposer,
  type AcpComposerDraft,
  AcpContextChip,
  type AcpWorkspaceSkill,
} from "@acp-ui/web/composer";
import { AcpSessionMeta } from "@acp-ui/web/session-meta";
import {
  AcpConversation,
  AcpNoteView,
  type AcpNoteViewProps,
  AcpPermissionView,
  type AcpPermissionViewProps,
} from "@acp-ui/web/transcript";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  AGENT_PROMPT_CLIPBOARD_MIME,
  decodeAgentPromptClipboard,
  PromptResourceContextListSchema,
} from "busabase-contract/domains/agents/prompt-context";
import type { AgentSessionVO } from "busabase-contract/domains/agents/types";
import { Message, MessageContent } from "kui/ai-elements/message";
import { Button } from "kui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  PanelRight,
  PowerOff,
  Wand2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type CoreI18nMessages, fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { agentAvailabilityCopy } from "../../../i18n/agent-availability-copy";
import { agentFidelityLabels } from "../../../i18n/agent-fidelity-copy";
import { agentPromptContextCopy } from "../../../i18n/agent-prompt-context-copy";
import { agentSessionReliabilityCopy } from "../../../i18n/agent-session-reliability-copy";
import { fillFolderModeCopy, folderModeMessages } from "../../../i18n/folder-mode";
import { presentCoreError } from "../../../i18n/localize-error";
import { useAgentIntegrationTarget } from "../../dashboard/agent-integration-context";
import { useFolderScope } from "../../dashboard/components/folder-mode-router";
import { ConfirmActionDialog } from "../../dashboard/components/primitives";
import {
  type AgentChatTabPayload,
  agentChatTabId,
  consumeAgentChatDraft,
} from "../../dashboard/components/side-panel-sources";
import { useWorkspacePermissionLevel } from "../../dashboard/components/split-submit-button";
import {
  agentContextNodeWithFolderFallback,
  agentContextReferenceKind,
} from "../../dashboard/helpers/folder-agent-context";
import { formatDetailTime, formatFullTime } from "../../dashboard/helpers/format";
import { knownNodeCacheScope } from "../../dashboard/helpers/known-node-cache";
import { NodeAvatar } from "../../dashboard/helpers/node-icons";
import type { LoadedNode } from "../../dashboard/node-detail-registry";
import type { SidePanelTabProps } from "../../dashboard/side-panel-registry";
import { useCurrentNodeStore } from "../../dashboard/store/current-node-store";
import { useSidePanelStore } from "../../dashboard/store/side-panel-store";
import { useAgentModelScope } from "../agent-model-scope-context";
import { type AgentSessionStatusUpdate, useAgentSession } from "../hooks/use-agent-session";
import {
  agentModelCatalogScope,
  toAgentModelCatalogEntry,
  toAgentModelCatalogTombstone,
  useAgentModelListStore,
} from "../store/agent-model-list-store";
import { getAgentConnectionAvailability } from "../utils/agent-connection-state";
import { sendOrContinueAgentPrompt } from "../utils/agent-session-continuation";
import {
  createAgentPromptIdentityTracker,
  isAgentSessionAccessError,
  isSupervisedPromptBlocked,
  pendingAgentPromptCommands,
} from "../utils/agent-session-reliability";
import { shouldRenderAgentMessage } from "../utils/agent-visible-message";
import {
  applyModelConfigSelection,
  type ModelConfigSelection,
} from "../utils/model-config-selection";
import {
  getPromptActivityState,
  isComposerDisabled,
  isModelSelectorDisabled,
} from "../utils/prompt-activity";
import { renderAgentAttachment } from "./agent-attachment-preview";
import { AgentConnectionStatus } from "./agent-connection-status";
import { BusabaseAgentMessageView } from "./agent-context-resource-card";
import { AgentLoadingState, AgentQueryErrorState } from "./agent-query-state";
import { AgentSessionInformation } from "./agent-session-information";
import {
  AgentSessionReliabilityStatus,
  PendingAgentPromptPresentations,
} from "./agent-session-reliability-status";
import { ModeSelectorRow } from "./mode-selector-row";
import { ModelSelectorRow } from "./model-selector-row";
import { TransportBadge } from "./transport-badge";

const statusLabel = (status: AgentSessionVO["status"], messages: CoreI18nMessages): string =>
  ({
    connecting: messages.agents.statusConnecting,
    idle: messages.agents.statusIdle,
    busy: messages.agents.statusBusy,
    waiting_permission: messages.agents.statusWaitingPermission,
    ended: messages.agents.statusEnded,
    failed: messages.agents.statusFailed,
  })[status];

const NO_COMMITTED_COMMANDS: ReadonlySet<string> = new Set();

/**
 * "Jul 30, 12:34 PM" rather than a bare time: sessions persist, so two
 * sessions started on different days (or a session sitting a week old) would
 * otherwise show identical or ambiguous labels. `formatFullTime` (the
 * complete localized timestamp) backs the accessible name, since the visible
 * label truncates in both the rail and the compact menu.
 */
const sessionTimeLabel = (createdAt: string, locale: string) => ({
  short: formatDetailTime(createdAt, locale),
  full: formatFullTime(createdAt, locale),
});

const sessionItemLabel = (
  createdAt: string,
  status: AgentSessionVO["status"],
  locale: string,
  messages: CoreI18nMessages,
) => {
  const time = sessionTimeLabel(createdAt, locale);
  const statusText = statusLabel(status, messages);
  return {
    ...time,
    status: statusText,
    accessible: fmt(messages.agents.sessionItemLabel, {
      status: statusText,
      time: time.full,
    }),
  };
};

const AGENT_SESSION_PAGE_SIZE = 20;

interface PendingTurnState {
  operationId: number;
  previousUserBlockIds: string[];
  targetSessionId?: string;
}

const hasAgentProgressAfterLatestUserMessage = (blocks: readonly AcpBlock[]): boolean => {
  let latestUserMessage = -1;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block?.kind === "message" && block.role === "user") {
      latestUserMessage = index;
      break;
    }
  }

  return blocks.slice(latestUserMessage + 1).some((block) => {
    return block.kind !== "message" || block.role !== "user";
  });
};

const hasAgentProgressForPendingTurn = (
  blocks: readonly AcpBlock[],
  previousUserBlockIds: readonly string[],
): boolean => {
  const previousIds = new Set(previousUserBlockIds);
  const currentUserIndex = blocks.findLastIndex(
    (block) => block.kind === "message" && block.role === "user" && !previousIds.has(block.id),
  );

  if (currentUserIndex < 0) return false;
  return blocks.slice(currentUserIndex + 1).some((block) => {
    return block.kind !== "message" || block.role !== "user";
  });
};

function AgentActivityIndicator({ label }: { label: string }) {
  return (
    <Message data-testid="agent-activity-indicator" from="assistant">
      <MessageContent>
        <div
          aria-live="polite"
          className="flex min-h-5 items-center gap-2 text-muted-foreground text-sm"
          role="status"
        >
          <Loader2
            aria-hidden="true"
            className="size-4 text-foreground/75 motion-safe:animate-spin"
          />
          <span>{label}</span>
        </div>
      </MessageContent>
    </Message>
  );
}

/**
 * "There is no live process behind this id" — `requireSession` in
 * `agent-session-manager.ts` throws `Unknown agent session: <id>`, and the
 * router passes that message through verbatim.
 *
 * Read as an outcome, not a failure: ending something that had already ended
 * is the result the user asked for. It is also the COMMON reply on Busabase
 * Cloud rather than an edge case — Cloud never runs the restart reaper
 * (`endOrphanedLocalSessions` is called only from the OSS host's
 * instrumentation), so every session created before a deploy still looks live
 * in the list with nothing behind it. A red error there would teach people
 * that the button is broken.
 */
const isSessionAlreadyGone = (error: unknown): boolean =>
  error instanceof Error && error.message.startsWith("Unknown agent session:");

/**
 * Overlay a locally-known session onto the server-derived list so it is
 * visible the instant a mutation resolves, without writing into the query
 * cache: `bridged` wins over any row the query already carries for the same
 * id (a response can be stricter/fresher than a 4s-stale poll), and is
 * prepended when the list doesn't have it yet. Retire the bridge once a
 * query response actually contains it — see the `useEffect` below — so a
 * later authoritative refetch is what ends up owning that row, never this
 * overlay.
 */
const overlaySessionBridge = (
  sessions: readonly AgentSessionVO[],
  bridged: AgentSessionVO | null,
): AgentSessionVO[] => {
  if (!bridged) return [...sessions];
  const withoutBridged = sessions.filter((session) => session.id !== bridged.id);
  return [bridged, ...withoutBridged];
};

interface AgentDetailViewProps {
  orpc: BusabaseQueryUtils;
  agentSlug: string;
  onBack: () => void;
  /**
   * Keep session navigation in the header menu even when the container is wide.
   * Side panels use this so widening the panel never inserts a third column
   * between the node and the conversation.
   */
  compactSessionNavigation?: boolean;
  /**
   * Select this session on mount, and again whenever it changes. Ask Agent
   * resolves the (node, agent) session *before* opening this view, so the view
   * is told which conversation to show rather than guessing "the newest one" —
   * which would land a question about one node in another node's transcript.
   */
  initialSessionId?: string;
  /** Reports the visible conversation so its owner can save a resumable reference. */
  onSessionChange?: (sessionId: string) => void;
  /**
   * A prompt to prefill (never send) into the composer. See `AcpComposerDraft`:
   * re-supplying the same `id` is a no-op, so this is safe to leave hanging in
   * a prop.
   */
  draft?: AcpComposerDraft | null;
  /** Fired once the draft is in the field, so the owner can retire it. */
  onDraftApplied?: (id: string) => void;
  /**
   * The node the user is looking at in the main area, offered as removable
   * context above the composer.
   *
   * Side panels pass the current main-area node. The full page passes the
   * explicit source captured when entering the Agent area from a node page.
   */
  contextNode?: LoadedNode | null;
  /**
   * Move this conversation into the side panel, so it can sit beside the node
   * the user goes on to work in.
   *
   * Only the full page passes it — inside the panel the conversation is already
   * there, and a button that re-pins it where it is would be a no-op with a
   * label. This is also what makes the context chip reachable: the chip only
   * exists in the panel instance, so "open in side panel" is the door to it.
   */
  onOpenInSidePanel?: (sessionId: string, agentName: string) => void;
}

/**
 * One agent (by catalog slug), scoped to all of its sessions. The chat panel
 * shows one session at a time; the sidebar switches between them (or starts a
 * new one) without leaving the page. This is the "Agent Detail" the List page
 * navigates into — connecting a *new* agent type happens on the Add page, not
 * here.
 */
export function AgentDetailView(props: AgentDetailViewProps) {
  const scope = useAgentModelScope();
  const integration = useAgentIntegrationTarget();
  return (
    <AgentDetailViewContent
      key={JSON.stringify([scope, integration?.targetSpaceId, props.agentSlug])}
      {...props}
    />
  );
}

function AgentDetailViewContent({
  orpc,
  agentSlug,
  onBack,
  compactSessionNavigation = false,
  initialSessionId,
  onSessionChange,
  draft,
  onDraftApplied,
  contextNode = null,
  onOpenInSidePanel,
}: AgentDetailViewProps) {
  const queryClient = useQueryClient();
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const availabilityCopy = agentAvailabilityCopy(locale);
  const promptContextCopy = agentPromptContextCopy(locale);
  const reliabilityCopy = agentSessionReliabilityCopy(locale);
  const promptIdentity = useRef<ReturnType<typeof createAgentPromptIdentityTracker> | null>(null);
  if (!promptIdentity.current) promptIdentity.current = createAgentPromptIdentityTracker();
  const agentIntegration = useAgentIntegrationTarget();
  const modelScope = useAgentModelScope();
  const queryScope = JSON.stringify([
    modelScope.host,
    modelScope.workspaceKey,
    modelScope.actorId,
    agentIntegration?.targetSpaceId,
  ]);
  const stagedResourceContexts = useRef<AcpResourceContext[]>([]);
  const handleResourceContextChange = useCallback((contexts: AcpResourceContext[]) => {
    stagedResourceContexts.current = contexts;
  }, []);
  const NoteView = useCallback(
    (props: AcpNoteViewProps) => (
      <AcpNoteView
        {...props}
        block={
          props.block.text === AGENT_PROMPT_CONTEXT_TEXT_FALLBACK_NOTE
            ? { ...props.block, text: promptContextCopy.fallback }
            : props.block
        }
      />
    ),
    [promptContextCopy.fallback],
  );
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    initialSessionId ?? null,
  );
  /**
   * The session a `create`/`setConfigOption` response just confirmed, kept
   * here — not in the query cache — until a real query response contains it.
   * `agentSessions` overlays this onto the server-derived list so the UI
   * reflects a mutation's result immediately without a `setQueryData` write
   * that an unrelated later refetch could then stomp on, or that could stomp
   * on a fresher concurrent refetch itself.
   */
  const [sessionBridge, setSessionBridge] = useState<AgentSessionVO | null>(null);
  const bridgeQueryTime = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Mirrors `sessionBridge` for callbacks that must read its latest value
  // without taking it as a dependency — see `handleMetadataRefresh` below.
  // Depending on `sessionBridge` directly would give that callback a new
  // identity on every bridge update, and since it is passed into
  // `useAgentSession` as `onMetadataRefresh`, that would recreate the
  // `AcpSessionPort` and tear down/reopen the live subscription for no
  // reason other than a bridge write.
  const sessionBridgeRef = useRef(sessionBridge);
  useEffect(() => {
    sessionBridgeRef.current = sessionBridge;
  }, [sessionBridge]);
  /**
   * The subscription's live status for the active session, applied on top of
   * both the query-derived list and the session bridge above. Replaces the
   * previous `setQueryData` patch from `use-agent-session.ts`: a status
   * notification is a UI-only annotation now, not a cache write a refetch
   * could race. Cleared whenever the active session changes, since a status
   * notification is only ever about the session the subscription is open on.
   */
  const [statusOverlay, setStatusOverlay] = useState<AgentSessionStatusUpdate | null>(null);

  const sessionListOptions = useMemo(() => {
    const options = orpc.agents.sessions.listPaged.infiniteOptions({
      input: (pageParam: string | undefined) => ({
        slug: agentSlug,
        limit: AGENT_SESSION_PAGE_SIZE,
        cursor: pageParam,
      }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    });
    return { ...options, queryKey: [...options.queryKey, { agentSessionScope: queryScope }] };
  }, [agentSlug, orpc, queryScope]);
  const sessions = useInfiniteQuery({
    ...sessionListOptions,
    refetchInterval: 4000,
  });
  // A second Ask Agent can name a session that was just created outside this
  // view. Refresh its paged query too, without letting stale rows replace the
  // requested conversation while that read is pending.
  useEffect(() => {
    if (!initialSessionId) return;
    setSelectedSessionId(initialSessionId);
    void queryClient.invalidateQueries({ queryKey: sessionListOptions.queryKey });
  }, [initialSessionId, queryClient, sessionListOptions.queryKey]);
  const connections = useQuery({
    ...orpc.agents.connections.list.queryOptions({ input: { scope: "space" } }),
    queryKey: [
      ...orpc.agents.connections.list.queryOptions({ input: { scope: "space" } }).queryKey,
      { agentSessionScope: queryScope },
    ],
    refetchInterval: 4000,
  });

  /**
   * Both session lists, refreshed together: this view reads the paged one, and
   * the side panel's agent picker reads `sessions.list`. Anything that changes
   * a session's existence or status has to move both, or one surface keeps
   * showing a conversation in a state it left seconds ago.
   */
  const refreshSessionLists = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: sessionListOptions.queryKey }),
        queryClient.invalidateQueries({ queryKey: orpc.agents.sessions.list.queryKey() }),
      ]),
    [orpc, queryClient, sessionListOptions.queryKey],
  );

  const applyStatusOverlay = useCallback(
    (session: AgentSessionVO): AgentSessionVO =>
      statusOverlay &&
      statusOverlay.sessionId === session.id &&
      // A poll that already landed a `lastActivityAt` at least as recent as
      // the overlay is, by definition, at least as fresh — defer to it so a
      // slow-to-retire overlay can never hold a session on a status the
      // server has since moved past.
      session.lastActivityAt <= statusOverlay.lastActivityAt
        ? {
            ...session,
            status: statusOverlay.status,
            lastActivityAt: statusOverlay.lastActivityAt,
            ...(statusOverlay.error ? { error: statusOverlay.error } : {}),
          }
        : session,
    [statusOverlay],
  );

  const agentSessions = useMemo(
    () =>
      overlaySessionBridge(
        [
          ...new Map(
            (sessions.data?.pages.flatMap((page) => page.items) ?? []).map((session) => [
              session.id,
              session,
            ]),
          ).values(),
        ],
        sessionBridge,
      ).map(applyStatusOverlay),
    [sessions.data, sessionBridge, applyStatusOverlay],
  );

  // Retire only after a query result newer than the mutation's snapshot.
  // Session activity timestamps do not advance for every config change.
  useEffect(() => {
    if (!sessionBridge) return;
    const pages = sessions.data?.pages.flatMap((page) => page.items) ?? [];
    const caughtUp = pages.find((item) => item.id === sessionBridge.id);
    if (
      caughtUp &&
      sessions.dataUpdatedAt > bridgeQueryTime.current &&
      caughtUp.lastActivityAt >= sessionBridge.lastActivityAt
    ) {
      setSessionBridge(null);
    }
  }, [sessionBridge, sessions.data, sessions.dataUpdatedAt]);

  // An explicit selection may be below the first page, or absent from a stale
  // page while Ask Agent hands off a newly created session. Resolve that exact
  // conversation before rendering or saving it; never substitute the newest.
  const selectedSessionMissing =
    selectedSessionId !== null &&
    !agentSessions.some((session) => session.id === selectedSessionId);
  useEffect(() => {
    if (
      selectedSessionMissing &&
      sessions.hasNextPage &&
      !sessions.isFetching &&
      !sessions.isFetchNextPageError
    ) {
      void sessions.fetchNextPage();
    }
  }, [
    selectedSessionMissing,
    sessions.fetchNextPage,
    sessions.hasNextPage,
    sessions.isFetching,
    sessions.isFetchNextPageError,
  ]);
  const activeSessionId = useMemo(() => {
    if (selectedSessionMissing) return null;
    return selectedSessionId ?? agentSessions[0]?.id ?? null;
  }, [selectedSessionId, selectedSessionMissing, agentSessions]);
  const active = agentSessions.find((s) => s.id === activeSessionId) ?? null;
  useEffect(() => {
    if (activeSessionId) onSessionChange?.(activeSessionId);
  }, [activeSessionId, onSessionChange]);
  const supervisedPromptBlocked =
    isSupervisedPromptBlocked(active?.reliability) ||
    Boolean(active?.reliability && (sessions.isError || connections.isError));
  const availability = getAgentConnectionAvailability({
    slug: agentSlug,
    transport: active?.transport ?? agentSessions[0]?.transport,
    connections: connections.data,
    pending: connections.isPending,
    error: connections.isError,
  });
  const availabilityRef = useRef(availability);
  availabilityRef.current = availability;
  const assertConnectionAvailable = useCallback(() => {
    if (!availabilityRef.current.canChat) {
      const copy = agentAvailabilityCopy(locale);
      throw new Error(copy[availabilityRef.current.state]);
    }
  }, [locale]);
  const PermissionView = useCallback(
    (props: AcpPermissionViewProps) => (
      <fieldset
        aria-label={props.block.title}
        className="min-w-0 border-0 p-0"
        disabled={!availability.canChat || supervisedPromptBlocked}
      >
        <AcpPermissionView {...props} />
      </fieldset>
    ),
    [availability.canChat, supervisedPromptBlocked],
  );

  // SSR and the first client render both see an empty, stable snapshot
  // (`skipHydration: true`); this is what reads the real one in afterward.
  useEffect(() => {
    if (!useAgentModelListStore.persist.hasHydrated()) {
      void useAgentModelListStore.persist.rehydrate();
    }
  }, []);

  const catalogScope = useMemo(
    () =>
      agentModelCatalogScope(
        modelScope.host,
        modelScope.workspaceKey,
        modelScope.actorId,
        agentSlug,
      ),
    [modelScope, agentSlug],
  );
  const setCatalog = useAgentModelListStore((state) => state.setCatalog);
  const cachedCatalog = useAgentModelListStore((state) => state.getCatalog(catalogScope));
  const lastStatusSeqRef = useRef<number>(-1);
  // The highest metadata-refresh request generation issued so far. Each
  // `onMetadataRefresh` signal starts a new generation; a fetch that resolves
  // after a NEWER generation has already started must not write — the newer
  // signal means something has already superseded whatever that fetch saw.
  const metadataRequestGenerationRef = useRef(0);
  // The scope a request generation was issued under. A workspace/account
  // switch bumps `catalogScope` without necessarily bumping the generation
  // counter on its own, so this is checked independently before any write.
  const metadataRequestScopeRef = useRef(catalogScope);

  // A workspace/account switch changes `catalogScope` while this view can
  // stay mounted (the dashboard root re-renders the provider, not this
  // component). Everything keyed on the OLD scope — the bridge, the status
  // overlay, their fencing refs, and any metadata request already in
  // flight — must drop immediately: carrying any of it across the switch
  // could show one actor's in-flight session state, or write one actor's
  // confirmed catalog, under another actor's scope.
  useEffect(() => {
    setSessionBridge(null);
    setStatusOverlay(null);
    lastStatusSeqRef.current = -1;
    metadataRequestGenerationRef.current += 1;
    metadataRequestScopeRef.current = catalogScope;
  }, [catalogScope]);

  /**
   * Confirmed, live metadata only — never derived from whichever session the
   * user happens to be viewing, and never from a `create` response.
   *
   * Triggered exclusively by `use-agent-session`'s `onMetadataRefresh`
   * signal, which fires only on the subscription's own first-readiness and
   * config-option-update events — never on the plain 4s poll. On that
   * signal, this issues its OWN explicit RPC (not a derivation of the
   * component's current `active`/render state) to fetch this agent's fresh
   * session list, finds the row the signal was about, and — only if that
   * session is still the newest LIVE session for this agent (by
   * `lastActivityAt` among non-terminal rows, folding in the session bridge
   * so a just-created session counts immediately) — writes its `modelOption`
   * to the shared catalog, including an explicit `null` write when the fresh
   * row confirms no model option (a revoked capability must clear a stale
   * cached entry, not leave it standing).
   *
   * Request-generation fenced: a scope switch (handled above) or a NEWER
   * metadata-refresh signal for the same scope bumps the generation before
   * this resolves, and a stale generation's result is discarded rather than
   * written — ordering follows signal arrival, not RPC completion order.
   */
  const handleMetadataRefresh = useCallback(
    (signal: { sessionId: string; seq: number }) => {
      const generation = ++metadataRequestGenerationRef.current;
      const requestScope = catalogScope;
      metadataRequestScopeRef.current = requestScope;
      void orpc.agents.sessions.listPaged
        // `listPaged` sorts by `lastActivityAt` descending (same as the
        // unpaged `list`), so the newest-live session for this agent is
        // always on page 1 regardless of how many older sessions exist below
        // the cap — no need to page through everything. `limit` is capped at
        // 50 server-side (`ListAgentSessionsPagedInputSchema`); passing more
        // would fail input validation.
        .call({ slug: agentSlug, limit: 50 })
        .then((page) => {
          if (
            !mounted.current ||
            metadataRequestGenerationRef.current !== generation ||
            metadataRequestScopeRef.current !== requestScope
          ) {
            return;
          }
          const signaledSession = page.items.find((item) => item.id === signal.sessionId);
          if (
            !signaledSession ||
            !["idle", "busy", "waiting_permission"].includes(signaledSession.status)
          )
            return;
          // "Newest LIVE session for this agent" — not "the session the user
          // happens to have open". A historical, already-ready session the
          // user clicked into in the rail must never be mistaken for the
          // agent's current handshake just because it also satisfies
          // readiness; only the most-recently-active non-terminal session
          // (folding in the bridge, so a session this view just created wins
          // immediately even before the fresh query row's `lastActivityAt`
          // catches up) is allowed to write the catalog.
          const liveCandidates = [
            ...page.items,
            ...(sessionBridgeRef.current ? [sessionBridgeRef.current] : []),
          ].filter((item) => item.status !== "ended" && item.status !== "failed");
          const newestLive = liveCandidates.reduce<AgentSessionVO | null>(
            (newest, item) =>
              !newest || item.lastActivityAt > newest.lastActivityAt ? item : newest,
            null,
          );
          if (!newestLive || newestLive.id !== signaledSession.id) return;
          setSessionBridge(signaledSession);
          setCatalog(
            requestScope,
            signaledSession.modelOption
              ? toAgentModelCatalogEntry(
                  signaledSession.modelOption,
                  signaledSession.lastActivityAt,
                )
              : toAgentModelCatalogTombstone(signaledSession.lastActivityAt),
          );
        })
        .catch(() => {
          // Best-effort refresh: a failed fetch leaves the existing cached
          // catalog (or lack thereof) exactly as it was. The next readiness
          // or config-option signal gets another chance; there is nothing
          // useful to surface to the user over a missed background refresh.
        });
    },
    [agentSlug, catalogScope, orpc, setCatalog],
  );

  const createSession = useMutation({
    ...orpc.agents.sessions.create.mutationOptions(),
    onSuccess: (session: AgentSessionVO) => {
      if (!mounted.current) return;
      // Bridge the response into the rendered list immediately — it already
      // carries the (provisional) `modelOption` from PUL-307's connecting-state
      // cache — rather than waiting on the invalidation below. `agentSessions`,
      // and so `active`, is derived from this bridge plus the two queries, so
      // without it a newly created session falls back to the previous
      // `activeSessionId` (or null) until the refetch lands, and the composer
      // footer shows the PREVIOUS session's model, or none, for that window.
      // The persisted catalog itself is NOT written here — only
      // `handleMetadataRefresh`'s own fresh RPC fetch, triggered by the
      // subscription's first-readiness signal once ACP actually connects, is
      // trusted to confirm it.
      bridgeQueryTime.current = sessions.dataUpdatedAt;
      setSessionBridge(session);
      setSelectedSessionId(session.id);
      void refreshSessionLists();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Could not start a new session.");
    },
  });

  // Automatic continuation must retain the original composer until acceptance.
  // A rejected snapshot read therefore keeps the user's text and files intact.
  const continueSession = useMutation(orpc.agents.sessions.create.mutationOptions());

  const setConfigOption = useMutation({
    ...orpc.agents.sessions.setConfigOption.mutationOptions(),
    mutationFn: (input: ModelConfigSelection) =>
      applyModelConfigSelection(
        (request) => orpc.agents.sessions.setConfigOption.call(request),
        input,
      ),
    onSuccess: (session: AgentSessionVO) => {
      if (!mounted.current) return;
      // Bridge the response into the rendered list immediately for the same
      // reason session creation does. The persisted catalog write still
      // comes only from `handleMetadataRefresh`, driven by this mutation's
      // own `config_option_update` event on the subscription — not from this
      // response directly — so the same newest-live-session fence applies
      // uniformly to every write path instead of this mutation getting a
      // shortcut around it.
      metadataRequestGenerationRef.current += 1;
      bridgeQueryTime.current = sessions.dataUpdatedAt;
      setSessionBridge(session);
      handleMetadataRefresh({ sessionId: session.id, seq: 0 });
      void refreshSessionLists();
    },
    onError: () => {
      // A model may already be confirmed when its dependent level is rejected.
      void refreshSessionLists();
    },
  });

  /**
   * Covers both known-terminal sessions and the stale-cache window where the
   * backend became terminal after the latest list poll. Every send goes
   * through the continuation helper so the prompt RPC's pre-record rejection,
   * rather than a four-second-old status, is authoritative. Pending operations
   * stay keyed by session so switching conversations neither double-sends nor
   * inherits another session's activity, progress baseline, or error.
   */
  const [pendingTurns, setPendingTurns] = useState<Record<string, PendingTurnState>>({});
  const [continuationErrors, setContinuationErrors] = useState<Record<string, string>>({});
  const turnOperationCounter = useRef(0);
  const activePendingTurn = activeSessionId ? pendingTurns[activeSessionId] : undefined;
  const continuing = activePendingTurn !== undefined;
  const visibleSessionId = useRef(activeSessionId);
  visibleSessionId.current = activeSessionId;
  const continuationError = activeSessionId ? (continuationErrors[activeSessionId] ?? null) : null;

  // Transcript, prompting and permission answering are all `@acp-ui/core`, the
  // same interaction core acprouter drives — only the transport below it is
  // busabase's own.
  const handleStatusUpdate = useCallback((update: AgentSessionStatusUpdate) => {
    // Reject a replayed-but-stale status: the subscription resumes from
    // `afterSeq` on every reconnect, so a seq at or below the last one
    // already applied is a redelivery, not new information, and applying it
    // again could stomp a status a newer poll has since reported.
    if (update.seq <= lastStatusSeqRef.current) return;
    lastStatusSeqRef.current = update.seq;
    setStatusOverlay(update);
  }, []);
  const chat = useAgentSession(
    orpc,
    activeSessionId,
    sessionListOptions.queryKey,
    handleStatusUpdate,
    handleMetadataRefresh,
    { supervised: Boolean(active?.reliability) },
  );
  const pendingCommandPresentations = useMemo(
    () =>
      active?.reliability
        ? pendingAgentPromptCommands(
            active.pendingCommands,
            chat.committedCommandIds ?? NO_COMMITTED_COMMANDS,
          )
        : [],
    [active?.pendingCommands, active?.reliability, chat.committedCommandIds],
  );
  const updatesRecovering =
    chat.subscriptionHealth?.state === "recovering" || sessions.isError || connections.isError;
  // Transport downgrade feedback must remain visible after the process section collapses.
  const transcriptBlocks = useMemo(
    () =>
      chat.blocks.map((block) =>
        block.kind === "note" && block.text === AGENT_PROMPT_CONTEXT_TEXT_FALLBACK_NOTE
          ? { ...block, turnId: undefined, stepId: undefined }
          : block,
      ),
    [chat.blocks],
  );
  // A status notification only ever concerns the session the subscription is
  // currently open on. Switching sessions must not let the previous one's
  // last-known status linger and get applied to the newly active row.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the trigger (activeSessionId changing) matters, not a value read in the body.
  useEffect(() => {
    setStatusOverlay(null);
    lastStatusSeqRef.current = -1;
  }, [activeSessionId]);
  const promptActivity = active
    ? active.reliability
      ? {
          active:
            continuing ||
            chat.sending ||
            ["reserved", "running", "waiting"].includes(active.reliability.execution),
          starting: active.reliability.execution === "reserved",
        }
      : getPromptActivityState(active.status, chat.sending || continuing)
    : { active: false, starting: false };
  const currentUserBlockIds = useMemo(
    () =>
      chat.blocks.flatMap((block) =>
        block.kind === "message" && block.role === "user" ? [block.id] : [],
      ),
    [chat.blocks],
  );
  const hasCurrentAgentProgress =
    activePendingTurn === undefined
      ? hasAgentProgressAfterLatestUserMessage(chat.blocks)
      : hasAgentProgressForPendingTurn(chat.blocks, activePendingTurn.previousUserBlockIds);
  const showActivityIndicator =
    active !== null &&
    (promptActivity.active || active.status === "connecting") &&
    !hasCurrentAgentProgress;
  const activityLabel = active
    ? active.status === "busy"
      ? messages.agents.statusBusy
      : active.status === "connecting" && !continuing && !chat.sending
        ? messages.agents.statusConnecting
        : messages.agents.statusStarting
    : "";

  // A prompt response can be lost after the server accepted it (the reported
  // reverse-proxy 504 is exactly that ambiguous outcome). Once the subscribed
  // session says this turn is running, that status is authoritative: retract
  // the stale send error instead of showing "couldn't continue" beside an
  // endless-looking "replying" indicator.
  useEffect(() => {
    if (
      !activeSessionId ||
      (active?.status !== "busy" && active?.status !== "waiting_permission")
    ) {
      return;
    }
    setContinuationErrors((previous) => {
      if (!(activeSessionId in previous)) return previous;
      const next = { ...previous };
      delete next[activeSessionId];
      return next;
    });
  }, [active?.status, activeSessionId]);

  // Folder mode: the folder the workbench is narrowed to, if any.
  const folderScope = useFolderScope();
  // Dismissing a reference belongs to this conversation, never another one.
  const [dismissedContexts, setDismissedContexts] = useState<Record<string, string[]>>({});
  const contextSessionKey = activeSessionId ?? "new";
  const activeContextNode =
    contextNode && !dismissedContexts[contextSessionKey]?.includes(contextNode.id)
      ? contextNode
      : null;
  const dismissContext = () => {
    if (!activeContextNode) return;
    setDismissedContexts((previous) => ({
      ...previous,
      [contextSessionKey]: [...(previous[contextSessionKey] ?? []), activeContextNode.id],
    }));
  };
  const restoreContext = () => {
    if (!contextNode) return;
    setDismissedContexts((previous) => ({
      ...previous,
      [contextSessionKey]: (previous[contextSessionKey] ?? []).filter(
        (id) => id !== contextNode.id,
      ),
    }));
  };

  /**
   * Workspace Skills, offered in the composer's "/" palette alongside whatever
   * commands the connected agent advertises. A flat `nodes.list` query, same
   * precedent as `AppsListView`'s AirApp launcher — no sidebar tree walk, no
   * per-node file hydration (that only happens lazily, per pick, at send time,
   * via the existing `contextReferences` → `resolveAgentContextResources`
   * pipeline `AgentContextChip` already uses for a single page reference).
   */
  const workspaceSkillsQuery = useQuery(
    orpc.nodes.list.queryOptions({ input: { types: ["skill"] } }),
  );
  const workspaceSkills: AcpWorkspaceSkill[] = useMemo(
    () =>
      (workspaceSkillsQuery.data ?? []).map((node) => ({
        nodeId: node.id,
        name: node.name,
        description: node.description ?? "",
      })),
    [workspaceSkillsQuery.data],
  );

  // Skills picked from the palette, same per-conversation keying as
  // `dismissedContexts` — a skill added while drafting a reply to session A
  // must not leak into session B when the user switches the rail selection.
  const [addedSkillsBySession, setAddedSkillsBySession] = useState<
    Record<string, AcpWorkspaceSkill[]>
  >({});
  const addedSkills = addedSkillsBySession[contextSessionKey] ?? [];
  // `AgentContextReferenceInputSchema` caps a prompt at 10 references total;
  // one slot is reserved for `activeContextNode`'s own automatic page
  // reference, which this count doesn't otherwise see.
  const MAX_ADDED_SKILLS = 9;
  const addWorkspaceSkill = (skill: AcpWorkspaceSkill) => {
    setAddedSkillsBySession((previous) => {
      const existing = previous[contextSessionKey] ?? [];
      if (existing.some((added) => added.nodeId === skill.nodeId)) return previous;
      if (existing.length >= MAX_ADDED_SKILLS) return previous;
      return { ...previous, [contextSessionKey]: [...existing, skill] };
    });
  };
  const removeWorkspaceSkill = (nodeId: string) => {
    setAddedSkillsBySession((previous) => {
      const existing = previous[contextSessionKey];
      if (!existing) return previous;
      return {
        ...previous,
        [contextSessionKey]: existing.filter((added) => added.nodeId !== nodeId),
      };
    });
  };

  const [endConfirmOpen, setEndConfirmOpen] = useState(false);

  /**
   * Stop the agent, keep the conversation.
   *
   * Deliberately NOT wired into `AcpSessionPort.end`, which looks like the
   * natural slot and is a trap: `@acp-ui/core`'s `useAcpSession` calls
   * `port.end?.()` from an effect cleanup keyed on the session id, so
   * implementing it would end the previous conversation every time the user
   * clicks another session in the rail, closes the side-panel tab, navigates
   * away, or React StrictMode double-mounts in dev. That slot was written for
   * acprouter's ephemeral sessions; busabase's are durable and user-created,
   * so ending one is an explicit act and this is an explicit button.
   *
   * `selectedSessionId` is left alone on purpose — the user stays on the
   * transcript they just ended, which is the whole promise the dialog makes.
   */
  const endSession = useMutation({
    ...orpc.agents.sessions.close.mutationOptions(),
    onSuccess: () => {
      setEndConfirmOpen(false);
      toast.success(messages.agents.endSessionDone);
      void refreshSessionLists();
    },
    onError: (error: Error) => {
      if (isSessionAlreadyGone(error)) {
        setEndConfirmOpen(false);
        toast.info(messages.agents.endSessionAlreadyEnded);
        void refreshSessionLists();
        return;
      }
      // The router's `fail()` returns the server's own wording, so show it
      // under the headline rather than instead of it.
      toast.error(messages.agents.endSessionFailed, { description: error.message });
    },
  });

  // A confirmation is about ONE conversation. If the selection moves while the
  // dialog is open — a second Ask Agent targeting a different session — retract
  // the question instead of letting "End session" land on another transcript.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the trigger (activeSessionId changing) matters, not a value read in the body.
  useEffect(() => {
    setEndConfirmOpen(false);
  }, [activeSessionId]);

  /**
   * Mirrors the server: the whole agents family sits behind
   * `assertWorkspacePermission("write")`, so offering this to a `read` member
   * could only ever produce a 403. Terminal sessions hide it outright rather
   * than disabling it — there is no process left to release, and a greyed-out
   * control invites the "why can't I?" the label can't answer.
   */
  const permissionLevel = useWorkspacePermissionLevel();
  const canEndSession =
    active !== null &&
    active.status !== "ended" &&
    active.status !== "failed" &&
    hasApiKeyLevel(permissionLevel, "write");

  const send = useCallback(
    (text: string, attachments?: AcpAttachment[], resources?: AcpResourceContext[]) => {
      if (!active) return;
      try {
        assertConnectionAvailable();
        if (isSupervisedPromptBlocked(active.reliability)) {
          throw new Error(reliabilityCopy.readOnlyHistory);
        }
        if (resources?.length) PromptResourceContextListSchema.parse(resources);
      } catch (error) {
        setContinuationErrors((previous) => ({
          ...previous,
          [active.id]: presentCoreError(
            messages,
            locale,
            error,
            messages.agents.continueConversationFailed,
          ),
        }));
        return Promise.reject(error);
      }
      const resourceContext = resources?.length
        ? PromptResourceContextListSchema.parse(resources)
        : undefined;
      // Prompt snapshots are additional context. Preserve the current page
      // unless the user dismissed it, alongside explicit skill invocations.
      // Deduplicate node references within the existing ten-reference limit.
      // In folder mode, the folder itself goes as the work location (see
      // `folder-agent-context`); every other page stays a plain reference.
      const references = [
        ...(activeContextNode
          ? [
              agentContextReferenceKind(activeContextNode, folderScope) === "location"
                ? { nodeId: activeContextNode.id, kind: "location" as const }
                : { nodeId: activeContextNode.id },
            ]
          : []),
        ...addedSkills.map((skill) => ({ nodeId: skill.nodeId, kind: "invocation" as const })),
      ];
      const contextReferences = [
        ...new Map(references.map((reference) => [reference.nodeId, reference])).values(),
      ];
      const commandId = active.reliability
        ? promptIdentity.current?.forAttempt(active.id, {
            text,
            attachments,
            contextReferences,
            resourceContext,
          })
        : undefined;
      let admissionRejected = false;
      let createdSession: AgentSessionVO | null = null;
      const operationId = ++turnOperationCounter.current;
      let operationSessionId = active.id;
      const operationSessionIds = new Set([operationSessionId]);
      setContinuationErrors((previous) => {
        if (!(operationSessionId in previous)) return previous;
        const next = { ...previous };
        delete next[operationSessionId];
        return next;
      });
      setPendingTurns((previous) => ({
        ...previous,
        [operationSessionId]: { operationId, previousUserBlockIds: currentUserBlockIds },
      }));
      return sendOrContinueAgentPrompt(
        {
          createSession: async (slug) => {
            assertConnectionAvailable();
            if (active.reliability) {
              admissionRejected = true;
              throw new Error(reliabilityCopy.readOnlyHistory);
            }
            createdSession = await continueSession.mutateAsync({ slug });
            return createdSession;
          },
          sendPrompt: async (
            sessionId,
            promptText,
            promptAttachments,
            _presentation,
            promptReferences,
            promptResourceContext,
          ) => {
            assertConnectionAvailable();
            const result = await orpc.agents.sessions.prompt.call({
              sessionId,
              text: promptText,
              ...(commandId ? { commandId } : {}),
              ...(promptAttachments && promptAttachments.length > 0
                ? { attachments: [...promptAttachments] }
                : {}),
              ...(promptReferences?.length ? { contextReferences: [...promptReferences] } : {}),
              ...(promptResourceContext?.length
                ? { resourceContext: [...promptResourceContext] }
                : {}),
            });
            if (active.reliability) {
              if (!result.accepted) {
                admissionRejected = true;
                throw new Error(reliabilityCopy.notAccepted);
              }
              if (commandId) promptIdentity.current?.accepted(commandId);
            }
            if (result.accepted && createdSession) {
              bridgeQueryTime.current = sessions.dataUpdatedAt;
              setSessionBridge(createdSession);
              if (visibleSessionId.current === active.id) setSelectedSessionId(sessionId);
            }
            return result.accepted
              ? { accepted: true }
              : {
                  accepted: false,
                  promptRecorded: result.promptRecorded,
                  message: result.message,
                };
          },
          onSessionCreated: async (sessionId) => {
            operationSessionId = sessionId;
            operationSessionIds.add(sessionId);
            setPendingTurns((previous) => {
              return {
                ...previous,
                ...(previous[active.id]?.operationId === operationId
                  ? {
                      [active.id]: { ...previous[active.id], targetSessionId: sessionId },
                    }
                  : {}),
                [sessionId]: { operationId, previousUserBlockIds: [] },
              };
            });
            setContinuationErrors((previous) => {
              if (!(sessionId in previous)) return previous;
              const next = { ...previous };
              delete next[sessionId];
              return next;
            });
          },
        },
        { sessionId: active.id, status: active.status },
        agentSlug,
        text,
        attachments,
        undefined,
        contextReferences,
        resourceContext,
      )
        .then(() => {
          void refreshSessionLists().catch(() => undefined);
          // Mirrors a one-shot slash command: once delivered, picking the same
          // Skill again for the next turn is a deliberate new choice, not an
          // accidental resend. A failed send leaves it in place so retrying
          // doesn't require re-picking it from the palette.
          if (addedSkills.length > 0) {
            setAddedSkillsBySession((previous) => {
              if (!previous[contextSessionKey]?.length) return previous;
              return { ...previous, [contextSessionKey]: [] };
            });
          }
        })
        .catch((error: unknown) => {
          const message = active.reliability
            ? admissionRejected
              ? reliabilityCopy.notAccepted
              : reliabilityCopy.acceptanceUnconfirmed
            : presentCoreError(messages, locale, error, messages.agents.continueConversationFailed);
          setContinuationErrors((previous) => ({
            ...previous,
            [active.id]: message,
          }));
          throw error;
        })
        .finally(() => {
          setPendingTurns((previous) => {
            const next = { ...previous };
            let changed = false;
            for (const sessionId of operationSessionIds) {
              if (next[sessionId]?.operationId !== operationId) continue;
              delete next[sessionId];
              changed = true;
            }
            return changed ? next : previous;
          });
        });
    },
    [
      active,
      activeContextNode,
      addedSkills,
      assertConnectionAvailable,
      agentSlug,
      contextSessionKey,
      continueSession,
      currentUserBlockIds,
      folderScope,
      locale,
      messages,
      orpc,
      refreshSessionLists,
      reliabilityCopy,
      sessions.dataUpdatedAt,
    ],
  );

  const agentName =
    connections.data?.find((connection) => connection.slug === agentSlug)?.agentName ??
    active?.agentName ??
    agentSessions[0]?.agentName ??
    agentSlug;
  const transport = availability.transport;
  const startSession = () => {
    if (availabilityRef.current.canChat) createSession.mutate({ slug: agentSlug });
  };
  const unavailableHint = {
    saved: availabilityCopy.savedHint,
    local: "",
    disconnected: availabilityCopy.disconnectedHint,
    activating: availabilityCopy.activatingHint,
    disconnecting: availabilityCopy.disconnectingHint,
    checking: availabilityCopy.checkingHint,
    unknown: availabilityCopy.unknownHint,
  }[availability.state];

  /**
   * Shown while no confirmed `modelOption` exists yet (startup, or before any
   * session for this agent has ever answered). Built from the id/name/options
   * triple only — never a remembered `currentValue` — because the cache can
   * only ever answer "what choices does this agent generally offer", not
   * "what is THIS session's live selection". Remote startup choices are
   * applied only after the server confirms readiness and validates them.
   */
  const cachedModelPreview = useMemo(
    () =>
      active?.modelOption ||
      active?.thinkingOption ||
      !cachedCatalog ||
      cachedCatalog.configId === null
        ? null
        : {
            id: cachedCatalog.configId,
            name: cachedCatalog.name,
            // Deliberately NOT `cachedCatalog.options[0]?.value`: the cache
            // never recorded which option this session actually had selected
            // (see `AgentModelCatalogEntry`'s doc comment), so inferring one
            // from list order would show a choice nobody confirmed. An empty,
            // unconfirmed placeholder is correct here — `ModelSelectorRow` is
            // rendered `disabled` in this branch regardless (see `disabled`
            // below), so there is no selected-looking affordance to mislead.
            currentValue: "",
            options: cachedCatalog.options,
          },
    [active?.modelOption, active?.thinkingOption, cachedCatalog],
  );
  const displayModelOption = active?.modelOption ?? cachedModelPreview;

  const accessFailure = [sessions.error, connections.error].find(isAgentSessionAccessError);
  if (selectedSessionMissing && !sessions.isPending && !accessFailure) {
    if (!sessions.isError && (sessions.hasNextPage || sessions.isFetching)) {
      return <AgentLoadingState />;
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <AgentQueryErrorState
          error={sessions.error ?? new Error(messages.agents.continueConversationFailed)}
          onRetry={() =>
            void (sessions.isFetchNextPageError ? sessions.fetchNextPage() : sessions.refetch())
          }
          title={messages.agents.loadSessionsFailedTitle}
        />
        <Button className="mx-auto mb-4" onClick={onBack} type="button" variant="ghost">
          <ArrowLeft className="size-4" />
          {messages.agents.backToAgents}
        </Button>
      </div>
    );
  }

  if (sessions.isPending && !sessionBridge) {
    return <AgentLoadingState />;
  }

  if (accessFailure || (sessions.isError && !sessions.data && !sessionBridge)) {
    return (
      <AgentQueryErrorState
        error={accessFailure ?? sessions.error}
        onRetry={() => void sessions.refetch()}
        title={messages.agents.loadSessionsFailedTitle}
      />
    );
  }

  return (
    <>
      {/* A container, not a media query: this view is rendered both full-page
          and inside the side panel, whose configured width the user drags
          between 320 and 760px (and whose flex host can make the content
          narrower). The viewport says nothing useful about either. */}
      <div
        className="@container/agent flex h-full min-h-0 min-w-0 flex-1 overflow-hidden"
        data-testid="agent-detail-view"
      >
        {/* The 256px session rail costs more than it earns once the container is
          narrow. Below @2xl it collapses into the header dropdown instead. A
          side-panel conversation always stays in that compact mode so widening
          the panel cannot turn the page into three columns. */}
        {compactSessionNavigation ? null : (
          <aside className="hidden w-64 shrink-0 flex-col gap-1 border-r p-3 @2xl/agent:flex">
            <Button
              variant="ghost"
              size="sm"
              className="mb-2 min-w-0 shrink-0 justify-start"
              onClick={onBack}
            >
              <ArrowLeft className="size-4" />
              {messages.agents.backToAgents}
            </Button>

            <div className="flex min-w-0 shrink-0 items-center gap-2 px-1 pb-1">
              <Bot className="size-4 shrink-0" />
              <span className="min-w-0 truncate font-medium text-sm">{agentName}</span>
            </div>
            <div className="shrink-0">
              <TransportBadge transport={transport} />
            </div>

            <Button
              variant="outline"
              size="sm"
              className="mt-3 min-w-0 shrink-0"
              disabled={createSession.isPending || !availability.canChat}
              onClick={startSession}
            >
              <MessageSquarePlus className="size-4" />
              <span className="truncate">{messages.agents.newSession}</span>
            </Button>

            <nav
              aria-label={messages.agents.sessionListLabel}
              className="mt-3 flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-y-auto"
            >
              {agentSessions.map((session) => {
                const isActive = session.id === activeSessionId;
                const label = sessionItemLabel(session.createdAt, session.status, locale, messages);
                return (
                  <button
                    type="button"
                    key={session.id}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={label.accessible}
                    data-testid="agent-session-item"
                    onClick={() => setSelectedSessionId(session.id)}
                    title={label.accessible}
                    className={`flex min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent ${
                      isActive ? "bg-accent" : ""
                    }`}
                  >
                    <Check
                      aria-hidden="true"
                      className={`size-3.5 shrink-0 ${isActive ? "opacity-100" : "opacity-0"}`}
                    />
                    <span className="min-w-0 flex-1 truncate">{label.short}</span>
                    <span className="ml-2 shrink-0 text-muted-foreground text-xs">
                      {label.status}
                    </span>
                  </button>
                );
              })}
              {sessions.hasNextPage ? (
                <Button
                  className="mt-1 min-w-0 shrink-0"
                  disabled={sessions.isFetchingNextPage}
                  onClick={() => void sessions.fetchNextPage()}
                  size="sm"
                  variant="ghost"
                >
                  {sessions.isFetchingNextPage ? (
                    <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  ) : (
                    <ChevronDown aria-hidden="true" className="size-3.5" />
                  )}
                  <span className="truncate">
                    {sessions.isFetchingNextPage
                      ? messages.common.loading
                      : messages.search.loadMore}
                  </span>
                </Button>
              ) : null}
            </nav>
          </aside>
        )}

        <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {!availability.canChat ? (
            <div className="shrink-0 border-b bg-muted/40 px-4 py-3" role="status">
              <AgentConnectionStatus state={availability.state} />
              <p className="mt-1 max-w-prose text-muted-foreground text-xs leading-5">
                {unavailableHint}
              </p>
              {availability.state === "unknown" ? (
                <Button
                  className="mt-2 min-h-9"
                  disabled={connections.isFetching}
                  onClick={() => void connections.refetch()}
                  size="sm"
                  variant="outline"
                >
                  {availabilityCopy.retry}
                </Button>
              ) : null}
            </div>
          ) : null}
          {active ? (
            <>
              <header className="flex min-w-0 items-center gap-2 border-b px-4 py-3">
                {/* Everything the hidden rail offers, folded into one control.
                  Only mounted while the rail is gone, so the two can never
                  present the same actions twice. */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      // Icon-only, so it needs a name of its own — without one
                      // this is an unlabelled button to a screen reader, and the
                      // only route to sessions / New session / back at this width.
                      aria-label={messages.agents.agentMenu}
                      className={`-ml-2 h-11 min-w-11 shrink-0 gap-1 px-2 py-1 ${
                        compactSessionNavigation ? "" : "@2xl/agent:hidden"
                      }`}
                      size="sm"
                      title={messages.agents.agentMenu}
                      variant="ghost"
                    >
                      <Bot className="size-4" />
                      <ChevronDown className="size-3 opacity-60" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-60">
                    <DropdownMenuItem className="min-h-11" onSelect={onBack}>
                      <ArrowLeft className="size-4" />
                      {messages.agents.backToAgents}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="min-h-11"
                      disabled={createSession.isPending || !availability.canChat}
                      onSelect={startSession}
                    >
                      <MessageSquarePlus className="size-4" />
                      {messages.agents.newSession}
                    </DropdownMenuItem>
                    {/* The header's ••• menu is hidden at this width, so ending
                      the conversation folds in here rather than disappearing
                      with the rail. */}
                    {canEndSession ? (
                      <DropdownMenuItem
                        className="min-h-11"
                        disabled={endSession.isPending}
                        onSelect={() => setEndConfirmOpen(true)}
                        variant="destructive"
                      >
                        <PowerOff className="size-4" />
                        {messages.agents.endSession}
                      </DropdownMenuItem>
                    ) : null}
                    {agentSessions.length > 0 ? (
                      <>
                        <DropdownMenuSeparator />
                        <div
                          aria-label={messages.agents.sessionListLabel}
                          className="max-h-64 overflow-y-auto"
                          role="group"
                        >
                          {agentSessions.map((session) => {
                            const isActive = session.id === activeSessionId;
                            const label = sessionItemLabel(
                              session.createdAt,
                              session.status,
                              locale,
                              messages,
                            );
                            return (
                              <DropdownMenuItem
                                key={session.id}
                                aria-current={isActive ? "true" : undefined}
                                aria-label={label.accessible}
                                className="min-h-11"
                                data-testid="agent-session-item"
                                onSelect={() => setSelectedSessionId(session.id)}
                                title={label.accessible}
                              >
                                <Check
                                  aria-hidden="true"
                                  className={`size-3.5 shrink-0 ${isActive ? "opacity-100" : "opacity-0"}`}
                                />
                                <span className="min-w-0 flex-1 truncate">{label.short}</span>
                                <span className="shrink-0 text-muted-foreground text-xs">
                                  {label.status}
                                </span>
                              </DropdownMenuItem>
                            );
                          })}
                          {sessions.hasNextPage ? (
                            <DropdownMenuItem
                              className="min-h-11"
                              disabled={sessions.isFetchingNextPage}
                              onSelect={(event) => {
                                event.preventDefault();
                                void sessions.fetchNextPage();
                              }}
                            >
                              {sessions.isFetchingNextPage ? (
                                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                              ) : (
                                <ChevronDown aria-hidden="true" className="size-3.5" />
                              )}
                              {sessions.isFetchingNextPage
                                ? messages.common.loading
                                : messages.search.loadMore}
                            </DropdownMenuItem>
                          ) : null}
                        </div>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>

                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-sm" title={agentName}>
                    {agentName}
                  </span>
                  <AcpSessionMeta
                    className="truncate text-muted-foreground text-xs"
                    title={chat.title}
                  />
                </div>
                {active.transport === "remote-websocket" ? (
                  <AgentSessionInformation orpc={orpc} sessionId={active.id} />
                ) : null}
                {/* Session-scoped actions, at the width where the agent menu
                  above is hidden — the two must never offer the same action
                  twice. `@2xl` is the same breakpoint the rail appears at. */}
                {!compactSessionNavigation && canEndSession ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        aria-label={messages.agents.sessionActions}
                        className="hidden size-11 shrink-0 text-muted-foreground @2xl/agent:inline-flex"
                        size="icon-sm"
                        title={messages.agents.sessionActions}
                        type="button"
                        variant="ghost"
                      >
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        className="min-h-11"
                        disabled={endSession.isPending}
                        onSelect={() => setEndConfirmOpen(true)}
                        variant="destructive"
                      >
                        <PowerOff className="size-4" />
                        {messages.agents.endSession}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
                {onOpenInSidePanel ? (
                  <Button
                    aria-label={availabilityCopy.sidePanel}
                    className="size-11 shrink-0 text-muted-foreground"
                    onClick={() => onOpenInSidePanel(active.id, agentName)}
                    size="icon-sm"
                    title={availabilityCopy.sidePanel}
                    type="button"
                    variant="ghost"
                  >
                    <PanelRight className="size-4" />
                  </Button>
                ) : null}
              </header>

              {active.reliability ? (
                <AgentSessionReliabilityStatus
                  reliability={active.reliability}
                  recoverySnapshot={active.recoverySnapshot}
                  updatesRecovering={updatesRecovering}
                  onCheck={() => {
                    void refreshSessionLists().catch(() => undefined);
                  }}
                />
              ) : null}

              {!active.reliability && active.error && shouldRenderAgentMessage(active.error) ? (
                <p
                  role="alert"
                  className="min-w-0 break-words border-b bg-destructive/10 px-4 py-2 text-destructive text-sm"
                >
                  {presentCoreError(
                    messages,
                    locale,
                    new Error(active.error),
                    messages.agents.continueConversationFailed,
                  )}
                </p>
              ) : null}

              {continuationError && shouldRenderAgentMessage(continuationError) ? (
                <p
                  role="alert"
                  className="min-w-0 break-words border-b bg-destructive/10 px-4 py-2 text-destructive text-sm"
                >
                  {continuationError}
                </p>
              ) : null}

              <AcpConversation
                onAnswerInput={
                  availability.canChat && !supervisedPromptBlocked ? chat.answerInput : undefined
                }
                resolveResource={async (resource) => {
                  if (!activeSessionId) throw new Error("Select a conversation first.");
                  return orpc.agents.sessions.resolveResource.call({
                    sessionId: activeSessionId,
                    resource,
                  });
                }}
                labels={{
                  ...agentFidelityLabels(locale),
                  permissionAnswered: messages.agents.permissionAnswered,
                  permissionTimeout: (count) => fmt(messages.agents.permissionTimeout, { count }),
                  permissionTimingOut: messages.agents.permissionTimingOut,
                  toolStatuses: {
                    "approval-requested": messages.agents.toolStatusApprovalRequested,
                    "approval-responded": messages.agents.toolStatusApprovalResponded,
                    "input-available": messages.agents.toolStatusRunning,
                    "input-streaming": messages.agents.toolStatusPending,
                    "output-available": messages.agents.toolStatusCompleted,
                    "output-denied": messages.agents.toolStatusDenied,
                    "output-error": messages.agents.toolStatusError,
                  },
                  tools: {
                    explored: (count) =>
                      fmt(messages.agents.toolsExplored, {
                        count,
                        plural: count === 1 ? "" : "s",
                      }),
                    searched: (count) =>
                      fmt(messages.agents.toolsSearched, {
                        count,
                        plural: count === 1 ? "" : "es",
                      }),
                    edited: (count) =>
                      fmt(messages.agents.toolsEdited, {
                        count,
                        plural: count === 1 ? "" : "s",
                      }),
                    ran: (count) =>
                      fmt(messages.agents.toolsRan, {
                        count,
                        plural: count === 1 ? "" : "s",
                      }),
                    usedTools: (count) =>
                      fmt(messages.agents.toolsUsed, {
                        count,
                        plural: count === 1 ? "" : "s",
                      }),
                  },
                  reasoning: {
                    thinking: messages.agents.thinking,
                    brief: messages.agents.briefReasoning,
                    duration: (seconds) =>
                      fmt(messages.agents.reasoningDuration, { count: seconds }),
                  },
                }}
                slots={{
                  Message: BusabaseAgentMessageView,
                  Permission: PermissionView,
                  Note: NoteView,
                }}
                blocks={transcriptBlocks}
                className="min-h-0 min-w-0 flex-1"
                streaming={promptActivity.active}
                activity={
                  showActivityIndicator ? (
                    <AgentActivityIndicator label={activityLabel} />
                  ) : undefined
                }
                onAnswerPermission={(block, optionId) => {
                  if (availabilityRef.current.canChat && !supervisedPromptBlocked)
                    void chat.answerPermission(block, optionId);
                }}
                emptyTitle={
                  active.reliability
                    ? active.reliability.execution === "unknown"
                      ? reliabilityCopy.unknown
                      : active.reliability.synchronization === "gap"
                        ? reliabilityCopy.gap
                        : updatesRecovering || active.reliability.synchronization !== "synced"
                          ? reliabilityCopy.recovering
                          : active.reliability.connection !== "connected"
                            ? reliabilityCopy[active.reliability.connection]
                            : reliabilityCopy[active.reliability.execution]
                    : active.status === "failed"
                      ? messages.agents.statusFailed
                      : active.status === "ended"
                        ? messages.agents.statusEnded
                        : messages.agents.conversationConnectedTitle
                }
                emptyDescription={
                  active.reliability && (supervisedPromptBlocked || updatesRecovering)
                    ? reliabilityCopy.readOnlyHistory
                    : messages.agents.conversationConnectedBody
                }
              />

              {pendingCommandPresentations.length ? (
                <div className="max-h-48 shrink-0 overflow-y-auto px-4 py-2">
                  <PendingAgentPromptPresentations commands={pendingCommandPresentations} />
                </div>
              ) : null}

              <AcpComposer
                key={active.id}
                renderAttachment={renderAgentAttachment}
                hasAdditionalContent={activeContextNode !== null || addedSkills.length > 0}
                onResourceContextChange={handleResourceContextChange}
                validateResourceContext={(contexts) =>
                  PromptResourceContextListSchema.safeParse(contexts).success
                }
                decodePaste={(clipboardData) => {
                  if (!agentIntegration?.edition) return undefined;
                  if (
                    agentIntegration.edition === "cloud" &&
                    agentIntegration.targetSpaceId?.startsWith("tnl_")
                  )
                    return undefined;
                  const context = decodeAgentPromptClipboard(
                    clipboardData.getData(AGENT_PROMPT_CLIPBOARD_MIME),
                    clipboardData.getData("text/plain"),
                    {
                      origin: window.location.origin,
                      edition: agentIntegration.edition,
                      ...(agentIntegration.edition === "cloud"
                        ? { spaceId: agentIntegration.targetSpaceId }
                        : {}),
                    },
                    crypto.randomUUID(),
                  );
                  return context &&
                    PromptResourceContextListSchema.safeParse([
                      ...stagedResourceContexts.current,
                      context,
                    ]).success
                    ? [context]
                    : undefined;
                }}
                labels={{
                  attachFile: messages.agents.attachFile,
                  removeAttachment: messages.agents.removeAttachment,
                  submitPrompt: messages.agents.submitPrompt,
                  stopPrompt: messages.agents.stopPrompt,
                  fileTooLarge: (limit) => fmt(messages.agents.fileTooLarge, { limit }),
                  tooManyFiles: (count) => fmt(messages.agents.tooManyFiles, { count }),
                  attachmentFailed: messages.agents.attachmentFailed,
                  addMenuTitle: messages.agents.addMenuTitle,
                  uploadFilesMenuItem: messages.agents.uploadFilesMenuItem,
                  chooseSkillMenuItem: messages.agents.chooseSkillMenuItem,
                  inspectContext: promptContextCopy.inspect,
                  removeContext: messages.agents.contextChipRemove,
                  contextContent: messages.agents.contextSnapshot,
                }}
                addContextAction={
                  contextNode
                    ? {
                        label: messages.agents.contextRestore,
                        added: activeContextNode !== null,
                        onSelect: restoreContext,
                      }
                    : undefined
                }
                className="min-w-0 shrink-0 p-3"
                // A handoff can replace the session while the previous composer is
                // still mounted. Only its intended session can consume this draft.
                draft={initialSessionId && active.id !== initialSessionId ? null : draft}
                onDraftApplied={onDraftApplied}
                disabled={
                  !availability.canChat ||
                  supervisedPromptBlocked ||
                  isComposerDisabled(
                    active.status,
                    promptActivity.active,
                    setConfigOption.isPending,
                  )
                }
                headerControls={
                  activeContextNode || addedSkills.length > 0 ? (
                    <>
                      {activeContextNode ? (
                        <AgentContextChip
                          hint={
                            agentContextReferenceKind(activeContextNode, folderScope) === "location"
                              ? fillFolderModeCopy(
                                  (folderModeMessages[locale] ?? folderModeMessages.en)
                                    .agentContextHint,
                                  { name: activeContextNode.name },
                                )
                              : undefined
                          }
                          node={activeContextNode}
                          onDismiss={dismissContext}
                        />
                      ) : null}
                      {addedSkills.map((skill) => (
                        <WorkspaceSkillChip
                          key={skill.nodeId}
                          onDismiss={() => removeWorkspaceSkill(skill.nodeId)}
                          skill={skill}
                        />
                      ))}
                    </>
                  ) : undefined
                }
                modelControls={
                  displayModelOption || active.thinkingOption || chat.usage ? (
                    <ModelSelectorRow
                      key={active.id}
                      modelOption={displayModelOption}
                      thinkingOption={active.thinkingOption}
                      thinkingLabel={messages.agents.thinkingLevel}
                      contextUsage={chat.usage}
                      disabled={
                        !availability.canChat ||
                        supervisedPromptBlocked ||
                        !active ||
                        isModelSelectorDisabled(
                          active.status,
                          active.transport,
                          setConfigOption.isPending,
                        )
                      }
                      error={
                        setConfigOption.error &&
                        setConfigOption.variables?.sessionId === active.id &&
                        !(
                          setConfigOption.variables?.configId === active.modeOption?.id &&
                          (setConfigOption.variables?.source ?? "config") ===
                            active.modeOption?.source
                        )
                          ? presentCoreError(
                              messages,
                              locale,
                              setConfigOption.error,
                              messages.agents.continueConversationFailed,
                            )
                          : undefined
                      }
                      onChange={(value, thinkingValue) =>
                        availabilityRef.current.canChat &&
                        displayModelOption &&
                        setConfigOption.mutate({
                          sessionId: active.id,
                          configId: displayModelOption.id,
                          value,
                          ...(thinkingValue !== undefined ? { thinkingValue } : {}),
                        })
                      }
                      onThinkingChange={(value) =>
                        availabilityRef.current.canChat &&
                        active.thinkingOption &&
                        setConfigOption.mutate({
                          sessionId: active.id,
                          configId: active.thinkingOption.id,
                          value,
                        })
                      }
                    />
                  ) : null
                }
                permissionControls={
                  active.modeOption ? (
                    <ModeSelectorRow
                      key={`mode:${active.id}`}
                      modeOption={active.modeOption}
                      modeLabel={messages.agents.mode}
                      disabled={
                        !availability.canChat ||
                        supervisedPromptBlocked ||
                        active.status !== "idle" ||
                        setConfigOption.isPending
                      }
                      error={
                        setConfigOption.error &&
                        setConfigOption.variables?.sessionId === active.id &&
                        setConfigOption.variables?.configId === active.modeOption.id &&
                        (setConfigOption.variables?.source ?? "config") === active.modeOption.source
                          ? presentCoreError(
                              messages,
                              locale,
                              setConfigOption.error,
                              messages.agents.continueConversationFailed,
                            )
                          : undefined
                      }
                      onChange={(value) => {
                        if (!availabilityRef.current.canChat || !active.modeOption) return;
                        setConfigOption.mutate({
                          sessionId: active.id,
                          configId: active.modeOption.id,
                          value,
                          source: active.modeOption.source,
                        });
                      }}
                    />
                  ) : null
                }
                onSend={send}
                placeholder={
                  !availability.canChat
                    ? availabilityCopy[availability.state]
                    : active.status === "waiting_permission"
                      ? messages.agents.composerWaitingPlaceholder
                      : fmt(messages.agents.composerDefaultPlaceholder, { name: agentName })
                }
                // Available through `starting` too: the backend can cancel a
                // prompt waiting for ACP readiness without ending the durable
                // conversation, so every active composer state has a real Stop.
                onStop={
                  activePendingTurn?.targetSessionId
                    ? () => {
                        void orpc.agents.sessions.cancel
                          .call({ sessionId: activePendingTurn.targetSessionId as string })
                          .catch((error: unknown) => {
                            toast.error(
                              presentCoreError(
                                messages,
                                locale,
                                error,
                                messages.agents.continueConversationFailed,
                              ),
                            );
                          });
                      }
                    : chat.cancel
                }
                sending={promptActivity.active}
                availableCommands={chat.availableCommands}
                onWorkspaceSkillSelected={addWorkspaceSkill}
                workspaceSkills={workspaceSkills}
              />
            </>
          ) : (
            <div className="flex min-w-0 flex-1 items-center justify-center p-8 text-center">
              <div className="max-w-sm">
                <Bot className="mx-auto size-8 text-muted-foreground" />
                <h3 className="mt-3 font-medium">{messages.agents.noSessionsTitle}</h3>
                <p className="mt-1 text-muted-foreground text-sm">
                  {fmt(messages.agents.noSessionsBody, { name: agentName })}
                </p>
                <Button
                  className="mt-3"
                  disabled={createSession.isPending || !availability.canChat}
                  onClick={startSession}
                >
                  <MessageSquarePlus className="size-4" />
                  {messages.agents.newSession}
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Outside the `@container/agent` div on purpose: `container-type`
          applies layout containment, which makes that element the containing
          block for `position: fixed` descendants — the dialog would then be
          pinned to (and clipped by) the agent panel instead of the viewport. */}
      <ConfirmActionDialog
        body={
          active
            ? fmt(
                active.status === "busy" || active.status === "waiting_permission"
                  ? messages.agents.endSessionBusyBody
                  : messages.agents.endSessionBody,
                { name: agentName },
              )
            : ""
        }
        confirmLabel={messages.agents.endSession}
        onCancel={() => setEndConfirmOpen(false)}
        onConfirm={() => {
          if (active) endSession.mutate({ sessionId: active.id });
        }}
        open={endConfirmOpen && active !== null}
        pending={endSession.isPending}
        title={messages.agents.endSessionTitle}
      />
    </>
  );
}

/**
 * "You have this node open — I'll mention it."
 *
 * Rendered as the shared composer's `headerControls`, inside the same bordered
 * `InputGroup` as the textarea — the composer is shared with acprouter
 * (`@acp-ui/web`), which has no notion of a workspace node, so the node content
 * stays here while `AcpContextChip` supplies the shared chip and removal control.
 *
 * Removable, and says what it does before it does it — the alternative (silently
 * appending a line to what someone wrote) is the kind of helpfulness people
 * discover only by reading their own message back in a transcript.
 */
function AgentContextChip({
  node,
  hint,
  onDismiss,
}: {
  node: LoadedNode;
  /** Replaces the generic hint — folder mode says the agent will work here. */
  hint?: string;
  onDismiss: () => void;
}) {
  const messages = useCoreI18n();
  const label = hint ?? messages.agents.contextChipHint;
  return (
    <div
      aria-label={label}
      className="inline-flex min-w-0 max-w-full items-center text-xs"
      role="group"
      title={label}
    >
      <AcpContextChip
        onRemove={onDismiss}
        removeLabel={messages.agents.contextChipRemove}
        title={node.name}
      >
        <span className="flex size-4 shrink-0 items-center justify-center overflow-hidden">
          <NodeAvatar node={node} />
        </span>
        <span className="min-w-0 max-w-40 truncate font-medium">{node.name}</span>
      </AcpContextChip>
    </div>
  );
}

/**
 * A Skill picked from the composer's "/" palette, shown the same way as
 * `AgentContextChip` so the user sees — and can undo — everything about to be
 * sent beyond their own typed text. Distinct wording and icon: this one tells
 * the agent to follow the Skill, not merely to treat it as reading material.
 */
function WorkspaceSkillChip({
  skill,
  onDismiss,
}: {
  skill: AcpWorkspaceSkill;
  onDismiss: () => void;
}) {
  const messages = useCoreI18n();
  return (
    <div
      aria-label={messages.agents.skillChipHint}
      className="inline-flex min-w-0 max-w-full items-center text-xs"
      role="group"
      title={messages.agents.skillChipHint}
    >
      <AcpContextChip
        onRemove={onDismiss}
        removeLabel={messages.agents.skillChipRemove}
        title={skill.name}
      >
        <Wand2 className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 max-w-40 truncate font-medium">{skill.name}</span>
      </AcpContextChip>
    </div>
  );
}

/**
 * The same view, rendered inside the side panel.
 *
 * Deliberately not a second implementation: `AgentDetailView` adapts to its
 * container, so a 420px panel gets the header dropdown and a full page gets
 * the session rail, from one component. "Back" closes the tab rather than
 * navigating — inside a panel, backing out of an agent is dismissing it.
 */
export function AgentChatSidePanelTab({ orpc, payload }: SidePanelTabProps) {
  const { agentSlug, sessionId, draft } = payload as AgentChatTabPayload;
  const scope = useAgentModelScope();
  const contextScope = JSON.stringify([scope.workspaceKey, scope.actorId]);
  const currentNode = useCurrentNodeStore((state) =>
    state.scopeKey === contextScope ? state.node : null,
  );
  // Folder mode: with nothing open in the main area, the folder is the context.
  const folderScope = useFolderScope();
  const contextNode = useMemo(
    () => agentContextNodeWithFolderFallback(currentNode, folderScope),
    [currentNode, folderScope],
  );
  const onDraftApplied = useCallback(
    (id: string) => consumeAgentChatDraft(agentSlug, id),
    [agentSlug],
  );
  const panelScopeKey = knownNodeCacheScope(scope.workspaceKey, scope.actorId);
  const onSessionChange = useCallback(
    (nextSessionId: string) => {
      const store = useSidePanelStore.getState();
      if (store.scopeKey !== panelScopeKey) return;
      const tab = store.tabs.find((item) => item.id === agentChatTabId(agentSlug));
      if (!tab) return;
      const current = tab.payload as AgentChatTabPayload;
      if (current.sessionId === nextSessionId) return;
      store.updateTabPayload(tab.id, { ...current, sessionId: nextSessionId });
    },
    [agentSlug, panelScopeKey],
  );
  return (
    <AgentDetailView
      agentSlug={agentSlug}
      compactSessionNavigation
      contextNode={contextNode}
      draft={draft ?? null}
      initialSessionId={sessionId}
      onBack={() => useSidePanelStore.getState().closeTab(agentChatTabId(agentSlug))}
      onDraftApplied={onDraftApplied}
      onSessionChange={onSessionChange}
      orpc={orpc}
    />
  );
}
