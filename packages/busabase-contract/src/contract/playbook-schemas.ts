/**
 * Playbooks — the skills and custom node prompts a space already defines for a
 * job — top-level, domain-agnostic schemas for `POST /playbooks/search` and
 * `GET /playbooks/{kind}/{nodeId}`.
 *
 * Top-level (like `grep-schemas.ts`) rather than inside one domain's contract,
 * because a playbook is either a Skill node or a prompt stored on ANY node type:
 * the surface composes several domains.
 *
 * The server does no intent recognition. The agent sends several phrasings of
 * what the user wants; the server matches each as a case-insensitive phrase, or
 * failing that by its words, against skill name/slug/description and prompt
 * label (prompt body: phrase only), and ranks. See
 * `apps/busabase/content/spec/agent-playbook-discovery.md` §6.
 *
 * Pure zod — no logic/db imports (client-safe: pulled into the browser bundle
 * and the RN oRPC client's type graph).
 */
import { z } from "zod";
import { IntegrationScopeSchema, IntegrationStatusSchema } from "./integrations";

/** Named so a limit change has exactly one place to edit, and error messages can cite it. */
export const PLAYBOOK_SEARCH_LIMITS = {
  /** Max phrasings per search. */
  maxQueries: 8,
  /** Max characters per phrasing. */
  maxQueryChars: 200,
  /** Default number of items returned for a non-empty search. */
  defaultLimit: 10,
  /** Hard cap on `limit`. */
  maxLimit: 50,
  /** An empty `queries` (browse) returns at most this many, nearest first. */
  browseLimit: 30,
  /** How much of a prompt body (per locale) is matched against. */
  bodyPrefixChars: 500,
  /** Most connected integrations the `integrations` section of a search returns. */
  maxIntegrations: 5,
} as const;

export const PlaybookKindSchema = z.enum(["skill", "prompt"]);
export type PlaybookKind = z.infer<typeof PlaybookKindSchema>;

/** Why an item matched. `name`/`slug`/`description` are skill fields; `label`/`body` are prompt fields. */
export const PlaybookMatchFieldSchema = z.enum(["name", "slug", "description", "label", "body"]);
export type PlaybookMatchField = z.infer<typeof PlaybookMatchFieldSchema>;

const localeSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .describe(
    'Locale for prompt labels and the rendered prompt body, e.g. "en" or "zh-CN". Falls back to English, then to whatever locale the prompt has.',
  );

const playbookSearchInputShape = {
  queries: z
    .array(z.string().max(PLAYBOOK_SEARCH_LIMITS.maxQueryChars))
    .max(PLAYBOOK_SEARCH_LIMITS.maxQueries)
    .default([])
    .describe(
      '2–5 phrasings of what the user wants, in the user\'s language AND in English (e.g. ["记录客户拜访", "log customer visit", "visit"]). Each is matched as a whole phrase, or by its words when the phrase itself is not there; an item hit by more phrasings ranks higher. Empty = browse: every playbook, nearest first (at most 30).',
    ),
  kinds: z
    .array(PlaybookKindSchema)
    .optional()
    .describe('Restrict to "skill" and/or "prompt". Default: both.'),
  nearNodeId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "The node the user is on. Playbooks on that node rank first, then its folder, then ancestor folders (closest first).",
    ),
  inNodeId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Only return playbooks on this node or inside its subtree."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PLAYBOOK_SEARCH_LIMITS.maxLimit)
    .optional()
    .describe("Max items (1–50). Default 10 for a search; 30 for a browse."),
  locale: localeSchema.optional(),
};

/**
 * Closed on purpose (`strictObject`), unlike most inputs. Here an unknown key is
 * not harmless: `{ "query": "…" }` (singular) used to be stripped, leaving
 * `queries` at its `[]` default — browse mode — so a misspelled search came back
 * as a full, plausible-looking list of every playbook. An agent cannot tell that
 * from a real answer. The 400 names the unknown key and the accepted ones.
 */
