/**
 * Which activity each write leaves behind, so that a new endpoint cannot change
 * something without anybody being able to see it.
 *
 * Every procedure that is not a GET is listed: what it records, that it only
 * reads, or why nothing is recorded. `audit-coverage.test.ts` fails for one that
 * is not here, and busabase-core's `activity-coverage.test.ts` calls them and
 * checks that what is promised here is what gets written.
 *
 * Not imported by the product: it describes it.
 */

import type { AuditAction } from "./audit-actions";

export type ProcedureActivity =
  /** Everything it can write. Which of them depends on the call. */
  | { records: readonly [AuditAction, ...AuditAction[]] }
  /** Changes nothing, although it is not a GET. */
  | { reads: true }
  /** Changes something nobody else would look for. Say why. */
  | { exempt: string };

/** By dotted path. `group.*` answers for a whole group; an exact path goes first. */
export type ActivityPolicy = Readonly<Record<string, ProcedureActivity>>;

export const reads: ProcedureActivity = { reads: true };
export const exempt = (reason: string): ProcedureActivity => ({ exempt: reason });
export const records = (...actions: [AuditAction, ...AuditAction[]]): ProcedureActivity => ({
  records: actions,
});

/**
 * The change request is the record: who proposed it, who reviewed it, what changed.
 * Reviewed and merged come at once for somebody whose changes need no reviewer.
 */
const proposing = (
  ...how: ("change_request.created" | "change_request.updated" | "change_request.deleted")[]
) => records("change_request.reviewed", "change_request.merged", ...how);
const proposes = proposing("change_request.created");

const personal = exempt("Personal: it changes only what this one person sees.");
const upload = exempt(
  "A step of an upload. Using the file in content, or changing it, is recorded there.",
);
const preview = exempt("A temporary preview of what is already there.");
const conversation = exempt(
  "The conversation is its own record, open to whoever may see it; asking an agent is agent.asked.",
);
const enrollmentStep = exempt("A step of connecting; the finished connection is agent.connected.");

