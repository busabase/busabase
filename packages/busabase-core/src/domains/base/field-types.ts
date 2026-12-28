// Single source of truth for base field types — isomorphic (no DB, no React) so
// both the server (validation + computed values) and the client UI (input kind,
// label, column width, read-only) are driven by ONE registry instead of parallel
// switch/if chains scattered across handlers and the dashboard.
//
// Server orchestration lives in field-rules.ts (loops over defs, calls spec.validate
// / spec.compute). The client maps spec.input → a component. Add a field type here
// once and every layer picks it up.
import type { FieldType, LookupRollup } from "busabase-contract/types";
import { type iString, iStringParse, type LocaleType } from "openlib/i18n/i-string";
import { parseDocument } from "yaml";
import { FormulaError, type FormulaValue } from "./formula";
import { evaluateFormulaField } from "./formula/evaluation";
import { findDrivePathProblem } from "./utils/drive-field-value";
import { validateEmbedUrl } from "./utils/embed";
import { WhiteboardFieldValueSchema } from "./utils/whiteboard-value";

/** Minimal field-definition shape both the VO and the persisted row satisfy. */
export interface FieldDef {
  slug: string;
  /** Display name — plain string or locale-keyed record; render via fieldDisplayName. */
  name: iString;
  type: FieldType;
  required?: boolean;
  options?: {
    choices?: ReadonlyArray<{ id: string; name: string; color?: string }>;
    multiple?: boolean;
    targetBaseId?: string;
    /** `relation` only — reverse column of this forward field id (edits go to the forward field). */
    reverseOfFieldId?: string;
    /** Per-field limits for `attachment` and `drive` columns (all optional; see attachmentValidator). */
    attachment?: {
      maxFiles?: number;
      allowedMimeTypes?: ReadonlyArray<string>;
      maxFileSize?: number;
    };
    code?: {
      language?: string;
    };
    /** `date` columns — see `utils/date-value.ts`. */
    date?: {
      includeTime?: boolean;
      timezone?: string;
    };
    embed?: {
      aspectRatio?: "16:9" | "4:3" | "1:1";
      height?: number;
      providers?: ReadonlyArray<string>;
    };
    formula?: {
      expression: string;
      format?: "auto" | "number" | "currency" | "percent" | "date";
      precision?: number;
      currency?: string;
    };
    lookup?: {
      relationFieldSlug: string;
      targetFieldSlug: string;
      rollup?: LookupRollup;
      limit?: "all" | "first";
    };
    number?: {
      format?: "plain" | "currency";
      currency?: string;
      locale?: string;
    };
  } | null;
}

/** Which editor the UI renders for a field type. "computed" → read-only display. */
export type FieldInputKind =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "url"
  | "email"
  | "tel"
  | "checkbox"
  | "select"
  | "multiselect"
  | "relation"
  | "member"
  | "appUser"
  | "attachment"
  | "drive"
  | "skill"
  | "tags"
  | "whiteboard"
  | "computed";

/** Context handed to a system field's value computation at merge time. */
export interface SystemComputeCtx {
  mode: "create" | "update";
  actorId: string;
  timestampIso: string;
  existing: Record<string, unknown>;
  slug: string;
  nextAutoNumber: (slug: string) => number | null;
  /** This field's own definition (options, etc.) — used by `formula` to read
   *  `def.options.formula.expression`; every other computed type ignores it. */
  def: FieldDef;
  /** Every field definition on the base — used by `formula` to type-coerce a
   *  referenced sibling field's raw value; every other computed type ignores it. */
  defs: ReadonlyArray<FieldDef>;
  /** The record's other (non-system) field values for this write — existing
   *  values merged with whatever the caller just supplied. Used by `formula`
   *  to resolve `{slug}` references; every other computed type ignores it. */
  values: Record<string, unknown>;
  /** The record's own id — null on create (not yet assigned when compute
   *  runs) or when no record context applies (e.g. a unit test). Used by
   *  `formula`'s `RECORD_ID()`; every other computed type ignores it. */
  recordId: string | null;
  /** ISO timestamp the record was originally created — `timestampIso` on
   *  create (this write IS the creation), the record's real original
   *  creation time on update. Used by `formula`'s `CREATED_TIME()`; every
   *  other computed type ignores it. */
  recordCreatedAtIso: string | null;
}

