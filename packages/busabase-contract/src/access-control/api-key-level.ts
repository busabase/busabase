/**
 * API key permission levels — a single ordered tier per key, the same mental
 * model this app already uses for human org roles (`owner`/`admin`/`member`/
 * `viewer`). Solves the "an agent's key can call `changeRequests.merge` just
 * as freely as `nodes.createChangeRequest`" gap: an over-eager agent must not
 * be able to self-merge its own proposal into production.
 *
 * Pure zod/TS, no db/react import — importable from both the backend
 * enforcement point (the host's `workbenchProcedure` middleware) and the
 * frontend `kui/select` (api-keys settings UI).
 */

import { z } from "zod";

export type ApiKeyPermissionLevel = "read" | "changeRequest" | "write" | "manage";

/** Ascending order — each level includes everything below it. */
export const API_KEY_LEVELS: readonly ApiKeyPermissionLevel[] = [
  "read",
  "changeRequest",
  "write",
  "manage",
];

export const API_KEY_LEVEL_ORDER: Record<ApiKeyPermissionLevel, number> = {
  read: 0,
  changeRequest: 1,
  write: 2,
  manage: 3,
};

/**
 * What a new key is pre-filled with when the person's space roles are not known.
 * The consent screens and the API-keys settings dialog derive theirs from those roles.
 *
 * `write` lets integrations read and write data immediately. Users can still
 * explicitly select another level, including `changeRequest` for reviewed edits.
 * Administrative operations remain subject to the existing permission checks.
 *
 * This is ONLY the pre-fill for new keys. It is deliberately NOT a fallback
 * for reading existing keys: a stored `permissions` of `null` means "no
 * restriction" (see `apiKeyPermissionsSchema` below and the `?? "manage"` in
 * `node-acl.ts`), so a key without a level really does have manage rights and
 * the UI must keep showing `manage` for it. Narrowing that display would tell
 * the operator their key is weaker than it is.
 */
export const DEFAULT_NEW_API_KEY_LEVEL: ApiKeyPermissionLevel = "write";

/**
 * 90 days, in seconds, for every way of getting a key; also what one "Extend"
 * adds. Matches the `days90` option the pickers offer.
 */
export const DEFAULT_NEW_API_KEY_EXPIRY_SECONDS = 90 * 24 * 60 * 60;

/**
 * Internal relay metadata set by Busabase Cloud after authenticating a public
 * API caller. User-supplied copies are stripped before Cloud injects its own
 * value, so OSS can safely apply the credential ceiling without receiving the
 * Cloud API key itself.
 */
export const BUSABASE_RELAY_PERMISSION_LEVEL_HEADER = "x-busabase-relay-permission-level";

export const parseBusabaseRelayPermissionLevel = (
  value: string | null | undefined,
): ApiKeyPermissionLevel | null =>
  API_KEY_LEVELS.includes(value as ApiKeyPermissionLevel) ? (value as ApiKeyPermissionLevel) : null;

/**
 * Storage envelope written into the existing (already-migrated, currently
 * unused) `permissions` text column on Better Auth's `apikeys` table as
 * `JSON.stringify(...)`, and `JSON.parse`'d back on read by the host's API-key
 * issue/authenticate logic. `null` (the column's default) means "no
 * restriction" — full access, identical to every key issued before this
 * feature existed.
 *
 * `nodeScope` is reserved, NOT enforced in this phase: the anticipated future
 * extension is restricting a key to a node subtree (view/changeRequest/write/
 * manage on node X and its descendants only), built on the existing
 * `nodes.isDescendant` procedure. Storing the envelope shape now (instead of
 * a bare level string) means that lands as an additive read of an
 * already-present optional field — no column change, no reinterpretation of
 * rows written by this phase's UI (`nodeScope` absent = unrestricted, today's
 * behavior either way).
 *
 * `spaceId` IS enforced, and only the server ever writes it. It binds a key to
 * one space: without it a key reaches every space its owner belongs to, which is
 * right for a person's own CLI but not for a key the server mints on someone's
 * behalf for one space's purpose (a published AirApp site). A bound key is
 * refused for any other space and resolves to its own when no space is named.
 * Editing a key's name or level keeps it.
 */
/** Stored/read shape. `nodeScope` is accepted only for legacy forward-compatible reads. */
export const apiKeyPermissionsSchema = z
  .object({
    level: z.enum(["read", "changeRequest", "write", "manage"]),
    nodeScope: z.array(z.string()).optional(),
    /** Internal only: see above. `createApiKeyPermissionsSchema` never accepts it. */
    spaceId: z.string().min(1).optional(),
  })
  .nullable();

export type ApiKeyPermissions = z.infer<typeof apiKeyPermissionsSchema>;

/**
 * Public creation shape: nodeScope is intentionally rejected until it is enforced,
 * and `spaceId` always is, because a caller must not be able to name the space a
 * key is bound to.
 */
