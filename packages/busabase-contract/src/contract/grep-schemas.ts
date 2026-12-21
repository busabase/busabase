/**
 * Unified Grep (files + node content + records) — top-level, domain-agnostic
 * schemas for `POST /grep`.
 *
 * Mirrors how `search`'s schemas live top-level in `contract/schemas.ts`
 * rather than inside a single domain's contract: `grep` composes multiple
 * domains (files, node content, Base records), so its schemas belong at the same
 * level as `search`'s, not inside `domains/assets/` or `domains/base/`.
 * The internal files scanner and SDK compatibility adapter keep files-only
 * schemas in `domains/assets/types.ts`. This file intentionally reuses only
 * their numeric default/cap constants (same budget language), never their
 * type names (which would collide: `GrepMatchVO` vs `UnifiedGrepMatchVO`).
 *
 * Pure zod — no logic/db imports (client-safe: pulled into the browser
 * bundle and the RN oRPC client's type graph).
 */
import { z } from "zod";
import {
  GREP_DEFAULT_CONTEXT_LINES,
  GREP_DEFAULT_MAX_MATCHES,
  GREP_HARD_MAX_MATCHES,
  GREP_MAX_CONTEXT_LINES,
  GrepMatchOwnerVOSchema,
} from "../domains/assets/types";

/**
 * Sources Unified Grep can scan. `"records"` (P2b) scans canonical Base
 * record commits (`headCommit.payload`) — never the truncated
 * `busabase_field_values` search projection, per the spec's decision record
 * on why that projection can't back grep.
 */
/**
 * BREAKING (renamed from "docs" in 0.18.0): this source scans the content of
 * EVERY node type that stores a content object — `doc`, `folder`, `html`,
 * `whiteboard` and `workflow` — not just Docs. A folder's optional readme is
 * that object (`…/folder/readme.md`, or `…/folder/readme.html` for an HTML
 * readme); a missing object is an empty body, not an error. The old name described the only type that
 * had been implemented, not the category, and kept the other three silently
 * unsearchable. Narrow with `scope.nodes.types` to get the old doc-only
 * behaviour back explicitly.
 *
 * `"prompts"` scans the custom agent prompts stored on nodes (label and body,
 * every locale). It is exhaustive pattern matching; ranked discovery of a
 * prompt for a job is `playbooks.search`'s job.
 */
export const GrepSourceSchema = z.enum(["files", "nodes", "records", "prompts"]);
export type GrepSource = z.infer<typeof GrepSourceSchema>;

/** Files scope — identical shape to the internal files scanner's `GrepScopeSchema`. */
export const UnifiedGrepFilesScopeSchema = z.object({
  assetIds: z.array(z.string()).optional(),
  /** Drive/Skill mounted path prefix (matches `busabase_asset_usages.path`). */
  drivePath: z.string().optional(),
  mimeTypes: z.array(z.string()).optional(),
});
export type UnifiedGrepFilesScope = z.infer<typeof UnifiedGrepFilesScopeSchema>;

/** Node-content scope — narrow by node id and/or node type; omitted scans every non-archived node that has content. */
export const SearchableNodeTypeSchema = z.enum(["doc", "folder", "html", "whiteboard", "workflow"]);
export type SearchableNodeType = z.infer<typeof SearchableNodeTypeSchema>;

export const UnifiedGrepNodesScopeSchema = z.object({
  nodeIds: z.array(z.string()).optional(),
  /** Narrow to specific node types. Omitted = every type that has content. */
  types: z.array(SearchableNodeTypeSchema).optional(),
});
export type UnifiedGrepNodesScope = z.infer<typeof UnifiedGrepNodesScopeSchema>;

/**
 * Records scope — narrow to specific Bases by id and/or slug (union
 * semantics: a Base is in scope if it matches EITHER list — giving both is
 * not an intersection). Omitted scans every non-archived Base's active
 * records in the current space.
 */
