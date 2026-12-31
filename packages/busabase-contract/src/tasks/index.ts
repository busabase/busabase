/**
 * The task registry — the single source both `busabase-cli` and the MCP servers
 * read to build their user-facing surfaces. See `./types.ts` for why the layer
 * exists at all.
 *
 * Adding a task here gives it a CLI command and an MCP tool at once. If it
 * supersedes endpoint-level tools, list them in `supersededMcpTools` so the MCP
 * adapter drops them from the catalog instead of publishing both spellings of
 * the same job.
 */

import { baseFieldChangeTask } from "./base-field";
import {
  changeRequestMergeTask,
  changeRequestQueryTask,
  changeRequestReviewTask,
} from "./change-request";
import {
  nodeFilesChangeRequestTask,
  nodeGetTask,
  nodeListFilesTask,
  nodeListTask,
  nodeReadFileTask,
} from "./file-tree";
import { listArchivedTask } from "./list-archived";
import { nodePermissionTask, nodeShareTask } from "./node-access";
import { nodeArchiveTask } from "./node-archive";
import { nodeCreateTask } from "./node-create";
import { recordBulkUpdateTask } from "./record-bulk-update";
import { recordChangeTask } from "./record-change";
import { recordFindByFieldTask } from "./record-find-by-field";
import { recordLayoutChangeTask, recordLayoutGetTask, recordLayoutListTask } from "./record-layout";
import { recordQueryTask } from "./record-query";
import type { TaskDefinition } from "./types";
import { viewChangeTask } from "./view-change";

export { baseFieldChangeTask } from "./base-field";
export {
  changeRequestMergeTask,
  changeRequestQueryTask,
  changeRequestReviewTask,
} from "./change-request";
export {
  nodeFilesChangeRequestTask,
  nodeGetTask,
  nodeListFilesTask,
  nodeListTask,
  nodeReadFileTask,
} from "./file-tree";
export { listArchivedTask } from "./list-archived";
export { nodePermissionTask, nodeShareTask } from "./node-access";
export { nodeArchiveTask } from "./node-archive";
export { nodeCreateTask } from "./node-create";
export { recordBulkUpdateTask } from "./record-bulk-update";
export { recordChangeTask } from "./record-change";
export { recordFindByFieldTask } from "./record-find-by-field";
export {
  RECORD_LAYOUT_LINK_GUIDANCE,
  recordLayoutChangeTask,
  recordLayoutGetTask,
  recordLayoutListTask,
} from "./record-layout";
export { RECORD_PAGE_FIELD_GUIDANCE } from "./record-page-fields";
export { recordQueryTask } from "./record-query";
export type { BusabaseTaskClient, TaskAnnotations, TaskDefinition, TaskParam } from "./types";
export { taskInputSchema, taskMcpInputSchema, taskParamFlag } from "./types";
export { viewChangeTask } from "./view-change";

// Each task is individually typed at its definition site. The registry is the
// erased view the adapters iterate, and `execute`'s input is contravariant, so
// no concrete object type can stand in for every task here.
export const BUSABASE_TASKS: readonly TaskDefinition<any>[] = [
  nodeCreateTask,
  nodeArchiveTask,
  nodeListTask,
  nodeGetTask,
  nodeListFilesTask,
  nodeReadFileTask,
  nodeFilesChangeRequestTask,
  recordFindByFieldTask,
  recordQueryTask,
  changeRequestQueryTask,
  changeRequestReviewTask,
  changeRequestMergeTask,
  baseFieldChangeTask,
  recordChangeTask,
  recordBulkUpdateTask,
  recordLayoutListTask,
  recordLayoutGetTask,
  recordLayoutChangeTask,
  viewChangeTask,
  nodePermissionTask,
  nodeShareTask,
  listArchivedTask,
];