export const createApiKeyPermissionsSchema = z
  .object({
    level: z.enum(["read", "changeRequest", "write", "manage"]),
  })
  .strict()
  .nullable();

export interface ProcedurePermissionPolicy {
  level: ApiKeyPermissionLevel;
  /** Workspace policies also require the human's workspace role to meet `level`. */
  scope: "workspace" | "node";
}

/**
 * Explicit path → level+scope table for every current procedure. Nothing is
 * inferred from HTTP method: POST grep/preview routes can be reads, while GET
 * Webhook/Vault configuration routes are manage. Any unknown path defaults to
 * workspace manage, and the parity test prevents contract additions from
 * remaining unknown in reviewed code. Keyed by the dotted path *relative to
 * `busabaseRouter`* (e.g. `"bases.create"`, `"changeRequests.merge"`) — see
 * `resolveRequiredLevel` for why the real oRPC `path` seen at runtime carries
 * a leading `"workbench"` mount-key segment that must be stripped first.
 *
 * Enumerated against the real `packages/busabase-core/src/router.ts` +
 * every `packages/busabase-contract/src/domains/*​/contract.ts` route
 * definition (not guessed) — see the implementation report for the full
 * cross-check, including known method/semantics deviations:
 *   - `dump.exportTables` is a POST route in the real contract (the design
 *     doc's prose called it a GET) — already force-classified to `manage`
 *     below either way, so this doesn't change behavior, just the reasoning.
 *   - The top-level `grep` route is POST because it takes a request body, but
 *     is explicitly classified as a node-scoped read.
 */
const node = (level: ApiKeyPermissionLevel): ProcedurePermissionPolicy => ({
  level,
  scope: "node",
});
const workspace = (level: ApiKeyPermissionLevel): ProcedurePermissionPolicy => ({
  level,
  scope: "workspace",
});

/**
 * Exhaustive policy for the current Busabase contract. A contract-parity test
 * fails when a procedure is added without an explicit decision here.
 */
