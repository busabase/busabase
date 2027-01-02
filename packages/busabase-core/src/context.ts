// NOTE: intentionally no `server-only` guard. This module is pulled into the
// drizzle schema import graph (via `db/space-column.ts`), and drizzle-kit's
// config loader cannot resolve the `server-only` throw. It is node-only
// (AsyncLocalStorage) and only ever imported by server code + the schema.

import { AsyncLocalStorage } from "node:async_hooks";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { PlaybookIntegrationsSnapshot } from "busabase-contract/contract/playbook-schemas";
import type { BusabaseSourceChannel, UserRefVO } from "busabase-contract/types";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { type DemoUseCase, normalizeDemoUseCase } from "./demo/use-case";
import type { ComputerAgentsHost } from "./domains/agents/logic/computer-agents";
import type { AirAppEnginePlanLock } from "./domains/airapp/utils/engine-plan-gate";
import type { AirAppSiteHost } from "./domains/airapp/utils/site-host";
import type { BusabaseEmbedRecordScope } from "./domains/embed-links/utils/record-scope";

export type { AirAppEnginePlanLock } from "./domains/airapp/utils/engine-plan-gate";
export type {
  AirAppSiteDeployInput,
  AirAppSiteHost,
  AirAppSiteRecord,
} from "./domains/airapp/utils/site-host";
export type { BusabaseEmbedRecordScope } from "./domains/embed-links/utils/record-scope";

/**
 * Request-scoped Busabase execution context.
 *
 * busabase-core is single-tenant by construction (a module-singleton `db`, no
 * `spaceId` on any table, a hard-coded local actor). To let a multi-tenant host
 * (Busabase Cloud) reuse the SAME logic without rewriting ~100 function
 * signatures, we thread `{ db, actorId, spaceId }` through an
 * `AsyncLocalStorage`:
 *
 * - `db`       — the host's own drizzle client, so busabase_* tables live in the
 *                host's Postgres (one DB, one migration story). When absent,
 *                `getDb()` falls back to busabase-core's local singleton.
 * - `actorId`  — the authenticated user id, used to attribute commits / change
 *                requests / comments / audit events. Falls back to the input's
 *                value (which itself defaults to a local sentinel).
 * - `spaceId`  — the active workspace; every row is tagged with it and every
 *                entry-point query is filtered by it. Falls back to
 *                `LOCAL_SPACE_ID` for the open-source single-tenant app.
 *
 * `apps/busabase` (open source) never sets a context, so all getters return their
 * local-mode defaults and behavior is unchanged.
 */

/** Loose drizzle type so each host's differently-typed client is assignable. */
export type BusabaseDatabase = PgDatabase<any, any, any>;

/**
 * Demo use-case selector carried by `?demo=…`. Defined once in `demo/use-case.ts`
 * (the single source of truth for the runtime list + this type); re-exported here
 * for the many `busabase-core/context` importers.
 */
export type { DemoUseCase };

/** Locale of the demo dataset the stateless demo serves. */
export type DemoLocale = "en" | "zh-CN";

export type { BusabaseSourceChannel } from "busabase-contract/types";

export interface BusabaseSourceProvenance {
  owner?: {
    id?: string | null;
    name?: string | null;
    email?: string | null;
    image?: string | null;
  };
  apiKey?: {
    id?: string | null;
    name?: string | null;
  };
  channel?: BusabaseSourceChannel | string | null;
  /**
   * The playbook the caller declared it was following (`x-busabase-playbook`),
   * ALREADY validated and labelled by the server (see
   * `domains/playbooks/logic/playbook-attribution.ts`). Never set from caller
   * input directly.
   */
  playbook?: BusabasePlaybookProvenance | null;
  /**
   * The agent client the caller named (`x-busabase-agent`), ALREADY normalized
   * by the server (`normalizeAgentClient`). Self-reported: a label, not identity.
   */
  agent?: BusabaseAgentProvenance | null;
}

/** Stored shape of a normalized agent client (`sourceMeta.provenance.agent`). */
export interface BusabaseAgentProvenance {
  id: string;
  name: string;
}

/** Stored shape of a validated playbook declaration (`sourceMeta.provenance.playbook`). */
export interface BusabasePlaybookProvenance {
  kind: "skill" | "prompt";
  nodeId: string;
  key: string | null;
  nodeType: string;
  nodeSlug: string;
  /** Server-derived: the skill's name, or the prompt's label (English fallback). */
  label: string;
}

/** What a write is about to add to a space, for the host's plan limits. */
export interface BusabaseCreationCounts {
  nodes?: number;
  records?: number;
}

/**
 * What a host answers when core asks whether a write fits the space's plan.
 *
 * Counting then writing is not safe on its own: concurrent writes all count before any
 * of them commits, so a parallel client walks straight through the limit. `guard` is how
 * the host closes that gap. It runs `write` while holding whatever serializes this
 * space's creations, and checks again inside, so each write counts the ones before it.
 */
export interface BusabaseCreationLimit {
  /** Refuse without writing, to fail before anything is persisted. Throws on refusal. */
  check(added: BusabaseCreationCounts): Promise<void>;
  /** Check, then `write`, with no other creation in this space between the two. */
  guard<T>(added: BusabaseCreationCounts, write: () => Promise<T>): Promise<T>;
}

export interface BusabaseEmbedActorState {
  active: boolean;
  isSpaceManager: boolean;
  restrictedVisibility: boolean;
  /** The creator's groups, for the same reason their own node grants apply. */
  actorTeamIds?: readonly string[];
}

export interface BusabaseInboxPerformanceMetric {
  name: "change_requests.inbox_snapshot";
  durationMs: number;
  responseBytes: number;
  candidateRows: number;
  visibleRows: number;
  pageRows: number;
  managerPath: boolean;
}

export interface BusabaseFilePreviewPerformanceMetric {
  name: "file_preview.prepare";
  provider: "builtin" | "previewfile";
  outcome: "builtin" | "ready" | "unavailable";
  reason?: string;
  durationMs: number;
  cache: "hit" | "miss" | "none";
  sizeBucket: "unknown" | "0-1mb" | "1-10mb" | "10-50mb" | "50-500mb" | "over-500mb";
  visitorKind: "member" | "embed";
  upstreamStatusClass?: "2xx" | "4xx" | "5xx" | "network";
}

export interface BusabaseSearchRequestMetric {
  name: "search.request.completed";
  outcome?: "success" | "failed" | "timeout" | "canceled";
  durationMs: number;
  mode: "quick" | "full";
  surface: "quick" | "advanced" | "api";
  resultCount: number;
  emptyPage: boolean;
  hasMore: boolean;
  offset: number;
  sourceCount: number;
}

export interface BusabaseSearchInteractionMetric {
  name: "search.interaction";
  durationMs: number;
  event: "result_click" | "quick_to_advanced" | "results_shown";
  sessionId: string;
  surface: "quick" | "advanced";
  position?: number;
  resultKind?: "record" | "change_request" | "base" | "file" | "node";
  resultCount?: number;
  hasMore?: boolean;
}

export type BusabasePerformanceMetric =
  | BusabaseInboxPerformanceMetric
  | BusabaseFilePreviewPerformanceMetric
  | BusabaseSearchRequestMetric
  | BusabaseSearchInteractionMetric;

export interface FilePreviewRuntimeConfig {
  provider: "builtin" | "previewfile";
  apiKey?: string;
  baseUrl: string;
  maxFileSizeBytes: number;
  sessionTtlMinutes: number;
  credentialSource: "environment" | "vault" | "none";
  vaultEncryptionConfigured: boolean | null;
  configurationError?: string;
}