export const UnifiedGrepRecordsScopeSchema = z.object({
  baseIds: z.array(z.string()).optional(),
  baseSlugs: z.array(z.string()).optional(),
});
export type UnifiedGrepRecordsScope = z.infer<typeof UnifiedGrepRecordsScopeSchema>;

export const UnifiedGrepScopeSchema = z.object({
  files: UnifiedGrepFilesScopeSchema.optional(),
  nodes: UnifiedGrepNodesScopeSchema.optional(),
  records: UnifiedGrepRecordsScopeSchema.optional(),
});
export type UnifiedGrepScope = z.infer<typeof UnifiedGrepScopeSchema>;

export const UnifiedGrepInputSchema = z.object({
  pattern: z.string().min(1),
  /** JS RegExp flags, e.g. `"i"` for case-insensitive. */
  flags: z.string().optional().default(""),
  /** Which sources to scan. Omitted = all four (`files`, `nodes`, `records`, `prompts`). */
  sources: z.array(GrepSourceSchema).optional(),
  scope: UnifiedGrepScopeSchema.optional(),
  /**
   * Shared across every scanned source. Each requested source is guaranteed a
   * floor of `floor(maxMatches / sources)` (at least 1); budget a source does
   * not use rolls forward to the next one (files → nodes → records → prompts).
   * One wall-clock deadline covers the whole call. Files and nodes (object
   * storage) run side by side with prompts and records (Postgres); within each
   * pair a source gets an even slice of the time left, and time it does not
   * use rolls forward too.
   */
  maxMatches: z.coerce
    .number()
    .int()
    .min(1)
    .max(GREP_HARD_MAX_MATCHES)
    .optional()
    .default(GREP_DEFAULT_MAX_MATCHES),
  contextLines: z.coerce
    .number()
    .int()
    .min(0)
    .max(GREP_MAX_CONTEXT_LINES)
    .optional()
    .default(GREP_DEFAULT_CONTEXT_LINES),
  // Append optional fields to preserve positional arguments in the generated Python SDK.
  format: z
    .enum(["matches", "grouped"])
    .optional()
    .describe(
      "grouped: when shorter, file hits come back in groups, one per file, with context lines shared between hits sent once; hits from other sources stay in matches. Read both.",
    ),
});
/** Caller input before Zod applies grep defaults. */
export type UnifiedGrepInputDTO = z.input<typeof UnifiedGrepInputSchema>;
/** Parsed input consumed by unified grep logic. */
export type UnifiedGrepInput = z.infer<typeof UnifiedGrepInputSchema>;

/** Fields every source's match carries — real 1-based line/column, so a caller can read exactly around it. */
const grepHitFields = {
  line: z.number().int().positive(),
  /** 1-based character column (not byte offset) of the match start within the line. */
  column: z.number().int().positive(),
  /** The matching line, truncated if it exceeds the long-line guard. */
  text: z.string(),
  before: z.array(z.string()),
  after: z.array(z.string()),
};

export const UnifiedGrepFileMatchVOSchema = z.object({
  source: z.literal("files"),
  assetId: z.string(),
  fileName: z.string(),
  /** Drive/Skill mounted path, or "" when the asset isn't path-mounted (e.g. a File node). */
  drivePath: z.string(),
  /** The node this file belongs to (e.g. which skill a `SKILL.md` hit is in). Absent for unmounted uploads and from older servers. */
  owner: GrepMatchOwnerVOSchema.optional(),
  ...grepHitFields,
});
export type UnifiedGrepFileMatchVO = z.infer<typeof UnifiedGrepFileMatchVOSchema>;