export const PROCEDURE_PERMISSION_POLICY: Record<string, ProcedurePermissionPolicy> = {
  "auth.verify": workspace("read"),
  // The space's member roster, for a `member` field's picker. A workspace read,
  // not a node read: it is not about any one node's contents, and it reveals only
  // what a member can already see on any Change Request or comment thread in the
  // space (the same `UserRefVO`, resolved by the same host seam).
  "spaces.members": workspace("read"),
  // One of them, for the card behind a name: the same read, with less in it.
  "spaces.person": workspace("read"),
  // The groups a task can be given to: the same kind of read, for the same picker.
  "spaces.teams": workspace("read"),
  search: node("read"),
  "searchMetrics.report": node("read"),
  grep: node("read"),
  "nodes.list": node("read"),
  // The unified typed-detail read that replaced `docs.get` / `files.get` /
  // `folders.get` / `fileTrees.get`. Still a plain node-scoped read: the
  // per-node ACL inside busabase-core decides which nodes resolve at all.
  "nodes.get": node("read"),
  "files.listVersions": node("read"),
  // Read, same as `nodes.get`: these are the node's own prompts, split into a
  // separate call for size, not for secrecy — anyone who can read the node can
  // read them.
  "nodes.getAgentPrompts": node("read"),
  "nodes.searchByName": node("read"),
  // Which Doc/HTML node Home shows as the space's welcome page. Reading it
  // reveals only a node id (the node itself still goes through `nodes.get` and
  // its per-node ACL); choosing it is workspace configuration, like instructions.
  "spaceWelcome.get": workspace("read"),
  "spaceWelcome.update": workspace("manage"),
  // A personal view preference, like a subscription: any reader may keep one.
  "folderFocus.get": workspace("read"),
  "folderFocus.set": workspace("read"),
  "folderFocus.setDefault": workspace("manage"),
  "folderFocus.subtree": workspace("read"),
  // Playbook discovery. Plain node reads: search returns only skills and
  // prompts on nodes the caller can already read (ACL applied in the SQL, same
  // as `nodes.searchByName`), and get returns a prompt `nodes.getAgentPrompts`
  // would already return, or a SKILL.md `fileTrees.readFile` would. `search` is
  // a POST only because it carries a body, like `grep`.
  "spaceInstructions.get": workspace("read"),
  // Scoped to the caller by the handler: what waits for the person behind the key.
  "waiting.list": node("read"),
  "spaceInstructions.update": workspace("manage"),
  "playbooks.search": node("read"),
  "playbooks.get": node("read"),
  // The dashboard's full catalog. Same filter as `search` (ACL in the SQL), just
  // unranked and unbounded by queries — nothing a reader couldn't already find.
  "playbooks.list": node("read"),
  "nodes.isDescendant": node("read"),
  // The ancestor chain of one node. A `read` for the same reason
  // `nodes.isDescendant` is: it returns ids from the tree the caller can
  // already list, resolved through the same per-node ACL, and reveals nothing
  // a `nodes.list` would not.
  "nodes.ancestors": node("read"),
  // Dashboard tombstone guard. It returns only a node id for active routes and
  // minimal metadata for an archived route the caller can already see.
  "nodes.resolveRouteState": node("read"),
  // ---- changeRequest: the full proposal-lifecycle family (never touches live
  // data), plus amending a still-pending proposal, plus uploading/writing an
  // asset for use inside a not-yet-merged proposal (deliberate inclusion). ----
  "nodes.createChangeRequest": node("changeRequest"),
  "operations.revise": node("changeRequest"),
  "bases.createChangeRequest": node("changeRequest"),
  "bases.createBulkChangeRequest": node("changeRequest"),
  "bases.createBulkUpdateChangeRequest": node("changeRequest"),
  "bases.fieldChangeRequest": node("changeRequest"),
  "bases.lifecycleChangeRequest": node("changeRequest"),
  "records.changeRequest": node("changeRequest"),
  "views.changeRequest": node("changeRequest"),
  "bases.createRecordLayoutChangeRequest": node("changeRequest"),
  "bases.updateRecordLayoutChangeRequest": node("changeRequest"),
  "bases.deleteRecordLayoutChangeRequest": node("changeRequest"),
  "bases.restoreRecordLayoutChangeRequest": node("changeRequest"),
  // Unified content write for doc/whiteboard/workflow/html — replaces
  // `docs.createChangeRequest` (and `docs.updateBody`, below the write tier)
  // with one endpoint whose `autoMerge` is server-decided from the actor's
  // write permission (spec D3). Floor is `changeRequest`, same as every other
  // proposal-creating procedure in this family.
  "nodes.updateContent": node("changeRequest"),
  "fileTrees.createChangeRequest": node("changeRequest"),
  "assets.createUploadUrl": workspace("changeRequest"),
  "assets.confirm": workspace("changeRequest"),
  // The multipart variant of the same upload pair (large files): same floor.
  "assets.createMultipartUpload": workspace("changeRequest"),
  "assets.signMultipartParts": workspace("changeRequest"),
  "assets.completeMultipartUpload": workspace("changeRequest"),
  "assets.abortMultipartUpload": workspace("changeRequest"),
  // Same "upload for a not-yet-merged proposal" reasoning as the asset pair
  // above, but node-scoped rather than workspace-wide: a node icon belongs to
  // one node (see `attachments-logic.ts`'s `nodeIconOwnerId`), and the actual
  // node mutation only lands via `nodes.createChangeRequest`'s `rename` op.
  "nodes.icon.createUploadUrl": node("changeRequest"),
  "nodes.icon.confirm": node("changeRequest"),
  "assets.putText": node("write"),
  "assets.createTextUploadUrl": node("write"),

  // ---- write: applying/rejecting a proposal (including self-merge — the
  // reported gap), plus every direct-write mutation that bypasses the CR flow. ----
  "changeRequests.review": node("write"),
  "changeRequests.setReviewer": node("write"),
  "nodes.setReviewer": node("write"),
  "changeRequests.merge": node("write"),
  "changeRequests.close": node("write"),
  "bases.create": node("write"),
  "bases.createField": node("write"),
  // Same level as `nodes.updateAgentPrompts`, which it is the column version of.
  "bases.updateFieldAgentPrompts": node("write"),
  "docs.create": node("write"),
  "fileTrees.create": node("write"),
  "files.create": node("write"),
  "nodes.move": node("write"),
  "nodes.updateMetadata": node("write"),
  // Same `write` level as metadata: both edit a property of one node the caller
  // can already write to. What separates them is the SHAPE, not the permission —
  // `settings` takes a closed schema Busabase itself acts on, so an unknown key
  // is refused rather than merged in. That is why it is a second endpoint and
  // not another key in the metadata bag.
  "nodes.updateSettings": node("write"),
  // Write, like every other edit to one node's own properties. Its READ sibling
  // is deliberately not here — `nodes.getAgentPrompts` is a plain node read and
  // sits with the other `read` entries.
  "nodes.updateAgentPrompts": node("write"),
  "nodes.toggleFavorite": node("write"),
  // Manage, not write: audit entries are records of what the SYSTEM did, and
  // the only external callers are administrative/agent tooling. At `write` the
  // member baseline would let any member inject enum-valid lifecycle events
  // (e.g. a `change_request.merged` that never happened) into the activity
  // feed. Actor identity is still context-resolved either way — this gates
  // pollution, impersonation was never possible.
  "auditEvents.create": workspace("manage"),
  "assets.updateMetadata": node("write"),
  "assets.delete": node("write"),
  "assets.editContent": node("write"),

  // ---- manage: automation config, bulk export/import, hard delete. ----
  "webhooks.list": workspace("manage"),
  "webhooks.get": workspace("manage"),
  "webhooks.create": workspace("manage"),
  "webhooks.update": workspace("manage"),
  "webhooks.delete": workspace("manage"),
  "webhooks.deliveries": workspace("manage"),
  "webhooks.testFire": workspace("manage"),
  "vault.get": workspace("manage"),
  "vault.update": workspace("manage"),
  "vault.updatePreviewFileCredential": workspace("manage"),
  "vault.clear": workspace("manage"),
  "dump.exportSnapshot": workspace("manage"),
  "dump.exportAssetAttachment": workspace("manage"),
  "dump.exportTables": workspace("manage"),
  "dump.exportAssetText": workspace("manage"),
  "dump.exportAttachment": workspace("manage"),
  "dump.exportDocBodies": workspace("manage"),
  "dump.importBegin": workspace("manage"),
  "dump.importTables": workspace("manage"),
  "dump.importCommit": workspace("manage"),
  "dump.importAbort": workspace("manage"),
  "nodes.purge": node("manage"),
  "nodes.updateVisibility": node("manage"),
  "nodes.principals.list": node("manage"),
  "nodes.principals.add": node("manage"),
  "nodes.principals.remove": node("manage"),
  "nodes.share.get": node("manage"),
  "nodes.share.set": node("manage"),
  "nodes.share.disable": node("manage"),
  "embedLinks.create": workspace("manage"),
  "embedLinks.list": workspace("manage"),
  "embedLinks.listPaged": workspace("manage"),
  "embedLinks.revoke": workspace("manage"),
  // The space-wide "what is publicly shared" listing. `workspace`, not `node`,
  // and deliberately the same posture as `embedLinks.list` right above it:
  // both answer "what access has been handed out across this whole space",
  // which is a governance question about the workspace rather than a read of
  // any one node. The per-node `nodes.share.*` trio below stays node-scoped
  // because each of those IS about one node the caller already named.
  "nodes.share.list": workspace("manage"),

  "nodes.listFavorites": node("read"),
  // Both halves are `read`, including `set`: subscribing or muting changes only
  // the caller's OWN notification preference for a node they can already see —
  // it writes nothing anyone else reads. A viewer must be able to follow a node.
  "nodes.subscription.get": node("read"),
  "nodes.subscription.set": node("read"),
  "auditEvents.list": node("read"),
  "activity.listPaged": node("read"),
  "activity.listForNode": node("read"),
  "activity.listForRecord": node("read"),
  "activity.listForRecordPaged": node("read"),
  "comments.list": node("read"),
  "comments.count": node("read"),
  "comments.mentionable": node("read"),
  // Commenting takes no more than being able to READ the content: a read-only
  // member can ask a question. This table cannot tell a read-only person from a
  // read-only API KEY, and the key must not write anything, so the handlers
  // check the credential themselves (`assertCanWriteComments`). Who may edit,
  // delete or resolve is per comment and is decided there too.
  "comments.create": node("read"),
  "comments.update": node("read"),
  "comments.delete": node("read"),
  "comments.resolve": node("read"),
  "comments.reopen": node("read"),
  // Both are scoped to the caller's own mentions by the handler, never to a
  // supplied user id, so they expose nothing a `read` key could not already
  // reach through `comments.list`. `markMentionsRead` writes only a read
  // stamp on the caller's own rows — that is not content authorship, so
  // holding it to `write` would mean a read-only member could see an unread
  // badge they are not allowed to clear.
  "comments.listMentions": node("read"),
  // Only what the caller may open, checked per discussion by the handler.
  "comments.listDiscussions": node("read"),
  // Tasks follow comments: a read-only member may ask somebody for something or
  // finish what they were asked, a read-only KEY may not. Who may see and change
  // which task is decided per task by the handlers.
  "tasks.list": node("read"),
  "tasks.get": node("read"),
  "tasks.create": node("read"),
  "tasks.update": node("read"),
  "tasks.claim": node("read"),
  "tasks.approve": node("read"),
  // The caller's own and nobody else's: they belong to no space, so no role in
  // one has anything to say about them. The handlers refuse a key that acts for
  // a site's visitors, and a read-only key that would write.
  "personalTasks.list": node("read"),
  "personalTasks.create": node("read"),
  "personalTasks.update": node("read"),
  "personalTasks.remove": node("read"),
  "comments.markMentionsRead": node("read"),
  "agent.listTasks": node("read"),
  // The SSE payload is space-wide and not yet per-event node filtered.
  "live.subscribe": workspace("manage"),

  "bases.list": node("read"),
  "bases.get": node("read"),
  "bases.listDeletedFields": node("read"),
  "bases.getFieldAgentPrompts": node("read"),
  "bases.listViews": node("read"),
  "bases.listRecordLayouts": node("read"),
  "bases.getRecordLayout": node("read"),
  "bases.previewFieldConversion": node("read"),

  "fileTrees.listFiles": node("read"),
  "fileTrees.listEntries": node("read"),
  "fileTrees.readFile": node("read"),
  "fileTrees.previewConfig": workspace("read"),
  // POST because it creates a short-lived provider session, but it neither
  // mutates Busabase data nor exceeds the target Drive's read permission.
  "fileTrees.preparePreview": node("read"),
  "airapps.runLocal": node("write"),
  "airapps.stopLocal": node("write"),
  "airapps.previewStart": node("write"),
  "airapps.previewState": node("read"),
  "airapps.previewStop": node("write"),
  // Website actions that change what the PUBLIC sees — go live, turn the site
  // back on, roll the live address back, choose a short address, bind a domain
  // or make one primary — need `manage`, the level `nodes.share.set` needs: a
  // live site is at least as public as a share link. Preview, logs, environment
  // and the ways of taking a site or an address down (unpublish, unbind a
  // domain, clear the short address) stay at `write`. Mirrors
  // `SITE_PUBLISH_LEVEL` in busabase-core's site-engine.
  "airapps.siteState": node("write"),
  "airapps.siteEnvironment": node("write"),
  "airapps.siteSaveEnvironment": node("write"),
  "airapps.siteReleases": node("write"),
  "airapps.siteLogs": node("write"),
  "airapps.siteRollback": node("manage"),
  "airapps.siteAddress": node("write"),
  "airapps.siteCheckAddress": node("manage"),
  "airapps.siteSetAddress": node("manage"),
  "airapps.siteClearAddress": node("write"),
  "airapps.siteDomains": node("write"),
  "airapps.siteBindDomain": node("manage"),
  "airapps.siteUnbindDomain": node("write"),
  "airapps.siteSetPrimaryDomain": node("manage"),
  "airapps.siteDeployPreview": node("write"),
  "airapps.siteGoLive": node("manage"),
  "airapps.siteRepublish": node("manage"),
  "airapps.siteUnpublish": node("write"),
  // Reading a run is a lookup. Starting or resuming one can execute a
  // sandboxed `run_function` rule or a webhook step (outbound requests), so
  // those calls sit at write. They still do not write records. This table only
  // gates API keys; the handlers assert the same levels on the workflow node
  // for every caller (`authorizeWorkflow` in domains/workflow/logic).
  "workflows.get": node("read"),
  "workflows.list": node("read"),
  // Across workflows, and each run is checked against its own workflow's access.
  "workflows.waiting": node("read"),
  "workflows.start": node("write"),
  "workflows.resume": node("write"),
  "workflows.resumeElapsed": node("write"),
  "workflows.cancel": node("write"),
  "workflows.retry": node("write"),
  "workflows.cancelQueued": node("write"),
  // Read at this layer on purpose: an approval step can name an approver who
  // only reads the workflow. The handler decides — a named approver (or a
  // space manager) for a step that names one, write otherwise — and an agent
  // also needs a write-level key and a step with `allowAgents` on.
  "workflows.decide": node("read"),
  // Schedules are workflows. Listing spans them and filters each by read on its
  // workflow, like `workflows.waiting`. Creating one makes a workflow that will
  // run on its own as the caller, and changing, pausing or resuming one is a
  // write to that workflow, so they sit at write.
  "schedules.list": node("read"),
  "schedules.create": node("write"),
  "schedules.update": node("write"),
  "schedules.pause": node("write"),
  "schedules.resume": node("write"),
  "nodes.readLines": node("read"),

  "forms.list": node("read"),
  "forms.getByNode": node("read"),
  "forms.options": node("read"),
  "forms.create": node("manage"),
  "forms.update": node("manage"),
  "forms.submit": node("changeRequest"),

  "assets.list": node("read"),
  "assets.get": node("read"),
  "assets.download": node("read"),
  "assets.readTextLines": node("read"),

  "install.planFromGithub": workspace("read"),
  /*
   * `write`, not `manage`: installing performs no operation the caller could
   * not already perform by hand, one call at a time.
   *
   * Every procedure the five-pass apply calls tops out at `write` —
   * `bases.create`, `bases.createField`, `docs.create`, `fileTrees.create`,
   * `files.create`, `nodes.updateMetadata`, `nodes.updateAgentPrompts`,
   * `changeRequests.review`/`merge`, with the record and view passes sitting
   * lower still at `changeRequest`. That includes the parts that carry CODE:
   * `skill` and `airapp` are file-tree node types (`makeFileTreeNodeType` sets
   * `creatable: true`), so a member can already create either one and write a
   * Node/Hono project or a `SKILL.md` into it through the ordinary
   * ChangeRequest flow.
   *
   * So the `manage` bar never prevented code from entering a space — it only
   * prevented doing it in one step from a GitHub URL, while leaving the same
   * result reachable by hand. That is a gate on convenience, not on
   * capability, and it cost every `member` the self-serve install path.
   *
   * What install does carry that hand-authoring does not is PROVENANCE: the
   * payload comes from a repository the installer may not have read. That is a
   * supply-chain concern, and a permission tier is the wrong instrument for it
   * — it stops the careful member and not the careless admin. The answer there
   * is disclosure at the point of install (`InstallPlanCountsVO` already
   * reports `skills` and `airapps` separately, and `planFromGithub` is a
   * `read`), not a role check.
   */
  "install.fromGithub": workspace("write"),
  // Same act, same gate: streaming only changes how the result is delivered, so
  // classifying it any differently would make the stream a way around the bar.
  "install.fromGithubStream": workspace("write"),
  // The Template Center's catalog. Sits at the floor rather than beside
  // `install.fromGithub` because it reads a public repository's index and
  // returns nothing about this workspace — a key that may read anything at all
  // is not told less by being shown what exists to install.
  "templates.list": workspace("read"),

  // The operating manual. Static documents about how Busabase works, carrying
  // nothing about this workspace and no way to change it — the floor, for the
  // same reason `templates.list` sits there. Anything stricter would be
  // self-defeating: a `read` key that cannot read the rules it is expected to
  // follow is exactly the situation these routes exist to end.
  "guides.list": workspace("read"),
  "guides.read": workspace("read"),

  // ---- agents: spawning/driving an external ACP agent (Claude Code, Codex,
  // …) is arbitrary local code execution, not scoped to any one node — every
  // procedure in this family sits at the ceiling, same tier as vault/webhooks,
  // except the four published ones. A `write` key already reaches the same
  // agents by creating a schedule and running it, with the same cap on what the
  // agent may do here (read or propose); its own permission prompts still go to
  // a person. `write` is also what stops an agent on this machine from asking
  // another: the connection Busabase hands it is capped at `changeRequest`. A
  // remote agent comes back with a key of its own, so that key's level decides.
  "agents.list": workspace("write"),
  "agents.ask": workspace("write"),
  "agents.getAnswer": workspace("write"),
  "agents.stop": workspace("write"),
  "agents.catalog": workspace("manage"),
  "agents.connections.list": workspace("manage"),
  "agents.connections.connectBuda": workspace("manage"),
  "agents.connections.detail": workspace("manage"),
  "agents.connections.rename": workspace("manage"),
  "agents.computers.list": workspace("manage"),
  "agents.computers.addAgent": workspace("manage"),
  "agents.computers.rename": workspace("manage"),
  "agents.computers.disconnect": workspace("manage"),
  "agents.disconnect": workspace("manage"),
  "agents.deleteHistory": workspace("manage"),
  "agents.routerEnrollment.grants": workspace("manage"),
  "agents.routerEnrollment.mint": workspace("manage"),
  "agents.routerEnrollment.status": workspace("manage"),
  "agents.routerEnrollment.complete": workspace("manage"),
  "agents.routerEnrollment.cancel": workspace("manage"),
  "agents.sessions.list": workspace("manage"),
  "agents.sessions.observation": workspace("manage"),
  "agents.sessions.listPaged": workspace("manage"),
  "agents.sessions.create": workspace("manage"),
  "agents.sessions.prompt": workspace("manage"),
  "agents.sessions.setConfigOption": workspace("manage"),
  "agents.sessions.cancel": workspace("manage"),
  "agents.sessions.close": workspace("manage"),
  "agents.sessions.rename": workspace("manage"),
  "agents.sessions.subscribe": workspace("manage"),
  "agents.sessions.respondToPermission": workspace("manage"),
  "agents.sessions.respondToInput": workspace("manage"),
  "agents.sessions.snapshot": workspace("manage"),
  "agents.sessions.resolveResource": workspace("manage"),

  "changeRequests.list": node("read"),
  // Same data as `list`, addressed by page number instead of cursor — so it must
  // sit at the same level. A read-level gap here would let a numbered page
  // return change requests the cursor listing would have refused.
  "changeRequests.listPage": node("read"),
  // RPC-only dashboard composition of listPage + counts. It exposes no data
  // beyond those two node-scoped reads, so it keeps the same permission floor.
  "changeRequests.inboxSnapshot": node("read"),
  "changeRequests.counts": node("read"),
  "changeRequests.reviewCount": node("read"),
  "changeRequests.get": node("read"),
  "changeRequests.getReviewer": node("read"),
  "nodes.getReviewer": node("read"),
  // CR-only capability: the handler checks active Space, full CR visibility and status.
  // Generic embedLinks.create remains workspace manage (including Node links).
  "changeRequests.createPreviewLink": node("changeRequest"),

  "records.list": node("read"),
  "records.listPage": node("read"),
  "records.count": node("read"),
  "records.groupBy": node("read"),
  "records.get": node("read"),
  // Batched `records.get`: same space + Base-visibility filter per id, so it
  // carries exactly the same node-scoped read floor.
  "records.getMany": node("read"),
  "records.search": node("read"),
  "records.listChangeRequests": node("read"),
  // Read-only dry run of `records.changeRequest` `operation: "revert"`; the
  // write itself stays `node("changeRequest")` like every record edit.
  "records.revertPreview": node("read"),
  "records.listLinks": node("read"),
};