/**
 * One notification-worthy thing that just happened in a space, as handed to a
 * host's `onNotificationEvent`. Carries ids only — the host resolves who should
 * hear about it (node subscribers, Change Request participants, the submitter)
 * through busabase-core's `logic/node-subscriptions.ts` resolvers, so recipient
 * policy lives in one place and this payload stays cheap to build on every
 * write.
 *
 * `actorId` is always the resolved actor who caused the event (never notified
 * about their own action). `nodeId` is the node the event belongs to for
 * subscription purposes; for a pending node_create it is the PARENT the node
 * would be created under (the node does not exist yet).
 */
export type BusabaseTaskNotice =
  /** It is their turn. */
  | "assigned"
  /** Their group was asked: whoever takes it first has it. */
  | "offered"
  | "asked"
  | "answered"
  | "reopened"
  | "draft_ready"
  /** Something moved; nothing to do. */
  | "message"
  | "mentioned"
  | "due_changed"
  | "edited"
  | "handed_over"
  /** Somebody (`actorId`) took what nobody had. */
  | "taken"
  /** Whoever had it left the space (`actorId`), so it is theirs again. */
  | "returned"
  /** What was made for it did not go through its review: whoever has it is not done yet. */
  | "sent_back"
  /** Whoever asked for it left the space (`actorId`): theirs to follow up now. */
  | "taken_over"
  /** The same, for whoever has it: somebody else follows it up. */
  | "requester_left"
  /** Limited to its two people, so whoever had joined is not in it any more. */
  | "limited"
  /** Somebody (`actorId`) is in it from now on, or no longer. Asks nothing of anybody. */
  | "joined"
  | "left"
  | "cancelled"
  | "done"
  /** Reminders. */
  | "due"
  | "overdue"
  /** The day is here and nobody has taken it: for whoever asked. */
  | "due_unassigned";

/** What a notice about a task needs to say it all, so that the email is enough. */
export interface BusabaseTaskNoticeItem {
  id: string;
  title: string;
  dueDate: string | null;
  /** The first day, when it takes several. */
  startDate: string | null;
  requesterId: string;
  assigneeId: string | null;
  /** Whose answer it waits for. */
  waitingOnId: string | null;
  /** Only the two people in it and space managers can see it. */
  involved: boolean;
  brief: { why?: string | null; materials?: string | null; doneWhen?: string | null };
}

export type BusabaseNotificationEvent =
  | {
      /**
       * Something about one task, or about several asked for in one go. Whoever
       * is named may see all of them; the host only checks they are still members.
       */
      kind: "task.notice";
      spaceId: string;
      what: BusabaseTaskNotice;
      tasks: BusabaseTaskNoticeItem[];
      groupTitle: string | null;
      recipientIds: string[];
      /** What somebody wrote along with it, in their own words. */
      body: string | null;
      /** The agent it was done through, if any. */
      via: string | null;
      /** Name of the group that was asked, with `offered`. */
      team: string | null;
      /** Who had it until now, with `handed_over`: they can stop. */
      hadItId: string | null;
      /** Dashboard-relative path to the task, or to the list for several. */
      path: string;
      /** Null for a reminder. */
      actorId: string | null;
    }
  | {
      kind: "comment.replied";
      spaceId: string;
      nodeId: string;
      commentId: string;
      discussionId: string;
      path: string | null;
      body: string;
      via: string | null;
      /** Who gets their answer: the person who opened the discussion, or asked the author in it. */
      answeredIds: string[];
      actorId: string;
    }
  | {
      kind: "comment.mentioned";
      spaceId: string;
      /** The node the comment is about; a record's Base, a change request's target. */
      nodeId: string;
      commentId: string;
      /** The comment that opened the discussion: one notice per discussion at a time. */
      discussionId: string;
      /** Dashboard-relative path to the comment, or null when it has no page. */
      path: string | null;
      body: string;
      /** The agent the author wrote through, if any. */
      via: string | null;
      mentionedIds: string[];
      actorId: string;
    }
  | {
      kind: "change_request.pending_review";
      spaceId: string;
      changeRequestId: string;
      nodeId: string | null;
      baseId: string | null;
      /** Asked for this one, and then only they are told. Absent: everybody who follows the content. */
      reviewerIds?: string[];
      actorId: string;
    }
  | {
      kind: "change_request.commented";
      spaceId: string;
      changeRequestId: string;
      commentId: string;
      /** People this comment mentions. They hear about it as `comment.mentioned` instead. */
      mentionedIds: string[];
      actorId: string;
    }
  | {
      kind: "change_request.reviewed";
      spaceId: string;
      changeRequestId: string;
      verdict: "approved" | "rejected";
      /** People its words mention. They hear about it as `comment.mentioned` instead. */
      mentionedIds: string[];
      actorId: string;
    }
  | {
      kind: "change_request.revised";
      spaceId: string;
      changeRequestId: string;
      actorId: string;
    }
  | {
      kind: "change_request.resolved";
      spaceId: string;
      changeRequestId: string;
      status: "merged" | "rejected";
      submittedBy: string;
      /**
       * False for a merge that never waited on a human — a write-access edit,
       * `autoMerge`, a structural auto-merge, or a direct write recorded as a
       * merged CR. Those are announced as `node.changed` instead.
       */
      wasHumanReviewed: boolean;
      actorId: string;
    }
  | {
      kind: "node.changed";
      spaceId: string;
      nodeId: string;
      changeRequestId: string | null;
      /** Who asked for it in a task: that task tells them, so this does not. */
      askedBy: string | null;
      actorId: string;
    }
  | {
      kind: "workflow_run.approval_needed";
      spaceId: string;
      runId: string;
      workflowNodeId: string;
      stepLabel: string;
      /** Member emails the step names (lower-case); empty when it names nobody. */
      approvers: string[];
      startedBy: string;
      /** Who is at the keyboard, or null when the scheduler moved the run. */
      actorId: string | null;
    }
  | {
      kind: "workflow_run.failed";
      spaceId: string;
      runId: string;
      workflowNodeId: string;
      error: string;
      startedBy: string;
      /** Who is at the keyboard, or null when the scheduler moved the run. */
      actorId: string | null;
    }
  | {
      /**
       * An Agent step's agent asked before using one of its tools (or asked a
       * question) and the step lets a person answer. The conversation belongs
       * to the person the run acts as, who answers it in the Agents panel.
       */
      kind: "workflow_run.agent_needs_input";
      spaceId: string;
      runId: string;
      workflowNodeId: string;
      stepLabel: string;
      /** The conversation to answer in. */
      agentSessionId: string;
      /** What the agent asked, in its own words. */
      question: string;
      startedBy: string;
      /** Who is at the keyboard, or null when the scheduler moved the run. */
      actorId: string | null;
    };

/** See {@link BusabaseContext.integrations}. */
export interface BusabaseIntegrationsHost {
  list: () => Promise<PlaybookIntegrationsSnapshot>;
}

/** A group of people in a space, as the host knows it. */
export interface BusabaseTeam {
  id: string;
  name: string;
  memberIds: readonly string[];
}

/** One thing that waits for the caller and that only the host knows about. */
export interface BusabaseHostWaitingItem {
  kind: string;
  id: string;
  what: string;
  /** Who is behind it. */
  from: UserRefVO | null;
  text: string | null;
  place: string | null;
  since: Date;
  /** The moment it runs out. Which day that is, is for the reader's clock to say. */
  endsAt?: Date | null;
  /** Comes before what can wait: due today or before, or somebody is stuck already. */
  urgent?: boolean;
  /** Path in the workspace, or null when `url` is all there is. */
  href: string | null;
  /** Set only when it does not open inside this space. */
  url?: string | null;
  agentMay: string;
  askFirst: string;
}

/** One read per kind, under a name for the log: one that fails must not hide the others. */
export type BusabaseHostWaitingReads = Record<string, () => Promise<BusabaseHostWaitingItem[]>>;