export interface FieldTypeSpec {
  type: FieldType;
  /** Human label — used by the field-type picker and the graph view. */
  label: string;
  /** CSS grid column width for the table view. */
  columnWidth: string;
  /** Which editor the UI renders. */
  input: FieldInputKind;
  /**
   * Validate a NON-EMPTY value; return an error message or null when valid.
   * Empty/required handling is done by the caller, not here.
   */
  validate?: (value: unknown, def: FieldDef) => string | null;
  /**
   * Server-managed value computation. Presence of `compute` is what makes a type
   * a "system" field: read-only in the UI and stripped from client input.
   */
  compute?: (ctx: SystemComputeCtx) => unknown;
  /**
   * Server-managed like `compute`, but resolved at READ time instead of write
   * time — so there is no `compute` hook to hang it on. Only `lookup` uses this:
   * its value depends on OTHER records, which can change without this record
   * ever being written, so storing it on the commit would go stale silently.
   * Treated identically to `compute` by `isSystemFieldType` (read-only in the
   * UI, stripped from client input, unconvertible).
   */
  readOnly?: boolean;
}

/**
 * Resolve a field's display name to a string. Server-side messages have no user
 * locale, so this uses iStringParse's default fallback (requested → any → en).
 */
export const fieldDisplayName = (def: Pick<FieldDef, "name">, locale?: LocaleType): string =>
  iStringParse(def.name, locale);