/**
 * Cloud's `/api/v1/members/*` (the cloud contract's `members` group) is not in the
 * table above: that table is keyed to the shared workbench contract, and its
 * exhaustiveness test pins it there. Those routes gate themselves in Cloud's
 * members API logic — the human must be an owner/admin, then the key needs
 * `write` to invite, mint links and approve as `member`, and `manage` to grant
 * `admin`. `MEMBERS_API_OPEN_READS` are the exceptions. Exported so the CLI's help and 403 advice name the levels the server
 * enforces instead of the table's fail-closed `manage`.
 */
export const MEMBERS_API_MIN_KEY_LEVEL: ApiKeyPermissionLevel = "write";
export const MEMBERS_API_ADMIN_GRANT_KEY_LEVEL: ApiKeyPermissionLevel = "manage";
/** The two that any member may call with any key: who is here, and which groups there are. */
export const MEMBERS_API_OPEN_READS: ReadonlySet<string> = new Set([
  "members.list",
  "members.listGroups",
]);
/** What an owner's or admin's key needs before the list also shows emails and roles. */
export const MEMBERS_API_CONTACT_KEY_LEVEL: ApiKeyPermissionLevel = "manage";

/** Backward-compatible level-only export used by older tests/callers. */
export const PROCEDURE_LEVEL_OVERRIDES: Record<string, ApiKeyPermissionLevel> = Object.fromEntries(
  Object.entries(PROCEDURE_PERMISSION_POLICY).map(([path, policy]) => [path, policy.level]),
);

