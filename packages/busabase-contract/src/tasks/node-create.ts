import {
  type CustomAgentPrompts,
  customAgentPromptsSchema,
} from "../contract/node-agent-prompt-schemas";
import { CREATABLE_NODE_TYPES, type CreatableNodeType } from "../domains/registry";
import type { BusabaseTaskClient, TaskDefinition } from "./types";

/**
 * "Create a node" as one task, across all 11 creatable node types.
 *
 * The contract deliberately has several create endpoints, because the types are
 * not uniform: a Skill/Drive/AirApp is created together with a seeded file tree,
 * a Doc with its body, a Base with its fields, a File against an existing Asset.
 * `POST /nodes/change-requests` can create *any* type but carries none of those
 * payloads — so it creates an empty shell for the four types that have one.
 *
 * That is a fine SDK surface and a bad agent surface: it means "create a Skill"
 * has two spellings, only one of which produces a usable Skill, and nothing in
 * the endpoint names says which. This task picks the right endpoint per type so
 * a caller only has to know what they want to build.
 *
 * Dispatch table (each row is a capability the generic endpoint cannot express):
 *   skill | drive | airapp -> {skills,drives,airapps}.create  (files, mergeMode, version)
 *   doc                    -> docs.create                     (body)
 *   base                   -> bases.create                    (fields)
 *   file                   -> files.create                    (assetId)
 *   folder | form | whiteboard | workflow | html -> nodes.createChangeRequest
 *
 * `visibility` applies to every row: the four dedicated endpoints take it as a
 * field, the generic one as the create operation's `metadata.visibility`. Both
 * end up in the same place server-side (`initializeNodeAcl` promotes it into
 * the node's `explicit_visibility`), on the direct path and when a proposal
 * merges.
 *
 * `form` stays on the generic endpoint on purpose: `forms.create` configures an
 * *existing* node (it takes `nodeId` + `targetBaseId`), so it is a second step,
 * not an alternative way to create the node.
 */

const FILE_TREE_TYPES = new Set<CreatableNodeType>(["skill", "drive", "airapp"]);

// Input types read straight off the generated client, so a contract change
// surfaces here as a type error rather than as a silently-dropped field.
type FileTreeCreateInput = Parameters<BusabaseTaskClient["fileTrees"]["create"]>[0];
type DocCreateInput = Parameters<BusabaseTaskClient["docs"]["create"]>[0];
type BaseCreateInput = Parameters<BusabaseTaskClient["bases"]["create"]>[0];
type FileCreateInput = Parameters<BusabaseTaskClient["files"]["create"]>[0];

export interface NodeCreateInput {
  type: CreatableNodeType;
  slug: string;
  name: string;
  description?: string;
  parentNodeId?: string;
  message?: string;
  submittedBy?: string;
  /** Base fields — `--type base` only. */
  fields?: unknown;
  /** Skip the Base's default "Grid view" — `--type base` only. */
  skipDefaultView?: boolean;
  /** Doc body — `--type doc` only. */
  body?: string;
  /** Backing Asset id — `--type file` only. */
  assetId?: string;
  /** Seed files — Skill/Drive/AirApp only. */
  files?: unknown;
  mergeMode?: string;
  /** Every type. Who can see the node; omitted follows the space default + parent. */
  visibility?: string;
  /** Skill/Drive/AirApp only. */
  version?: string;
  autoMerge?: boolean;
  requireReview?: boolean;
  /** Scenario prompts for the node being created — written in a second call. */
  agentPrompts?: unknown;
}

/**
 * Reject a payload aimed at the wrong node type instead of silently dropping it.
 *
 * Silently ignoring `body` on `--type base` is the failure mode that costs an
 * agent a whole review cycle: the call succeeds, the ChangeRequest looks right,
 * and the content it wrote is simply not there.
 */
const rejectMismatchedPayload = (input: NodeCreateInput): void => {
  const type = input.type;
  const wrong: string[] = [];
  if (input.fields !== undefined && type !== "base") wrong.push("fields");
  if (input.skipDefaultView !== undefined && type !== "base") wrong.push("skipDefaultView");
  if (input.body !== undefined && type !== "doc") wrong.push("body");
  if (input.assetId !== undefined && type !== "file") wrong.push("assetId");
  if ((input.files !== undefined || input.mergeMode !== undefined) && !FILE_TREE_TYPES.has(type)) {
    wrong.push(input.files !== undefined ? "files" : "mergeMode");
  }
  // Only the file-tree endpoint has a version to set; every other branch
  // dropped it without a word, which is the failure this function exists for.
  if (input.version !== undefined && !FILE_TREE_TYPES.has(type)) wrong.push("version");
  if (wrong.length > 0) {
    throw new Error(
      `${wrong.join(", ")} ${wrong.length > 1 ? "are" : "is"} not valid for --type ${type}.`,
    );
  }
};