// ── value predicates (shared by the per-type validators) ─────────────────────
// An empty array (`[]`) carries no meaningful value for array-shaped field types
// (attachment / multiselect / relation) — treat it the same as omitted/null/""
// so a required field can't be satisfied by explicitly submitting an empty list.
// This is the single shared gate for every type's "required" check (see
// `isEmptyFieldValue` export below, used by validateRecordFields in
// field-rules.ts), so this one change covers all array-shaped types uniformly.
// A NON-required array field submitting `[]` is unaffected: isEmpty only gates
// the required-check, so it still passes through with no error, same as `undefined`.
const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const isNumeric = (value: unknown): boolean => {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string" && value.trim() !== "") return Number.isFinite(Number(value));
  return false;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[\d\s().-]{6,}$/;

const isValidUrl = (value: unknown): boolean => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

const isValidDate = (value: unknown): boolean => {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  // Reject year <= 0 (e.g. "0000-01-01", or a negative ISO-8601 extended year like
  // "-000001-01-01"). JS's Date constructor happily parses both, but this app only
  // accepts plain ISO date strings — not Postgres's BC/extended-year notation — and
  // Postgres's timestamp columns reject or mis-handle these on insert, surfacing as an
  // unclassified 500 instead of a clean validation error. Use getUTCFullYear() (not
  // getFullYear()) so the check isn't sensitive to the server's local timezone offset.
  return date.getUTCFullYear() > 0;
};

/** Choice membership accepts either the choice id or its display name. */
const choiceMatches = (value: unknown, def: FieldDef): boolean => {
  const choices = def.options?.choices;
  if (!choices || choices.length === 0) return true; // unconstrained
  return choices.some((choice) => choice.id === value || choice.name === value);
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * Absolute per-file ceiling for attachment values, mirroring the upload guard
 * (open-domains/attachments `ATTACHMENT_MAX_FILE_SIZE` = 5GB, re-exported by the
 * upload logic as `MAX_FILE_SIZE`). Duplicated as a local constant so this
 * registry stays free of the attachments package. A host may enforce a tighter
 * per-file limit at upload time (Busabase Cloud: per plan); that is an upload
 * rule, not a value rule, so files stored before a limit existed stay valid.
 */
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024 * 1024;

/**
 * Human-readable byte size for an error message. `Math.round(bytes / (1024*1024))`
 * rounds every sub-~512KB limit down to "0MB" — meaningless to whoever configured a
 * small limit (e.g. a 1KB test fixture, or a deliberately tight icon-upload cap).
 * Picks KB for anything under 1MB so the number stays legible.
 */
const formatByteSize = (bytes: number): string => {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))}MB`;
  }
  return `${Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10}GB`;
};

/**
 * An inline attachment cell entry. New Busabase refs carry an `assetId` (and
 * keep `attachmentId` for storage lookup); legacy refs used `id` as the
 * attachment id. Accept both so imported/API records still index into Assets.
 */
const isAttachmentRef = (
  value: unknown,
): value is {
  attachmentId?: string;
  assetId?: string;
  id?: string;
  url: string;
  fileName: string;
  mimeType: string;
  size: number;
} => {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as Record<string, unknown>;
  const hasId =
    typeof ref.id === "string" ||
    typeof ref.assetId === "string" ||
    typeof ref.attachmentId === "string";
  return (
    hasId &&
    typeof ref.url === "string" &&
    typeof ref.fileName === "string" &&
    typeof ref.mimeType === "string" &&
    typeof ref.size === "number" &&
    Number.isFinite(ref.size) &&
    ref.size >= 0
  );
};

/** An id alone is the usual mistake, so say what the rest of an entry is and where it comes from. */
const REF_SHAPE_HINT =
  'each entry must be the whole object the file upload returned, not only its id, e.g. [{"assetId":"…","attachmentId":"…","url":"…","fileName":"a.pdf","mimeType":"application/pdf","size":1234}]';

// ── reusable validators ──────────────────────────────────────────────────────
const textValidator = (value: unknown, def: FieldDef) =>
  typeof value === "string" ? null : `${fieldDisplayName(def)} must be text`;

/**
 * Cheap pre-check for pathological bracket/brace nesting depth, run BEFORE
 * `JSON.parse` — a single pass over the raw text, string-literal-aware so
 * brackets inside quoted JSON string values aren't miscounted.
 *
 * Why this exists: `JSON.parse` on a deeply-nested-but-well-formed string
 * (e.g. 10,000 levels of `[[[[...]]]]`) succeeds fine in V8 — it does NOT
 * throw, so jsonValidator's own try/catch below never fires. The crash
 * happens much later in the write path: `normalizeFieldValue` (logic/vo.ts)
 * parses the string into a real nested-array structure for the `valueJson`
 * jsonb column, and drizzle-orm's jsonb column serialization
 * (`mapToDriverValue` → `JSON.stringify`) then blows the call stack with an
 * unclassified `RangeError` when the record is written — surfacing as a raw
 * 500, not a clean validation error. Rejecting over-deep input here, before
 * any parsing is attempted, keeps a pathologically nested value from ever
 * reaching that downstream re-serialization.
 */
const MAX_JSON_NESTING_DEPTH = 1000;

const exceedsMaxNestingDepth = (value: string, maxDepth: number): boolean => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "[" || char === "{") {
      depth++;
      if (depth > maxDepth) return true;
    } else if (char === "]" || char === "}") {
      depth--;
    }
  }
  return false;
};

/** JSON is stored as raw text like `code`, but must parse before merge/commit. */
const jsonValidator = (value: unknown, def: FieldDef) => {
  if (typeof value !== "string") return `${fieldDisplayName(def)} must be text`;
  if (exceedsMaxNestingDepth(value, MAX_JSON_NESTING_DEPTH)) {
    return `${fieldDisplayName(def)} is nested too deeply (max ${MAX_JSON_NESTING_DEPTH} levels)`;
  }
  try {
    JSON.parse(value);
    return null;
  } catch {
    return `${fieldDisplayName(def)} must be valid JSON`;
  }
};

/** YAML is stored as raw text like `code`, but must parse before merge/commit. */
const yamlValidator = (value: unknown, def: FieldDef) => {
  if (typeof value !== "string") return `${fieldDisplayName(def)} must be text`;
  try {
    const document = parseDocument(value);
    return document.errors.length === 0 ? null : `${fieldDisplayName(def)} must be valid YAML`;
  } catch {
    return `${fieldDisplayName(def)} must be valid YAML`;
  }
};

const codeValidator = (value: unknown, def: FieldDef) => {
  const language = def.options?.code?.language?.toLowerCase();
  if (language === "json") {
    return jsonValidator(value, def);
  }
  if (language === "yaml" || language === "yml") {
    return yamlValidator(value, def);
  }
  return textValidator(value, def);
};

const numberValidator = (value: unknown, def: FieldDef) =>
  isNumeric(value) ? null : `${fieldDisplayName(def)} must be a number`;

/**
 * Match a concrete mimeType against an `allowedMimeTypes` entry. Supports exact
 * equality plus a single trailing `/*` wildcard (e.g. `"image/*"` matching any
 * `image/...` mimeType) — the common `"type/*"` convention also used by the
 * browser `accept` attribute. Deliberately minimal: not a general glob engine.
 */