/**
 * `workbenchProcedure.router(busabaseRouter)` is later spread into the
 * `workbench` key of the router the host actually serves, and oRPC resolves
 * `path` against the FULL served router tree, not the sub-router the
 * middleware was attached to — confirmed empirically against both
 * `OpenAPIHandler` and `RPCHandler` (the two handlers actually used in
 * production): a call to `workbench.bases.create` delivers
 * `path: ["workbench", "bases", "create"]` to the middleware, not
 * `["bases", "create"]` as originally assumed. Strip that one known mount-key
 * segment; leave any other shape untouched (e.g. a future direct mount, or a
 * unit test that passes a bare `busabaseRouter`-relative path).
 */
const normalizePath = (path: readonly string[]): string[] =>
  path[0] === "workbench" ? path.slice(1) : [...path];

/**
 * Backward-compatible level-only resolver. HTTP method is deliberately ignored:
 * known paths use the explicit semantic policy and unknown paths fail closed to
 * manage regardless of whether they happen to be GET, POST, or RPC-only.
 */
export function resolveRequiredLevel(
  path: readonly string[],
  _routeMethod: string | undefined,
): ApiKeyPermissionLevel {
  const key = normalizePath(path).join(".");
  const override = PROCEDURE_LEVEL_OVERRIDES[key];
  if (override) return override;
  return "manage";
}

