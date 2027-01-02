/**
 * The list of addresses, and what an agent gets at each one.
 *
 * People hand their agent a page address and nothing else. This is the one place that says what
 * the agent then reads. Every page is listed, including the ones where nothing special happens, so
 * a new page is a decision rather than an oversight: `agent-addresses.test.ts` fails when a route
 * of the workbench has no row here. A host with more pages of its own (Busabase Cloud: sign-in,
 * billing, the public site) keeps a list in the same format and matches it the same way.
 *
 * Pure and isomorphic.
 */

import { listNodeTypes } from "busabase-contract/domains";

export type AgentAnswer =
  /** Instructions for working on what the address points at. */
  | "guide"
  /** The page's own text, as Markdown. */
  | "content"
  /** Only a person can do this (sign in, pay, approve): hand them the link. */
  | "person"
  /** The same page everyone gets. */
  | "page";

export interface AgentAddress {
  id: string;
  /**
   * Path patterns. `:name` is one segment, `:name=abc` one segment that starts with `abc`, and a
   * final `*` anything that follows. The first row that matches wins.
   */
  paths: readonly string[];
  answer: AgentAnswer;
  /** What is at the address, as the end of "this is …". */
  about: string;
}

/** Everything a workspace address can name. Also the `:names` its patterns may use. */
export interface AgentTargetIds {
  nodeType?: string;
  /** Node id, or its slug when the address came from a browser's address bar. */
  nodeId?: string;
  recordId?: string;
  viewId?: string;
  fieldSlug?: string;
  changeRequestId?: string;
  operationId?: string;
  taskId?: string;
  taskGroupId?: string;
  assetId?: string;
  agentSlug?: string;
  personId?: string;
  templateName?: string;
}

export interface WorkspaceAddress extends AgentAddress {
  answer: "guide";
  /** `busabase-cli` commands that read it, without the program name and the space. */
  read: (ids: AgentTargetIds) => string[];
  /** Said after the commands, when the page needs a word of its own. */
  note?: (site: string) => string;
  /** Where the work stops. Space-level pages share one rule: see `agent-guide-doc.ts`. */
  scope?: (ids: AgentTargetIds) => string;
}

const nodeGet = ({ nodeType, nodeId }: AgentTargetIds): string =>
  `nodes get --node-id ${nodeId} --type ${nodeType} --output json`;

const page = (
  id: string,
  about: string,
  read: string[],
  extra: Partial<Pick<WorkspaceAddress, "paths" | "note">> = {},
): WorkspaceAddress => ({
  id,
  paths: [`/${id}`],
  answer: "guide",
  about,
  read: () => read,
  ...extra,
});

const templateNote = (site: string): string =>
  `To help them choose a template and install it, follow this instead: ${site}/templates.skill`;

const detailTypes = listNodeTypes()
  .filter((nodeType) => nodeType.capabilities.hasDetail)
  .map((nodeType) => nodeType.type);