/**
 * Validate `agentPrompts` BEFORE the node is created, against the same schema
 * the dedicated endpoint and `nodes set-agent-prompts` use.
 *
 * Order matters: prompts are written in a second call, so a malformed list
 * discovered afterwards would leave a created node behind and still fail. The
 * caller then has a node they did not expect and an error that reads like the
 * creation failed. Validating first makes the whole task all-or-nothing for the
 * one failure mode the caller can actually fix.
 */
const parseAgentPrompts = (input: NodeCreateInput): CustomAgentPrompts | undefined => {
  if (input.agentPrompts === undefined || input.agentPrompts === null) return undefined;
  const parsed = customAgentPromptsSchema.safeParse(input.agentPrompts);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""}${issue.message}`)
      .join("; ");
    throw new Error(`Invalid agentPrompts — ${detail}`);
  }
  return parsed.data;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * The node id to hang prompts on, or `undefined` when this call did not
 * materialize a node.
 *
 * Every create endpoint returns a `materialized` discriminator, but the
 * materialized half is shaped per type: a Base VO carries the owning `nodeId`,
 * a Doc/File/Skill/Drive/AirApp wraps its node under `node`, and the generic
 * tree endpoint returns a ChangeRequest whose merged create operation names it.
 */
const materializedNodeId = (type: CreatableNodeType, result: unknown): string | undefined => {
  if (!isRecord(result)) return undefined;
  if (result.materialized === false) return undefined;
  if (type === "base") return typeof result.nodeId === "string" ? result.nodeId : undefined;
  if (isRecord(result.node) && typeof result.node.id === "string") return result.node.id;
  // folder | form | whiteboard | workflow | html — a ChangeRequest, which only
  // names a node once it has actually merged.
  if (result.status !== "merged") return undefined;
  const operations = Array.isArray(result.operations) ? result.operations : [];
  const created = operations.find((op) => isRecord(op) && typeof op.nodeId === "string");
  return isRecord(created) ? (created.nodeId as string) : undefined;
};

/**
 * Write the prompts onto the node just created, and report what happened in the
 * task's own result.
 *
 * Two deliberate choices:
 *
 * - **A pending ChangeRequest is reported, never silently dropped.** Review-first
 *   callers get a node id only after a human merges, so the prompts genuinely
 *   cannot be written here. Saying so (with the command that finishes the job)
 *   is the difference between "not yet" and a caller believing prompts exist.
 * - **A server without the dedicated endpoint falls back to the metadata key.**
 *   The CLI and the server ship separately, so a current caller routinely talks
 *   to an older server; `nodes set-agent-prompts` already carries this fallback
 *   for exactly that reason and this path must not be the one that regresses.
 */
const writeAgentPrompts = async (
  client: BusabaseTaskClient,
  type: CreatableNodeType,
  result: unknown,
  agentPrompts: CustomAgentPrompts,
): Promise<unknown> => {
  const nodeId = materializedNodeId(type, result);
  if (!nodeId) {
    return {
      ...(isRecord(result) ? result : { result }),
      agentPromptsWrite: {
        written: false,
        reason:
          "Prompts are addressed by node id, and this call proposed the node for review instead of creating it — there is no node id yet.",
        nextStep:
          "Once the change request merges: busabase-cli nodes set-agent-prompts --node-id <nodeId> --file prompts.json",
      },
    };
  }
  // Write only where the server reads from — the `agent_prompts` column.
  // The former 404 fallback to `metadata.agentPrompts` is gone: the migration
  // that added the column backfilled the old key, so a server old enough to
  // 404 recovers its prompts on upgrade anyway, while a 404 from any other
  // cause used to park the list under a key nothing reads and still report
  // `written: true`. See the same note in `busabase-cli`'s set-agent-prompts.
  await client.nodes.updateAgentPrompts({ nodeId, agentPrompts });
  return {
    ...(isRecord(result) ? result : { result }),
    agentPromptsWrite: { written: true, nodeId, count: agentPrompts.length },
  };
};

const VISIBILITIES = ["private", "workspace", "public"] as const;
type NodeVisibility = (typeof VISIBILITIES)[number];

/**
 * The caller's `visibility`, narrowed. Both surfaces validate the enum before
 * `execute` runs, so an unknown value only arrives through a direct call — and
 * is refused before anything is created rather than forwarded to a server that
 * may strip it.
 */
const requestedVisibility = (input: NodeCreateInput): NodeVisibility | undefined => {
  if (!input.visibility) return undefined;
  const match = VISIBILITIES.find((value) => value === input.visibility);
  if (!match) throw new Error(`visibility must be one of: ${VISIBILITIES.join(", ")}.`);
  return match;
};

/**
 * The visibility a node record DECLARES (its own, not one inherited from a
 * folder). Current servers return it as `explicitVisibility`. A server from
 * before that column kept it in `metadata.visibility` and sends no
 * `explicitVisibility` key at all — the only case the metadata key is read.
 */
const declaredVisibilityOf = (node: unknown): string | null => {
  if (!isRecord(node)) return null;
  if (typeof node.explicitVisibility === "string") return node.explicitVisibility;
  if (node.explicitVisibility !== undefined) return null;
  return isRecord(node.metadata) && typeof node.metadata.visibility === "string"
    ? node.metadata.visibility
    : null;
};

/** What a pending node_create proposal will apply on merge: its `metadata.visibility`. */
const proposedVisibilityOf = (result: unknown): string | null => {
  const operations = isRecord(result) && Array.isArray(result.operations) ? result.operations : [];
  for (const operation of operations) {
    const payload =
      isRecord(operation) && isRecord(operation.headCommit)
        ? operation.headCommit.payload
        : undefined;
    const metadata = isRecord(payload) ? payload.metadata : undefined;
    if (isRecord(metadata) && typeof metadata.visibility === "string") return metadata.visibility;
  }
  return null;
};

interface VisibilityWriteReport {
  applied: false;
  requested: NodeVisibility;
  nodeId?: string;
  actual?: string | null;
  reason: string;
  nextStep: string;
}

const updateVisibilityCommand = (nodeId: string, visibility: NodeVisibility) =>
  `busabase-cli nodes update-visibility --node-id ${nodeId} --visibility ${visibility}`;

/**
 * Confirm the server actually applied the requested `visibility`; return a
 * report when it did not, `undefined` when it did.
 *
 * The CLI ships separately from the server. Against a server that predates
 * create-time visibility for this node type, the endpoint's schema strips the
 * unknown key and the create still succeeds — so without this check the one
 * outcome that matters (the node is NOT private) would read as plain success.
 *
 * - Materialized: the node's own declared visibility must equal the request.
 *   Doc/File/Skill/Drive/AirApp return their node; a Base and a merged change
 *   request do not, so those cost exactly one read-back.
 * - Pending review: there is no node yet, but the proposal is what will merge,
 *   so it must carry the value — read straight off the response, no extra call.
 */
const checkVisibility = async (
  client: BusabaseTaskClient,
  type: CreatableNodeType,
  result: unknown,
  requested: NodeVisibility,
): Promise<VisibilityWriteReport | undefined> => {
  const nodeId = materializedNodeId(type, result);
  if (!nodeId) {
    if (proposedVisibilityOf(result) === requested) return undefined;
    return {
      applied: false,
      requested,
      reason: `Proposed for review, but the change request does not carry visibility "${requested}", so the node will get the default visibility when it merges. The server is older than this client and ignores visibility for ${type} creates.`,
      nextStep: `Once the change request merges: ${updateVisibilityCommand("<nodeId>", requested)}`,
    };
  }
  let actual: string | null;
  try {
    const returned = isRecord(result) && isRecord(result.node) ? result.node : undefined;
    const node = returned?.id === nodeId ? returned : (await client.nodes.get({ nodeId })).node;
    actual = declaredVisibilityOf(node);
  } catch (error) {
    // The node exists either way; failing the task here would read as "not
    // created". Report it unconfirmed — for a privacy request, unconfirmed has
    // to be treated as not applied.
    return {
      applied: false,
      requested,
      nodeId,
      reason: `Created, but reading the node back to confirm visibility "${requested}" failed: ${error instanceof Error ? error.message : String(error)}`,
      nextStep: updateVisibilityCommand(nodeId, requested),
    };
  }
  if (actual === requested) return undefined;
  return {
    applied: false,
    requested,
    nodeId,
    actual,
    reason: `Created, but the node's own visibility is ${actual === null ? "unset (it follows the space default and parent folder)" : `"${actual}"`}, not "${requested}". Either the server is older than this client and ignores visibility for ${type} creates, or a node with this slug already existed and was returned as-is.`,
    nextStep: updateVisibilityCommand(nodeId, requested),
  };
};