export const PlaybookSearchInputSchema = z.strictObject(playbookSearchInputShape, {
  error: (issue) =>
    issue.code === "unrecognized_keys"
      ? `Unknown key${issue.keys.length === 1 ? "" : "s"} ${issue.keys
          .map((key) => `"${key}"`)
          .join(", ")}. playbooks search accepts: ${Object.keys(playbookSearchInputShape).join(
          ", ",
        )}${issue.keys.includes("query") ? ' (did you mean "queries", an array of phrasings?)' : ""}.`
      : undefined,
});
export type PlaybookSearchInputDTO = z.input<typeof PlaybookSearchInputSchema>;

/** Fields shared by a search item and a get result: where the playbook lives. */
const playbookLocationShape = {
  kind: PlaybookKindSchema,
  nodeId: z.string(),
  nodeType: z.string(),
  nodeName: z.string(),
  nodeSlug: z.string(),
  /** Folder names from the workspace root down to the node's parent. Tells two same-named playbooks apart. */
  path: z.array(z.string()),
};

// ── Integrations, as playbooks report them ───────────────────────────────────

/**
 * One integration (Linear, Notion, a mailbox, any remote MCP server) connected
 * in Busabase and visible to the caller — the same rows `integrations list`
 * returns for this credential. Never carries a credential. Busabase Cloud only:
 * core has no integration tables, the host supplies these.
 */
export const PlaybookIntegrationVOSchema = z.object({
  /** What `integrations tools` / `integrations call` take. */
  slug: z.string(),
  name: z.string(),
  /** The ready-made provider it was connected from (`linear`, `notion`, `qq-mail`); null for a server connected by URL. */
  provider: z.string().nullable(),
  /** The ready-made provider's one-line description; null for a server connected by URL. */
  description: z.string().nullable(),
  scope: IntegrationScopeSchema,
  status: IntegrationStatusSchema,
  /** Set when `status` is not `active`: what is wrong and who can fix it. */
  statusMessage: z.string().nullable(),
  /** Whether the credential making this request may call its tools. */
  canCall: z.boolean(),
});
export type PlaybookIntegrationVO = z.infer<typeof PlaybookIntegrationVOSchema>;

/** A ready-made provider the host can connect (`integrations connect --provider <provider>`). */
export const PlaybookIntegrationProviderVOSchema = z.object({
  provider: z.string(),
  name: z.string(),
  description: z.string(),
});
export type PlaybookIntegrationProviderVO = z.infer<typeof PlaybookIntegrationProviderVOSchema>;

/**
 * Everything the host knows about integrations for this caller, in one read:
 * what is connected and visible, which ready-made providers exist, and where a
 * person connects one. Database and catalog only — never a call to a provider.
 * The shape the host hook returns; not itself an API response.
 */
export const PlaybookIntegrationsSnapshotSchema = z.object({
  connected: z.array(PlaybookIntegrationVOSchema),
  catalog: z.array(PlaybookIntegrationProviderVOSchema),
  /** Settings pages where a person connects one, e.g. `/dashboard?settings=account&tab=integrations`. */
  settingsUrls: z.object({ personal: z.string(), space: z.string() }),
});
export type PlaybookIntegrationsSnapshot = z.infer<typeof PlaybookIntegrationsSnapshotSchema>;

/**
 * Whether integrations were looked at.
 * - `searched`: yes; an empty list means nothing connected matched.
 * - `unsupported`: this Busabase host has no Integrations (open source, Desktop,
 *   a server from before them) — an empty list says nothing about what the user
 *   has connected elsewhere.
 * - `error`: the host could not read them this time; try again, and don't read
 *   it as "not connected".
 */
export const PlaybookIntegrationsCoverageSchema = z.enum(["searched", "unsupported", "error"]);
export type PlaybookIntegrationsCoverage = z.infer<typeof PlaybookIntegrationsCoverageSchema>;