const mimeTypeMatches = (mimeType: string, pattern: string): boolean => {
  if (pattern === mimeType) return true;
  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -1); // "image/*" -> "image/"
    return mimeType.startsWith(prefix);
  }
  return false;
};

/**
 * Validate an `attachment` cell — an Airtable-style ARRAY of attachment refs
 * (empty array = no files). Enforces the field's `options.attachment` limits
 * (maxFiles / allowedMimeTypes / maxFileSize) plus the absolute 5GB ceiling.
 */
const attachmentValidator = (value: unknown, def: FieldDef): string | null => {
  const name = fieldDisplayName(def);
  if (!Array.isArray(value)) return `${name} must be a list of attachments`;
  if (!value.every(isAttachmentRef)) return `${name} has an invalid attachment: ${REF_SHAPE_HINT}`;

  const opts = def.options?.attachment;
  if (opts?.maxFiles !== undefined && value.length > opts.maxFiles) {
    return `${name} allows at most ${opts.maxFiles} file${opts.maxFiles === 1 ? "" : "s"}`;
  }

  const allowed = opts?.allowedMimeTypes;
  if (allowed && allowed.length > 0) {
    const bad = value.find(
      (ref) => !allowed.some((pattern) => mimeTypeMatches(ref.mimeType, pattern)),
    );
    if (bad) return `${name} does not allow files of type ${bad.mimeType}`;
  }

  const limit = Math.min(opts?.maxFileSize ?? MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES);
  if (value.some((ref) => ref.size > limit)) {
    return `${name} has a file larger than the ${formatByteSize(limit)} limit`;
  }

  return null;
};

/**
 * Validate a `drive` cell — the same ref array (and the same per-field limits)
 * as `attachment`, plus each ref's `path` inside the cell's own little file
 * tree. Path rules are the Drive node's; see `utils/drive-field-value.ts`.
 */
const driveValidator = (value: unknown, def: FieldDef): string | null => {
  const attachmentError = attachmentValidator(value, def);
  if (attachmentError) return attachmentError;
  const problem = findDrivePathProblem(
    value as ReadonlyArray<{ fileName: string; path?: unknown }>,
  );
  if (!problem) return null;
  const name = fieldDisplayName(def);
  if (problem.reason === "invalid") return `${name} has an invalid file path: ${problem.path}`;
  if (problem.reason === "duplicate") return `${name} has more than one file at ${problem.path}`;
  return `${name} has a file and a folder both named ${problem.path}`;
};

// ── computed-value helpers (system fields) ───────────────────────────────────
const computeCreatedTime = (c: SystemComputeCtx) =>
  c.mode === "create" ? c.timestampIso : (c.existing[c.slug] ?? c.timestampIso);
const computeCreatedBy = (c: SystemComputeCtx) =>
  c.mode === "create" ? c.actorId : (c.existing[c.slug] ?? c.actorId);
const computeAutoNumber = (c: SystemComputeCtx) =>
  c.mode === "create" ? c.nextAutoNumber(c.slug) : (c.existing[c.slug] ?? c.nextAutoNumber(c.slug));

const computeFormula = (c: SystemComputeCtx): FormulaValue => {
  const expression = c.def.options?.formula?.expression;
  if (!expression) return null;
  try {
    return evaluateFormulaField({
      expression,
      slug: c.slug,
      fields: c.defs,
      values: c.values,
      recordId: c.recordId,
      createdAtIso: c.recordCreatedAtIso,
      updatedAtIso: c.timestampIso,
    });
  } catch (error) {
    // A formula can transiently fail (e.g. a referenced field was deleted or
    // retyped after this formula was authored) — field-ops.ts validates the
    // expression at create/edit time, so a runtime failure here means stale
    // schema, not bad user input on THIS write. Fail soft (null) rather than
    // blocking every write to every OTHER field on the record.
    if (error instanceof FormulaError || error instanceof RangeError) return null;
    throw error;
  }
};

/**
 * The field-type registry. One entry per FieldType — the `Record<FieldType, …>`
 * makes it a compile error to forget a type.
 */