export function resolveProcedurePermissionPolicy(
  path: readonly string[],
): ProcedurePermissionPolicy {
  const key = normalizePath(path).join(".");
  return PROCEDURE_PERMISSION_POLICY[key] ?? workspace("manage");
}

/**
 * Input-aware creation permissions: a `changeRequest` key may share a proposal
 * preview, and a `write` key may share one record's read-only detail. Node
 * embeds and link administration (`list`/`listPaged`/`revoke`) retain `manage`.
 *
 * This is intentionally its own function rather than a change to
 * `PROCEDURE_PERMISSION_POLICY`: that table is level-only (keyed on path, not
 * on the request body) and its exhaustiveness test enumerates the contract by
 * path alone, so it has no way to express "this level, but only for one input
 * shape" without breaking that guarantee for every other procedure. Callers
 * that don't have a parsed input yet (route matching before the body is read,
 * e.g. `tunnel-forward.ts`) can still call `resolveProcedurePermissionPolicy`
 * and get the safe `manage` baseline.
 *
 * This does NOT perform the target-specific check (whether the caller
 * holds `changeRequest`+ on every node affected by a proposal, or `write`+ on
 * the Base node owning a record). Core's create path checks those targets;
 * the shared metadata resolver retains manage-only checks for list/revoke.
 */