/**
 * Endpoint-level MCP tools fully covered by a task above, keyed by the tool name
 * the OpenAPI generator produces. The MCP adapter excludes these so a catalog
 * carries one way to do each job rather than two.
 *
 * Kept as tool names (not contract paths) because that is what the MCP layer
 * filters on, and it is the name an agent would actually have seen.
 *
 * NOT listed on purpose:
 *   - `nodes_create_change_request` — `node_create` covers only a single `create`
 *     operation. The endpoint also does `rename`, and composes several operations
 *     into one change request (`ref`/`parentNodeRef` builds a whole subtree
 *     atomically). Excluding it would be a capability regression, not a cleanup.
 *   - `forms_create` — configures an existing node, so it is a second step after
 *     `node_create --type form`, not a duplicate of it.
 *   - `nodes_purge` — no longer a tool at all: permanent delete is UI-only now
 *     (its route is commented out in the contract), so there is nothing to
 *     withhold here.
 */
export const TASK_SUPERSEDED_MCP_TOOLS: readonly string[] = [
  // -> node_create (one call for any node type, with that type's payload)
  "file_trees_create",
  "docs_create",
  "bases_create",
  "files_create",
  // -> record_find_by_field
  "records_search",
  // -> node_list_files_trees / node_get_file_tree / node_files_list /
  //    node_file_read / node_files_change_request. These were fifteen endpoints
  //    differing only in a path prefix until the contract merged them into one
  //    `/file-trees` group; the tasks keep the per-kind vocabulary.
  //
  //    `file_trees_list` / `file_trees_get` are NOT listed any more — those two
  //    routes no longer exist at all (the unified Node surface serves them), so
  //    naming them here would suppress nothing. Same for `docs_get`/`docs_list`/
  //    `files_get`/`files_list`/`folders_get`/`folders_list`: they were never
  //    listed and their endpoints are now gone too. `nodes_get` and `nodes_list`
  //    stay published — they are the replacements, not duplicates of a task.
  "file_trees_list_files",
  "file_trees_read_file",
  "file_trees_create_change_request",
  // -> record_query (always paginated, plus `countOnly`)
  "records_list",
  "records_count",
  // -> change_request_query
  "change_requests_list",
  "change_requests_counts",
  // -> change_request_review / change_request_merge (ids array covers both
  //    the single and the batch endpoint)
  "change_requests_review",
  "change_requests_review_many",
  "change_requests_merge",
  "change_requests_merge_many",
  // -> base_field_change_request ("add" reads better than "create" for a field)
  "bases_field_change_request",
  // -> record_change_request
  "records_change_request",
  // -> record_bulk_update_change_request
  "bases_create_bulk_update_change_request",
  // -> view_change_request
  "views_change_request",
  // -> record_layout_list, record_layout_get and record_layout_change_request
  "bases_list_record_layouts",
  "bases_get_record_layout",
  "bases_create_record_layout_change_request",
  "bases_update_record_layout_change_request",
  "bases_delete_record_layout_change_request",
  "bases_restore_record_layout_change_request",
  // -> node_permission
  "nodes_principals_list",
  "nodes_principals_add",
  "nodes_principals_remove",
  // -> node_share
  "nodes_share_get",
  "nodes_share_set",
  "nodes_share_disable",
  // -> list_archived. Only the deleted-fields listing is fully superseded: it
  //    has no active twin. `nodes_list` / `bases_list` / `bases_list_views` now
  //    serve BOTH states through `?status=`, so excluding them would take the
  //    active listing away from agents too — `list_archived` is the friendlier
  //    wording for the archived side, not a replacement for the endpoint.
  "bases_list_deleted_fields",
];

/**
 * Tools withheld from MCP because they do not belong in an agent's hands —
 * NOT because a task supersedes them. Kept separate from
 * `TASK_SUPERSEDED_MCP_TOOLS` so the reason stays legible: these have no
 * replacement, they are simply out of scope for an agent.
 *
 * The CLI keeps every one of them; `dump` is what `busabase-cli backup` and
 * `restore` are built on.
 */