export const PROCEDURE_ACTIVITY: ActivityPolicy = {
  "playbooks.search": reads,
  "playbooks.list": reads,
  "searchMetrics.report": exempt("How a search went, for tuning. Nothing in the space changes."),
  grep: reads,
  "live.subscribe": reads,
  "spaces.members": reads,
  "spaces.person": reads,
  "spaces.teams": reads,

  // Content
  "nodes.createChangeRequest": proposes,
  "nodes.move": proposes,
  "nodes.updateContent": proposes,
  "nodes.updateMetadata": records("node.metadata_updated"),
  "nodes.updateSettings": records("node.settings_updated"),
  "nodes.updateAgentPrompts": records("node.agent_prompts_updated"),
  "nodes.purge": records("node.purged"),
  "nodes.icon.createUploadUrl": upload,
  "nodes.icon.confirm": upload,
  "nodes.toggleFavorite": personal,
  "nodes.subscription.get": reads,
  "nodes.subscription.set": personal,
  "bases.create": proposes,
  "bases.createChangeRequest": proposes,
  "bases.createBulkChangeRequest": proposes,
  "bases.createBulkUpdateChangeRequest": proposing("change_request.updated"),
  "bases.createField": proposes,
  "bases.fieldChangeRequest": proposes,
  "bases.previewFieldConversion": reads,
  "bases.lifecycleChangeRequest": proposes,
  "bases.createRecordLayoutChangeRequest": proposes,
  "bases.updateRecordLayoutChangeRequest": proposes,
  "bases.deleteRecordLayoutChangeRequest": proposes,
  "bases.restoreRecordLayoutChangeRequest": proposes,
  "bases.updateFieldAgentPrompts": records("node.agent_prompts_updated"),
  "records.changeRequest": proposing("change_request.updated", "change_request.deleted"),
  "views.changeRequest": proposing(
    "change_request.created",
    "change_request.updated",
    "change_request.deleted",
  ),
  "docs.create": proposes,
  "files.create": proposes,
  "fileTrees.preparePreview": preview,
  "fileTrees.create": proposes,
  "fileTrees.createChangeRequest": proposes,
  "forms.options": reads,
  "forms.create": records("form.created"),
  "forms.update": records("form.updated"),
  "forms.submit": proposes,
  "assets.createUploadUrl": upload,
  "assets.confirm": upload,
  "assets.createMultipartUpload": upload,
  "assets.signMultipartParts": upload,
  "assets.completeMultipartUpload": upload,
  "assets.abortMultipartUpload": upload,
  "assets.createTextUploadUrl": upload,
  "assets.updateMetadata": records("asset.metadata_updated"),
  "assets.putText": records("asset.text_written", "asset.text_marked_none"),
  "assets.editContent": proposes,
  "assets.delete": records("asset.deleted"),
  "install.planFromGithub": reads,
  "install.fromGithub": proposes,
  "install.fromGithubStream": proposes,

  // Who can open it, and who reviews it
  "nodes.updateVisibility": records("node.visibility_updated"),
  "nodes.principals.add": records("node.access_granted"),
  "nodes.principals.remove": records("node.access_revoked"),
  "nodes.share.set": records("node.share_updated"),
  "nodes.share.disable": records("node.share_stopped"),
  "embedLinks.create": records("embed_link.created"),
  "embedLinks.revoke": records("embed_link.revoked"),
  "nodes.setReviewer": records("node.reviewer_updated"),

  // Review
  "changeRequests.createPreviewLink": records("embed_link.created"),
  "changeRequests.inboxSnapshot": reads,
  "changeRequests.reviewCount": reads,
  "changeRequests.review": records("change_request.reviewed"),
  "changeRequests.setReviewer": records("change_request.reviewer_updated"),
  "changeRequests.close": records("change_request.reviewed"),
  "changeRequests.merge": records("change_request.merged"),
  "operations.revise": records("change_request.updated"),
  "auditEvents.create": records("record.viewed"),

  // Comments and tasks
  "comments.create": records("comment.created"),
  "comments.update": records("comment.edited"),
  "comments.delete": records("comment.deleted"),
  "comments.resolve": records("comment.resolved"),
  "comments.reopen": records("comment.reopened"),
  "comments.mentionable": reads,
  "comments.markMentionsRead": personal,
  "tasks.create": records("task.created"),
  "tasks.update": records(
    "task.edited",
    "task.due_changed",
    "task.reassigned",
    "task.joined",
    "task.left",
    "task.limited",
    "task.handed_in",
    "task.completed",
    "task.cancelled",
    "task.reopened",
    "comment.created",
  ),
  "tasks.claim": records("task.claimed", "task.released"),
  "tasks.approve": records(
    "task.draft_approved",
    "change_request.reviewed",
    "change_request.merged",
    "task.completed",
  ),
  "personalTasks.create": personal,
  "personalTasks.update": personal,
  "personalTasks.remove": personal,

  // Running things
  "workflows.start": records("workflow.run_started"),
  "workflows.waiting": reads,
  "workflows.resume": exempt("The run going on by itself once what it waited for has happened."),
  "workflows.resumeElapsed": exempt("The timer moving on the runs whose wait is over."),
  "workflows.decide": records("workflow.run_decided"),
  "workflows.cancel": records("workflow.run_cancelled"),
  "workflows.cancelQueued": records("workflow.run_cancelled"),
  "workflows.retry": records("workflow.run_started"),
  "schedules.create": proposes,
  "schedules.update": proposes,
  "schedules.pause": proposes,
  "schedules.resume": proposes,
  "airapps.runLocal": preview,
  "airapps.stopLocal": preview,
  "airapps.previewStart": preview,
  "airapps.previewStop": preview,
  "airapps.siteDeployPreview": preview,
  "airapps.siteReleases": reads,
  "airapps.siteLogs": reads,
  "airapps.siteGoLive": records("site.published"),
  "airapps.siteRepublish": records("site.published"),
  "airapps.siteUnpublish": records("site.unpublished"),
  "airapps.siteRollback": records("site.rolled_back"),
  "airapps.siteSaveEnvironment": records("site.environment_updated"),
  "airapps.siteSetAddress": records("site.address_updated"),
  "airapps.siteClearAddress": records("site.address_updated"),
  "airapps.siteBindDomain": records("site.domain_connected"),
  "airapps.siteUnbindDomain": records("site.domain_disconnected"),
  "airapps.siteSetPrimaryDomain": records("site.primary_domain_updated"),
  "agents.ask": records("agent.asked"),
  "agents.stop": records("agent.stopped"),
  "agents.catalog": reads,
  "agents.disconnect": records("agent.disconnected"),
  "agents.deleteHistory": records("agent.history_deleted"),
  "agents.connections.connectBuda": records("agent.connected"),
  "agents.connections.list": reads,
  "agents.connections.detail": reads,
  "agents.connections.rename": records("agent.renamed"),
  "agents.computers.list": reads,
  "agents.computers.addAgent": records("agent.connected"),
  "agents.computers.rename": personal,
  "agents.computers.disconnect": records("agent.disconnected"),
  "agents.routerEnrollment.grants": reads,
  "agents.routerEnrollment.mint": enrollmentStep,
  "agents.routerEnrollment.status": reads,
  "agents.routerEnrollment.complete": records("agent.connected"),
  "agents.routerEnrollment.cancel": enrollmentStep,
  "agents.sessions.list": reads,
  "agents.sessions.listPaged": reads,
  "agents.sessions.observation": reads,
  "agents.sessions.snapshot": reads,
  "agents.sessions.subscribe": reads,
  "agents.sessions.resolveResource": reads,
  "agents.sessions.create": conversation,
  "agents.sessions.prompt": conversation,
  "agents.sessions.cancel": conversation,
  "agents.sessions.close": conversation,
  "agents.sessions.rename": conversation,
  "agents.sessions.respondToPermission": conversation,
  "agents.sessions.respondToInput": conversation,
  "agents.sessions.setConfigOption": conversation,

  // The space
  "spaceInstructions.update": records("space.instructions_updated"),
  "spaceWelcome.update": records("space.welcome_updated"),
  "folderFocus.get": reads,
  "folderFocus.subtree": reads,
  "folderFocus.set": personal,
  "folderFocus.setDefault": records("space.default_folder_updated"),
  "vault.update": records("vault.updated"),
  "vault.updatePreviewFileCredential": records("vault.updated"),
  "vault.clear": records("vault.cleared"),
  "webhooks.create": records("webhook.created"),
  "webhooks.update": records("webhook.updated"),
  "webhooks.delete": records("webhook.deleted"),
  "webhooks.testFire": exempt("Sends a sample; the webhook's own deliveries list shows it."),
  "dump.exportSnapshot": records("space.data_exported"),
  "dump.exportTables": records("space.data_exported"),
  "dump.exportDocBodies": exempt("Part of an export that dump.exportTables has recorded."),
  "dump.exportAssetAttachment": exempt("Part of an export that dump.exportTables has recorded."),
  "dump.importBegin": exempt("A step of a restore; the finished one is space.data_restored."),
  "dump.importTables": exempt("A step of a restore; the finished one is space.data_restored."),
  "dump.importCommit": records("space.data_restored"),
  "dump.importAbort": exempt("Nothing was restored."),
};