export function resolveEmbedLinksCreatePermissionPolicy(
  input: { type?: unknown } | null | undefined,
): ProcedurePermissionPolicy {
  if (input?.type === "change-request") return workspace("changeRequest");
  if (input?.type === "record-detail") return node("write");
  return workspace("manage");
}

/** What one call needs: the table, and for a new embed link what it is asked to share. */
export function resolveCallPermissionPolicy(
  path: readonly string[],
  input: unknown,
): ProcedurePermissionPolicy {
  return normalizePath(path).join(".") === "embedLinks.create"
    ? resolveEmbedLinksCreatePermissionPolicy(input as { type?: unknown } | null | undefined)
    : resolveProcedurePermissionPolicy(path);
}

/**
 * Settings of the whole workspace, webhooks, imports: there is no proposing them,
 * so a call that is meant to wait as somebody's draft has to be refused. On
 * content the node permissions decide, which turn a write into a proposal.
 */
export function takesEffectAtOnce(path: readonly string[], input: unknown): boolean {
  const { level, scope } = resolveCallPermissionPolicy(path, input);
  return scope === "workspace" && level === "manage";
}

/**
 * `storedLevel == null` → legacy/unset key (every key that existed before
 * this feature shipped, and every key created without picking a level) →
 * full access, zero behavior change. Otherwise ordinal comparison: a level
 * includes everything at or below it.
 */