export const PlaybookIntegrationMatchFieldSchema = z.enum([
  "name",
  "slug",
  "provider",
  "description",
]);
export type PlaybookIntegrationMatchField = z.infer<typeof PlaybookIntegrationMatchFieldSchema>;

export const PlaybookIntegrationSearchItemVOSchema = PlaybookIntegrationVOSchema.extend({
  matchedOn: z.array(PlaybookIntegrationMatchFieldSchema),
});
export type PlaybookIntegrationSearchItemVO = z.infer<typeof PlaybookIntegrationSearchItemVOSchema>;

/**
 * - `ready`: connected, active, and this credential may call it.
 * - `needs_attention`: connected, but not usable yet — it needs (re)connecting,
 *   or this credential may not call it. `hint` says which.
 * - `not_connected`: nothing by that name is connected for this credential.
 * - `unknown`: this host has no Integrations, so it cannot be checked here.
 */
export const PlaybookRequirementStatusSchema = z.enum([
  "ready",
  "needs_attention",
  "not_connected",
  "unknown",
]);
export type PlaybookRequirementStatus = z.infer<typeof PlaybookRequirementStatusSchema>;

/** One integration a skill declares in `SKILL.md` (`metadata.integrations`), checked for this caller. */
export const PlaybookRequiredIntegrationVOSchema = z.object({
  /** As the skill declares it, lowercased: a provider (`linear`) or an integration slug. */
  provider: z.string(),
  /** Display name: the connected integration's, else the ready-made provider's, else `provider`. */
  name: z.string(),
  status: PlaybookRequirementStatusSchema,
  /** The connected integration it resolved to; null when `not_connected` or `unknown`. */
  integration: PlaybookIntegrationVOSchema.nullable(),
  /** What to do next, for the agent, in plain words. */
  hint: z.string(),
});
export type PlaybookRequiredIntegrationVO = z.infer<typeof PlaybookRequiredIntegrationVOSchema>;

/** The `integrations` section of a search: connected integrations whose name, slug, provider or description matched. */
export const PlaybookSearchIntegrationsVOSchema = z.object({
  items: z.array(PlaybookIntegrationSearchItemVOSchema),
  /** Every match, not only the ones returned. */
  total: z.number().int(),
  truncated: z.boolean(),
  /** Present when the section could not be searched (`coverage.integrations` is not `searched`): why. */
  message: z.string().optional(),
});
export type PlaybookSearchIntegrationsVO = z.infer<typeof PlaybookSearchIntegrationsVOSchema>;

export const PlaybookSearchItemVOSchema = z.object({
  ...playbookLocationShape,
  /** Prompts only: the key to pass to `playbooks.get`. */
  key: z.string().optional(),
  /** Prompts only: the label in the requested locale (fallback `en`, then any). */
  label: z.string().optional(),
  /** Prompts only: `read-only` never writes; `change` goes through a change request. */
  intent: z.enum(["read-only", "change"]).optional(),
  /** Skills only: the skill's name. */
  name: z.string().optional(),
  /** Skills only: the skill's description (follows its SKILL.md frontmatter). */
  description: z.string().optional(),
  /**
   * Skills only, on a host with Integrations: integrations this skill declares
   * that are not ready for this credential. `playbooks get` says how to connect
   * each one — do that before starting the skill.
   */
  missingIntegrations: z.array(z.string()).optional(),
  matchedOn: z.array(PlaybookMatchFieldSchema),
  /** For debugging and tests. Rely on the ORDER of `items`, not on this number. */
  score: z.number(),
  updatedAt: z.string(),
});
export type PlaybookSearchItemVO = z.infer<typeof PlaybookSearchItemVOSchema>;

