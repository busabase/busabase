import type { BaseFieldVO, ChangeRequestVO, FieldType, RecordVO } from "busabase-contract/types";
import type { AttachmentRef } from "open-domains/attachments/types";
import { iStringParse } from "openlib/i18n/i-string";
import type { CoreI18nMessages } from "../../../i18n";
import { buildAssetContentUrl } from "../../assets/utils/asset-content-url";
import { getAppUserId, getMemberIds, isFolderFieldType } from "../../base/field-types";
import { formatFormulaValue } from "../../base/formula/field-preview";
import { choiceUsesDarkText, normalizeChoiceHex } from "../../base/utils/choice-colors";
import {
  type DateFieldOptions,
  describeDateFieldValue,
  getDateFieldOptions,
} from "../../base/utils/date-value";
import { withDrivePaths } from "../../base/utils/drive-field-value";
import { resolveEmbedPreview } from "../../base/utils/embed";
import { getRelationRecordIds } from "../../base/utils/relation-record-ids";
import {
  EMPTY_WHITEBOARD_FIELD_VALUE,
  parseWhiteboardFieldValue,
} from "../../base/utils/whiteboard-value";
import { fieldValueToString, formatNumberField, formatOpaqueUserId } from "./format";
import { safeFetchableUrl, stripHtmlTags } from "./html";
import type { FieldChip } from "./view-types";

// Field-type picker order — sourced from the registry (single source of truth).

export const createDefaultFieldOptions = (
  fieldType: FieldType,
  targetBaseId: string,
  multiple: boolean,
) => {
  if (fieldType === "relation") {
    return { multiple, targetBaseId };
  }
  if (fieldType === "lookup") {
    // Left blank on purpose: a lookup is meaningless until the user picks the
    // relation hop + target field, so the dialog collects those explicitly.
    return undefined;
  }
  if (fieldType === "select" || fieldType === "multiselect") {
    // No seeded choices: the add-field dialog collects them up front, and a
    // hard-coded English Todo/Active/Done set was the only thing users could pick.
    return { choices: [] };
  }
  if (fieldType === "ai_summary" || fieldType === "ai_tags") {
    return { ai: { model: "gpt-5-mini", reviewRequired: true, sourceFieldIds: [] } };
  }
  return undefined;
};

export const getChoiceLabel = (field: BaseFieldVO, value: unknown) => {
  const choiceId = typeof value === "string" ? value : "";
  return field.options.choices?.find((choice) => choice.id === choiceId)?.name ?? choiceId;
};

// Static (Tailwind-scannable) class strings per named choice color, dark-mode aware.
// Borderless soft pills: a 10% tint of the 500 shade carries the hue, the text
// carries the contrast. Text shade is 700 where that clears WCAG AA on the tint
// (incl. the hovered-row ground) and 800 for the light hues (orange → cyan)
// where 700 sits at ~4.4–4.6. Measured (Tailwind sRGB approximations, at a
// stricter 12% tint, on white and on the hovered-row ground): every pair ≥ 5.0:1.
// `border-transparent` keeps callers' `border` box size without drawing a line.
export const CHOICE_BADGE_CLASS: Record<string, string> = {
  slate:
    "border-transparent bg-slate-500/10 text-slate-700 dark:bg-slate-400/15 dark:text-slate-300",
  gray: "border-transparent bg-gray-500/10 text-gray-700 dark:bg-gray-400/15 dark:text-gray-300",
  red: "border-transparent bg-red-500/10 text-red-700 dark:bg-red-400/15 dark:text-red-300",
  rose: "border-transparent bg-rose-500/10 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
  orange:
    "border-transparent bg-orange-500/10 text-orange-800 dark:bg-orange-400/15 dark:text-orange-300",
  amber:
    "border-transparent bg-amber-500/10 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300",
  yellow:
    "border-transparent bg-yellow-500/10 text-yellow-800 dark:bg-yellow-400/15 dark:text-yellow-300",
  emerald:
    "border-transparent bg-emerald-500/10 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300",
  green:
    "border-transparent bg-green-500/10 text-green-800 dark:bg-green-400/15 dark:text-green-300",
  teal: "border-transparent bg-teal-500/10 text-teal-800 dark:bg-teal-400/15 dark:text-teal-300",
  cyan: "border-transparent bg-cyan-500/10 text-cyan-800 dark:bg-cyan-400/15 dark:text-cyan-300",
  blue: "border-transparent bg-blue-500/10 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300",
  indigo:
    "border-transparent bg-indigo-500/10 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300",
  violet:
    "border-transparent bg-violet-500/10 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300",
  purple:
    "border-transparent bg-purple-500/10 text-purple-700 dark:bg-purple-400/15 dark:text-purple-300",
  pink: "border-transparent bg-pink-500/10 text-pink-700 dark:bg-pink-400/15 dark:text-pink-300",
};

