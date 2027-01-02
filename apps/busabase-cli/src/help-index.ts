/**
 * What the root `--help` leaves out, and what to use instead.
 *
 * Every contract endpoint becomes a command, so the index grows with the API: 260-odd
 * lines and 51 KB, against the 12 KB the ergonomics spec set for the page an agent
 * reads to orient itself (`apps/busabase/content/spec/cli-agent-ergonomics.md`, A10).
 * Much of that is a second spelling of a command already listed, or plumbing that
 * another command drives.
 *
 * Left out of the INDEX only. Each one still runs, its group's own `--help` still lists
 * it, and `--help-all` prints everything — no script breaks. A test checks that every
 * entry names a real command and points at one the index does show.
 *
 * To add one: the command on the right must do the whole job of the one on the left.
 * "Rarely used" is not a reason; there would be nothing to point the reader at.
 */
const perType = (group: string): Record<string, string> => ({
  [`${group} list`]: "nodes list-file-trees",
  [`${group} get`]: "nodes get-file-tree",
  [`${group} files`]: "nodes files",
  [`${group} read-file`]: "nodes read-file",
  [`${group} create-change-request`]: "nodes files-change-request",
  [`${group} create`]: "nodes create",
});

export const INDEX_OMITTED: Readonly<Record<string, string>> = {
  // ── The same command, pinned to one node type ──
  ...perType("skills"),
  ...perType("drives"),
  ...perType("airapps"),
  "bases create": "nodes create",
  "docs create": "nodes create",
  "folders create": "nodes create",
  "docs get": "nodes get",
  "files get": "nodes get",
  "folders get": "nodes get",
  "bases list-archived": "archived list",
  "nodes list-archived": "archived list",
  "bases archive-lifecycle-change-request": "nodes archive",

  // ── One operation of a command that takes `--operation` / `--action` ──
  "bases create-field-change-request": "bases field-change-request",
  "bases update-field-change-request": "bases field-change-request",
  "bases delete-field-change-request": "bases field-change-request",
  "bases convert-field-change-request": "bases field-change-request",
  "bases reorder-field-change-request": "bases field-change-request",
  "bases restore-field-change-request": "bases field-change-request",
  "records update-change-request": "records change-request",
  "records delete-change-request": "records change-request",
  "records restore-change-request": "records change-request",
  "records revert-change-request": "records change-request",
  "views create-change-request": "views change-request",
  "views update-change-request": "views change-request",
  "views delete-change-request": "views change-request",
  "views restore-change-request": "views change-request",

  // ── A second way to ask the same thing ──
  "auth list": "auth status",
  "users me": "whoami",
  "system health": "health",
  "setup-skill": "skill",
  "nodes update-description": "nodes rename",
  "nodes update-agent-prompts": "nodes set-agent-prompts",
  "records get-by-field": "records by-field-text",
  "records get-many": "records get",
  "change-requests list-page": "change-requests query",
  "change-requests counts": "change-requests query",
  "change-requests get-reviewer": "change-requests set-reviewer",
  "nodes get-reviewer": "nodes set-reviewer",
  "comments count": "comments list",
  "comments list-mentions": "waiting list",
  "assets grep": "grep",
  "assets read-text-lines": "assets read-lines",
  "space-skill get": "space-settings get",
  "space-skill name-new": "skill space",
  "install plan-from-github": "install",
  "install from-github": "install",
  "airapps site-address": "airapps site-state",
  "airapps site-check-address": "airapps site-set-address",

  // ── Steps another command runs for you ──
  "assets create-upload-url": "assets upload",
  "assets confirm": "assets upload",
  "assets create-text-upload-url": "assets put-text",
  "dump export-snapshot": "backup",
  "dump export-tables": "backup",
  "dump export-asset-attachment": "backup",
  "dump export-attachment": "backup",
  "dump export-asset-text": "backup",
  "dump export-doc-bodies": "backup",
  "dump import-begin": "restore",
  "dump import-tables": "restore",
  "dump import-commit": "restore",
  "dump import-abort": "restore",
};

/**
 * Endpoints a Busabase screen or an app's own page calls, never a person or an agent:
 * the MCP catalog withholds the tree and preview ones for the same reason
 * (`AGENT_EXCLUDED_MCP_TOOLS`). Nothing replaces them, so there is nothing to point at.
 */
export const INDEX_INTERNAL: ReadonlySet<string> = new Set([
  "nodes ancestors",
  "nodes is-descendant",
  "nodes resolve-route-state",
  "nodes icon-create-upload-url",
  "nodes icon-confirm",
  "file-trees preview-config",
  "file-trees prepare-preview",
  // An app's sign-in page and its signed-in pages; `app-users list|disable|…` manage users.
  "app-users send-code",
  "app-users verify",
  "app-users session",
  "app-users sign-out",
  "app-users query-records",
  // What `daemon start` sets up to run by itself.
  "daemon run",
  "daemon launch",
]);

export const isLeftOutOfIndex = (path: string): boolean =>
  Object.hasOwn(INDEX_OMITTED, path) || INDEX_INTERNAL.has(path);