export const PlaybookSearchResultVOSchema = z.object({
  items: z.array(PlaybookSearchItemVOSchema),
  /** Every matching playbook the caller can read — not just the ones returned. */
  total: z.number().int(),
  /** True when `total` is larger than `items`. Narrow the search rather than paging. */
  truncated: z.boolean(),
  /**
   * Connected integrations (Linear, Notion, …) that match the same `queries` —
   * a separate section, never mixed into the ranked `items`. When one matches,
   * it is the way to that tool even if the user did not name it. Optional so an
   * older server's response still parses; see `coverage.integrations`.
   */
  integrations: PlaybookSearchIntegrationsVOSchema.optional(),
  coverage: z.object({
    /** Skill nodes considered (after permission, `kinds`, and `inNodeId` filters). */
    skillsScanned: z.number().int(),
    /** Nodes carrying custom prompts that were considered. */
    promptNodesScanned: z.number().int(),
    /** Whether `integrations` was searched. Absent from servers older than the section. */
    integrations: PlaybookIntegrationsCoverageSchema.optional(),
  }),
});
export type PlaybookSearchResultVO = z.infer<typeof PlaybookSearchResultVOSchema>;

/**
 * `playbooks.list` — the whole catalog, for the dashboard's Playbooks page (the
 * person WRITING playbooks wants to see all of them). Internal RPC only: agents
 * get the ranked, bounded `search` instead, so this never reaches REST or MCP.
 */
export const PLAYBOOK_LIST_LIMITS = {
  /** Hard cap on items returned. `total` still counts everything readable. */
  maxItems: 1000,
  /** Characters of a prompt body shown as its one-line preview. */
  bodyPreviewChars: 200,
} as const;

export const PlaybookListInputSchema = z.object({
  kinds: z
    .array(PlaybookKindSchema)
    .optional()
    .describe('Restrict to "skill" and/or "prompt". Default: both.'),
  locale: localeSchema.optional(),
});
export type PlaybookListInputDTO = z.input<typeof PlaybookListInputSchema>;

/** Days `PlaybookUsageVO.changeRequests30d` looks back. */
export const PLAYBOOK_USAGE_WINDOW_DAYS = 30;

/**
 * Usage of one playbook, from the change requests agents wrote while following
 * it. Every status counts (in review, merged, rejected, …): the question is
 * "do agents find and follow this?", and a rejected change still proves they
 * did — the rejection is about the change, not about the playbook being found.
 */
export const PlaybookUsageVOSchema = z.object({
  /** Change requests citing this playbook created in the last `PLAYBOOK_USAGE_WINDOW_DAYS` days. */
  changeRequests30d: z.number().int(),
  /** ISO time of the newest change request citing it, at any age; null when none ever did. */
  lastUsedAt: z.string().nullable(),
});
export type PlaybookUsageVO = z.infer<typeof PlaybookUsageVOSchema>;

export const PlaybookListItemVOSchema = z.object({
  ...playbookLocationShape,
  /** Prompts only: the key to pass to `playbooks.get`. */
  key: z.string().optional(),
  /** Prompts only: the label in the requested locale (fallback `en`, then any). */
  label: z.string().optional(),
  /** Prompts only: `read-only` never writes; `change` goes through a change request. */
  intent: z.enum(["read-only", "change"]).optional(),
  /** Prompts only: the start of the body in the requested locale, whitespace collapsed. */
  bodyPreview: z.string().optional(),
  /** Skills only: the skill's name. */
  name: z.string().optional(),
  /** Skills only: the skill's description (follows its SKILL.md frontmatter). */
  description: z.string().optional(),
  updatedAt: z.string(),
  /**
   * How often agents cited this playbook on their writes (the `x-busabase-playbook`
   * attribution, spec §11b H1). Counts only change requests the viewer can see.
   * Optional so an older server's response still parses.
   */
  usage: PlaybookUsageVOSchema.optional(),
});
export type PlaybookListItemVO = z.infer<typeof PlaybookListItemVOSchema>;