const choiceClass = (palette: Record<string, string>, color?: string) => {
  if (color && Object.hasOwn(palette, color)) return palette[color];
  return normalizeChoiceHex(color)
    ? "border-transparent ring-1 ring-inset ring-foreground/15"
    : palette.slate;
};

export const getChoiceBadgeClass = (color?: string) => choiceClass(CHOICE_BADGE_CLASS, color);

const GRID_MULTISELECT_COLORS: Record<string, string> = {
  slate: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
  gray: "bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-gray-100",
  red: "bg-red-200 text-red-900 dark:bg-red-900 dark:text-red-100",
  rose: "bg-rose-200 text-rose-900 dark:bg-rose-900 dark:text-rose-100",
  orange: "bg-orange-200 text-orange-900 dark:bg-orange-900 dark:text-orange-100",
  amber: "bg-amber-200 text-amber-900 dark:bg-amber-900 dark:text-amber-100",
  yellow: "bg-yellow-200 text-yellow-900 dark:bg-yellow-900 dark:text-yellow-100",
  emerald: "bg-emerald-200 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100",
  green: "bg-green-200 text-green-900 dark:bg-green-900 dark:text-green-100",
  teal: "bg-teal-200 text-teal-900 dark:bg-teal-900 dark:text-teal-100",
  cyan: "bg-cyan-200 text-cyan-900 dark:bg-cyan-900 dark:text-cyan-100",
  blue: "bg-blue-200 text-blue-900 dark:bg-blue-900 dark:text-blue-100",
  indigo: "bg-indigo-200 text-indigo-900 dark:bg-indigo-900 dark:text-indigo-100",
  violet: "bg-violet-200 text-violet-900 dark:bg-violet-900 dark:text-violet-100",
  purple: "bg-purple-200 text-purple-900 dark:bg-purple-900 dark:text-purple-100",
  pink: "bg-pink-200 text-pink-900 dark:bg-pink-900 dark:text-pink-100",
};
export const getGridMultiselectClass = (color?: string) =>
  choiceClass(GRID_MULTISELECT_COLORS, color);

export const getChoiceStyle = (color?: string) => {
  const hex = normalizeChoiceHex(color);
  if (!hex) return undefined;
  return {
    backgroundColor: hex,
    color: choiceUsesDarkText(hex) ? "var(--color-black)" : "var(--color-white)",
  };
};

const SWATCH: Record<string, string> = {
  slate: "bg-slate-300 dark:bg-slate-600",
  gray: "bg-gray-300 dark:bg-gray-600",
  red: "bg-red-300 dark:bg-red-800",
  rose: "bg-rose-300 dark:bg-rose-800",
  orange: "bg-orange-300 dark:bg-orange-800",
  amber: "bg-amber-300 dark:bg-amber-800",
  yellow: "bg-yellow-300 dark:bg-yellow-800",
  emerald: "bg-emerald-300 dark:bg-emerald-800",
  green: "bg-green-300 dark:bg-green-800",
  teal: "bg-teal-300 dark:bg-teal-800",
  cyan: "bg-cyan-300 dark:bg-cyan-800",
  blue: "bg-blue-300 dark:bg-blue-800",
  indigo: "bg-indigo-300 dark:bg-indigo-800",
  violet: "bg-violet-300 dark:bg-violet-800",
  purple: "bg-purple-300 dark:bg-purple-800",
  pink: "bg-pink-300 dark:bg-pink-800",
};