/** Pages inside a space. Paths are relative to the space, as `<workspace>.busabase.com` has them. */
export const WORKSPACE_ADDRESSES: readonly WorkspaceAddress[] = [
  page("home", "the home page of a space", ["space overview"], { paths: ["/", "/home"] }),
  {
    id: "change-request",
    paths: ["inbox", "change-requests"].flatMap((base) => [
      `/${base}/:changeRequestId`,
      `/${base}/:changeRequestId/:operationId`,
    ]),
    answer: "guide",
    about: "one proposed change, waiting or already decided",
    read: ({ changeRequestId }) => [
      `change-requests get --change-request-id ${changeRequestId} --output json`,
    ],
    scope: ({ changeRequestId, operationId }) =>
      `Start by telling the user, in plain words, what change request \`${changeRequestId}\` would change${operationId ? `, above all its operation \`${operationId}\`` : ""}. Approving, rejecting or merging it is their decision: do it only when they ask for it.`,
  },
  page("inbox", "the inbox of a space: what waits for its people", ["waiting list --output json"]),
  page("change-requests", "the proposed changes of a space, waiting or already decided", [
    "change-requests query --output json",
  ]),
  page("comments", "the discussions of a space", [
    "waiting list --output json",
    // Not `comments list-discussions`: the guide runs the published CLI, and up to 1.21.0 it has no
    // such command.
    "api --method get --path /comments/discussions --query view=open --output json",
  ]),
  page(
    "personal-tasks",
    "this person's own tasks, which nobody else can see",
    ["api --method get --path /personal-tasks --output json", "waiting list --output json"],
    { paths: ["/tasks/personal"] },
  ),
  {
    id: "task-group",
    paths: ["/tasks/:taskGroupId=tgr"],
    answer: "guide",
    about: "several tasks somebody asked for in one go",
    read: ({ taskGroupId }) => [
      `tasks list --view all --status all --group-id ${taskGroupId} --output json`,
    ],
    scope: ({ taskGroupId }) =>
      `Work on the tasks of group \`${taskGroupId}\` only. Hand one over or finish it only when the user asks for that.`,
  },
  {
    id: "task",
    paths: ["/tasks/:taskId"],
    answer: "guide",
    about: "one task",
    read: ({ taskId }) => [`tasks get --task-id ${taskId} --output json`],
    scope: ({ taskId }) =>
      `Work on task \`${taskId}\` only. Take it over, hand it to someone or finish it only when the user asks for that.`,
  },
  page("tasks", "the task list of a space", ["tasks list --output json"]),
  {
    id: "asset",
    paths: ["/assets/:assetId"],
    answer: "guide",
    about: "one uploaded file",
    read: ({ assetId }) => [`assets get --asset-id ${assetId} --output json`],
    scope: ({ assetId }) => `Work on file \`${assetId}\` only.`,
  },
  page("assets", "the uploaded files of a space", ["assets list --output json"]),
  {
    id: "agent",
    paths: ["/agents/new", "/agents/:agentSlug"],
    answer: "guide",
    about: "one of the agents set up in a space",
    read: () => ["agents list --output json"],
  },
  page("agents", "the agents set up in a space", ["agents list --output json"]),
  {
    id: "person",
    paths: ["/members/:personId"],
    answer: "guide",
    about: "one of the people in a space",
    read: ({ personId }) => [
      "members list --output json",
      `tasks list --view assigned --person ${personId} --output json`,
    ],
    scope: ({ personId }) =>
      `Find the person with the id \`${personId}\` in the first answer and call them by name. Ask them for something only when the user wants that.`,
  },
  {
    id: "template",
    paths: ["/templates/:templateName"],
    answer: "guide",
    about: "one ready-made template",
    read: () => ["templates list --output json"],
    note: templateNote,
  },
  page("templates", "the template center", ["templates list --output json"], {
    note: templateNote,
  }),
  page("search", "the search page of a space", ['search --query "<their words>" --output json']),
  page("playbooks", "the skills and saved prompts of a space", ["skills list --output json"]),
  page("activity", "the activity log of a space", ["activity list-paged --output json"]),
  page("schedules", "the scheduled work of a space", ["schedules list --output json"]),
  page("archived", "the trash of a space", [
    "nodes list-archived --output json",
    "bases list --status archived --output json",
  ]),
  page("graph", "the map of how the Bases of a space link to each other", [
    "bases list --output json",
  ]),
  page("apps", "the apps of a space", ["nodes list-file-trees --kind airapp --output json"]),
  page("embed-links", "the embed links of a space", ["embed-links list --output json"]),
  page("shared", "everything a space shares publicly", ["nodes share-list --output json"]),
  // Busabase Cloud only.
  page("insights", "the usage numbers of a space", [
    "space overview",
    "activity list-paged --output json",
  ]),
  page("spaces", "the list of spaces this person belongs to", ["space list --output json"]),
  {
    id: "view",
    paths: ["/base/:nodeId/:viewId=viw"],
    answer: "guide",
    about: "one view of a Base",
    read: (ids) => [
      nodeGet(ids),
      `bases list-views --base-id <the Base's id, from the first command> --output json`,
    ],
    scope: ({ viewId }) =>
      `Show the user what view \`${viewId}\` shows: apply its filters and sorting when you read the records.`,
  },
  {
    id: "node",
    paths: detailTypes.flatMap((type) => [
      `/${type}/:nodeId`,
      `/${type}/:nodeId/activity`,
      ...(type === "base"
        ? [`/${type}/:nodeId/design`, `/${type}/:nodeId/setup`, `/${type}/:nodeId/new`]
        : []),
    ]),
    answer: "guide",
    about: "one item of a space",
    read: (ids) =>
      ids.nodeType === "skill"
        ? [`playbooks get --kind skill --node-id ${ids.nodeId} --output json`]
        : [nodeGet(ids)],
  },
  {
    id: "record",
    paths: [
      "/base/:nodeId/:recordId",
      "/base/:nodeId/:recordId/edit",
      "/base/:nodeId/:recordId/activity",
    ],
    answer: "guide",
    about: "one record of a Base",
    read: (ids) => [nodeGet(ids), `records get --record-id ${ids.recordId} --output json`],
  },
];

export const workspaceAddress = (id: string): WorkspaceAddress => {
  const address = WORKSPACE_ADDRESSES.find((candidate) => candidate.id === id);
  if (!address) throw new Error(`No workspace address "${id}"`);
  return address;
};

const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

const matchPattern = (pattern: string, path: string[]): Record<string, string> | null => {
  const expected = segmentsOf(pattern);
  const open = expected.at(-1) === "*";
  if (open) expected.pop();
  if (open ? path.length < expected.length : path.length !== expected.length) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of expected.entries()) {
    const actual = path[index] ?? "";
    if (!segment.startsWith(":")) {
      if (segment !== actual) return null;
      continue;
    }
    const [name = "", prefix = ""] = segment.slice(1).split("=");
    if (!actual.startsWith(prefix)) return null;
    params[name] = actual;
  }
  return params;
};

/** The row for a path, with the values of its `:names`. */
export const matchAgentAddress = <Address extends AgentAddress>(
  addresses: readonly Address[],
  path: string,
): { address: Address; params: Record<string, string> } | null => {
  const segments = segmentsOf(path);
  for (const address of addresses) {
    for (const pattern of address.paths) {
      const params = matchPattern(pattern, segments);
      if (params) return { address, params };
    }
  }
  return null;
};
