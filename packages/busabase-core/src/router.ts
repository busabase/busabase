import {
  type Context,
  type EnhancedRouter,
  enhanceRouter,
  implement,
  ORPCError,
  os,
} from "@orpc/server";
import { takesEffectAtOnce } from "busabase-contract/access-control/api-key-level";
import { busabaseContract } from "busabase-contract/contract/busabase";
import type { NodeShareVO, SharedNodeVO } from "busabase-contract/contract/schemas";
import { runWithAttachmentObjectLifecycle } from "open-domains/attachments/logic";
import {
  getContextEmbedRecordScope,
  getContextSpaceId,
  getContextTask,
  isEmbedVisitor,
  isPublicVisitor,
  resolveActorId,
  resolveMemberRoster,
} from "./context";
import { getDb } from "./db";
import { agentsRouter } from "./domains/agents/router";
import { airappRouter } from "./domains/airapp/router";
import { busabaseAttachmentObjectLifecycle } from "./domains/assets/logic/attachment-object-lifecycle";
import { assetsRouter } from "./domains/assets/router";
import {
  confirmNodeIconUpload,
  requestNodeIconUploadUrl,
} from "./domains/attachments/logic/attachments-logic";
import { baseRouter, recordRouter, viewRouter } from "./domains/base/router";
import { docRouter } from "./domains/doc/router";
import { dumpRouter } from "./domains/dump/router";
import { createChangeRequestPreviewLink } from "./domains/embed-links/logic";
import { embedLinksRouter } from "./domains/embed-links/router";
import { isRecordEmbedProcedureAllowed } from "./domains/embed-links/utils/record-scope";
import { fileRouter } from "./domains/file-node/router";
import { fileTreeRouter } from "./domains/filetree/router";
import { folderFocusRouter } from "./domains/folder-focus/router";
import { formRouter } from "./domains/form/router";
import { guidesRouter } from "./domains/guides/router";
import { installRouter } from "./domains/install/router";
import { getPerson } from "./domains/people/logic/person";
import { personalTasksRouter } from "./domains/personal-tasks/router";
import { getPlaybook, listPlaybooks, searchPlaybooks } from "./domains/playbooks/logic/playbooks";
import { updateNodeContent } from "./domains/rich-node/handlers";
import { spaceInstructionsRouter } from "./domains/space-instructions/router";
import { spaceWelcomeRouter } from "./domains/space-welcome/router";
import { listTeamChoices } from "./domains/tasks/logic/access";
import { describeTaskOfChange } from "./domains/tasks/logic/drafts";
import { tasksRouter } from "./domains/tasks/router";
import { templatesRouter } from "./domains/templates/router";
import { vaultRouter } from "./domains/vault/router";
import { waitingRouter } from "./domains/waiting/router";
import { webhookRouter } from "./domains/webhook/router";
import { scheduleRouter, workflowRouter } from "./domains/workflow/router";
import { listActivityPaged, listRecordActivityPaged } from "./logic/activity";
import {
  anonymousAccessKindFor,
  denyPublicProcedure,
  isEmbedProcedureAllowed,
} from "./logic/anonymous-allowlist";
import {
  getChangeReviewer,
  getNodeReviewer,
  setChangeReviewer,
  setNodeReviewer,
} from "./logic/change-reviewers";
import { listDiscussions } from "./logic/comment-discussions";
import { grepUnified } from "./logic/grep";
import type { ImplementedContractRouter } from "./logic/implemented-router-type";
import { subscribeBusabaseLiveEvents } from "./logic/live-events";
import { listMentionInbox, markMentionsRead } from "./logic/mention-inbox";
import {
  getPublicScopeOfNodeRef,
  grantNodePrincipal,
  listNodePrincipals,
  revokeNodePrincipal,
  updateNodeVisibility,
} from "./logic/node-acl";
import { listNodeActivity, listRecordActivity } from "./logic/node-activity";
import { readNodeLines } from "./logic/node-content";
import { getNodeDetail, listNodeAncestorIds } from "./logic/node-detail";
import { resolveNodeRouteState } from "./logic/node-route-state";
import {
  disableNodeShare,
  getNodeShare,
  listOwnLiveShares,
  type NodeShareSettings,
  type OwnLiveShareSummary,
  setNodeShare,
} from "./logic/node-share";
import { getNodeSubscription, setNodeSubscription } from "./logic/node-subscriptions";
import { recordSearchInteraction } from "./logic/search-metrics";
import {
  canApproveChangeRequest,
  canCloseChangeRequest,
  closeChangeRequest,
  countChangeRequests,
  countComments,
  countReviewChangeRequests,
  createAuditEvent,
  createComment,
  createNodeChangeRequest,
  deleteComment,
  getAuthInfo,
  getChangeRequest,
  getInboxSnapshot,
  getNodeAgentPrompts,
  isDescendantOf,
  listAgentTasks,
  listAuditEvents,
  listChangeRequestsPage,
  listChangeRequestsPaged,
  listComments,
  listFavoriteNodes,
  listMentionableMembers,
  listNodesForInput,
  mergeChangeRequests,
  moveNode,
  purgeNode,
  reopenComment,
  resolveComment,
  reviewChangeRequests,
  reviseOperation,
  searchBusabase,
  searchNodesByName,
  toggleNodeFavorite,
  updateComment,
  updateNodeAgentPrompts,
  updateNodeMetadata,
  updateNodeSettings,
} from "./logic/store";