export const FIELD_TYPES: Record<FieldType, FieldTypeSpec> = {
  text: {
    type: "text",
    label: "text",
    input: "text",
    columnWidth: "minmax(128px,180px)",
    validate: textValidator,
  },
  longtext: {
    type: "longtext",
    label: "long text",
    input: "textarea",
    columnWidth: "minmax(128px,420px)",
    validate: textValidator,
  },
  markdown: {
    type: "markdown",
    label: "markdown",
    input: "textarea",
    columnWidth: "minmax(128px,420px)",
    validate: textValidator,
  },
  html: {
    type: "html",
    label: "html",
    input: "textarea",
    columnWidth: "minmax(128px,420px)",
    validate: textValidator,
  },
  code: {
    type: "code",
    label: "code",
    input: "textarea",
    columnWidth: "minmax(128px,420px)",
    validate: codeValidator,
  },
  json: {
    type: "json",
    label: "json",
    input: "textarea",
    columnWidth: "minmax(128px,420px)",
    validate: jsonValidator,
  },
  yaml: {
    type: "yaml",
    label: "yaml",
    input: "textarea",
    columnWidth: "minmax(128px,420px)",
    validate: yamlValidator,
  },
  whiteboard: {
    type: "whiteboard",
    label: "whiteboard",
    // A canvas widget, not a text box — the editor renders a real Excalidraw
    // canvas; read-only surfaces (table cell + Record Detail view mode) show
    // the value's `previewSvg` snapshot instead of mounting a live canvas.
    input: "whiteboard",
    columnWidth: "minmax(160px,240px)",
    validate: (value, def) =>
      WhiteboardFieldValueSchema.safeParse(value).success
        ? null
        : `${fieldDisplayName(def)} must be a whiteboard scene`,
  },
  number: {
    type: "number",
    label: "number",
    input: "number",
    columnWidth: "minmax(128px,180px)",
    validate: numberValidator,
  },
  checkbox: {
    type: "checkbox",
    label: "checkbox",
    input: "checkbox",
    columnWidth: "minmax(92px,112px)",
    validate: (value, def) =>
      typeof value === "boolean" ? null : `${fieldDisplayName(def)} must be true or false`,
  },
  date: {
    type: "date",
    label: "date",
    input: "date",
    // Wide enough for "Fri, Oct 2, 2026". A time-of-day field gets a wider
    // column in the grid (see `getRecordTableColumnWidth`).
    columnWidth: "minmax(140px,220px)",
    validate: (value, def) =>
      isValidDate(value) ? null : `${fieldDisplayName(def)} must be a valid date`,
  },
  email: {
    type: "email",
    label: "email",
    input: "email",
    columnWidth: "minmax(180px,260px)",
    validate: (value, def) =>
      typeof value === "string" && EMAIL_RE.test(value)
        ? null
        : `${fieldDisplayName(def)} must be a valid email`,
  },
  url: {
    type: "url",
    label: "url",
    input: "url",
    columnWidth: "minmax(180px,260px)",
    validate: (value, def) =>
      isValidUrl(value) ? null : `${fieldDisplayName(def)} must be a valid URL`,
  },
  embed: {
    type: "embed",
    label: "embed",
    input: "url",
    columnWidth: "minmax(220px,320px)",
    validate: validateEmbedUrl,
  },
  phone: {
    type: "phone",
    label: "phone",
    input: "tel",
    columnWidth: "minmax(180px,260px)",
    validate: (value, def) =>
      typeof value === "string" && PHONE_RE.test(value)
        ? null
        : `${fieldDisplayName(def)} must be a valid phone number`,
  },
  select: {
    type: "select",
    label: "select",
    input: "select",
    columnWidth: "minmax(140px,220px)",
    validate: (value, def) =>
      typeof value === "string" && choiceMatches(value, def)
        ? null
        : `${fieldDisplayName(def)} must be one of its options`,
  },
  multiselect: {
    type: "multiselect",
    label: "multi-select",
    input: "multiselect",
    columnWidth: "minmax(140px,220px)",
    validate: (value, def) =>
      Array.isArray(value) && value.every((v) => typeof v === "string" && choiceMatches(v, def))
        ? null
        : `${fieldDisplayName(def)} must be a list of its options`,
  },
  relation: {
    type: "relation",
    label: "relation",
    input: "relation",
    columnWidth: "minmax(180px,280px)",
    validate: (value, def) =>
      typeof value === "string" || isStringArray(value)
        ? null
        : `${fieldDisplayName(def)} must be a record id or a list of record ids`,
  },
  member: {
    type: "member",
    // A person picker over the workspace's members, not a free-text name. Same
    // value shape as `relation` (`options.multiple === false` → a scalar id),
    // because both store "ids of things that live outside this cell".
    label: "member",
    input: "member",
    columnWidth: "minmax(160px,240px)",
    // Shape only — deliberately NOT a membership check. A person who leaves the
    // workspace must not retroactively invalidate every record that names them,
    // and an unresolvable id renders as an unknown-person chip rather than
    // blocking the write (same call `relation` makes about its target records).
    validate: (value, def) =>
      typeof value === "string" || isStringArray(value)
        ? null
        : `${fieldDisplayName(def)} must be a member id or a list of member ids`,
  },
  appUser: {
    type: "appUser",
    // One end user of the space's apps (a shop buyer, a member page member) —
    // NOT a workspace member. App users exist only where the host has them
    // (Busabase Cloud); the value is just their id (`apu_…`), stored like text
    // so `records/query`'s exact owner filter can compare it. The host resolves
    // ids to emails at read time; without one the raw id is shown.
    label: "app user",
    input: "appUser",
    columnWidth: "minmax(180px,260px)",
    // Shape only, the same call `member` makes: a deleted app user must not
    // invalidate every row that names them, and an unknown id renders as
    // "Deleted app user" rather than blocking the write.
    validate: (value, def) =>
      typeof value === "string" ? null : `${fieldDisplayName(def)} must be an app user id`,
  },
  attachment: {
    type: "attachment",
    label: "file",
    input: "attachment",
    columnWidth: "minmax(128px,180px)",
    validate: attachmentValidator,
  },
  drive: {
    type: "drive",
    label: "drive",
    input: "drive",
    columnWidth: "minmax(128px,180px)",
    validate: driveValidator,
  },
  skill: {
    type: "skill",
    // How to do THIS record's job, as a small skill: a `SKILL.md` an agent
    // follows, a `README.html` a person reads, and any files they need. The
    // value is a drive value — same refs, same paths, same rules — so only the
    // way it opens differs. Neither file is required: a half-written skill must
    // still save.
    label: "skill",
    input: "skill",
    columnWidth: "minmax(200px,320px)",
    validate: driveValidator,
  },
  ai_summary: {
    type: "ai_summary",
    label: "AI summary",
    input: "textarea",
    columnWidth: "minmax(220px,320px)",
    validate: textValidator,
  },
  ai_tags: {
    type: "ai_tags",
    // AI-generated but manually overridable — edited via a tag input.
    label: "AI tags",
    input: "tags",
    columnWidth: "minmax(140px,220px)",
    validate: (value, def) =>
      isStringArray(value) ? null : `${fieldDisplayName(def)} must be a list of tags`,
  },
  created_time: {
    type: "created_time",
    label: "created at",
    input: "computed",
    columnWidth: "minmax(116px,150px)",
    compute: computeCreatedTime,
  },
  updated_time: {
    type: "updated_time",
    label: "updated at",
    input: "computed",
    columnWidth: "minmax(116px,150px)",
    compute: (c) => c.timestampIso,
  },
  created_by: {
    type: "created_by",
    label: "created by",
    input: "computed",
    columnWidth: "minmax(128px,180px)",
    compute: computeCreatedBy,
  },
  updated_by: {
    type: "updated_by",
    label: "updated by",
    input: "computed",
    columnWidth: "minmax(128px,180px)",
    compute: (c) => c.actorId,
  },
  auto_number: {
    type: "auto_number",
    label: "auto #",
    input: "computed",
    columnWidth: "minmax(128px,180px)",
    compute: computeAutoNumber,
  },
  formula: {
    type: "formula",
    label: "formula",
    input: "computed",
    columnWidth: "minmax(128px,180px)",
    compute: computeFormula,
  },
  lookup: {
    type: "lookup",
    label: "lookup",
    input: "computed",
    columnWidth: "minmax(128px,220px)",
    // No `compute`: resolved at read time in hydrateRecords (see readOnly above).
    readOnly: true,
  },
};