export const AGENT_EXCLUDED_MCP_TOOLS: readonly string[] = [
  // A stateful export/import session protocol (begin -> tables -> commit/abort)
  // driven by the CLI's backup/restore. An agent has no reason to move raw table
  // rows around, and a half-driven session leaves an import open.
  "dump_export_tables",
  // Snapshot is an SSE stream, and the attachment projection is anchored to
  // the CLI's verified backup. Neither is an ordinary JSON MCP tool call.
  "dump_export_snapshot",
  "dump_export_asset_attachment",
  "dump_export_asset_text",
  "dump_export_doc_bodies",
  "dump_import_begin",
  "dump_import_tables",
  "dump_import_commit",
  "dump_import_abort",
  // Batched `records.get`, shaped for a screen full of relation chips. It is on
  // `/api/v1` for apps; an agent already has `records_get` and `records_list`,
  // and a third way to read the same rows only adds a tool to choose between.
  "records_get_many",
  // Internal tree predicate used by the UI to validate a drag target.
  "nodes_is_descendant",
  // The same category: the sidebar asks for a node's ancestor chain purely to
  // know which folders to expand when it renders. An agent holding a node id
  // already gets its `parentId` from `nodes_get` and the whole shape from
  // `nodes_list`; this adds no reach, only UI plumbing.
  "nodes_ancestors",
  // Dashboard-only tombstone lookup used to choose the archived status page.
  // Agents already have active detail and archived-list tasks.
  "nodes_resolve_route_state",
  // Dashboard/Embed-only preview plumbing. An agent has no use for a rendered
  // preview URL, and invoking prepare would upload a Drive file to the selected
  // third-party provider without adding any data capability for the agent.
  "file_trees_preview_config",
  "file_trees_prepare_preview",
  // Installing a package writes a whole subtree of nodes into the workspace from
  // a third-party GitHub repo. That is a human's decision about what to trust,
  // not a step an agent should take on its own. `busabase-cli install` keeps it.
  "install_plan_from_github",
  "install_from_github",
  // The Vault holds API keys and other credentials, and `vault.get` returns each
  // item's DECRYPTED `value` — `rowToVO` in busabase-core decodes it and the
  // `access.reveal` policy is passed through untouched rather than enforced. So
  // publishing these hands an agent every secret in the workspace, and `clear`
  // wipes them. Busabase Cloud already withholds the whole namespace from its
  // public contract; the self-hosted server was serving them.
  //
  // Credentials reach an agent the way they always have: the server injects the
  // Vault's runtime env into the process it runs. The agent never needs to read
  // them itself.
  "vault_get",
  "vault_update",
  "vault_clear",
  // One human's personal notification state. Both are scoped to the caller from
  // context, so on an agent's credential they resolve to the PERSON who issued
  // it, not to the agent: `listMentions` filters `targetType = "member"`, and an
  // agent's own mentions are `targetType = "agent"` — so there is no reading
  // here an agent could want, only its owner's inbox.
  //
  // `markMentionsRead` is the one that actually costs something. It stamps
  // `readAt` on that person's unread rows, which is the only signal telling them
  // a teammate is waiting on them. An agent clearing it means the mention is
  // delivered, marked read, and never seen by a human — the exact silent-drop
  // this feature exists to end, arriving through the tool catalog instead. A
  // script that wants to forward its own mentions elsewhere still has both over
  // `/api/v1` with the owner's key, where the person chose to point it.
  //
  // What an agent may ask on its owner's behalf is `waiting.list`: it stamps
  // nothing, and says only what still needs the person.
  "comments_list_mentions",
  "comments_mark_mentions_read",
  // The node `[...]` menu's Subscribe / Unsubscribe. Same reasoning as the two
  // mention entries above: scoped to the caller from context, so on an agent's
  // key it reads and rewrites the OWNER's notification preference. Both are
  // already RPC-only (no `.route()`), which keeps them out of every catalog on
  // its own; listing them here means adding a route later still cannot publish
  // them to agents by accident.
  "nodes_subscription_get",
  "nodes_subscription_set",
];