// Kernel oRPC router: kernel routes inline (search / nodes / audit / comments /
// change-request lifecycle / operations); per-domain route slices composed from the domains.
const busabase = implement(busabaseContract);

/**
 * Logic result → VO for a node's public-share settings. SECURITY: the logic
 * layer never hands this the row — `passwordHash` and `passwordCiphertext`
 * stay inside `logic/node-share.ts`, already reduced to `hasPassword` and to a
 * `password` that is null unless the caller manages the node — so the fields
 * are picked one by one here and nothing else can ride along. Serializes the
 * dates. Returns `null` when the node was never shared.
 */
const toNodeShareVO = (settings: NodeShareSettings | null): NodeShareVO | null =>
  settings === null
    ? null
    : {
        nodeId: settings.nodeId,
        scope: settings.scope,
        capability: settings.capability,
        hasPassword: settings.hasPassword,
        password: settings.password,
        expiresAt: settings.expiresAt ? settings.expiresAt.toISOString() : null,
        updatedAt: settings.updatedAt.toISOString(),
      };

/**
 * PO → VO for one row of the space-level share listing. Same SECURITY rule as
 * `toNodeShareVO`: the logic layer already reduced the stored hash to a
 * boolean, and nothing here can put it back. Dates become ISO strings at the
 * transport boundary, as everywhere else.
 */
const toSharedNodeVO = (row: OwnLiveShareSummary): SharedNodeVO => ({
  nodeId: row.nodeId,
  name: row.name,
  slug: row.slug,
  type: row.type,
  icon: row.icon,
  file: row.file,
  capability: row.capability,
  hasPassword: row.hasPassword,
  expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
});

// Annotated with the contract-derived router type so declaration emit refers to
// the contract instead of serializing every procedure's expanded schema — the
// inferred type sits at TypeScript's serialization limit (TS7056), and one more
// field option tipped it over.
const busabaseRouterImpl: EnhancedRouter<
  ImplementedContractRouter<typeof busabaseContract>,
  Context,
  Context,
  Record<never, never>