/** Order fields appear in the field-type picker. */
export const FIELD_TYPE_ORDER: FieldType[] = [
  "text",
  "longtext",
  "markdown",
  "html",
  "code",
  "json",
  "yaml",
  "whiteboard",
  "attachment",
  "drive",
  "skill",
  "relation",
  "member",
  "appUser",
  "lookup",
  "number",
  "formula",
  "date",
  "checkbox",
  "select",
  "multiselect",
  "url",
  "embed",
  "email",
  "phone",
  "created_time",
  "updated_time",
  "created_by",
  "updated_by",
  "auto_number",
  "ai_summary",
  "ai_tags",
];

export const fieldSpec = (type: FieldType): FieldTypeSpec => FIELD_TYPES[type];
export const fieldLabel = (type: FieldType): string => FIELD_TYPES[type].label;
export const fieldInputKind = (type: FieldType): FieldInputKind => FIELD_TYPES[type].input;
export const fieldColumnWidth = (type: FieldType): string => FIELD_TYPES[type].columnWidth;

/** A field whose value the server computes — read-only in the UI, stripped from input. */
export const isSystemFieldType = (type: FieldType): boolean =>
  Boolean(FIELD_TYPES[type].compute) || FIELD_TYPES[type].readOnly === true;

/**
 * A `relation` field that is the reverse column of another relation field
 * (`options.reverseOfFieldId`). Like a lookup, its value is resolved at read
 * time and never STORED — but it stays type `relation`, so it renders as
 * linked-record chips. It is editable: record-update writes to it are
 * redirected to the forward field (see `logic/reverse-relations.ts`) before
 * validation, so validation and merge still treat it as never-stored input.
 */