/**
 * What a host with accounts and several spaces adds to "what needs me?"
 * (`domains/waiting`). Core knows one space and what is in it; who may join, who
 * asked for access, which other spaces the caller is in and where they open is
 * the host's. Unset (open source, Desktop): one space, and nothing to add.
 */
export interface BusabaseWaitingHost {
  /** This space, for the reader who sees several at once. */
  space(): Promise<{ id: string; name: string }>;
  /** What in this space the caller has to decide about or to put right. */
  here: BusabaseHostWaitingReads;
  /** What is theirs and in no space, such as an invitation or a key that runs out. */
  own: BusabaseHostWaitingReads;
  /** The other spaces this caller, with this credential, may read. */
  otherSpaces(): Promise<{ id: string; name: string }[]>;
  /** Run a read inside one of them, as the same person with what they may see there. */
  runIn<T>(spaceId: string, read: () => Promise<T>): Promise<T>;
}

/** The task a write is made for (`x-busabase-task`), validated by the server. */
export interface BusabaseTaskContext {
  id: string;
  /**
   * Whose yes the write needs before it counts: set when an agent made it, null
   * when the person did it with their own hands.
   */
  heldFor: string | null;
}

export interface BusabaseContext {
  db?: BusabaseDatabase;
  /** See {@link BusabaseTaskContext}. Set by `withDeclaredTask` only. */
  task?: BusabaseTaskContext;
  actorId?: string;
  spaceId?: string;
  /**
   * Host-provided source attribution for writes in this request. Open source
   * leaves this unset; cloud uses it to stamp ChangeRequests/AuditEvents with
   * the owner user, API key name, and write channel.
   */
  sourceProvenance?: BusabaseSourceProvenance;
  /**
   * The credential is bound to one space, which today means it belongs to a
   * published site and acts for that site's visitors. What is the person's own,
   * such as what waits for them, must stay out of its reach.
   */
  spaceBoundCredential?: boolean;
  /**
   * User-scoped Vault values exposed to the current request/runtime.
   *
   * This is intentionally context-scoped rather than written to the host
   * process.env: Busabase Cloud is a shared Node process, so per-user secrets
   * must only be exposed to the request / hosted execution they belong to.
   */
  vaultRuntimeEnv?: Record<string, string>;
  /**
   * Lazy alternative to `vaultRuntimeEnv` for hosts where reading the Vault
   * costs a query (and an audit row) per request. Called at most once per
   * context, and only by code that actually consumes Vault values (see
   * `readContextVaultRuntimeEnv`). An eager `vaultRuntimeEnv` wins when both
   * are set.
   */
  loadVaultRuntimeEnv?: () => Promise<Record<string, string>>;
  /**
   * For callers that must name the Vault values they need (Cloud: an API key,
   * which also covers MCP and the CLI). When set, a remote AirApp run resolves
   * only the names its `airapp.json` declares, through this loader, and never
   * the whole runtime slice; no declared names means no values. The host
   * applies its own per-name access checks, throttling and auditing.
   */
  loadNamedVaultRuntimeEnv?: (names: readonly string[]) => Promise<Record<string, string>>;
  /** Server-only Drive preview configuration. The API key must never cross a contract boundary. */
  filePreview?: FilePreviewRuntimeConfig;
  resolveUsers?: (userIds: string[]) => Promise<Map<string, UserRefVO>>;
  /**
   * The people who can be PICKED for a `member` field — the space's member
   * roster, in display order.
   *
   * Host-provided for the same reason `resolveUsers` is: workspace membership
   * lives in the host (Cloud's `members` + `users` tables), and this package is
   * the single-space engine with no member table of its own. Left unset by the
   * local/OSS host and by anonymous public access, where `resolveMemberRoster`
   * falls back to the local operator identities.
   *
   * Distinct from `resolveUsers`, which answers "who is THIS id" for ids already
   * present in the data. This one answers "who may I name", which is a
   * membership question the data cannot answer.
   */
  listMembers?: () => Promise<UserRefVO[]>;
  /**
   * The groups each of these people is in, for checks about someone OTHER than
   * the caller ("can Ben open this?"). `actorTeamIds` answers it for the caller.
   * A host that has groups must set it wherever it sets `listMembers`.
   */
  listTeamIdsByActor?: (
    actorIds: readonly string[],
  ) => Promise<ReadonlyMap<string, readonly string[]>>;
  /**
   * The groups of this space, for asking one of them to do something. A host that
   * leaves it unset (open source, Desktop) has no groups; `resolveTeams` and
   * `listTeamIdsByActor` belong with it.
   */
  listTeams?: () => Promise<BusabaseTeam[]>;
  /** See {@link BusabaseWaitingHost}. */
  waiting?: BusabaseWaitingHost;
  /**
   * Host hook: the integrations (Linear, Notion, a mailbox, any remote MCP
   * server) this request's caller can see, the ready-made providers, and where
   * a person connects one. Playbooks use it to put matching integrations next
   * to the skills a search finds, and to check a skill's declared
   * `metadata.integrations` before the agent starts it.
   *
   * Host-provided because the integration tables, their visibility rules
   * (personal only for a credential not bound to one space, space ones only for
   * members) and the provider catalog all live in the host. It must read the
   * database and catalog only — never call a provider. Busabase Cloud sets it on
   * the dashboard RPC and the API-key `/api/v1` (CLI, MCP) contexts. Open
   * source and Desktop leave it unset, and unset means "this host has no
   * Integrations": playbooks then say a requirement cannot be checked here,
   * never that it is connected or missing.
   */
  integrations?: BusabaseIntegrationsHost;
  /**
   * Host hook: the caller's own computers and the agents on them. Host-provided
   * because accepting a computer's connection, across replicas, and issuing
   * what its agents may read with are the host's. Busabase Cloud sets it on the
   * dashboard RPC and the API-key contexts; unset means computers cannot be
   * connected here (open source and Desktop start agents on this machine).
   */
  computerAgents?: ComputerAgentsHost;
  /**
   * Host-owned validation for the creator credential behind a public Embed
   * Link. Cloud checks account, membership, API-key, and workspace ACL state;
   * local mode leaves this unset and keeps its single-user defaults.
   */
  resolveEmbedActorState?: (input: {
    actorId: string;
    spaceId: string;
    apiKeyId: string;
  }) => Promise<BusabaseEmbedActorState>;
  /**
   * Origin the host wants baked into the capability URLs it hands out
   * (`https://<workspace host>` on Cloud, the loopback dev server on Desktop).
   *
   * Injected rather than read from `NEXT_PUBLIC_APP_URL` inside the shared
   * logic: each host already owns a resolved app URL, and the two disagree on
   * what an absent env var should mean. A shared default would silently be one
   * host's — which is exactly how Cloud links could come out pointing at
   * Desktop's loopback port.
   */
  embedOrigin?: string;
  /**
   * Origin for canonical node URLs (`/dashboard/<spaceId>/<type>/<slug>`) the
   * server hands back, e.g. a public Form's `share.publicUrl`.
   *
   * Separate from `embedOrigin` because Cloud may set that to a workspace
   * subdomain, where a `/dashboard/<spaceId>/…` path does not resolve — only
   * the app origin redirects it to the canonical workspace address. Hosts whose
   * request origin already serves that path (the open-source host) leave this
   * unset and `embedOrigin` is used instead.
   */
  nodeWebOrigin?: string;
  /** Exact node one Embed Link authorizes; never a workspace-wide grant. */
  embedTargetNodeId?: string;
  /** Restricts a record-detail capability's RPC calls to its exact target. */
  embedRecordScope?: BusabaseEmbedRecordScope;
  /**
   * Display name injected by the single-user open-source host. Cloud must not
   * set this; it resolves registered users through `resolveUsers`.
   */
  localUserName?: string | null;
  /** When true, the request is served by the stateless demo router (no DB). */
  isDemo?: boolean;
  /**
   * Raw `?demo` value selecting which slice of the shared seed to serve; only set
   * when `isDemo`. Stored verbatim (the openlib resolver doesn't know busabase's
   * use-cases) and validated into a `DemoUseCase` by `getContextDemoUseCase()`.
   */
  demoUseCase?: string | null;
  /** Which language the demo dataset is served in; only set when `isDemo`. */
  demoLocale?: DemoLocale;
  /**
   * Host hook: invoked (best-effort, AFTER the write committed, errors
   * swallowed by the caller) for every notification-worthy event — see
   * `BusabaseNotificationEvent`. Busabase Cloud registers it to resolve node
   * subscribers / Change Request participants and persist (capped, coalesced)
   * inbox notifications with email. The open-source host leaves it undefined —
   * its reviewers get the ephemeral desktop Notification via the live SSE
   * event instead (see `publishChangeRequestPendingReview` in
   * `logic/live-events.ts`).
   */
  onNotificationEvent?: (event: BusabaseNotificationEvent) => void | Promise<void>;
  /** Host-owned, best-effort performance sink. Values contain no tenant ids or payload data. */
  onPerformanceMetric?: (metric: BusabasePerformanceMetric) => void | Promise<void>;
  /**
   * Host hook: which AirApp engines the current space's PLAN leaves out, and
   * what the plan that unlocks them is called.
   *
   * Capability (`domains/airapp/logic/engine-availability.ts`) decides which
   * engines exist on this deployment; this decides whether this space may use
   * one. They are separate on purpose — an engine that runs on infrastructure
   * the host pays for (a provisioned remote machine) is something a hosted
   * deployment sells, which is a business rule, not a configuration fact.
   *
   * Busabase Cloud sets it on every context that can start a run (the
   * dashboard's `/api/rpc/core` and the API-key `/api/v1` workbench) and
   * resolves the space's current plan lazily, only when a run asks. Open
   * source, Desktop and self-hosted hosts leave it unset, and unset means no
   * gate: what is configured is what is offered, unchanged.
   */
  resolveAirAppEngineLock?: () => Promise<AirAppEnginePlanLock | null>;
  /**
   * Host hook: the plan's limit on how many nodes and records a space may hold.
   *
   * Busabase Cloud rations both by plan. Open source, Desktop and self-hosted hosts
   * leave it unset, and unset means no limit. Seeding never asks: a space's own
   * built-in nodes are not something its owner chose to create.
   */
  creationLimit?: BusabaseCreationLimit;
  /**
   * Host hook: where this deployment publishes `site` AirApps.
   *
   * Core decides everything that is about the app (who may act, which files, which
   * version); the host owns the provider and the records. A host that leaves
   * this unset (open source, Desktop) has no `site` engine at all, rather than a
   * disabled one, because no configuration could give it one.
   */
  airAppSiteHost?: AirAppSiteHost;
  /**
   * Host-computed "the current actor is a space owner/admin" signal. Managers
   * short-circuit every node-ACL check to full (`manage`) access. Left unset
   * by the open-source single-user host — an ABSENT value means "treat as
   * manager" (no auth = no restriction, unchanged local behavior); a cloud
   * host must always set it explicitly (true or false). This is the
   * auth-agnostic seam: busabase-core never reads any members/role table,
   * the host resolves the role and injects one boolean.
   */
  isSpaceManager?: boolean;
  /**
   * Host-computed workspace permission baseline. Cloud maps owner/admin to
   * manage, member to changeRequest, and viewer to read. Missing means manage
   * for backward-compatible open-source/local execution.
   */
  permissionLevel?: ApiKeyPermissionLevel;
  /**
   * This request came through a surface for agents (`/api/v1`, MCP) on a host
   * with no API keys to tell it so. Cloud sets `sourceProvenance.apiKey` instead.
   */
  agentSurface?: boolean;
  /**
   * Optional credential ceiling, independent from the human workspace
   * baseline. A node grant may raise a member above their workspace baseline,
   * but never above this API-key level.
   */
  credentialPermissionCeiling?: ApiKeyPermissionLevel;
  /**
   * When true, `permissionLevel` is a scoped credential ceiling, not merely
   * the actor's workspace-role baseline. Node principal grants may expose a
   * hidden node, but must not elevate this request above the credential.
   */
  permissionLevelIsCeiling?: boolean;
  /**
   * Host-computed "this space's default content visibility is restricted"
   * signal (`spaces.nodeVisibilityMode === "restricted"` on busabase-cloud).
   * When true, nodes with NO explicit visibility anywhere in their ancestor
   * chain (`effectiveVisibility` NULL) are hidden from non-managers like
   * `private` ones, instead of the open-mode default of member-visible.
   * Unset = open (the open-source and legacy default).
   */
  restrictedVisibility?: boolean;
  /**
   * Host-computed ids of the groups the actor is CURRENTLY in, in this space.
   * A node grant with `principalType: "team"` applies to the actor only when its
   * `principalId` is in this list, so a host that leaves it unset grants nothing
   * through groups. Like the two signals above, membership is the host's to
   * resolve: busabase-core reads no group table.
   */
  actorTeamIds?: readonly string[];
  /**
   * Host hook: names of the given groups, limited to the ones that exist in this
   * space. An id missing from the result is not a group here, which is how a
   * grant to an unknown or foreign group is refused. Unset (open source, Desktop)
   * means the host has no groups at all.
   */
  resolveTeams?: (teamIds: string[]) => Promise<Map<string, string>>;
  /**
   * Who is making this request, as a *kind* rather than a set of booleans.
   *
   * ABSENT means "a member-ish caller" — the historical behaviour every host
   * and test relies on today (open source injects no auth at all).
   *
   * `"anonymous"` is the deliberate opt-in for a public-link request, including
   * one accompanying a signed-in user's session. It is not "a member with fewer
   * permissions": it hard-downgrades every ACL signal below, regardless of what
   * else the host put in the context. That inversion is the point — the
   * dangerous default (`isSpaceManager` absent ⇒ manager) can no longer be
   * reached from an anonymous request even if a future transport forgets to
   * pass the other flags.
   *
   * Set it via `runWithAnonymousContext`, never by hand.
   */
  visitorKind?: "member" | "anonymous" | "embed";
  /**
   * Server-verified session identity accompanying a public-share request.
   * This proves only that a Form's sign-in requirement is satisfied. It does
   * not replace the anonymous actor, grant workspace access, or apply to Embed
   * Links. Hosts must never derive it from a client-supplied flag or user id.
   */
  publicSessionUserId?: string;
  /**
   * Node ids this anonymous request has proven the SHARE PASSWORD for.
   *
   * A password-protected public link is invisible to an anonymous visitor until
   * the node's id shows up here (see `buildNodeVisibilityCondition` and
   * `getPublicScopeOf`). The host is responsible for deciding what counts as
   * proof — busabase-cloud verifies a signed unlock cookie — and hands the
   * resulting ids in per request; the core never trusts a client-supplied list.
   *
   * Meaningless for a member: a space member reaches a node through the node
   * ACL, and a link password has never gated members (they aren't using the
   * link). Only the anonymous branches read it.
   */
  unlockedShareNodeIds?: readonly string[];
}