const COLOR_DOT: Record<string, string> = {
  slate: "bg-slate-400",
  gray: "bg-gray-400",
  red: "bg-red-400",
  yellow: "bg-yellow-400",
  green: "bg-green-400",
  teal: "bg-teal-400",
  blue: "bg-blue-400",
  indigo: "bg-indigo-400",
  purple: "bg-purple-400",
  pink: "bg-pink-400",
  violet: "bg-violet-400",
  cyan: "bg-cyan-400",
  emerald: "bg-emerald-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  orange: "bg-orange-400",
};

export const getChoiceSwatchProps = (color?: string, variant: "swatch" | "dot" = "swatch") => {
  const hex = normalizeChoiceHex(color);
  const palette = variant === "dot" ? COLOR_DOT : SWATCH;
  const base = variant === "dot" ? "h-2 w-2 shrink-0 rounded-full ring-1 ring-foreground/15" : "";
  const tint = hex ? "" : choiceClass(palette, color);
  return { className: `${base} ${tint}`, style: hex ? { backgroundColor: hex } : undefined };
};

// Chip-able fields (select / multiselect / ai_tags) → labelled, color-tagged chips.
export const getFieldChipEntries = (field: BaseFieldVO, value: unknown): FieldChip[] => {
  const findChoice = (id: string) => field.options.choices?.find((choice) => choice.id === id);
  if (field.type === "select") {
    const choiceId = typeof value === "string" ? value : "";
    if (!choiceId) {
      return [];
    }
    const choice = findChoice(choiceId);
    return [{ label: choice?.name ?? choiceId, color: choice?.color }];
  }
  if (field.type === "multiselect" && Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .map((item) => {
        const choice = findChoice(item);
        return { label: choice?.name ?? item, color: choice?.color };
      });
  }
  if (field.type === "ai_tags" && Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .map((item) => ({ label: item }));
  }
  return [];
};

export const getFieldPreviewText = (
  field: BaseFieldVO | undefined,
  value: unknown,
  messages?: CoreI18nMessages,
  locale?: Intl.LocalesArgument,
) => {
  if (!field) {
    return fieldPreviewText(value, undefined, messages, locale);
  }
  if (field.type === "select") {
    return getChoiceLabel(field, value);
  }
  if (field.type === "multiselect" && Array.isArray(value)) {
    return value.map((item) => getChoiceLabel(field, item)).join(", ");
  }
  if (field.type === "attachment") {
    return getAttachmentRefs(value)
      .map((item) => item.fileName)
      .join(", ");
  }
  // A drive cell's text is where each file sits (`contracts/2026/main.pdf`),
  // so a moved file reads differently from one that stayed put.
  if (isFolderFieldType(field.type)) {
    return getDriveFieldEntries(value)
      .map((item) => item.path)
      .join(", ");
  }
  if (field.type === "number" && field.options.number?.format === "currency") {
    return formatNumberField(value, field.options.number);
  }
  if (field.type === "formula") {
    return formatFormulaValue(
      value,
      field.options.formula,
      typeof locale === "string" ? locale : undefined,
    );
  }
  // A lookup inherits the target field's number formatting when the rollup keeps
  // its unit (see resolveLookupFieldOptions) — so a `sum` over a currency column
  // renders as currency, and a `count` (which drops the snapshot) does not.
  if (field.type === "lookup") {
    const numberOptions = field.options.number;
    // A `values` lookup holds an array of the linked records' raw values —
    // render it as a comma list like multiselect, not as pretty-printed JSON.
    if (Array.isArray(value)) {
      return value
        .map((item) =>
          numberOptions && typeof item === "number"
            ? formatNumberField(item, numberOptions)
            : fieldPreviewText(item),
        )
        .join(", ");
    }
    if (numberOptions && typeof value === "number") {
      return formatNumberField(value, numberOptions);
    }
  }
  if (field.type === "embed") {
    return (
      resolveEmbedPreview(value, field)?.label ?? fieldPreviewText(value, field.type, messages)
    );
  }
  return fieldPreviewText(value, field.type, messages, locale, getDateFieldOptions(field.options));
};

/**
 * `locale` is the app UI locale (`useCoreLocale()`); callers without one fall
 * back to the runtime default. `dateOptions` is the field's `options.date`.
 */