export const isReverseRelationDef = (def: {
  type: string;
  options?: { reverseOfFieldId?: unknown } | null;
}): boolean =>
  def.type === "relation" &&
  typeof def.options?.reverseOfFieldId === "string" &&
  def.options.reverseOfFieldId.length > 0;

/**
 * Never stored from record input: system-computed types plus reverse relation
 * columns (whose edits are redirected to the forward field before this runs).
 */
export const isReadOnlyFieldDef = (def: {
  type: FieldType;
  options?: { reverseOfFieldId?: unknown } | null;
}): boolean => isSystemFieldType(def.type) || isReverseRelationDef(def);

/** AI-generated fields (manually overridable, but not user-entered on create). */
export const isAiFieldType = (type: FieldType): boolean =>
  type === "ai_summary" || type === "ai_tags";

/**
 * How a field is sourced:
 * - "input"  → the user fills it (shown everywhere).
 * - "system" → the server computes it (read-only; hidden on create).
 * - "ai"     → an agent generates it (editable override; hidden on create).
 */
export const fieldCategory = (type: FieldType): "input" | "system" | "ai" =>
  isSystemFieldType(type) ? "system" : isAiFieldType(type) ? "ai" : "input";

/** Hidden from the create form — there is nothing to enter yet (system + AI fields). */
export const isHiddenOnCreate = (type: FieldType): boolean => fieldCategory(type) !== "input";

/**
 * How a field VALUE is rendered (read views / table cells). Lets the display
 * components dispatch on one registry-provided kind instead of per-type `if`s —
 * a new field type that fits an existing kind needs no component change.
 * "chips" is detected via choices, "plain" is the collapsible-text fallback.
 */
export type FieldDisplayKind =
  | "checkbox"
  | "chips"
  | "attachment"
  | "skill"
  | "relation"
  | "member"
  | "appUser"
  | "markdown"
  | "html"
  | "code"
  | "embed"
  | "link"
  | "whiteboard"
  | "plain";

const DISPLAY_KIND: Partial<Record<FieldType, FieldDisplayKind>> = {
  checkbox: "checkbox",
  select: "chips",
  multiselect: "chips",
  ai_tags: "chips",
  attachment: "attachment",
  // A drive cell renders as its files everywhere a cell is small (grid, cards,
  // property rows); only the record page and editor draw its folder tree.
  drive: "attachment",
  // A skill reads as its name and one-line description, not as a row of files.
  skill: "skill",
  relation: "relation",
  // All three people-typed fields share ONE display: an avatar + name chip fed
  // by `RecordVO.fieldUsers`. `created_by` / `updated_by` used to render a
  // prettified id ("User kelly.cha"), even though the server already resolved
  // the real person for the comment authors on the same screen.
  member: "member",
  created_by: "member",
  updated_by: "member",
  // An app user id resolved through the host (`AppUserFieldHostProvider`).
  appUser: "appUser",
  markdown: "markdown",
  html: "html",
  code: "code",
  // Structured text fields reuse the code display kind with pinned preview languages.
  json: "code",
  yaml: "code",
  whiteboard: "whiteboard",
  url: "link",
  embed: "embed",
  email: "link",
  phone: "link",
};

