/**
 * Package domain — the `busabase-package@1` on-disk format (pure zod, client-safe).
 *
 * This is the *distribution* format (`busabase-cli export` → a git repo →
 * `busabase-cli install`), deliberately NOT the `.bbdump` backup format: it
 * carries human-readable VO content (real `.md`, real files, slug-keyed records)
 * and has no slot at all for ids, history, permissions, vault items or webhook
 * secrets — you cannot leak what the format cannot express.
 *
 * Lives in the contract package so the CLI, the server (Phase 2's web-UI
 * install), and any future web consumer validate identically. Pure leaf: zod
 * plus sibling pure contract schemas only.
 */
import { iStringSchema } from "openlib/i18n/i-string";
import { z } from "zod";
import { customAgentPromptsSchema } from "../../contract/node-agent-prompt-schemas";
import {
  fieldHelpSchema,
  fieldNameSchema,
  fieldTypeSchema,
  lookupRollupSchema,
} from "../base/contract/base-schemas";
import {
  gridRowHeightSchema,
  viewFieldSummariesSchema,
  viewFilterConjunctionSchema,
  viewFilterOperatorSchema,
  viewFiltersSchema,
} from "../base/contract/view-schemas";
import {
  mapViewFilters,
  VIEW_FIELD_MAX_WIDTH,
  VIEW_FIELD_MIN_WIDTH,
  VIEW_GROUP_MAX_LEVELS,
} from "../base/types";
import { TemplateManifestSchema } from "./template";

export const PACKAGE_FORMAT = "busabase-package@1";

// ── Layout constants ─────────────────────────────────────────────────────────

export const PACKAGE_MANIFEST_FILENAME = "busabase.json";
export const PACKAGE_CONTENT_DIRNAME = "content";
/**
 * Sibling of `content/`, holding the asset bytes Doc bodies reference
 * (`![](/api/assets/{assetId}/raw)`).
 *
 * It cannot live under `content/`: everything there is interpreted as a node, so
 * an image dropped beside a `.md` would install as a `file` node of its own —
 * a visible junk node next to the Doc, not the Doc's inline image. `assets/` is
 * addressed by asset id instead of by tree position, which is also what lets one
 * image referenced by three Docs be carried once.
 */
export const PACKAGE_ASSETS_DIRNAME = "assets";
export const PACKAGE_NODE_META_FILENAME = "_node.json";
export const PACKAGE_FOLDER_META_FILENAME = "_folder.json";
export const PACKAGE_BASE_FILENAME = "base.json";
export const PACKAGE_RECORDS_FILENAME = "records.ndjson";
/** Sidecar suffix for a `file` node: `quarterly-report.pdf.node.json`. */
export const PACKAGE_NODE_META_SUFFIX = ".node.json";
/**
 * Sidecar suffix for a carried Doc asset: `assets/astm3k9x2.png` +
 * `assets/astm3k9x2.png.asset.json`. Same "bytes plus a JSON sidecar next to
 * them" shape a `file` node already uses — the sidecar carries what the bytes
 * cannot (the SOURCE asset id the Doc bodies reference, the original file name,
 * the mime type, the content hash).
 */
export const PACKAGE_ASSET_META_SUFFIX = ".asset.json";

/**
 * Names the format interprets, so they cannot double as a node's own content at a
 * node directory's ROOT. Deeper levels inside a recognized file-tree node are
 * unrestricted — nothing there is interpreted.
 */
export const PACKAGE_RESERVED_FILENAMES: readonly string[] = [
  PACKAGE_MANIFEST_FILENAME,
  PACKAGE_NODE_META_FILENAME,
  PACKAGE_FOLDER_META_FILENAME,
  PACKAGE_BASE_FILENAME,
  PACKAGE_RECORDS_FILENAME,
];

/** File-tree node types: a directory whose contents are carried verbatim. */
export const PACKAGE_FILE_TREE_NODE_TYPES = ["skill", "airapp", "drive"] as const;
export type PackageFileTreeNodeType = (typeof PACKAGE_FILE_TREE_NODE_TYPES)[number];

/**
 * AI field types. Created in install's pass 2 (not pass 1) because
 * `options.ai.sourceFieldIds` references field ids that only exist once every
 * field is created.
 */
export const PACKAGE_AI_FIELD_TYPES = ["ai_summary", "ai_tags"] as const;

/**
 * Field types whose VALUES the server computes — the field *definitions* are
 * exported, the values are not. Install ignores them if a hand-authored repo
 * includes them anyway.
 */