/** A skill that declares an integration, as the Playbooks page lists it under that integration. */
export const PlaybookIntegrationSkillRefVOSchema = z.object({
  nodeId: z.string(),
  nodeType: z.string(),
  nodeSlug: z.string(),
  name: z.string(),
  path: z.array(z.string()),
});
export type PlaybookIntegrationSkillRefVO = z.infer<typeof PlaybookIntegrationSkillRefVOSchema>;

/**
 * One row of the Playbooks page's Integrations tab: an integration the viewer
 * can see, or one that skills declare and the viewer has not connected.
 */
export const PlaybookListIntegrationVOSchema = z.object({
  /** Stable row key: the integration's `scope:slug`, or `missing:<provider>`. */
  key: z.string(),
  /** The provider skills declare it by, or the slug of a server connected by URL. */
  provider: z.string(),
  name: z.string(),
  /** `ready` / `needs_attention` for a connected one, `not_connected` for one only skills mention. */
  status: PlaybookRequirementStatusSchema,
  integration: PlaybookIntegrationVOSchema.nullable(),
  /** Skills in this space that declare it, sorted by path then name. */
  skills: z.array(PlaybookIntegrationSkillRefVOSchema),
});
export type PlaybookListIntegrationVO = z.infer<typeof PlaybookListIntegrationVOSchema>;

export const PlaybookListIntegrationsVOSchema = z.object({
  /** Connected ones first (personal, then space), then the ones skills need and the viewer lacks. */
  items: z.array(PlaybookListIntegrationVOSchema),
  /** Settings pages where a person connects one (relative to the app). */
  settingsUrls: z.object({ personal: z.string(), space: z.string() }),
});
export type PlaybookListIntegrationsVO = z.infer<typeof PlaybookListIntegrationsVOSchema>;

export const PlaybookListResultVOSchema = z.object({
  /** Sorted by folder path, then skills before prompts, then name/label. */
  items: z.array(PlaybookListItemVOSchema),
  /** Every playbook the caller can read — not just the ones returned. */
  total: z.number().int(),
  /** True when `total` is larger than `items` (more than `PLAYBOOK_LIST_LIMITS.maxItems`). */
  truncated: z.boolean(),
  /**
   * The Integrations tab. Absent when the host has no Integrations (open source,
   * Desktop) — the tab is then hidden, not shown empty.
   */
  integrations: PlaybookListIntegrationsVOSchema.optional(),
});
export type PlaybookListResultVO = z.infer<typeof PlaybookListResultVOSchema>;

export const PlaybookGetInputSchema = z
  .object({
    kind: PlaybookKindSchema,
    nodeId: z.string().trim().min(1),
    key: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Required for a prompt: the `key` from `playbooks.search`."),
    locale: localeSchema
      .optional()
      .describe(
        'Locale for the prompt label and rendered body, e.g. "en" or "zh-CN" — pass the user\'s. Without one (or with a locale the dashboard does not speak) the body is rendered in English and its footer says "Reply in the user\'s language." instead of naming a language.',
      ),
  })
  .superRefine((input, ctx) => {
    if (input.kind === "prompt" && !input.key) {
      ctx.addIssue({ code: "custom", path: ["key"], message: "key is required for a prompt" });
    }
  });
export type PlaybookGetInputDTO = z.input<typeof PlaybookGetInputSchema>;

export const PlaybookFileVOSchema = z.object({
  path: z.string(),
  size: z.number(),
  mimeType: z.string().nullable(),
});
export type PlaybookFileVO = z.infer<typeof PlaybookFileVOSchema>;