export const fieldDisplayKind = (type: FieldType): FieldDisplayKind =>
  DISPLAY_KIND[type] ?? "plain";

/** Href prefix for "link" display fields (url → none, email → mailto:, phone → tel:). */
const LINK_PREFIX: Partial<Record<FieldType, string>> = {
  url: "",
  email: "mailto:",
  phone: "tel:",
};

export const fieldLinkPrefix = (type: FieldType): string => LINK_PREFIX[type] ?? "";

/**
 * Field types whose CELL VALUE is a user id (or a list of them): `member` is the
 * one a human fills, `created_by` / `updated_by` are the server-computed pair.
 * All three resolve to a person at READ time (see `RecordVO.fieldUsers`) rather
 * than storing a name, so a renamed user never leaves a stale label behind.
 */
export const PEOPLE_FIELD_TYPES: ReadonlySet<FieldType> = new Set([
  "member",
  "created_by",
  "updated_by",
]);

export const isPeopleFieldType = (type: FieldType): boolean => PEOPLE_FIELD_TYPES.has(type);

/**
 * The user ids in ONE people-typed cell: a scalar when `options.multiple ===
 * false` (and for `created_by` / `updated_by`, which are always scalar), an
 * array otherwise. Blanks and non-strings are dropped.
 */
export const getMemberIds = (value: unknown): string[] => {
  if (typeof value === "string") {
    return value.trim() ? [value.trim()] : [];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
};

/**
 * The user ids one record's people-typed cells name, deduped and in field order.
 * Shared by the live read path (`hydrateRecords`) and the demo dataset so both
 * resolve exactly the same set.
 */
export const collectPeopleFieldIds = (
  fields: ReadonlyArray<{ slug: string; type: FieldType }>,
  payload: Record<string, unknown>,
): string[] => {
  const ids = new Set<string>();
  for (const field of fields) {
    if (!PEOPLE_FIELD_TYPES.has(field.type)) continue;
    const value = payload[field.slug];
    // `member` holds a scalar id when `options.multiple === false` and an array
    // otherwise (mirroring `relation`); the system pair is always scalar.
    for (const candidate of Array.isArray(value) ? value : [value]) {
      if (typeof candidate === "string" && candidate.trim()) {
        ids.add(candidate.trim());
      }
    }
  }
  return [...ids];
};

/**
 * Field types whose cell holds file refs (`attachment`, and `drive` / `skill`,
 * which add a path to each). Ask this instead of `type === "attachment"` wherever the
 * question is "does this cell hold files" — asset indexing, covers, agent
 * context — so a drive column is never silently left out.
 */
export const FILE_FIELD_TYPES: ReadonlySet<FieldType> = new Set(["attachment", "drive", "skill"]);

export const isFileFieldType = (type: FieldType): boolean => FILE_FIELD_TYPES.has(type);

/**
 * File fields a card can take its cover image from. A skill's files describe a
 * job; they are not pictures of the record.
 */
export const isCoverFieldType = (type: FieldType): boolean =>
  isFileFieldType(type) && type !== "skill";

/**
 * File fields whose refs each carry a folder `path`: `drive`, and `skill`, which
 * stores exactly the same value and only opens differently. Ask this instead of
 * `type === "drive"` wherever the question is "does this cell hold a folder of
 * files" — path rules, asset paths, diffs, editors.
 */
export const isFolderFieldType = (type: FieldType): boolean => type === "drive" || type === "skill";

/**
 * The app user id in an `appUser` cell, or null. The cell holds one id as a
 * string; anything else (blank, a stray array) reads as empty.
 */
export const getAppUserId = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** The set of server-managed (computed) field types. */
export const SYSTEM_FIELD_TYPES: ReadonlySet<FieldType> = new Set(
  (Object.keys(FIELD_TYPES) as FieldType[]).filter(isSystemFieldType),
);

export { isEmpty as isEmptyFieldValue };