> = busabase.router({
  auth: {
    verify: busabase.auth.verify.handler(async () => getAuthInfo()),
  },
  spaces: {
    // The roster a `member` field's picker offers. Delegates straight to the
    // host seam — this engine has no member table of its own.
    members: busabase.spaces.members.handler(async () => resolveMemberRoster()),
    person: busabase.spaces.person.handler(({ input }) => getPerson(input.id)),
    teams: busabase.spaces.teams.handler(async ({ input }) =>
      listTeamChoices(await getDb(), input),
    ),
  },
  search: busabase.search.handler(async ({ input, signal }) => searchBusabase(input, { signal })),
  searchMetrics: {
    report: busabase.searchMetrics.report.handler(({ input }) => recordSearchInteraction(input)),
  },
  grep: busabase.grep.handler(async ({ input }) => grepUnified(input)),
  playbooks: {
    search: busabase.playbooks.search.handler(async ({ input }) => searchPlaybooks(input)),
    get: busabase.playbooks.get.handler(async ({ input }) => getPlaybook(input)),
    list: busabase.playbooks.list.handler(async ({ input }) =>
      listPlaybooks(input, { withUsage: true, withIntegrations: true }),
    ),
  },
  embedLinks: embedLinksRouter,
  nodes: {
    // Tree / bounded tree / flat `types` summaries / Trash — picked in logic.
    list: busabase.nodes.list.handler(async ({ input }) => listNodesForInput(input)),
    get: busabase.nodes.get.handler(async ({ input }) => getNodeDetail(input.nodeId, input.type)),
    searchByName: busabase.nodes.searchByName.handler(async ({ input }) =>
      searchNodesByName(input),
    ),
    isDescendant: busabase.nodes.isDescendant.handler(async ({ input }) => ({
      isDescendant: await isDescendantOf(
        await getDb(),
        getContextSpaceId(),
        input.nodeId,
        input.potentialAncestorId,
      ),
    })),
    ancestors: busabase.nodes.ancestors.handler(async ({ input }) =>
      listNodeAncestorIds(input.nodeId, input.type),
    ),
    resolveRouteState: busabase.nodes.resolveRouteState.handler(async ({ input }) =>
      resolveNodeRouteState(input.nodeId, input.type),
    ),
    createChangeRequest: busabase.nodes.createChangeRequest.handler(async ({ input }) =>
      createNodeChangeRequest(input),
    ),
    move: busabase.nodes.move.handler(async ({ input }) => moveNode(input)),
    updateMetadata: busabase.nodes.updateMetadata.handler(async ({ input }) =>
      updateNodeMetadata(input),
    ),
    getReviewer: busabase.nodes.getReviewer.handler(async ({ input }) =>
      getNodeReviewer(input.nodeId),
    ),
    setReviewer: busabase.nodes.setReviewer.handler(async ({ input }) => setNodeReviewer(input)),
    updateSettings: busabase.nodes.updateSettings.handler(async ({ input }) =>
      updateNodeSettings(input),
    ),
    getAgentPrompts: busabase.nodes.getAgentPrompts.handler(async ({ input }) =>
      getNodeAgentPrompts(input),
    ),
    updateAgentPrompts: busabase.nodes.updateAgentPrompts.handler(async ({ input }) =>
      updateNodeAgentPrompts(input),
    ),
    updateContent: busabase.nodes.updateContent.handler(async ({ input }) =>
      updateNodeContent(input),
    ),
    readLines: busabase.nodes.readLines.handler(async ({ input }) =>
      readNodeLines(input.nodeId, input.startLine, input.endLine),
    ),
    purge: busabase.nodes.purge.handler(async ({ input }) => purgeNode(input.nodeId)),
    updateVisibility: busabase.nodes.updateVisibility.handler(async ({ input }) => {
      await updateNodeVisibility(input.nodeId, input.visibility, resolveActorId("local-user"));
      return { updated: true };
    }),
    toggleFavorite: busabase.nodes.toggleFavorite.handler(async ({ input }) =>
      toggleNodeFavorite(input.nodeId, resolveActorId("local-user")),
    ),
    listFavorites: busabase.nodes.listFavorites.handler(async () =>
      listFavoriteNodes(resolveActorId("local-user")),
    ),
    subscription: {
      get: busabase.nodes.subscription.get.handler(async ({ input }) =>
        getNodeSubscription(input.nodeId, resolveActorId("local-user")),
      ),
      set: busabase.nodes.subscription.set.handler(async ({ input }) =>
        setNodeSubscription(input, resolveActorId("local-user")),
      ),
    },
    principals: {
      list: busabase.nodes.principals.list.handler(async ({ input }) => {
        const rows = await listNodePrincipals(input.nodeId, resolveActorId("local-user"));
        return rows.map((row) => ({
          id: row.id,
          nodeId: row.nodeId,
          principalType: row.principalType,
          principalId: row.principalId,
          principalName: row.principalName,
          role: row.role,
          grantedBy: row.grantedBy,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }));
      }),
      add: busabase.nodes.principals.add.handler(async ({ input }) => {
        await grantNodePrincipal(
          input.nodeId,
          {
            principalType: input.principalType,
            principalId: input.principalId,
            role: input.role,
          },
          resolveActorId("local-user"),
        );
        return { granted: true };
      }),
      remove: busabase.nodes.principals.remove.handler(async ({ input }) => {
        await revokeNodePrincipal(
          input.nodeId,
          input.principalType,
          input.principalId,
          resolveActorId("local-user"),
        );
        return { removed: true };
      }),
    },
    share: {
      // Space-level listing (the `/shared` audit table + the sidebar's
      // "Shared" filter). Thin, like its siblings: the logic layer owns the
      // query, the ACL and the hash→boolean reduction.
      list: busabase.nodes.share.list.handler(async () =>
        (await listOwnLiveShares()).map(toSharedNodeVO),
      ),
      get: busabase.nodes.share.get.handler(async ({ input }) =>
        toNodeShareVO(await getNodeShare(input.nodeId)),
      ),
      set: busabase.nodes.share.set.handler(async ({ input }) =>
        toNodeShareVO(
          await setNodeShare(input.nodeId, {
            scope: input.scope,
            capability: input.capability,
            password: input.password,
            expiresAt:
              input.expiresAt === undefined
                ? undefined
                : input.expiresAt === null
                  ? null
                  : new Date(input.expiresAt),
          }),
        ),
      ),
      disable: busabase.nodes.share.disable.handler(async ({ input }) =>
        toNodeShareVO(await disableNodeShare(input.nodeId)),
      ),
    },
    icon: {
      createUploadUrl: busabase.nodes.icon.createUploadUrl.handler(async ({ input }) =>
        requestNodeIconUploadUrl(await getDb(), input),
      ),
      confirm: busabase.nodes.icon.confirm.handler(async ({ input }) =>
        confirmNodeIconUpload(await getDb(), input),
      ),
    },
  },
  auditEvents: {
    list: busabase.auditEvents.list.handler(async ({ input }) => listAuditEvents(input)),
    create: busabase.auditEvents.create.handler(async ({ input }) => createAuditEvent(input)),
  },
  activity: {
    listForRecordPaged: busabase.activity.listForRecordPaged.handler(async ({ input }) =>
      listRecordActivityPaged(input),
    ),
    listPaged: busabase.activity.listPaged.handler(async ({ input }) => listActivityPaged(input)),
    listForNode: busabase.activity.listForNode.handler(async ({ input }) =>
      listNodeActivity(input.nodeId, { limit: input.limit }),
    ),
    listForRecord: busabase.activity.listForRecord.handler(async ({ input }) =>
      listRecordActivity(input.recordId, { limit: input.limit }),
    ),
  },
  comments: {
    list: busabase.comments.list.handler(async ({ input }) => listComments(input)),
    create: busabase.comments.create.handler(async ({ input }) => createComment(input)),
    update: busabase.comments.update.handler(async ({ input }) => updateComment(input)),
    delete: busabase.comments.delete.handler(async ({ input }) => deleteComment(input)),
    resolve: busabase.comments.resolve.handler(async ({ input }) => resolveComment(input)),
    reopen: busabase.comments.reopen.handler(async ({ input }) => reopenComment(input)),
    count: busabase.comments.count.handler(async ({ input }) => countComments(input)),
    mentionable: busabase.comments.mentionable.handler(async ({ input }) =>
      listMentionableMembers(input),
    ),
    listMentions: busabase.comments.listMentions.handler(async ({ input }) =>
      listMentionInbox(await getDb(), input),
    ),
    listDiscussions: busabase.comments.listDiscussions.handler(async ({ input }) =>
      listDiscussions(await getDb(), input),
    ),
    markMentionsRead: busabase.comments.markMentionsRead.handler(async ({ input }) =>
      markMentionsRead(await getDb(), input),
    ),
  },
  agent: {
    listTasks: busabase.agent.listTasks.handler(async ({ input }) => listAgentTasks(input)),
  },
  live: {
    subscribe: busabase.live.subscribe.handler(({ signal }) =>
      subscribeBusabaseLiveEvents(getContextSpaceId(), signal),
    ),
  },
  bases: baseRouter,
  fileTrees: fileTreeRouter,
  airapps: airappRouter,
  workflows: workflowRouter,
  schedules: scheduleRouter,
  files: fileRouter,
  docs: docRouter,
  forms: formRouter,
  assets: assetsRouter,
  guides: guidesRouter,
  spaceInstructions: spaceInstructionsRouter,
  tasks: tasksRouter,
  personalTasks: personalTasksRouter,
  waiting: waitingRouter,
  spaceWelcome: spaceWelcomeRouter,
  folderFocus: folderFocusRouter,
  vault: vaultRouter,
  agents: agentsRouter,
  webhooks: webhookRouter,
  dump: dumpRouter,
  install: installRouter,
  templates: templatesRouter,
  changeRequests: {
    createPreviewLink: busabase.changeRequests.createPreviewLink.handler(async ({ input }) =>
      createChangeRequestPreviewLink(input.changeRequestId),
    ),
    list: busabase.changeRequests.list.handler(async ({ input }) => listChangeRequestsPaged(input)),
    listPage: busabase.changeRequests.listPage.handler(async ({ input }) =>
      listChangeRequestsPage(input),
    ),
    inboxSnapshot: busabase.changeRequests.inboxSnapshot.handler(async ({ input }) =>
      getInboxSnapshot(input),
    ),
    reviewCount: busabase.changeRequests.reviewCount.handler(async () =>
      countReviewChangeRequests(),
    ),
    counts: busabase.changeRequests.counts.handler(async () => countChangeRequests()),
    get: busabase.changeRequests.get.handler(async ({ input }) => {
      // First: its `draftsVersion` must not be newer than the words below.
      const task = await describeTaskOfChange(input.changeRequestId);
      const changeRequest = await getChangeRequest(input.changeRequestId);
      if (!changeRequest) {
        throw new ORPCError("NOT_FOUND", {
          message: `Change request not found: ${input.changeRequestId}`,
        });
      }
      // Same gate review/merge/close enforce, so the client can hide controls
      // the server would refuse instead of failing on click.
      const [viewerCanApprove, viewerCanClose] = await Promise.all([
        canApproveChangeRequest(changeRequest.id),
        canCloseChangeRequest(changeRequest.id),
      ]);
      return { ...changeRequest, viewerCanApprove, viewerCanClose, task };
    }),
    review: busabase.changeRequests.review.handler(async ({ input }) => {
      const { changeRequestIds, ...rest } = input;
      return reviewChangeRequests(changeRequestIds, rest);
    }),
    getReviewer: busabase.changeRequests.getReviewer.handler(async ({ input }) =>
      getChangeReviewer(input.changeRequestId),
    ),
    setReviewer: busabase.changeRequests.setReviewer.handler(async ({ input }) =>
      setChangeReviewer(input),
    ),
    close: busabase.changeRequests.close.handler(async ({ input }) =>
      closeChangeRequest(input.changeRequestId, input.reason),
    ),
    merge: busabase.changeRequests.merge.handler(async ({ input }) =>
      mergeChangeRequests(input.changeRequestIds),
    ),
  },
  operations: {
    revise: busabase.operations.revise.handler(async ({ input }) => {
      const { operationId, ...rest } = input;
      const changeRequest = await reviseOperation(operationId, rest);
      const task = await describeTaskOfChange(changeRequest.id);
      if (!task) return changeRequest;
      // The answer says whose yes it needs, also when the request did not name the
      // task. The words come second, as in `get` above.
      return { ...((await getChangeRequest(changeRequest.id)) ?? changeRequest), task };
    }),
  },
  records: recordRouter,
  views: viewRouter,
});