export const fieldPreviewText = (
  value: unknown,
  type?: FieldType,
  messages?: CoreI18nMessages,
  locale?: Intl.LocalesArgument,
  dateOptions?: DateFieldOptions,
) => {
  if (type === "checkbox") {
    return value === true || value === "true"
      ? (messages?.common.yes ?? "Yes")
      : (messages?.common.no ?? "No");
  }
  if (type === "created_by" || type === "updated_by") {
    return formatOpaqueUserId(value, messages);
  }
  // Ids, joined — a plain-text projection of a `member` cell for the places that
  // need a string (change-request summaries, card labels, CSV-ish exports).
  // Rendering PEOPLE is `MemberChips`, which has the resolved user map.
  if (type === "member") {
    return Array.isArray(value) ? value.filter(Boolean).join(", ") : fieldValueToString(value);
  }
  if (type === "auto_number") {
    const text = fieldValueToString(value);
    return text ? `#${text}` : text;
  }
  // A calendar day is never shifted into the reader's zone — see date-value.ts.
  if (type === "date" && typeof value === "string") {
    return describeDateFieldValue(value, { locale, options: dateOptions })?.text ?? value;
  }
  if (type === "multiselect" && Array.isArray(value)) {
    return value.join(", ");
  }
  if (type === "created_time" || type === "updated_time") {
    const date = typeof value === "string" || value instanceof Date ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime())
      ? date.toLocaleString()
      : fieldValueToString(value);
  }
  const text = fieldValueToString(value);
  return type === "html" ? stripHtmlTags(text) : text;
};

export { getRelationRecordIds };

export const getFetchableRelationRecordIds = (records: RecordVO[], visibleBaseIds: Set<string>) => [
  ...new Set(
    records.flatMap((record) =>
      record.base.fields
        .filter(
          (field) =>
            field.type === "relation" &&
            (!field.options.targetBaseId || visibleBaseIds.has(field.options.targetBaseId)),
        )
        .flatMap((field) => getRelationRecordIds(record.headCommit.payload[field.slug])),
    ),
  ),
];

/**
 * Every record id a set of records renders as a chip, one level deep: their
 * own relation cells plus Lookups whose target is itself a relation (the
 * server already resolved those ids into `computedFields`, so the chips only
 * need the linked records — no walking the chain client-side). Relations into
 * a Base the viewer cannot open are skipped.
 */
export const getLinkedRecordIds = (records: RecordVO[], visibleBaseIds: Set<string>) => [
  ...new Set([
    ...getFetchableRelationRecordIds(records, visibleBaseIds),
    ...records.flatMap((record) =>
      Object.values(record.computedFields ?? {}).flatMap((computed) => {
        const target = computed.targetField;
        if (
          target?.type !== "relation" ||
          (target.options.targetBaseId && !visibleBaseIds.has(target.options.targetBaseId))
        ) {
          return [];
        }
        const values = computed.sources.length
          ? computed.sources.map((source) => source.value)
          : [computed.value];
        return values.flatMap((value) =>
          (Array.isArray(value) ? value : [value]).flatMap(getRelationRecordIds),
        );
      }),
    ),
  ]),
];

type AnyAttachmentRef = AttachmentRef & {
  attachmentId?: string;
  assetId?: string;
  /** Only `drive` refs carry one: where the file sits in the cell's folder tree. */
  path?: string;
};

/**
 * Parse a file field value (array of denormalized refs) defensively. Serves
 * both `attachment` and `drive` cells: a drive ref's `path` is kept when it is
 * a string, so reading and re-saving a drive cell never flattens its folders.
 */
export const getAttachmentRefs = (value: unknown): AnyAttachmentRef[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const refs: AnyAttachmentRef[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const ref = item as Record<string, unknown>;
    const assetId = typeof ref.assetId === "string" ? ref.assetId : undefined;
    const attachmentId = typeof ref.attachmentId === "string" ? ref.attachmentId : undefined;
    const id = typeof ref.id === "string" ? ref.id : assetId !== undefined ? assetId : attachmentId;
    if (id && typeof ref.url === "string" && typeof ref.fileName === "string") {
      refs.push({
        id,
        assetId,
        attachmentId,
        url: ref.url,
        fileName: ref.fileName,
        mimeType: typeof ref.mimeType === "string" ? ref.mimeType : "application/octet-stream",
        size: typeof ref.size === "number" && Number.isFinite(ref.size) ? ref.size : 0,
        ...(typeof ref.path === "string" ? { path: ref.path } : {}),
      });
    }
  }
  return refs;
};