export function hasApiKeyLevel(
  storedLevel: ApiKeyPermissionLevel | null | undefined,
  required: ApiKeyPermissionLevel,
): boolean {
  if (storedLevel == null) return true;
  return API_KEY_LEVEL_ORDER[storedLevel] >= API_KEY_LEVEL_ORDER[required];
}

/**
 * Caps an actor's space-role-derived permission level at the API key's own
 * stored restriction — the key's level is a coarse per-route gate at the
 * transport boundary (`resolveRequiredLevel`/`hasApiKeyLevel` above); on its
 * own it never limits what busabase-core's node-ACL logic sees for the rest
 * of the request, so a `changeRequest`-only key issued to an agent held by a
 * workspace owner would otherwise resolve node-level checks (e.g. the
 * permission-aware `autoMerge` default) against the OWNER's `manage` level
 * instead of the key's own restriction — exactly the "an over-eager agent's
 * key can act as freely as the human who issued it" gap this file exists to
 * close. `storedLevel == null` (legacy/unset key) applies no cap, matching
 * `hasApiKeyLevel`'s null handling.
 */
export function capApiKeyLevel(
  spaceRoleLevel: ApiKeyPermissionLevel,
  storedLevel: ApiKeyPermissionLevel | null | undefined,
): ApiKeyPermissionLevel {
  if (storedLevel == null) return spaceRoleLevel;
  return API_KEY_LEVEL_ORDER[storedLevel] < API_KEY_LEVEL_ORDER[spaceRoleLevel]
    ? storedLevel
    : spaceRoleLevel;
}

/** What a space may let its plain members do by default. Never `manage`: that is what an admin is. */
export const SPACE_MEMBER_LEVELS = ["write", "changeRequest", "read"] as const;
export type SpaceMemberLevel = (typeof SPACE_MEMBER_LEVELS)[number];

/** A space nobody has set, and every space from before there was anything to set. */
export const DEFAULT_SPACE_MEMBER_LEVEL: SpaceMemberLevel = "write";

/**
 * Maps the cloud host's human workspace roles onto the same ordered permission
 * ladder used by API keys and node ACLs. Unknown/missing roles fail closed to
 * read-only; single-user and remote-tunnel hosts should pass `manage`
 * explicitly because they do not have a cloud membership row.
 *
 * `memberLevel` is the space's own choice for its members
 * (`spaces.memberPermissionLevel`). It is a required argument so that a new
 * caller cannot forget it and hand members more than their space allows; pass
 * `undefined` only for a host that has no such setting. A stored value nobody
 * knows fails closed to read-only.
 *
 * Without a choice `member` is `write`, not `changeRequest`. The narrower baseline made a member
 * a proposer who could never approve anything — not even the change request
 * they had just opened themselves, and not even a folder at the workspace root
 * that nobody else had any claim on. The UI offered the approve/request-changes
 * panel anyway and the click came back `Requires write workspace access or
 * write access on every target node`, so the role read as broken rather than
 * as deliberate. A member is a colleague inside the workspace: they write, and
 * they review each other. `manage` (webhooks, vault, node visibility,
 * principals, public shares, purge) stays with owner/admin, which is where the
 * decisions that affect the whole space belong.
 *
 * This baseline only ever applies to nodes a member can already SEE by default
 * — `getEffectiveNodeLevel` starts from `null`, not from the baseline, for a
 * private subtree or (in Restricted mode) an unmarked one. Delegated access to
 * a closed folder is still exactly what its explicit grants say, so raising the
 * baseline does not reach into anything an admin has deliberately closed off.
 */
export function permissionLevelForSpaceRole(
  role: string | null | undefined,
  memberLevel: SpaceMemberLevel | null | undefined,
): ApiKeyPermissionLevel {
  if (role === "owner" || role === "admin") return "manage";
  if (role !== "member") return "read";
  const level = memberLevel ?? DEFAULT_SPACE_MEMBER_LEVEL;
  return SPACE_MEMBER_LEVELS.includes(level) ? level : "read";
}