/** Best-effort `nodeId` read off a not-yet-validated middleware input. */
const readNodeId = (input: unknown): string | null => {
  if (typeof input !== "object" || input === null) return null;
  const value = (input as { nodeId?: unknown }).nodeId;
  return typeof value === "string" && value.length > 0 ? value : null;
};

/**
 * Per-procedure default-deny gate for LINK-authorized visitors — both the
 * guest arriving through a public node share and the holder of an Embed Link.
 *
 * It is attached to EVERY procedure rather than checked once at the HTTP
 * boundary because the oRPC batch endpoint (`/api/rpc/__batch__`) collapses
 * many procedure calls into one request path — a path-based check there would
 * be bypassed by simply batching the call. Middleware is the only layer every
 * individual call provably passes through.
 *
 * It is a strict no-op for member requests (`isPublicVisitor()` is false), so
 * member-facing behaviour is unchanged; both public branches can only ever
 * remove access, never grant it.
 */
const publicSurfaceGuard = os.middleware(async ({ next, path }, input) => {
  // Members (and the open-source single-user host, which sets no visitorKind)
  // keep exactly the behaviour they had before this gate existed.
  if (!isPublicVisitor()) {
    return next();
  }

  // An Embed Link holder is not a guest: it reads through the link creator's
  // own grants, so it gets its own positive list rather than the share-scoped
  // one. Same default-deny shape, same reason — most of this router is
  // space-scoped with no node ACL behind it.
  if (isEmbedVisitor()) {
    const recordScope = getContextEmbedRecordScope();
    if (
      !isEmbedProcedureAllowed(path) ||
      (recordScope && !isRecordEmbedProcedureAllowed(path, input, recordScope))
    ) {
      denyPublicProcedure(path);
    }
    return next();
  }

  const kind = anonymousAccessKindFor(path);
  // Default-deny: anything not on the explicit public surface — including any
  // procedure added to the router after this file was last touched — fails
  // closed rather than inheriting anonymous access by accident.
  if (kind === null) {
    denyPublicProcedure(path);
  }

  if (kind === "submit") {
    // A `submit` procedure must be authorized against the TARGET NODE's own
    // capability, not merely against "the visitor got in somehow": a node
    // shared read-only must never accept writes. No resolvable node ref means
    // we cannot prove the capability, so we refuse. The ref may be an id or a
    // node slug (a public link carries the slug), and slug resolution is
    // approximate by nature — the handler re-checks the capability on the node
    // it actually resolved. See `getPublicScopeOfNodeRef`.
    const nodeRef = readNodeId(input);
    if (!nodeRef || (await getPublicScopeOfNodeRef(nodeRef, "form")) !== "submit") {
      denyPublicProcedure(path);
    }
  }

  return next();
});