export const UnifiedGrepNodeMatchVOSchema = z.object({
  source: z.literal("nodes"),
  /**
   * Which node type matched. Also tells you how to read `line`: for `doc`,
   * `folder` and `html` it is a real source line; for `whiteboard` and `workflow` the stored
   * object is JSON, so it indexes the EXTRACTED text (one line per authored
   * string, document order) and is not a position to open the file at.
   */
  type: SearchableNodeTypeSchema,
  nodeId: z.string(),
  slug: z.string(),
  name: z.string(),
  ...grepHitFields,
});
export type UnifiedGrepNodeMatchVO = z.infer<typeof UnifiedGrepNodeMatchVOSchema>;

export const UnifiedGrepRecordMatchVOSchema = z.object({
  source: z.literal("records"),
  baseId: z.string(),
  baseSlug: z.string(),
  recordId: z.string(),
  fieldSlug: z.string(),
  ...grepHitFields,
});
export type UnifiedGrepRecordMatchVO = z.infer<typeof UnifiedGrepRecordMatchVOSchema>;

export const UnifiedGrepPromptMatchVOSchema = z.object({
  source: z.literal("prompts"),
  /** The node the custom prompt is stored on. */
  nodeId: z.string(),
  nodeName: z.string(),
  nodeType: z.string(),
  /** The node's slug, for its dashboard route (`/{nodeType}/{nodeSlug}`). */
  nodeSlug: z.string(),
  /** The prompt's key — pass it to `playbooks.get` to open the rendered prompt. */
  key: z.string(),
  /**
   * The prompt's label in the matched locale (falling back like every localized
   * label) — what a person recognises, where `key` is an identifier. Optional
   * for responses from servers older than this field.
   */
  label: z.string().optional(),
  /** Which localized value matched, e.g. `"zh-CN"`; `"default"` when the value is a plain string. */
  locale: z.string(),
  field: z.enum(["label", "body"]),
  ...grepHitFields,
});
export type UnifiedGrepPromptMatchVO = z.infer<typeof UnifiedGrepPromptMatchVOSchema>;

export const UnifiedGrepMatchVOSchema = z.discriminatedUnion("source", [
  UnifiedGrepFileMatchVOSchema,
  UnifiedGrepNodeMatchVOSchema,
  UnifiedGrepRecordMatchVOSchema,
  UnifiedGrepPromptMatchVOSchema,
]);
export type UnifiedGrepMatchVO = z.infer<typeof UnifiedGrepMatchVOSchema>;

/** Honest files coverage preserved from the original files-only scanner. */
export const UnifiedGrepFilesCoverageSchema = z.object({
  scanned: z.number().int().nonnegative(),
  missing: z.array(z.string()),
  stale: z.array(z.string()),
  unsearchable: z.number().int().nonnegative(),
  errored: z.array(z.string()),
  notReached: z.number().int().nonnegative(),
});
export type UnifiedGrepFilesCoverage = z.infer<typeof UnifiedGrepFilesCoverageSchema>;

/** Node-content coverage — simpler than files' (no missing/stale/unsearchable concept for a storage-native node body). */
export const UnifiedGrepNodesCoverageSchema = z.object({
  scanned: z.number().int().nonnegative(),
  /** Node ids whose content read/scan was attempted but failed — NOT a clean "scanned, no match". */
  errored: z.array(z.string()),
  /** Count of in-scope nodes the scan never reached because the deadline/maxMatches budget ran out first. */
  notReached: z.number().int().nonnegative(),
});
export type UnifiedGrepNodesCoverage = z.infer<typeof UnifiedGrepNodesCoverageSchema>;

/** Records coverage — same simple shape as nodes' (no missing/stale/unsearchable concept for canonical commit data). */
export const UnifiedGrepRecordsCoverageSchema = z.object({
  scanned: z.number().int().nonnegative(),
  /** Record ids whose commit-fields read/flatten/scan was attempted but failed — NOT a clean "scanned, no match". */
  errored: z.array(z.string()),
  /** Count of in-scope records the scan never reached because the deadline/maxMatches budget ran out first. */
  notReached: z.number().int().nonnegative(),
});
export type UnifiedGrepRecordsCoverage = z.infer<typeof UnifiedGrepRecordsCoverageSchema>;