/** Tenant id used by the single-tenant open-source app and as a safe default. */
export const LOCAL_SPACE_ID = "local";

// Instrumentation and RPC routes can evaluate this module in separate Next
// bundles while sharing the same process-global supervisor/driver. They must
// share the storage instance as well; its values remain async-request scoped.
const contextGlobals = globalThis as typeof globalThis & {
  __busabaseRequestContextStorage?: AsyncLocalStorage<BusabaseContext>;
};
if (!contextGlobals.__busabaseRequestContextStorage) {
  contextGlobals.__busabaseRequestContextStorage = new AsyncLocalStorage<BusabaseContext>();
}
const storage = contextGlobals.__busabaseRequestContextStorage;

const LOCAL_OPERATOR_IDS = new Set(["local-admin", "local-user"]);

/**
 * The local identities offered as a `member` roster when no host provides one.
 * A subset of `LOCAL_USER_LABELS`: the HUMAN local roles, in the order a picker
 * should list them.
 *
 * Two deliberate exclusions:
 * - `agent` / bare `producer` are actor identities that show up in `created_by`,
 *   not people you assign work to.
 * - `local-user` is the SAME operator as `local-admin` (both are in
 *   `LOCAL_OPERATOR_IDS`, so both render as the configured local user name) — one
 *   person must appear once in a picker. Listing both showed "Kelly" twice with
 *   nothing to tell them apart. Resolving an existing `local-user` VALUE is
 *   unaffected; that goes through `resolveUserRefs`, which still knows it.
 */