export const PlaybookGetVOSchema = z.object({
  ...playbookLocationShape,
  /**
   * What to follow. A prompt: its body rendered exactly as Ask Agent sends it
   * (target line, merge-policy and reply-language footer). A skill: `SKILL.md`.
   */
  content: z.string(),
  /** Prompts only. */
  key: z.string().optional(),
  label: z.string().optional(),
  intent: z.enum(["read-only", "change"]).optional(),
  /** Prompts only: the locale the body was rendered in. */
  locale: z.string().optional(),
  /** Skills only. */
  name: z.string().optional(),
  description: z.string().optional(),
  /** Skills only: every file in the skill. Read more with CLI `skills read-file` / MCP `node_file_read`. */
  files: z.array(PlaybookFileVOSchema).optional(),
  /**
   * Skills only, when its `SKILL.md` declares `metadata.integrations`: each one,
   * checked for this credential. Anything not `ready` must be sorted out BEFORE
   * starting the work — get a connect link with `integrations connect` and give
   * it to the user — rather than failing halfway. This read never creates a link.
   */
  requiredIntegrations: z.array(PlaybookRequiredIntegrationVOSchema).optional(),
});
export type PlaybookGetVO = z.infer<typeof PlaybookGetVOSchema>;

// ── Attribution: which playbook produced a change request ────────────────────

/**
 * The one request header an agent uses to say which playbook it is following:
 * `x-busabase-playbook: <kind>:<nodeId>[:<key>]` (a prompt needs its key). The
 * server validates it and records the playbook on every change request the
 * request creates — see spec §11b (H1). The CLI's `--playbook`, the SDK's
 * `playbook` option, and the MCP `playbook` argument all become this header.
 */
export const BUSABASE_PLAYBOOK_HEADER = "x-busabase-playbook";

/** A parsed, NOT yet validated playbook reference as the caller sent it. */
export interface PlaybookRef {
  kind: PlaybookKind;
  nodeId: string;
  key: string | null;
}

const MAX_PLAYBOOK_REF_CHARS = 512;

/**
 * Parse `<kind>:<nodeId>[:<key>]`. Everything after the second colon is the key
 * (a prompt key may itself contain colons). Returns null for anything
 * malformed — a prompt without a key, a skill with one, an unknown kind — so a
 * bad value is dropped, never guessed at.
 */
export const parsePlaybookRef = (value: string | null | undefined): PlaybookRef | null => {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > MAX_PLAYBOOK_REF_CHARS) return null;
  const first = trimmed.indexOf(":");
  if (first <= 0) return null;
  const kind = PlaybookKindSchema.safeParse(trimmed.slice(0, first));
  if (!kind.success) return null;
  const rest = trimmed.slice(first + 1);
  const second = rest.indexOf(":");
  const nodeId = (second === -1 ? rest : rest.slice(0, second)).trim();
  const key = second === -1 ? null : rest.slice(second + 1).trim() || null;
  if (!nodeId) return null;
  if (kind.data === "prompt" && !key) return null;
  if (kind.data === "skill" && key) return null;
  return { kind: kind.data, nodeId, key };
};

/** Inverse of `parsePlaybookRef`. */
export const formatPlaybookRef = (ref: PlaybookRef): string =>
  ref.key ? `${ref.kind}:${ref.nodeId}:${ref.key}` : `${ref.kind}:${ref.nodeId}`;

/**
 * The playbook a change request (or audit event) was produced by, as a reader
 * sees it. `accessible: false` means the playbook node exists in the record
 * but the current reader cannot read it: only the kind is disclosed, every
 * identifying field is null, and the UI shows "via a playbook" with no link.
 * The label is filled in by the server from the node itself when the write was
 * made — never taken from the caller.
 */
export const PlaybookAttributionVOSchema = z.object({
  kind: PlaybookKindSchema,
  accessible: z.boolean(),
  nodeId: z.string().nullable(),
  /** Prompts only (null for a skill, or when not accessible). */
  key: z.string().nullable(),
  nodeType: z.string().nullable(),
  nodeSlug: z.string().nullable(),
  label: z.string().nullable(),
});
export type PlaybookAttributionVO = z.infer<typeof PlaybookAttributionVOSchema>;