/** `autoMerge` is tri-state: unset (permission-aware default), forced on, forced off. */
const mergeIntent = (input: NodeCreateInput): { autoMerge?: boolean } => {
  if (input.requireReview) return { autoMerge: false };
  if (input.autoMerge !== undefined) return { autoMerge: input.autoMerge };
  return {};
};

/**
 * Field definitions arrive as parsed JSON (`--fields-json`, or an MCP argument),
 * so they are `unknown` at this boundary. The element type is taken from the
 * client rather than restated here — the server validates the contents anyway,
 * and a local copy of the 28-member field-type union would drift on the first
 * new field type added.
 */
const asFieldArray = (value: unknown): BaseCreateInput["fields"] | undefined =>
  Array.isArray(value) ? (value as BaseCreateInput["fields"]) : undefined;

/**
 * Dispatch to the endpoint that can actually build this node type. Split out
 * of `execute` so the prompt write that follows reads as its own step.
 */
const createNode = async (
  client: BusabaseTaskClient,
  input: NodeCreateInput,
  visibility: NodeVisibility | undefined,
): Promise<unknown> => {
  const type = input.type;
  const common = {
    slug: input.slug,
    name: input.name,
    description: input.description,
    parentNodeId: input.parentNodeId,
    // All four dedicated create endpoints take it as a top-level field.
    ...(visibility ? { visibility } : {}),
    ...(input.message ? { message: input.message } : {}),
    ...mergeIntent(input),
  };

  if (FILE_TREE_TYPES.has(type)) {
    const payload = {
      ...common,
      // `type` is the contract's discriminator, so the narrowing has to be
      // explicit — `FILE_TREE_TYPES.has` doesn't narrow a plain string.
      type: type as FileTreeCreateInput["type"],
      ...(Array.isArray(input.files) ? { files: input.files as FileTreeCreateInput["files"] } : {}),
      ...(input.mergeMode
        ? { mergeMode: input.mergeMode as FileTreeCreateInput["mergeMode"] }
        : {}),
      ...(input.version ? { version: input.version } : {}),
    };
    return client.fileTrees.create(payload as FileTreeCreateInput);
  }

  if (type === "doc") {
    const payload: DocCreateInput = { ...common, body: input.body ?? "" };
    return client.docs.create(payload);
  }

  if (type === "base") {
    const payload: BaseCreateInput = {
      ...common,
      fields: asFieldArray(input.fields) ?? [],
      ...(input.skipDefaultView ? { defaultView: false } : {}),
    };
    return client.bases.create(payload);
  }

  if (type === "file") {
    // Worded without a CLI flag prefix on purpose: the same message surfaces
    // to an MCP agent, which has an `assetId` argument and no `--asset-id`.
    if (!input.assetId) throw new Error('assetId is required for type "file".');
    const payload: FileCreateInput = { ...common, assetId: input.assetId };
    return client.files.create(payload);
  }

  // folder | form | whiteboard | workflow | html — no type-specific payload,
  // so the generic tree endpoint loses nothing here. `visibility` has no field
  // of its own on this operation; `metadata.visibility` is the create-time
  // spelling every materializer carries through to `initializeNodeAcl`.
  return client.nodes.createChangeRequest({
    message: input.message ?? `Create ${type} ${input.name}`,
    submittedBy: input.submittedBy,
    ...mergeIntent(input),
    operations: [
      {
        kind: "create",
        nodeType: type,
        slug: input.slug,
        name: input.name,
        description: input.description,
        parentNodeId: input.parentNodeId,
        ...(visibility ? { metadata: { visibility } } : {}),
      },
    ],
  });
};