export const PACKAGE_COMPUTED_FIELD_TYPES: readonly string[] = [
  "created_time",
  "updated_time",
  "created_by",
  "updated_by",
  "auto_number",
  "formula",
  // `lookup` is derived from OTHER records and resolved at read time, so it
  // shows up in `headCommit.payload` like any other value — but exporting it
  // would ship derived data as if it were authored, and install would strip it
  // server-side anyway.
  "lookup",
  ...PACKAGE_AI_FIELD_TYPES,
];

/**
 * Field types whose values are file refs (`attachment`, and `drive` / `skill`,
 * which add a folder path per file). `busabase-package@1` carries no file bytes, so their
 * field DEFINITIONS are exported and their values are dropped — a ref would
 * point at an asset that does not exist in the target space.
 */
export const PACKAGE_FILE_FIELD_TYPES: readonly string[] = ["attachment", "drive", "skill"];

/**
 * Field types whose values only mean something in the space they were written
 * in. An `appUser` value is the id of one person in THAT space's app-user pool
 * (a shop buyer who signed in there); in any other space no such person exists,
 * so the id would show as "Deleted app user" and — worse — a `records/query`
 * owner filter could never match it. A `member` value names people who belong
 * to the source space; whoever installs the template has other members, and a
 * shared template should not carry the source team's user ids. Same treatment
 * as file refs: the field DEFINITION is exported, the values are dropped, and a
 * required column is relaxed so install cannot fail on the empty cells.
 *
 * Space backups (busabase-dump) are a different path and keep every value.
 */
export const PACKAGE_SPACE_BOUND_FIELD_TYPES: readonly string[] = ["appUser", "member"];

/** Field types whose definitions travel in a package but whose values never do. */
export const PACKAGE_VALUELESS_FIELD_TYPES: readonly string[] = [
  ...PACKAGE_FILE_FIELD_TYPES,
  ...PACKAGE_SPACE_BOUND_FIELD_TYPES,
];

/**
 * Field types deferred to install's pass 2. `relation` because
 * `options.targetBaseSlug` only resolves against a base that already exists, and
 * relations may be cyclic (A↔B), so no base ordering satisfies them at
 * `bases.create` time.
 */
export const PACKAGE_DEFERRED_FIELD_TYPES: readonly string[] = [
  "relation",
  // `lookup` hops through a `relation` field on the same Base, and the server
  // rejects a lookup whose relation sibling doesn't exist yet. Since relations
  // are themselves deferred to pass 2, a lookup created in pass 1 would fail
  // validation outright — it has to land in the same pass as the hop it needs.
  "lookup",
  ...PACKAGE_AI_FIELD_TYPES,
];

// ── Limits (v1 guardrails, validated before any write) ───────────────────────

/**
 * Per-file package ceiling. Intentionally tighter than the server's 5GB
 * attachment ceiling so imported packages remain bounded independently. (Files
 * an install writes still pass the host's upload policy, so a host's tighter
 * per-file limit — e.g. Busabase Cloud's Free plan — applies on top.) Kept as a
 * local constant because importing the server-only upload logic would leak it into
 * the client bundle.
 */
export const PACKAGE_MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Total unpacked size across the whole package. */
export const PACKAGE_MAX_TOTAL_BYTES = 250 * 1024 * 1024;
export const PACKAGE_MAX_FILE_COUNT = 5000;
export const PACKAGE_MAX_RECORDS_PER_BASE = 50_000;

// ── Manifest — `busabase.json` ───────────────────────────────────────────────