const LOCAL_ROSTER_IDS = ["local-admin", "local-editor", "local-producer", "local-viewer"];

const LOCAL_USER_LABELS: Record<string, Omit<UserRefVO, "id">> = {
  "local-admin": {
    name: "Local Admin",
    email: null,
    image: null,
    role: "owner",
  },
  "local-editor": {
    name: "Local Editor",
    email: null,
    image: null,
    role: "editor",
  },
  "local-producer": {
    name: "Local Producer",
    email: null,
    image: null,
    role: "producer",
  },
  "local-user": {
    name: "Local User",
    email: null,
    image: null,
    role: "owner",
  },
  "local-viewer": {
    name: "Local Viewer",
    email: null,
    image: null,
    role: "viewer",
  },
  agent: {
    name: "Agent",
    email: null,
    image: null,
    role: "agent",
  },
  producer: {
    name: "Producer",
    email: null,
    image: null,
    role: "producer",
  },
};

const getOpenSourceLocalUserLabel = (id: string, localUserName?: string | null) => {
  const label = LOCAL_USER_LABELS[id];
  if (!label) {
    return null;
  }
  if (!LOCAL_OPERATOR_IDS.has(id)) {
    return label;
  }
  const displayName = localUserName?.trim();
  return {
    ...label,
    name: displayName || label.name,
  };
};

/** Run `fn` with the given Busabase context bound for its entire async subtree. */
export function runWithBusabaseContext<T>(ctx: BusabaseContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(ctx, fn);
}

/** Keep the caller's identity and ACL while binding search reads to one transaction. */
export function runWithSearchDatabase<T>(db: BusabaseDatabase, fn: () => Promise<T>): Promise<T> {
  return storage.run({ ...storage.getStore(), db }, fn);
}

/** Actor id recorded for requests that arrived without a signed-in user. */
export const ANONYMOUS_ACTOR_ID = "anonymous";

/**
 * Run `fn` with public-share authority, independent of session identity.
 *
 * This is the only supported way to serve an unauthenticated request, and it
 * exists so the downgrade cannot be forgotten: the caller supplies only the
 * request-shaped fields, while `visitorKind` — and with it the hard `false` for
 * manager/restricted-visibility (see `getContextIsSpaceManager`) — is pinned
 * here and cannot be overridden by the caller.
 *
 * The resulting context has no member authority: writes attribute to
 * `ANONYMOUS_ACTOR_ID`, and every node-ACL check runs as a non-manager against
 * a restricted-visibility space.
 */
export function runWithAnonymousContext<T>(
  ctx: Omit<BusabaseContext, "visitorKind" | "isSpaceManager" | "restrictedVisibility" | "actorId">,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(
    {
      ...ctx,
      actorId: ANONYMOUS_ACTOR_ID,
      visitorKind: "anonymous",
      isSpaceManager: false,
      restrictedVisibility: true,
    },
    fn,
  );
}

/**
 * Run `fn` as a MEMBER — a signed-in session, or an API key (whose ceiling
 * rides along as `credentialPermissionCeiling`; see the field's own doc
 * comment for why a read-only key issued to an admin still sees what that
 * admin can see, and is capped only on what it can DO).
 *
 * Unlike `runWithAnonymousContext` / `runWithEmbedContext`, a member's ACL
 * signals are not pinned here — they are host-resolved from the actor's real
 * workspace role and supplied by the caller. What this factory pins is
 * `visitorKind`: it is never set, so a member request can never carry the
 * anonymous downgrade by accident. Its value is a single named, documented
 * construction point for the caller kind that today's twelve call sites hand-
 * assemble independently.
 */
export function runWithMemberContext<T>(
  ctx: Omit<BusabaseContext, "visitorKind">,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(ctx, fn);
}

/**
 * Run `fn` as an EMBED visitor — an anonymous holder of an Embed Link (an
 * AirApp embed, or a generic node embed).
 *
 * Distinct from `runWithAnonymousContext` ("guest"): a guest's authority
 * comes from the NODE being explicitly publicly shared; an embed visitor's
 * authority comes from possessing the LINK, and the context carries the exact
 * node that link authorizes.
 *
 * `actorId` is supplied by the caller and is deliberately the link's
 * CREATOR, not an anonymous sentinel — kept for attribution and for their
 * own node-principal grants, never for privilege
 * LEVEL, which is why the two pins below cannot be overridden by the caller:
 *
 * - `isSpaceManager: false` — the creator is typically an owner/admin, and a
 *   manager short-circuits every node-ACL check to full access; without this
 *   pin every private node in the Space would be listed and readable through
 *   the link. This was PR #5948's bug (there, for the AirApp bridge only).
 * - `credentialPermissionCeiling: "read"` — the capability is a read-only
 *   credential, so no node-principal grant can raise this request above
 *   `read` even where the creator personally holds `manage`.
 *
 * Both are needed: the ceiling alone still leaves the manager bypass in the
 * visibility SQL, and `isSpaceManager: false` alone still lets an explicit
 * `manage` grant through.
 *
 * - `visitorKind: "embed"` — pinned for the same reason the other two are, and
 *   it is deliberately its OWN kind rather than `"anonymous"`.
 *
 *   `"anonymous"` is the guest kind, and `buildNodeVisibilityCondition` /
 *   `getEffectiveNodeLevel` answer it with "only nodes carrying a live public
 *   share." An Embed Link's target usually carries none — its authority is the
 *   link — so labelling an embed request anonymous silently 404s the very node
 *   the link points at. What an embed DOES need from a public kind is the
 *   default-deny procedure surface (`comments.*`, `dump.*`, `vault.*` and the
 *   other space-scoped-only procedures consult no node ACL at all), which
 *   `publicSurfaceGuard` gives it through `EMBED_READ_ALLOWLIST`.
 *
 *   Leaving the kind to the caller meant an embed request's authority depended
 *   on which transport built the context: the RPC capability route passed
 *   `"anonymous"` (taking the guest visibility branch with it), while the
 *   server-rendered `resolveEmbedLink` path passed nothing at all.
 */
export function runWithEmbedContext<T>(
  ctx: Omit<BusabaseContext, "isSpaceManager" | "credentialPermissionCeiling" | "visitorKind">,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(
    {
      ...ctx,
      isSpaceManager: false,
      credentialPermissionCeiling: "read",
      visitorKind: "embed",
    },
    fn,
  );
}

/**
 * Run `fn` as the OSS single-user host — the LOCAL kind.
 *
 * Unlike every other kind, "sets nothing" is a valid, deliberate configuration
 * here: `apps/busabase` has no auth to resolve, so the permissive
 * absent-value defaults (see `BusabaseContext`'s per-signal docs) ARE the
 * intended behaviour — full local access, no restriction. That is exactly why
 * this kind is worth naming: as long as "sets nothing" stays a valid,
 * meaningful configuration, absence can never be made a compile error (the
 * property every other kind gets once raw construction is unreachable) —
 * naming it is what turns "a transport forgot to pick a kind" into "a
 * transport explicitly chose local," which is the whole point.
 *
 * `aclOverride` exists for exactly one case: the Local ↔ Cloud Tunnel relay,
 * where a Cloud-issued API-key ceiling forwarded into the local host must
 * still apply (`resolveRelayPermissionContext`). A direct local call passes
 * nothing here and keeps the permissive local default.
 */