export const nodeCreateTask: TaskDefinition<NodeCreateInput> = {
  name: "node_create",
  cliPath: ["nodes", "create"],
  // Was `nodes create-change-request`. The old name described the usual outcome,
  // not the intent, and was wrong outright with `--auto-merge` (which creates the
  // node directly and files no change request at all).
  cliAliases: ["create-change-request"],
  // Per-type CLI entry points. A human types `bases create`; an agent picks one
  // `node_create` out of a flat list. Same logic underneath either way.
  cliVariants: [
    { path: ["bases", "create"], preset: { type: "base" }, summary: "Create a Base" },
    { path: ["docs", "create"], preset: { type: "doc" }, summary: "Create a Doc" },
    { path: ["skills", "create"], preset: { type: "skill" }, summary: "Create a Skill" },
    { path: ["drives", "create"], preset: { type: "drive" }, summary: "Create a Drive" },
    { path: ["airapps", "create"], preset: { type: "airapp" }, summary: "Create an AirApp" },
    { path: ["folders", "create"], preset: { type: "folder" }, summary: "Create a folder" },
  ],
  summary: "Create a workspace node of any type",
  guidance:
    "If this job may already have a playbook, call playbooks search first. " +
    "One call creates any of the 11 node types with its type-specific payload: `fields` for a Base, `body` for a Doc, `files` for a Skill/Drive/AirApp, `assetId` for a File. " +
    "`visibility` works for every type: pass private when the person asked for something only they (and people they grant) should see. " +
    "Review is permission-aware, decided server-side: this merges immediately when you already have write access on the parent node, and proposes a ChangeRequest for a human otherwise. " +
    "Pass requireReview to always propose instead of merging. " +
    "Before you finish: if the person will come back to this node to do the same job again, pass agentPrompts so the node opens with THEIR job on it instead of the node type's generic list.",
  annotations: { readOnly: false, destructive: false },
  params: [
    {
      name: "type",
      kind: "enum",
      required: true,
      choices: CREATABLE_NODE_TYPES,
      description: "Node type to create.",
    },
    {
      name: "slug",
      kind: "string",
      required: true,
      description: "URL-safe identifier, lowercase letters/digits/hyphens only.",
    },
    { name: "name", kind: "string", required: true, description: "Human-readable node name." },
    { name: "description", kind: "string", description: "Optional node description." },
    {
      name: "parentNodeId",
      kind: "string",
      description: "Parent folder node id. Omit to create at the space root.",
    },
    {
      name: "message",
      kind: "string",
      description:
        'Explanation for the human reviewer. Conventional-commit style, e.g. "Add Products Base for the Q3 catalog".',
    },
    { name: "submittedBy", kind: "string", description: "Producer label recorded on the change." },
    {
      name: "fields",
      appliesWhen: { param: "type", values: ["base"] },
      kind: "json",
      jsonType: "array",
      description:
        'Base fields (--type base only): [{"slug":"title","name":"Title","type":"text"}]. A Base needs at least one field.',
      cliShorthand: {
        flag: "--field",
        placeholder: "<slug:name:type...>",
        description: "field definition, repeatable — shorthand for --fields-json",
        parser: "fieldSpecs",
      },
    },
    {
      name: "skipDefaultView",
      appliesWhen: { param: "type", values: ["base"] },
      kind: "boolean",
      description:
        'Base only. Create the Base WITHOUT its default "Grid view" (a table of every record and field). Only when you add your own views right after with view_change_request — a Base must keep at least one view, and the first one is what it opens on.',
    },
    {
      name: "body",
      kind: "string",
      appliesWhen: { param: "type", values: ["doc"] },
      description:
        "Doc body in Markdown (--type doc only). A fenced `mermaid` block is drawn as a diagram.",
    },
    {
      name: "assetId",
      appliesWhen: { param: "type", values: ["file"] },
      kind: "string",
      description: "Backing Asset id (--type file only). Upload the Asset first.",
    },
    {
      name: "files",
      appliesWhen: { param: "type", values: ["skill", "drive", "airapp"] },
      kind: "json",
      jsonType: "array",
      description:
        'Seed files for a Skill/Drive/AirApp: [{"path":"SKILL.md","content":"..."}]. Layered over the default scaffold unless mergeMode is "replace" — a path you supply REPLACES the scaffold\'s file at that path. ' +
        // SKILL.md is the agent's manual; a root README is the page a person reads, and the
        // Skill detail view opens on it. This is where a skill gets its files, so say it here.
        "For --type skill, also add a root README.html: the page people see first (the skill's Overview tab). Read `busabase-cli guide skill-readme` (MCP: busabase_guide, topic skill-readme) for what goes on it and a template. " +
        // Every AirApp run is `npm install` + `npm run dev` (both engines), so a package.json
        // that overwrites the scaffold's without a `dev` script turns a working default into an
        // app that dies on `Missing script: "dev"` before rendering anything. An agent writing
        // this argument may never have read the airapp resource, so the constraint is restated
        // where the mistake is actually made.
        'For --type airapp the project MUST be runnable by `npm run dev`: give package.json a "dev" script running a plain Node server (`node server.js`, Hono or node:http). ' +
        "A bundler dev server (Vite/webpack/Next) and any native-binary dependency CANNOT boot in the AirApp runtime, and browser files must need no build step.",
    },
    {
      name: "mergeMode",
      appliesWhen: { param: "type", values: ["skill", "drive", "airapp"] },
      kind: "enum",
      choices: ["merge", "replace"],
      description:
        'Skill/Drive/AirApp only. "merge" (default) layers files over the default scaffold; "replace" uses only the files given.',
    },
    {
      name: "visibility",
      kind: "enum",
      choices: VISIBILITIES,
      description:
        'Who can see the node, for every type. "private" hides it from members who have not been granted access; "workspace" shows it to every member; "public" currently behaves as "workspace". ' +
        "Omit to follow the space default and parent folder (a node is never more open than its strictest parent). " +
        "Also applies when this call proposes a ChangeRequest instead: it takes effect when the request merges. " +
        "If the server could not apply it, the result says so in `visibilityWrite` with the command that fixes it.",
    },
    {
      name: "version",
      kind: "string",
      appliesWhen: { param: "type", values: ["skill", "drive", "airapp"] },
      description: "Skill/Drive/AirApp only. Defaults to 0.1.0.",
      // A bare `--version` collides with the CLI's own root `-v, --version`
      // flag: commander resolves that flag at the root command regardless of
      // where it appears in argv, so `nodes create --version 0.4.0` silently
      // printed the CLI's package version instead of setting the app's
      // version. `--app-version` sidesteps the collision outright.
      cliFlag: "--app-version",
    },
    {
      name: "autoMerge",
      kind: "boolean",
      description:
        "Skip review and create immediately if you have write access. Default is permission-aware: merge when you can, otherwise propose.",
    },
    {
      name: "requireReview",
      kind: "boolean",
      description: "Always propose a pending ChangeRequest, even with write access.",
    },
    {
      name: "agentPrompts",
      kind: "json",
      jsonType: "array",
      description:
        "Scenario prompts shown when someone opens this node and asks an agent for something: " +
        '[{"key":"log-visit","label":"Log a customer visit","body":"Add a visit record with today\u0027s date, the contact I name, and a one-line summary.","intent":"change"}]. ' +
        'Write what the PERSON wants in their own words ("Log a customer visit"), not the operation ("Create a record in Visits") — the node type already covers the operations. ' +
        "These are added after the node type\u0027s built-in scenario prompts, so 2-5 real recurring jobs help and a generic pair only repeats the defaults: omit this when you cannot name one. " +
        "Write only the task: Busabase opens every prompt with a line naming the node and space, so do not write `{target}`. " +
        "Stored in a second call after the node exists, so they are skipped (and reported) when this call proposes a ChangeRequest instead of creating the node; add them afterwards with `nodes set-agent-prompts`.",
    },
  ],
  examples: [
    'busabase-cli nodes create --type folder --slug cms --name "内容管理 CMS"',
    'busabase-cli nodes create --type base --slug blog --name "Blog Posts" --field title:Title:text --field body:Body:markdown',
    'busabase-cli nodes create --type doc --slug readme --name "README" --body "# Hello"',
    'busabase-cli nodes create --type doc --slug salaries --name "Salaries" --body "..." --visibility private',
    'busabase-cli nodes create --type skill --slug my-skill --name "My Skill" --files-json @files.json',
    'busabase-cli nodes create --type folder --slug cms --name "CMS" --require-review',
    'busabase-cli nodes create --type base --slug visits --name "Visits" --field title:Title:text --agent-prompts-json @prompts.json',
  ],
  execute: async (client: BusabaseTaskClient, input: NodeCreateInput) => {
    rejectMismatchedPayload(input);
    // Validated before anything is created — see `parseAgentPrompts`.
    const agentPrompts = parseAgentPrompts(input);
    const visibility = requestedVisibility(input);
    const created = await createNode(client, input, visibility);
    const visibilityWrite =
      visibility === undefined
        ? undefined
        : await checkVisibility(client, input.type, created, visibility);
    const result =
      visibilityWrite === undefined
        ? created
        : { ...(isRecord(created) ? created : { result: created }), visibilityWrite };
    return agentPrompts === undefined
      ? result
      : writeAgentPrompts(client, input.type, result, agentPrompts);
  },
};