/**
 * A `drive` cell's refs, each with an explicit, unique `path` — a ref stored
 * without one sits at the root under its file name. What the drive editor and
 * the record page's folder tree work on.
 */
export const getDriveFieldEntries = (value: unknown) => withDrivePaths(getAttachmentRefs(value));

export const getSafeAttachmentUrl = (item: AttachmentRef & { assetId?: string }): string | null =>
  item.assetId ? buildAssetContentUrl(item.assetId) : safeFetchableUrl(item.url);

export const isRecordLongField = (field: BaseFieldVO) =>
  [
    "longtext",
    "markdown",
    "html",
    "code",
    "json",
    "yaml",
    "ai_summary",
    "whiteboard",
    "embed",
    "attachment",
    "drive",
    "skill",
  ].includes(field.type);

export const getFieldName = (changeRequest: ChangeRequestVO, fieldSlug: string) => {
  const name = changeRequest.base?.fields.find((field) => field.slug === fieldSlug)?.name;
  return name ? iStringParse(name) : fieldSlug;
};

export const getRecordFieldType = (record: RecordVO, fieldSlug: string) =>
  record.base.fields.find((field) => field.slug === fieldSlug)?.type;

const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  docker: "dockerfile",
  js: "javascript",
  mjs: "javascript",
  py: "python",
  rb: "ruby",
  sh: "bash",
  shell: "bash",
  ts: "typescript",
  yml: "yaml",
};

export const normalizeCodeLanguage = (language: string | undefined) => {
  const normalized = language?.trim().toLowerCase();
  if (!normalized || normalized === "plain") {
    return "text";
  }
  return CODE_LANGUAGE_ALIASES[normalized] ?? normalized;
};