interface Route {
  path: string;
  /** Browser-only procedures have none. */
  method: string | undefined;
}

const routesOf = (contract: unknown, path: readonly string[] = []): Route[] => {
  if (!contract || typeof contract !== "object") return [];
  if ("~orpc" in contract) {
    const { route } = contract["~orpc"] as { route?: { method?: string } };
    return [{ path: path.join("."), method: route?.method }];
  }
  return Object.entries(contract).flatMap(([key, child]) => routesOf(child, [...path, key]));
};

const keyFor = (path: string, policy: ActivityPolicy): string | undefined => {
  if (path in policy) return path;
  const parts = path.split(".");
  while (parts.pop() && parts.length > 0) {
    const group = `${parts.join(".")}.*`;
    if (group in policy) return group;
  }
  return undefined;
};

/** The writes a contract has that its policy says nothing about, and what it says about none. */
export const checkActivityPolicy = (
  contract: unknown,
  policy: ActivityPolicy,
): { undeclared: string[]; stale: string[] } => {
  const writes = routesOf(contract).filter(({ method }) => method !== "GET");
  const used = new Set(writes.map(({ path }) => keyFor(path, policy)));
  return {
    undeclared: writes.filter(({ path }) => !keyFor(path, policy)).map(({ path }) => path),
    stale: Object.keys(policy).filter((key) => !used.has(key)),
  };
};

/** Every action some procedure of these policies says it records. */
export const declaredActions = (...policies: ActivityPolicy[]): Set<AuditAction> =>
  new Set(
    policies.flatMap((policy) =>
      Object.values(policy).flatMap((entry) => ("records" in entry ? entry.records : [])),
    ),
  );