export const PackageManifestSchema = z.object({
  format: z.literal(PACKAGE_FORMAT),
  /**
   * Default `--into-folder` name. Not the repo name — a repo can host many
   * packages. This is the package's IDENTITY, not a label: it must equal the
   * on-disk directory name and the SKILL.md frontmatter name (enforced by
   * `audit.ts`'s "one identity" rule), and it is used as a slug — CLI sort,
   * `suggestSlug()`, the Dashboard's `/templates/:name` route, and the
   * install-target folder name all key off it verbatim. Deliberately NOT an
   * iString: none of those call sites expect a locale-keyed object, and
   * "the directory name is the package's identity, not a label beside it"
   * (audit.ts) is exactly the argument against ever making it one. A
   * human-facing translated title belongs in `displayName` below, not here.
   */
  name: z.string().min(1),
  /**
   * Optional human-facing card title, shown instead of `name` wherever a
   * template is presented to a reader (never for identity — routing, install
   * folder, CLI sort, and SKILL.md frontmatter matching all still key off
   * `name`, untouched by this field). Absent by default: a package written
   * before this field, or whose author didn't bother, falls back to `name`
   * and renders exactly as before — this is additive, not a migration.
   */
  displayName: iStringSchema.optional(),
  /**
   * The one-line blurb shown on a template's catalog card, and (via
   * `layout-read.ts`) the description on the Folder node created at install
   * time — Folder/node descriptions are already iString-capable text
   * columns, so this single field legitimately serves both. Plain string
   * stays valid forever; nothing that already writes a bare string breaks.
   */
  description: iStringSchema.default(""),
  /**
   * Informational / reserved for a future marketplace index. The real version pin
   * is always the git ref in the install URL.
   */
  version: z.string().optional(),
  author: z.string().optional(),
  license: z.string().optional(),
  homepage: z.string().url().optional(),
  tags: z.array(z.string()).default([]),
  /**
   * Present ⇢ this package is also an Agent Skill (a "template"): see
   * `./template.ts`. Optional and additive — a package without it behaves
   * exactly as before, and a reader that ignores it still installs correctly.
   * The flag alone is not enough to be treated as a template; the root
   * `SKILL.md` must opt in too (`validateTemplate`).
   */
  template: TemplateManifestSchema.optional(),
});
export type PackageManifest = z.infer<typeof PackageManifestSchema>;

// ── Sidecars ─────────────────────────────────────────────────────────────────

/**
 * Scenario Agent prompts for the node this sidecar describes — what a person can
 * ask an agent to DO with it, carried so it survives export → install.
 *
 * Same schema the node's own column and `busabase-cli nodes set-agent-prompts`
 * validate against (50 per node, 80 chars per label, 8 KiB per body per locale),
 * so a package cannot smuggle in a list the API would reject.
 *
 * Optional and absent by default: a package written before this field, or one
 * whose author wrote no prompts, is unchanged on disk and installs exactly as
 * before — the nodes then show their node type's default prompts, which is the
 * behaviour every package had until now.
 *
 * Distinct from `busabase.json`'s template-level `agentPrompts`: that one is a
 * flat list of strings for the Template Center card and the install-time "Ask
 * agent" action, about the template as a whole. This one is per node, structured,
 * and becomes that node's prompts in the dialog after install.
 */
const packageNodeAgentPromptsSchema = customAgentPromptsSchema.optional();

/** `_node.json` — marks a directory as a verbatim-content file-tree node. */
export const PackageFileTreeNodeMetaSchema = z.object({
  type: z.enum(PACKAGE_FILE_TREE_NODE_TYPES),
  /** Node identity when the on-disk directory needs a disambiguating suffix. */
  slug: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  name: z.string().min(1),
  description: z.string().default(""),
  position: z.number().int().optional(),
  agentPrompts: packageNodeAgentPromptsSchema,
});
export type PackageFileTreeNodeMeta = z.infer<typeof PackageFileTreeNodeMetaSchema>;

/** `_folder.json` — optional; also how an empty folder survives git. */
export const PackageFolderMetaSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  /** Defaults to the humanized slug when absent. */
  name: z.string().optional(),
  description: z.string().default(""),
  position: z.number().int().optional(),
  agentPrompts: packageNodeAgentPromptsSchema,
});
export type PackageFolderMeta = z.infer<typeof PackageFolderMetaSchema>;

/** `<filename>.node.json` — optional display metadata for a `file` node. */
export const PackageFileNodeMetaSchema = PackageFolderMetaSchema.extend({
  /** Distinguishes a carried Markdown file from a Doc node. */
  type: z.literal("file").optional(),
  /** The original asset filename, independent of the package's safe node path. */
  fileName: z.string().min(1).optional(),
  mimeType: z.string().min(1).optional(),
});
export type PackageFileNodeMeta = z.infer<typeof PackageFileNodeMetaSchema>;

/**
 * `assets/<file>.asset.json` — the sidecar for one carried Doc asset.
 *
 * `assetId` is the id on the host the package was exported FROM, and it is the
 * whole point of the file: Doc bodies in `content/` reference that id, install
 * mints a brand-new one on the target, and the old→new map is what lets the
 * bodies be rewritten. Without it the bytes would be unattributable and the
 * images would install dead.
 */