export const guessCodeLanguageFromValue = (value: unknown) => {
  const code = fieldValueToString(value).trim();
  if (!code) {
    return "text";
  }

  if ((code.startsWith("{") || code.startsWith("[")) && looksLikeJson(code)) {
    return "json";
  }
  if (/^<(!doctype|html|head|body|[a-z][\w:-]*(?:\s|>|\/>))/i.test(code)) {
    return "html";
  }
  if (/^\s*(select|with|insert|update|delete|create|alter)\b/im.test(code)) {
    return "sql";
  }
  if (
    /^\s*(import|export)\s+.*\bfrom\b/m.test(code) ||
    /^\s*interface\s+\w+/m.test(code) ||
    /^\s*type\s+\w+\s*=/m.test(code) ||
    /:\s*(string|number|boolean|unknown|Record<|Array<)/.test(code) ||
    /\bas\s+const\b/.test(code)
  ) {
    return "typescript";
  }
  if (/\b(const|let|var)\s+\w+\s*=|\bfunction\s+\w+\s*\(|=>|console\./.test(code)) {
    return "javascript";
  }
  if (
    /^\s*(def|class)\s+\w+/m.test(code) ||
    /^\s*from\s+[\w.]+\s+import\b/m.test(code) ||
    /^\s*import\s+[\w.]+/m.test(code)
  ) {
    return "python";
  }
  if (
    /^#!.*\b(?:bash|sh)\b/.test(code) ||
    /^\s*(export\s+\w+=|curl\s+|npm\s+|pnpm\s+|yarn\s+|docker\s+)/m.test(code)
  ) {
    return "bash";
  }
  if (/^[\w.-]+:\s+.+/m.test(code) && !/[;{}]/.test(code.slice(0, 240))) {
    return "yaml";
  }

  return "text";
};

export const getCodeFieldPreviewLanguage = (field: BaseFieldVO, value: unknown) => {
  if (field.type === "json" || field.type === "yaml") {
    return field.type;
  }
  const configuredLanguage = normalizeCodeLanguage(field.options.code?.language);
  return configuredLanguage === "text" ? guessCodeLanguageFromValue(value) : configuredLanguage;
};

const looksLikeJson = (value: string) => {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
};

/**
 * Default value for a field that's never had a value entered — used on the create form.
 * File fields (`attachment`, `drive`, `skill`) start as "" like text; their editors read
 * it as no files and `normalizeEditorFieldValue` sends `[]`.
 */
export const defaultNewFieldValue = (fieldType: FieldType): unknown => {
  if (fieldType === "relation" || fieldType === "member") return [];
  if (fieldType === "whiteboard") return structuredClone(EMPTY_WHITEBOARD_FIELD_VALUE);
  return "";
};

export const getEditorFieldValue = (field: BaseFieldVO, value: unknown) => {
  if (field.type === "attachment") {
    return getAttachmentRefs(value);
  }
  if (isFolderFieldType(field.type)) {
    return getDriveFieldEntries(value);
  }
  if (field.type === "relation") {
    const relationIds = getRelationRecordIds(value);
    return field.options.multiple === false ? (relationIds[0] ?? "") : relationIds;
  }
  // Same array-or-scalar handling as `relation`. Without this the fallthrough
  // below JSON-stringified the id list, and the editor then read the whole
  // `["local-admin"]` string as ONE user id — the picker showed a bogus
  // "Unknown user [ "local" entry and saving would have written that string back.
  if (field.type === "member") {
    const memberIds = getMemberIds(value);
    return field.options.multiple === false ? (memberIds[0] ?? "") : memberIds;
  }
  if (field.type === "multiselect" || field.type === "ai_tags") {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  }
  if (field.type === "checkbox") {
    return value === true || value === "true";
  }
  if (field.type === "whiteboard") {
    return parseWhiteboardFieldValue(value);
  }
  return fieldValueToString(value);
};

/**
 * Coerce ONE editor value into the shape the server stores for that field type.
 *
 * The record edit form runs every field through this before it validates and
 * submits; bulk edit and the grid's in-cell editors run their one field through
 * it too, so all three send the same stored shape. Per-field (rather than only
 * the form's whole-record pass) because a bulk edit or a cell edit patches a
 * SUBSET of fields: filling every untouched field with its default would
 * overwrite data the user never looked at.
 */
export const normalizeEditorFieldValue = (field: BaseFieldVO, value: unknown): unknown => {
  if (field.type === "attachment") {
    return getAttachmentRefs(value);
  }
  if (isFolderFieldType(field.type)) {
    return getDriveFieldEntries(value);
  }
  if (field.type === "number") {
    // An empty input clears the field; it is distinct from an explicit zero.
    if (value == null || (typeof value === "string" && value.trim() === "")) return null;
    // Keep invalid input intact so field validation can report it instead of
    // silently clearing it or coercing booleans/arrays into a numeric value.
    if (typeof value !== "string" && typeof value !== "number") return value;
    const numberValue = typeof value === "number" ? value : Number(value);
    return Number.isFinite(numberValue) ? numberValue : value;
  }
  if (field.type === "checkbox") {
    return value === true || value === "true";
  }
  if (field.type === "multiselect" || field.type === "relation" || field.type === "ai_tags") {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
      : typeof value === "string" && value
        ? [value]
        : [];
  }
  if (field.type === "appUser") {
    // One id, or cleared. A blank picker / input sends null, not "".
    return getAppUserId(value);
  }
  if (field.type === "whiteboard") {
    // Re-validate/reshape defensively at submit time, same spirit as the
    // other structured types above — guarantees the server always
    // receives a well-formed { scene, previewSvg } value.
    return parseWhiteboardFieldValue(value);
  }
  return value ?? "";
};

type FieldChoice = NonNullable<BaseFieldVO["options"]["choices"]>[number];

/** A stored select value resolved against the field's options. */
export interface ResolvedChoice {
  raw: string;
  choice?: FieldChoice;
  issue?: "unavailable" | "ambiguous";
}

/**
 * Resolve one stored select value. IDs are authoritative; a historical option
 * NAME resolves only when it identifies exactly one option. Shared by the record
 * form's option picker and the grid's in-cell picker, so both read a legacy
 * value the same way.
 */
export const resolveChoiceValue = (
  raw: string,
  choices: readonly FieldChoice[],
): ResolvedChoice => {
  const byId = choices.find((choice) => choice.id === raw);
  if (byId) return { raw, choice: byId };
  const byName = choices.filter((choice) => choice.name === raw);
  return byName.length === 1
    ? { raw, choice: byName[0] }
    : { raw, issue: byName.length > 1 ? "ambiguous" : "unavailable" };
};

/** The non-empty option values a select/multiselect editor value holds, in order. */
export const getChoiceRawValues = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : typeof value === "string" && value
      ? [value]
      : [];