/** For a host's own routes to these paths see `takesEffectAtOnce` there. */
const taskDraftGuard = os.middleware(async ({ next, path, procedure }, input) => {
  const isRead = procedure["~orpc"].route.method === "GET";
  if (getContextTask()?.heldFor && !isRead && takesEffectAtOnce(path, input)) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        "This cannot be prepared as a draft for a task, it takes effect at once. Ask the user, then call it again without the task",
      data: { reason: "no_drafts_here" },
    });
  }
  return next();
});

const attachmentLifecycle = os.middleware(({ next }) =>
  runWithAttachmentObjectLifecycle(busabaseAttachmentObjectLifecycle, async () => next()),
);

/**
 * The Busabase RPC surface, with the anonymous default-deny gate applied to
 * every procedure (including the composed per-domain sub-routers).
 *
 * Exported already-guarded on purpose: there is no unguarded variant a host
 * could mount by mistake.
 */
// Keep declaration emit anchored to the implementation instead of serializing
// every procedure's expanded schema again after applying the public guard.
export const busabaseRouter: EnhancedRouter<
  typeof busabaseRouterImpl,
  Context,
  Context,
  Record<never, never>
> = enhanceRouter(busabaseRouterImpl, {
  errorMap: {},
  middlewares: [publicSurfaceGuard, taskDraftGuard, attachmentLifecycle],
  dedupeLeadingMiddlewares: false,
});