export const PackageDocAssetMetaSchema = z.object({
  assetId: z.string().min(1),
  /** The asset's original name, restored on the target so its library entry reads the same. */
  fileName: z.string().min(1),
  mimeType: z.string().min(1),
  /** `sha256:<hex>` when the source host had one — lets the target dedupe instead of re-storing. */
  contentHash: z.string().optional(),
});
export type PackageDocAssetMeta = z.infer<typeof PackageDocAssetMetaSchema>;

/** YAML frontmatter of a `*.md` doc node. */
export const PackageDocFrontmatterSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  name: z.string().min(1),
  description: z.string().default(""),
  position: z.number().int().optional(),
  agentPrompts: packageNodeAgentPromptsSchema,
});
export type PackageDocFrontmatter = z.infer<typeof PackageDocFrontmatterSchema>;

// ── Base serialization — `base.json` ─────────────────────────────────────────

/**
 * Field options as carried by the package. Mirrors the API's `fieldOptionsSchema`
 * except for the three id-bearing keys, which cannot survive a re-id'ing install:
 *
 * | API                       | Package                  | Resolved by |
 * | ------------------------- | ------------------------ | ----------- |
 * | `options.targetBaseId`    | `options.targetBaseSlug` | the SERVER (native alias) |
 * | `options.inverseFieldId`  | `options.inverseFieldSlug`   | install, pass 3 |
 * | `options.reverseOfFieldId` | `options.reverseOfFieldSlug` | install, pass 3 |
 * | `options.ai.sourceFieldIds` | `options.ai.sourceFieldSlugs` | install, pass 3 |
 *
 * `inverseFieldSlug` and `ai.sourceFieldSlugs` are **package-only** keys — the API
 * has no slug alias for them. Install MUST strip both before the options reach the
 * server and patch in the resolved ids afterwards.
 *
 * Everything else (`choices` incl. its ids, `multiple`, `number`, `code`, `date`,
 * `embed`, `attachment`) is carried verbatim — field options are stored verbatim server-side,
 * so choice ids survive and record values referencing them need no remap.
 */
export const PackageFieldOptionsSchema = z
  .object({
    help: fieldHelpSchema.optional(),
    ai: z
      .object({
        model: z.string().optional(),
        prompt: z.string().optional(),
        reviewRequired: z.boolean().optional(),
        /** Package-only — replaces `ai.sourceFieldIds`. */
        sourceFieldSlugs: z.array(z.string()).optional(),
      })
      .optional(),
    attachment: z
      .object({
        maxFiles: z.number().int().positive().optional(),
        allowedMimeTypes: z.array(z.string()).optional(),
        maxFileSize: z.number().int().positive().optional(),
      })
      .optional(),
    choices: z
      .array(
        z.object({
          color: z.string().optional(),
          id: z.string(),
          name: z.string(),
        }),
      )
      .optional(),
    code: z
      .object({
        language: z.string().optional(),
      })
      .optional(),
    date: z
      .object({
        includeTime: z.boolean().optional(),
        timezone: z.string().optional(),
      })
      .optional(),
    embed: z
      .object({
        aspectRatio: z.enum(["16:9", "4:3", "1:1"]).optional(),
        height: z.number().int().positive().max(1200).optional(),
        providers: z.array(z.string()).optional(),
      })
      .optional(),
    /** Mirrors the API's `formula.expression` verbatim — `{slug}` references carry
     *  over unchanged since the package format keys everything by slug already. */
    formula: z
      .object({
        expression: z.string().min(1),
      })
      .optional(),
    /** Package-only — replaces `inverseFieldId`. */
    inverseFieldSlug: z.string().optional(),
    /** Package-only — replaces `reverseOfFieldId` (the forward field's slug in the
     *  target Base). Resolved in install pass 3, like `inverseFieldSlug`. */
    reverseOfFieldSlug: z.string().optional(),
    /** Carried verbatim: the API's own `lookup` config is already keyed entirely
     *  by slug (`relationFieldSlug` / `targetFieldSlug`), so it survives a
     *  re-id'ing install with no package-only alias. The companion `number`
     *  snapshot rides along in the `number` key above. */
    lookup: z
      .object({
        relationFieldSlug: z.string().min(1),
        targetFieldSlug: z.string().min(1),
        rollup: lookupRollupSchema.optional(),
        limit: z.enum(["all", "first"]).optional(),
      })
      .optional(),
    multiple: z.boolean().optional(),
    number: z
      .object({
        format: z.enum(["plain", "currency"]).optional(),
        currency: z.string().optional(),
        locale: z.string().optional(),
      })
      .optional(),
    /** Native API alias — the server resolves it to `targetBaseId`. */
    targetBaseSlug: z.string().optional(),
  })
  .default({});
