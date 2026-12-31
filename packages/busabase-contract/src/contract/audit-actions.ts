/**
 * What the activity feed can say happened: one list for the API, the database
 * layer and the words shown to people.
 *
 * A change that goes through a change request is recorded by that change
 * request. Everything else that changes something other people can notice writes
 * one of these itself, in the same transaction as the change.
 *
 * Pure data, no imports: read by the browser and by the server.
 */

/** What `auditEvents.create` accepts. Frozen: a caller must not be able to claim the others. */
export const REPORTABLE_AUDIT_ACTIONS = [
  "record.viewed",
  "change_request.created",
  "change_request.updated",
  "change_request.deleted",
  "change_request.reviewed",
  "change_request.merged",
  // Direct (non-change-request) mutations: container bootstrap, direct edits,
  // library/asset deletes, trash purge.
  "base.created",
  "field.created",
  "doc.created",
  "doc.updated",
  "file.created",
  "skill.created",
  "drive.created",
  "airapp.created",
  "asset.deleted",
  "asset.metadata_updated",
  "asset.text_written",
  "asset.text_marked_none",
  "node.metadata_updated",
  "node.settings_updated",
  "node.agent_prompts_updated",
  "node.purged",
  // Tasks between people. They have no content of their own to check a node
  // against: who may see one is decided per task (`tasks/logic/access.ts`).
  "task.created",
  "task.completed",
  "task.reopened",
  "task.cancelled",
  "task.reassigned",
  "task.joined",
  "task.left",
  "task.due_changed",
  "task.limited",
  "task.edited",
  "task.draft_approved",
] as const;

/**
 * About the space rather than what is in it: its people, what it is connected to,
 * its settings. A backup carries none of these, so it leaves their events out too
 * (`dumpSpaceScope`): a new space whose first members were invited is still empty
 * enough to restore into, and somebody joining does not change what was restored.
 */
export const SPACE_AUDIT_ACTIONS = [
  "space.default_folder_updated",
  "space.data_exported",
  "space.data_restored",
  "space.settings_updated",
  "space.skill_updated",
  "vault.updated",
  "vault.cleared",
  "agent.asked",
  "agent.stopped",
  "agent.connected",
  "agent.renamed",
  "agent.disconnected",
  "agent.history_deleted",
  "member.invited",
  "member.invitation_cancelled",
  "member.joined",
  "member.join_approved",
  "member.join_declined",
  "member.role_updated",
  "member.removed",
  "member.left",
  "invite_link.created",
  "invite_link.updated",
  "invite_link.revoked",
  "team.created",
  "team.updated",
  "team.deleted",
  "team.members_updated",
  "integration.connected",
  "integration.removed",
  "integration.called",
  "app_user.updated",
  "app_user.deleted",
  "app_user.settings_updated",
] as const;

/** Written by the server about what it did itself. Nobody can report them from outside. */
export const SERVER_AUDIT_ACTIONS = [
  // Who can open a piece of content, and through which links.
  "node.access_granted",
  "node.access_revoked",
  "node.visibility_updated",
  "node.share_updated",
  "node.share_stopped",
  "embed_link.created",
  "embed_link.revoked",
  "form.created",
  "form.updated",
  // Who reviews.
  "node.reviewer_updated",
  "change_request.reviewer_updated",
  "comment.created",
  "comment.edited",
  "comment.deleted",
  "comment.resolved",
  "comment.reopened",
  // An agent took a task to work on it, or put it back; its part is done and the
  // reviewers have the rest.
  "task.claimed",
  "task.released",
  "task.handed_in",
  // Runs somebody started or steered. Runs of a timer or an event are in the
  // workflow's own list.
  "workflow.run_started",
  "workflow.run_decided",
  "workflow.run_cancelled",
  // The website of an app.
  "site.published",
  "site.unpublished",
  "site.rolled_back",
  "site.address_updated",
  "site.domain_connected",
  "site.domain_disconnected",
  "site.primary_domain_updated",
  "site.environment_updated",
  // What everybody in the space reads or is told.
  "space.instructions_updated",
  "space.welcome_updated",
  "webhook.created",
  "webhook.updated",
  "webhook.deleted",
  ...SPACE_AUDIT_ACTIONS,
] as const;

export const AUDIT_ACTIONS = [...REPORTABLE_AUDIT_ACTIONS, ...SERVER_AUDIT_ACTIONS] as const;

export type ReportableAuditAction = (typeof REPORTABLE_AUDIT_ACTIONS)[number];
export type SpaceAuditAction = (typeof SPACE_AUDIT_ACTIONS)[number];
export type ServerAuditAction = (typeof SERVER_AUDIT_ACTIONS)[number];
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Every action whose words the activity feed takes from one list, so that a new one cannot be without. */
export type DescribedAuditAction =
  | Exclude<ServerAuditAction, `task.${string}`>
  | Extract<ReportableAuditAction, `node.${string}`>;