/** Custom-prompt coverage — counted per NODE that stores custom prompts, same simple shape as nodes'. */
export const UnifiedGrepPromptsCoverageSchema = z.object({
  scanned: z.number().int().nonnegative(),
  /** Node ids whose stored prompt list failed validation, so it was NOT searched. */
  errored: z.array(z.string()),
  /** Count of in-scope prompt-bearing nodes never reached because the deadline/budget ran out first. */
  notReached: z.number().int().nonnegative(),
});
export type UnifiedGrepPromptsCoverage = z.infer<typeof UnifiedGrepPromptsCoverageSchema>;

export const UnifiedGrepCoverageSchema = z.object({
  files: UnifiedGrepFilesCoverageSchema,
  nodes: UnifiedGrepNodesCoverageSchema,
  records: UnifiedGrepRecordsCoverageSchema,
  /** Always present from this server; optional so a client can read an older server's response. */
  prompts: UnifiedGrepPromptsCoverageSchema.optional(),
});
export type UnifiedGrepCoverage = z.infer<typeof UnifiedGrepCoverageSchema>;

const fileGroupSchema = UnifiedGrepFileMatchVOSchema.omit({
  line: true,
  column: true,
  text: true,
  before: true,
  after: true,
}).extend({
  hits: z
    .array(
      z.tuple([
        z.number().int().nonnegative(),
        grepHitFields.line,
        grepHitFields.column,
        z.number().int().nonnegative(),
        z.number().int().nonnegative(),
      ]),
    )
    .describe(
      "[zero-based index in the full match list, one-based line, one-based column, before count, after count]. Indexes no hit takes are the matches entries, in order.",
    ),
  lines: z
    .record(z.string(), z.string())
    .describe("Text keyed by one-based line number, including context."),
});

export const UnifiedGrepResultVOSchema = z.object({
  /** Deterministic order: every `files` match, then `nodes`, then `records`, then `prompts`. */
  matches: z.array(UnifiedGrepMatchVOSchema),
  /**
   * Only with `format: "grouped"`, when shorter: every file hit, one entry per file. `matches` then
   * keeps only the other sources' hits. `expandGrepGroups` rebuilds the full list.
   */
  groups: z.array(fileGroupSchema).optional(),
  coverage: UnifiedGrepCoverageSchema,
  /** True when any source truncated, or any source has `notReached > 0`. */
  truncated: z.boolean(),
});
export type UnifiedGrepResultVO = z.infer<typeof UnifiedGrepResultVOSchema>;

/**
 * The flat match list a grouped grep result stands for, in the server's order. A hit's index is
 * its position in the full list; the positions no hit takes are the `matches` entries, in order.
 * A result without `groups` comes back as its `matches`.
 */
export const expandGrepGroups = (
  result: Pick<UnifiedGrepResultVO, "matches" | "groups">,
): UnifiedGrepMatchVO[] => {
  if (!result.groups?.length) return result.matches;
  const total = result.groups.reduce((n, group) => n + group.hits.length, result.matches.length);
  const slots = new Map<number, UnifiedGrepMatchVO>();
  for (const { hits, lines, ...file } of result.groups) {
    const read = (n: number) => lines[String(n)] ?? "";
    for (const [index, line, column, before, after] of hits) {
      slots.set(index, {
        ...file,
        line,
        column,
        text: read(line),
        before: Array.from({ length: before }, (_, i) => read(line - before + i)),
        after: Array.from({ length: after }, (_, i) => read(line + 1 + i)),
      });
    }
  }
  const rest = result.matches[Symbol.iterator]();
  const expanded: UnifiedGrepMatchVO[] = [];
  for (let index = 0; index < total; index++) {
    const match = slots.get(index) ?? rest.next().value;
    if (match) expanded.push(match);
  }
  return expanded;
};