export type PackageFieldOptions = z.infer<typeof PackageFieldOptionsSchema>;

/** The package-only option keys, which must never reach the API. */
export const PACKAGE_ONLY_FIELD_OPTION_KEYS = ["inverseFieldSlug"] as const;
export const PACKAGE_ONLY_AI_OPTION_KEYS = ["sourceFieldSlugs"] as const;

export const PackageBaseFieldSchema = z.object({
  slug: z.string().min(1),
  name: fieldNameSchema,
  type: fieldTypeSchema,
  required: z.boolean().default(false),
  position: z.number().int(),
  options: PackageFieldOptionsSchema,
  /** A `skill` field's custom prompts, shared by every record's cell in it. */
  agentPrompts: packageNodeAgentPromptsSchema,
});
export type PackageBaseField = z.infer<typeof PackageBaseFieldSchema>;

/** View filter minus the optional, server-populated `fieldId`. */
export const PackageViewFilterSchema = z.object({
  fieldSlug: z.string().min(1),
  operator: viewFilterOperatorSchema,
  value: z.unknown().optional(),
});

/** View sort minus the optional, server-populated `fieldId`. */
export const PackageViewSortSchema = z.object({
  direction: z.enum(["asc", "desc"]),
  fieldSlug: z.string().min(1),
});

/** View grouping level minus the optional, server-populated `fieldId`. */
export const PackageViewGroupBySchema = z.object({
  fieldSlug: z.string().min(1),
  direction: z.enum(["asc", "desc"]).default("asc"),
});

export const PackageViewConfigSchema = z.object({
  filters: viewFiltersSchema
    .transform((conditions) =>
      mapViewFilters(conditions, (filter) => ({
        fieldSlug: filter.fieldSlug,
        operator: filter.operator,
        ...(filter.value !== undefined ? { value: filter.value } : {}),
      })),
    )
    .default([]),
  filterConjunction: viewFilterConjunctionSchema.optional(),
  sorts: z.array(PackageViewSortSchema).default([]),
  visibleFieldSlugs: z.array(z.string()).nullable().optional(),
  fieldOrderSlugs: z.array(z.string()).optional(),
  hiddenFieldSlugs: z.array(z.string()).optional(),
  autoShowNewFields: z.boolean().optional(),
  fieldWidths: z
    .record(z.string().min(1), z.number().int().min(VIEW_FIELD_MIN_WIDTH).max(VIEW_FIELD_MAX_WIDTH))
    .optional(),
  rowHeight: gridRowHeightSchema.optional(),
  /** Grouping minus the optional, server-populated `fieldId` (slugs survive a re-id'ing install). */
  groupBy: z.array(PackageViewGroupBySchema).max(VIEW_GROUP_MAX_LEVELS).optional(),
  fieldSummaries: viewFieldSummariesSchema.optional(),
});
export type PackageViewConfig = z.infer<typeof PackageViewConfigSchema>;

export const PackageViewSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  type: z.literal("table").default("table"),
  config: PackageViewConfigSchema.default({ filters: [], sorts: [] }),
});
export type PackageView = z.infer<typeof PackageViewSchema>;

export const PackageBaseSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  name: z.string().min(1),
  description: z.string().default(""),
  position: z.number().int().optional(),
  /**
   * Informational only — `reviewPolicy` is NOT settable via `bases.create`, so
   * install cannot apply it and warns when it differs from the target's default.
   */
  reviewPolicy: z
    .object({
      kind: z.literal("single"),
      requiredApprovals: z.number(),
    })
    .optional(),
  fields: z.array(PackageBaseFieldSchema).default([]),
  views: z.array(PackageViewSchema).default([]),
  agentPrompts: packageNodeAgentPromptsSchema,
});
export type PackageBase = z.infer<typeof PackageBaseSchema>;

// ── Records — `records.ndjson` ───────────────────────────────────────────────

/**
 * One record per line. `key` is a package-local stable identifier (export uses the
 * SOURCE record id: stable across re-exports → clean git diffs, unique
 * package-wide, and meaningless to the target — install always mints new ids).
 *
 * `fields` is slug-keyed. Relation values are arrays of record `key`s (possibly
 * pointing into another base's `records.ndjson` in the same package), resolved by
 * install's pass 5.
 */
export const PackageRecordLineSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
export type PackageRecordLine = z.infer<typeof PackageRecordLineSchema>;