export function runWithLocalContext<T>(
  ctx: Pick<
    BusabaseContext,
    | "vaultRuntimeEnv"
    | "loadVaultRuntimeEnv"
    | "localUserName"
    | "embedOrigin"
    | "filePreview"
    | "agentSurface"
  > & {
    aclOverride?: Pick<
      BusabaseContext,
      "isSpaceManager" | "permissionLevel" | "permissionLevelIsCeiling"
    >;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const { aclOverride, ...rest } = ctx;
  return storage.run({ ...rest, ...aclOverride }, fn);
}

/** The injected host db for the current request, or undefined in local mode. */
export function getContextDb(): BusabaseDatabase | undefined {
  return storage.getStore()?.db;
}

/** Active space id for the current request (defaults to the local tenant). */
export function getContextSpaceId(): string {
  return storage.getStore()?.spaceId ?? LOCAL_SPACE_ID;
}

/** Resolved server-only Drive preview configuration for this request. */
export function getContextFilePreviewConfig(): FilePreviewRuntimeConfig {
  return (
    storage.getStore()?.filePreview ?? {
      provider: "builtin",
      baseUrl: "https://previewfile.dev",
      maxFileSizeBytes: 50 * 1024 * 1024,
      sessionTtlMinutes: 60,
      credentialSource: "none",
      vaultEncryptionConfigured: null,
    }
  );
}

/**
 * Resolve the acting user id: the context actor wins (cloud), otherwise the
 * caller-supplied value (open-source inputs carry their own local defaults).
 */
export function resolveActorId(inputActorId: string): string {
  return storage.getStore()?.actorId ?? inputActorId;
}

/**
 * The host-authenticated actor id, or undefined in open-source local mode.
 * Used as a mode detector by node-ACL write paths: creator auto-grants only
 * make sense when a real multi-tenant host resolved a real user.
 */
export function getContextComputerAgents(): ComputerAgentsHost | undefined {
  return storage.getStore()?.computerAgents;
}

export function getContextActorId(): string | undefined {
  return storage.getStore()?.actorId;
}

export function getContextSourceProvenance(): BusabaseSourceProvenance | undefined {
  return storage.getStore()?.sourceProvenance;
}

/**
 * Re-enter the CURRENT context with a validated playbook added to its source
 * provenance, so every change request / audit row `fn` writes records it via
 * `withContextSourceMeta`. Extends whatever kind of context is active (member,
 * local…) rather than constructing a new one; outside any context it is a
 * no-op. `extra` lets a host with no provenance of its own (the open-source
 * local host) name the channel alongside the playbook.
 */
export function runWithContextPlaybook<T>(
  playbook: BusabasePlaybookProvenance,
  fn: () => Promise<T>,
  extra?: Pick<BusabaseSourceProvenance, "channel">,
): Promise<T> {
  const store = storage.getStore();
  if (!store) return fn();
  const current = store.sourceProvenance;
  const sourceProvenance: BusabaseSourceProvenance = current
    ? { ...current, playbook }
    : { ...(extra?.channel ? { channel: extra.channel } : {}), playbook };
  return storage.run({ ...store, sourceProvenance }, fn);
}

/**
 * Re-enter the CURRENT context with a normalized agent client added to its
 * source provenance — the `x-busabase-agent` twin of `runWithContextPlaybook`,
 * with the same no-context and `extra.channel` rules.
 */
export function runWithContextAgent<T>(
  agent: BusabaseAgentProvenance,
  fn: () => Promise<T>,
  extra?: Pick<BusabaseSourceProvenance, "channel">,
): Promise<T> {
  const store = storage.getStore();
  if (!store) return fn();
  const current = store.sourceProvenance;
  const sourceProvenance: BusabaseSourceProvenance = current
    ? { ...current, agent }
    : { ...(extra?.channel ? { channel: extra.channel } : {}), agent };
  return storage.run({ ...store, sourceProvenance }, fn);
}

/**
 * Re-enter the CURRENT context as work on a task. Every change request created
 * inside is stamped with it (`busabase_change_requests.task_id` / `held_for`).
 */
export function runWithContextTask<T>(
  task: BusabaseTaskContext | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const store = storage.getStore();
  return storage.run({ ...store, task }, fn);
}

/** The task this request works on, if it named one. */
export function getContextTask(): BusabaseTaskContext | undefined {
  return storage.getStore()?.task;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function withContextSourceMeta(
  sourceMeta: Record<string, unknown> = {},
): Record<string, unknown> {
  const provenance = getContextSourceProvenance();
  if (!provenance) return sourceMeta;

  const explicitProvenance = isRecord(sourceMeta.provenance) ? sourceMeta.provenance : {};
  const contextProvenance = provenance as Record<string, unknown>;
  const owner = isRecord(contextProvenance.owner)
    ? contextProvenance.owner
    : isRecord(explicitProvenance.owner)
      ? explicitProvenance.owner
      : undefined;
  const apiKey = isRecord(contextProvenance.apiKey)
    ? contextProvenance.apiKey
    : isRecord(explicitProvenance.apiKey)
      ? explicitProvenance.apiKey
      : undefined;
  const mergedProvenance = {
    ...explicitProvenance,
    ...contextProvenance,
  };
  if (owner) mergedProvenance.owner = owner;
  else delete mergedProvenance.owner;
  if (apiKey) mergedProvenance.apiKey = apiKey;
  else delete mergedProvenance.apiKey;
  // A playbook is only ever the server-validated one from the context — never
  // one carried in by an explicit sourceMeta.
  if (isRecord(contextProvenance.playbook)) mergedProvenance.playbook = contextProvenance.playbook;
  else delete mergedProvenance.playbook;
  // Same for the agent client: only the server-normalized one from the context.
  if (isRecord(contextProvenance.agent)) mergedProvenance.agent = contextProvenance.agent;
  else delete mergedProvenance.agent;

  return {
    ...sourceMeta,
    provenance: mergedProvenance,
  };
}

/**
 * User-scoped Vault runtime values for the current hosted/request execution,
 * as eagerly provided by the host (the open-source app does).
 *
 * Throws when the host supplied only a lazy `loadVaultRuntimeEnv` (Busabase
 * Cloud): a synchronous read cannot run the loader, and silently returning
 * `{}` there would hide a missing secret. Use
 * {@link readContextVaultRuntimeEnv} instead, which works on every host.
 */
export function getContextVaultRuntimeEnv(): Record<string, string> {
  const store = storage.getStore();
  if (store?.vaultRuntimeEnv) return store.vaultRuntimeEnv;
  if (store?.loadVaultRuntimeEnv) {
    throw new Error(
      "Vault values are loaded lazily on this host; use `await readContextVaultRuntimeEnv()` instead of getContextVaultRuntimeEnv()/getContextVaultRuntimeValue().",
    );
  }
  return {};
}

// Keyed by the loader itself: contexts are often re-entered as shallow copies
// (`{ ...store, db }`), which keep the same loader and so share one read.
const vaultRuntimeLoads = new WeakMap<
  () => Promise<Record<string, string>>,
  Promise<Record<string, string>>
>();

/**
 * Vault runtime values for the current execution, reading them on first use
 * when the host supplied a lazy `loadVaultRuntimeEnv`. A failed read is not
 * cached, so a retry in the same request reads again.
 */
export async function readContextVaultRuntimeEnv(): Promise<Record<string, string>> {
  const store = storage.getStore();
  if (store?.vaultRuntimeEnv) return store.vaultRuntimeEnv;
  const load = store?.loadVaultRuntimeEnv;
  if (!load) return {};
  let pending = vaultRuntimeLoads.get(load);
  if (!pending) {
    pending = load();
    vaultRuntimeLoads.set(load, pending);
    pending.catch(() => vaultRuntimeLoads.delete(load));
  }
  return pending;
}

/**
 * The Vault values to hand a remote AirApp run that declared `names`.
 *
 * A host that requires named reads (`loadNamedVaultRuntimeEnv`) gets exactly
 * the declared names, or nothing when none are declared. Otherwise — a signed-in
 * person on Cloud, or the single-user open-source app — the run receives the
 * caller's runtime values as before.
 */
export async function readContextVaultRuntimeEnvForNames(
  names: readonly string[],
): Promise<Record<string, string>> {
  const loadNamed = storage.getStore()?.loadNamedVaultRuntimeEnv;
  if (loadNamed) return names.length > 0 ? loadNamed([...new Set(names)]) : {};
  return readContextVaultRuntimeEnv();
}

/**
 * Read one user-scoped Vault runtime value from the current hosted/request
 * execution. Throws on lazy-loading hosts, like {@link getContextVaultRuntimeEnv}.
 */
export function getContextVaultRuntimeValue(key: string): string | undefined {
  return getContextVaultRuntimeEnv()[key];
}

export async function resolveUserRefs(userIds: Iterable<string | null | undefined>) {
  const ids = [
    ...new Set(
      [...userIds]
        .filter((userId): userId is string => typeof userId === "string")
        .map((userId) => userId.trim())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) {
    return new Map<string, UserRefVO>();
  }

  const customResolver = storage.getStore()?.resolveUsers;
  if (customResolver) {
    const resolved = await customResolver(ids);
    for (const id of ids) {
      if (!resolved.has(id) && LOCAL_USER_LABELS[id]) {
        resolved.set(id, { id, ...LOCAL_USER_LABELS[id] });
      }
    }
    return resolved;
  }

  return new Map(
    ids.map((id) => {
      const label = getOpenSourceLocalUserLabel(id, storage.getStore()?.localUserName);
      return [
        id,
        {
          id,
          ...(label ?? {
            name: null,
            email: null,
            image: null,
            role: null,
          }),
        },
      ];
    }),
  );
}

/**
 * The current caller's integrations, read through the host hook at most once
 * per context (a search and the skills it ranks share one read). `null` when
 * the host has no Integrations. A failed read rejects; callers decide how to
 * degrade.
 */
const integrationsReads = new WeakMap<BusabaseContext, Promise<PlaybookIntegrationsSnapshot>>();
export function readContextIntegrations(): Promise<PlaybookIntegrationsSnapshot> | null {
  const store = storage.getStore();
  const host = store?.integrations;
  if (!store || !host) return null;
  let read = integrationsReads.get(store);
  if (!read) {
    // Through a promise even if the hook throws synchronously, so it always rejects.
    read = Promise.resolve().then(() => host.list());
    integrationsReads.set(store, read);
    // A failed read is not cached: the next caller in this context may retry.
    read.catch(() => integrationsReads.delete(store));
  }
  return read;
}

/**
 * The member roster offered to a `member` field's picker. Delegates to the
 * host's `listMembers` when present; otherwise returns the local operator
 * identities, which is the honest answer for the single-user OSS/Desktop host —
 * an empty list would read in the UI as "this workspace has no members."
 *
 * Deliberately NOT a permission check: the caller (`spaces.members`) is already
 * gated as a workspace read, and an anonymous visitor never reaches it.
 */
export async function resolveMemberRoster(): Promise<UserRefVO[]> {
  const store = storage.getStore();
  if (store?.listMembers) {
    return store.listMembers();
  }
  const localName = store?.localUserName?.trim();
  return LOCAL_ROSTER_IDS.map((id) => {
    const label = LOCAL_USER_LABELS[id];
    return {
      id,
      // Only the operator identities carry the user's configured display name;
      // the other local roles are fixed labels (same rule as
      // `getOpenSourceLocalUserLabel`, which this mirrors for the roster).
      name: (LOCAL_OPERATOR_IDS.has(id) ? localName : "") || label?.name || id,
      email: label?.email ?? null,
      image: label?.image ?? null,
      role: label?.role ?? null,
    };
  });
}

/** The groups each of these people is in; empty on a host without groups. */
export async function resolveTeamIdsByActor(
  actorIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  return (await storage.getStore()?.listTeamIdsByActor?.(actorIds)) ?? new Map();
}

/** The groups of this space; empty on a host without groups. */
export async function resolveContextTeamList(): Promise<BusabaseTeam[]> {
  return (await storage.getStore()?.listTeams?.()) ?? [];
}

/**
 * Run a read as the person a key belongs to, without the key's own limit. Only
 * for working out what needs that person: whether they may approve something does
 * not change because their agent holds a read-only key. What they can see stays
 * what it is, and nothing may be written in here.
 */
export const runAsTheirPerson = <T>(read: () => Promise<T>): Promise<T> => {
  const store = storage.getStore();
  if (!store?.credentialPermissionCeiling) return read();
  return storage.run({ ...store, credentialPermissionCeiling: undefined }, read);
};

/** See {@link BusabaseWaitingHost}. Null where the host adds nothing. */
export function getContextWaitingHost(): BusabaseWaitingHost | null {
  return storage.getStore()?.waiting ?? null;
}

/** Whether the host has a membership to check a person against (Cloud does, local does not). */
export function hasContextMemberRoster(): boolean {
  return storage.getStore()?.listMembers !== undefined;
}

export async function resolveEmbedActorState(input: {
  actorId: string;
  spaceId: string;
  apiKeyId: string;
}): Promise<BusabaseEmbedActorState> {
  const resolver = storage.getStore()?.resolveEmbedActorState;
  if (resolver) return resolver(input);
  // No host resolver: the single-user local host, where the link is live and
  // there is no other member to hide anything from. `isSpaceManager` is still
  // `false` — a host that forgets to inject the resolver must not be handed the
  // manager bypass by default. That hard-coded `true` is the bug
  // `runWithEmbedContext` exists to prevent (PR #5948), and this is the one
  // place it could come back in through.
  return { active: true, isSpaceManager: false, restrictedVisibility: false };
}

/**
 * Origin for capability URLs, or `undefined` when the host injected none —
 * the caller decides its own fallback rather than inheriting another host's.
 */
export function getContextEmbedOrigin(): string | undefined {
  return storage.getStore()?.embedOrigin;
}

/** Origin for canonical node URLs; see `BusabaseContext.nodeWebOrigin`. */
export function getContextNodeWebOrigin(): string | undefined {
  const store = storage.getStore();
  return store?.nodeWebOrigin ?? store?.embedOrigin;
}

/** See `BusabaseContext.spaceBoundCredential`. */
export function isSpaceBoundCredential(): boolean {
  return storage.getStore()?.spaceBoundCredential ?? false;
}

/** Exact node authorized by the current Embed Link, if this is an embed request. */
export function getContextEmbedTargetNodeId(): string | undefined {
  return storage.getStore()?.embedTargetNodeId;
}

export function getContextEmbedRecordScope(): BusabaseEmbedRecordScope | undefined {
  return storage.getStore()?.embedRecordScope;
}

/** True when the current request is served by the stateless demo router. */
export function getContextIsDemo(): boolean {
  return storage.getStore()?.isDemo ?? false;
}

/**
 * Which slice of the shared seed the demo serves. Validates the raw stored `?demo`
 * value against the known use-cases (unknown / unset → full `"1"`).
 */
export function getContextDemoUseCase(): DemoUseCase {
  return normalizeDemoUseCase(storage.getStore()?.demoUseCase) ?? "1";
}

/** Language of the demo dataset for the current request (defaults to English). */
export function getContextDemoLocale(): DemoLocale {
  return storage.getStore()?.demoLocale ?? "en";
}

/** The host's registered notification-event hook, if any (cloud-only). */
export function getContextNotificationEventHook() {
  return storage.getStore()?.onNotificationEvent;
}

/** Ask the host whether this write fits the space's plan. Throws when it does not. */
export async function assertContextCreationAllowed(added: BusabaseCreationCounts): Promise<void> {
  if (!added.nodes && !added.records) return;
  await storage.getStore()?.creationLimit?.check(added);
}

/** Whether the host rations creation here. Lets callers skip work only a limit needs. */
export function hasContextCreationLimit(): boolean {
  return Boolean(storage.getStore()?.creationLimit);
}

/**
 * Run `write` so that the host's limit holds against concurrent writers: the host checks
 * and writes with this space's creations serialized. With no limit it is just `write()`.
 */
export async function runWithContextCreationGuard<T>(
  added: BusabaseCreationCounts,
  write: () => Promise<T>,
): Promise<T> {
  const limit = storage.getStore()?.creationLimit;
  if (!limit || (!added.nodes && !added.records)) return write();
  return limit.guard(added, write);
}

/** The host's site provider, or `undefined` where this deployment has none. */
export function getContextAirAppSiteHost(): AirAppSiteHost | undefined {
  return storage.getStore()?.airAppSiteHost;
}

/**
 * The current space's plan lock on AirApp engines, as the host reports it.
 * `null` when the host has no plan gate (open source, Desktop, self-hosted) or
 * when nothing is locked for this space.
 */
export async function resolveContextAirAppEngineLock(): Promise<AirAppEnginePlanLock | null> {
  const hook = storage.getStore()?.resolveAirAppEngineLock;
  if (!hook) return null;
  const lock = await hook();
  return lock && (lock.lockedEngines.length > 0 || lock.sitePublishingLocked) ? lock : null;
}

/** Emit a host-owned performance metric without allowing observability failure to break a read. */
export function emitContextPerformanceMetric(createMetric: () => BusabasePerformanceMetric): void {
  const hook = storage.getStore()?.onPerformanceMetric;
  if (!hook) return;
  try {
    void Promise.resolve(hook(createMetric())).catch(() => undefined);
  } catch {
    // Metrics are diagnostic only; never make the Inbox unavailable.
  }
}

/**
 * True for a GUEST — a visitor arriving through a node's public share, including
 * a signed-in nonmember. Deliberately false for an embed visitor: the node-ACL branches keyed
 * off this answer "only publicly shared nodes," which is the guest's authority,
 * not the link holder's. Use `isPublicVisitor()` for the checks that should
 * cover both.
 */
export function isAnonymousVisitor(): boolean {
  return storage.getStore()?.visitorKind === "anonymous";
}

/** Authentication proof for a public share, independent of its restricted authority. */
export function getContextPublicSessionUserId(): string | undefined {
  const context = storage.getStore();
  if (context?.visitorKind !== "anonymous") return undefined;
  return context.publicSessionUserId?.trim() || undefined;
}

/** True for a holder of an Embed Link (see `runWithEmbedContext`). */
export function isEmbedVisitor(): boolean {
  return storage.getStore()?.visitorKind === "embed";
}

/**
 * True for any visitor whose authority comes from a link rather than a seat —
 * guest or embed. The right check for "never a manager", "never sees
 * default-visibility nodes", and "must pass a default-deny procedure surface."
 */
export function isPublicVisitor(): boolean {
  const kind = storage.getStore()?.visitorKind;
  return kind === "anonymous" || kind === "embed";
}

/**
 * Node ids whose share password this ANONYMOUS request has already satisfied.
 *
 * Empty for a member, and empty for an anonymous request that supplied no proof
 * — which is the fail-closed default: a password-protected node stays invisible
 * until the host puts its id in here.
 */
export function getContextUnlockedShareNodeIds(): readonly string[] {
  if (!isAnonymousVisitor()) return [];
  return storage.getStore()?.unlockedShareNodeIds ?? [];
}

/**
 * Whether the current actor short-circuits node-ACL checks as a space
 * owner/admin. ABSENT (open-source local mode, or any host that predates this
 * field) deliberately means `true` — no auth = no restriction — so only a
 * host that explicitly injects `false` gets enforcement.
 *
 * An anonymous visitor is NEVER a manager, whatever the rest of the context
 * says. This check comes first on purpose: it makes the permissive default
 * unreachable from a public request instead of relying on every future
 * transport to remember to inject `isSpaceManager: false`.
 */
export function getContextIsSpaceManager(): boolean {
  if (isPublicVisitor()) {
    return false;
  }
  return storage.getStore()?.isSpaceManager ?? true;
}

/** Workspace-level baseline before any node-specific grant raises access. */
export function getContextPermissionLevel(): ApiKeyPermissionLevel {
  const context = storage.getStore();
  if (context?.permissionLevel) return context.permissionLevel;
  return context?.isSpaceManager === false ? "read" : "manage";
}

export function getContextPermissionLevelIsCeiling(): boolean {
  return storage.getStore()?.permissionLevelIsCeiling === true;
}

/**
 * Who this request is, if it is an agent rather than a person in the app: an API
 * key (or a declared agent client), or a local agent surface. Null for a person.
 */
export function getContextAgentCaller(): {
  apiKeyId: string | null;
  apiKeyName: string | null;
  channel: string | null;
  ceiling: ApiKeyPermissionLevel | null;
} | null {
  const store = storage.getStore();
  const provenance = store?.sourceProvenance;
  if (!provenance?.apiKey?.id && !provenance?.agent && !store?.agentSurface) return null;
  return {
    apiKeyId: provenance?.apiKey?.id ?? null,
    apiKeyName: provenance?.apiKey?.name ?? null,
    channel: typeof provenance?.channel === "string" ? provenance.channel : null,
    ceiling: getContextCredentialPermissionCeiling() ?? null,
  };
}

/**
 * The most this request may do, whatever its person's role. A draft held for a
 * task is a proposal by definition, so such a request is capped there: what can
 * be proposed becomes a change request, what takes effect at once is refused.
 */
export function getContextCredentialPermissionCeiling(): ApiKeyPermissionLevel | undefined {
  const store = storage.getStore();
  const ceiling = store?.credentialPermissionCeiling;
  if (!store?.task?.heldFor) return ceiling;
  return ceiling === "read" ? "read" : "changeRequest";
}

/**
 * Groups whose node grants apply to the current actor. Empty for an anonymous
 * visitor, whatever else the context says: they are nobody's group member.
 */
export function getContextActorTeamIds(): readonly string[] {
  if (isAnonymousVisitor()) return [];
  return storage.getStore()?.actorTeamIds ?? [];
}

/** Names of the given groups that exist in this space; empty on a host without groups. */
export async function resolveContextTeams(teamIds: string[]): Promise<Map<string, string>> {
  const resolver = storage.getStore()?.resolveTeams;
  if (!resolver || teamIds.length === 0) return new Map();
  return resolver(teamIds);
}

/**
 * Whether this space hides default-visibility (NULL) nodes from non-managers.
 * Anonymous visitors always get the restricted treatment — a public link must
 * never expose nodes that merely lack an explicit visibility.
 */
export function getContextRestrictedVisibility(): boolean {
  if (isAnonymousVisitor()) {
    return true;
  }
  // An embed carries the creator's own visibility, resolved by the host
  // (`resolveEmbedActorState`) — not the guest's blanket restriction, which
  // would hide the link target itself whenever it has default visibility.
  return storage.getStore()?.restrictedVisibility ?? false;
}
