// Pure, isomorphic field-type conversion via text as intermediate form.
// No DB, no React, no server-only imports — safe to use on both client and server.
import type { FieldType } from "busabase-contract/types";
import { isFileFieldType, isFolderFieldType, isSystemFieldType } from "../field-types";
import { normalizeDateFieldText } from "./date-value";
import { withDrivePaths, withoutDrivePaths } from "./drive-field-value";
import { EMPTY_WHITEBOARD_FIELD_VALUE } from "./whiteboard-value";

export interface FieldConversionOptions {
  choices?: ReadonlyArray<{ id: string; name: string; color?: string }>;
}

export class ConversionNotSupportedError extends Error {
  readonly fromType: FieldType;
  readonly toType: FieldType;

  constructor(fromType: FieldType, toType: FieldType) {
    super(`Cannot convert from "${fromType}" to "${toType}"`);
    this.name = "ConversionNotSupportedError";
    this.fromType = fromType;
    this.toType = toType;
  }
}

/**
 * Types whose stored value cannot be re-expressed as text, in either direction.
 * `relation` / `member` hold ids that mean nothing outside their own resolver;
 * `attachment` holds file refs.
 *
 * EXPORTED because this set is a safety boundary, not a local detail: callers
 * that gate a conversion BEFORE running it (`field-ops.ts`) must use the same
 * list as the converter itself. They used to hardcode their own copy, the two
 * drifted the moment `member` was added, and the result was a silent column
 * wipe — the merge's `catch { converted = null }` cannot tell "this value failed
 * to parse" from "this type was never convertible".
 */
const UNCONVERTIBLE_FROM: ReadonlySet<FieldType> = new Set([
  "relation",
  "attachment",
  "drive",
  "skill",
  "member",
]);

/** Refusal for a conversion whose column was removed while it waited for review. */
export const CONVERT_FIELD_GONE_MESSAGE =
  "This field is no longer in the table, so it can't be converted.";

export const isUnconvertibleFieldType = (type: FieldType): boolean => UNCONVERTIBLE_FROM.has(type);

/**
 * Whether a column of `fromType` can be converted to `toType` — the ONE gate the
 * server (`field-ops.ts`) and the field editor both ask. Text-convertible types
 * convert through text; file refs never become text, but they do move between
 * the file-holding types: `attachment` → `drive` / `skill` lands every file at
 * the root, `drive` ⇄ `skill` keeps every file and folder, and either one →
 * `attachment` drops the folders and keeps every file.
 */
export const canConvertFieldType = (fromType: FieldType, toType: FieldType): boolean => {
  if (isSystemFieldType(fromType) || isSystemFieldType(toType)) return false;
  if (fromType !== toType && isFileFieldType(fromType) && isFileFieldType(toType)) return true;
  if (fromType === "appUser" || toType === "appUser") return isAppUserTextPair(fromType, toType);
  return !UNCONVERTIBLE_FROM.has(fromType) && !UNCONVERTIBLE_FROM.has(toType);
};

/**
 * `appUser` ⇄ `text`, and nothing else. An app user id is stored as plain text,
 * so a text column an app's server has been writing ids into becomes an App
 * user column with every value kept as-is (and back). Any other source would
 * turn a number, an email or a label into a bogus id, and turning an id into
 * anything but text would lose what it names — the reasoning that keeps
 * `member` unconvertible.
 */
const isAppUserTextPair = (fromType: FieldType, toType: FieldType): boolean =>
  (fromType === "appUser" && toType === "text") || (fromType === "text" && toType === "appUser");

/** Between file fields: same refs, with a path (`drive`, `skill`) or without (`attachment`). Non-ref items are dropped. */
const convertFileRefs = (value: unknown, toType: FieldType): unknown[] => {
  const refs = (Array.isArray(value) ? value : []).filter(
    (item): item is { fileName: string; path?: unknown } =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as { fileName?: unknown }).fileName === "string",
  );
  return isFolderFieldType(toType) ? withDrivePaths(refs) : withoutDrivePaths(refs);
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\//;

/**
 * Convert a field value to its text representation.
 * Returns null for unconvertible types (relation, attachment, system fields)
 * and for null/undefined input.
 */
export function toText(
  value: unknown,
  fromType: FieldType,
  options?: FieldConversionOptions,
): string | null {
  if (value === null || value === undefined) return null;

  // system fields and relation/attachment: cannot convert out (except to null)
  if (isSystemFieldType(fromType)) return null;
  if (UNCONVERTIBLE_FROM.has(fromType)) return null;

  switch (fromType) {
    case "text":
    case "longtext":
    case "markdown":
    case "html":
    case "code":
    case "json":
    case "yaml":
    case "email":
    case "url":
    case "embed":
    case "phone":
    case "ai_summary":
    case "appUser":
      return typeof value === "string" ? value : String(value);

    // Structured scene + rendered snapshot, not prose — surface a short
    // placeholder for search/sort/CSV-export purposes instead of dumping the
    // raw scene JSON or SVG markup as "text".
    case "whiteboard":
      return "[Whiteboard]";

    case "number":
      return String(value);

    case "checkbox":
      return value ? "true" : "false";

    case "date":
      // Accept ISO strings or Date objects. A stored day ("2026-10-02") or
      // instant is already the portable text form — pass it through as-is.
      if (typeof value === "string") return value;
      if (value instanceof Date) return value.toISOString();
      return String(value);

    case "select": {
      if (typeof value !== "string") return String(value);
      const choice = options?.choices?.find((c) => c.id === value);
      // If we have choices and the id matched, return the label; otherwise passthrough
      return choice ? choice.name : value;
    }

    case "multiselect":
    case "ai_tags": {
      if (!Array.isArray(value)) return String(value);
      if (fromType === "multiselect" && options?.choices) {
        const labels = (value as string[]).map((id) => {
          const choice = options.choices?.find((c) => c.id === id);
          return choice ? choice.name : id;
        });
        return labels.join(", ");
      }
      return (value as string[]).join(", ");
    }

    default:
      return null;
  }
}

/**
 * Convert a text string to a target field type value.
 * Throws ConversionNotSupportedError for relation, attachment, and system fields.
 * Returns null when conversion fails (invalid format, no matching choice, etc.).
 */
export function fromText(
  text: string | null,
  toType: FieldType,
  options?: FieldConversionOptions,
): unknown {
  if (isSystemFieldType(toType)) {
    throw new ConversionNotSupportedError("text" as FieldType, toType);
  }
  if (UNCONVERTIBLE_FROM.has(toType)) {
    throw new ConversionNotSupportedError("text" as FieldType, toType);
  }

  if (text === null || text === undefined) return null;

  switch (toType) {
    case "text":
    case "longtext":
    case "markdown":
    case "html":
    case "code":
    case "json":
    case "yaml":
    case "ai_summary":
      return text;

    // The id as typed or pasted — kept as-is, the way text keeps it. Only
    // `text` may convert into this type (see `isAppUserTextPair`); a paste
    // goes through here too.
    case "appUser":
      return text.trim() === "" ? null : text;

    // Can't meaningfully reconstruct a scene from plain text (e.g. CSV
    // import) — degrade to a safe empty scene + blank preview rather than
    // throwing, same as this function's other structurally-incompatible
    // fallbacks below.
    case "whiteboard":
      return structuredClone(EMPTY_WHITEBOARD_FIELD_VALUE);

    case "email":
      return EMAIL_RE.test(text) ? text : null;

    case "url":
      return URL_RE.test(text) ? text : null;

    case "embed":
      return URL_RE.test(text) ? text : null;

    case "phone":
      // basic: non-empty string with at least 6 digits/separators
      return /^\+?[\d\s().-]{6,}$/.test(text) ? text : null;

    case "number": {
      const trimmed = text.trim();
      if (trimmed === "") return null;
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : null;
    }

    case "checkbox": {
      const lower = text.toLowerCase().trim();
      if (lower === "true" || lower === "1" || lower === "yes") return true;
      return false;
    }

    case "date":
      // A day ("2026-10-02", "10/2/2026") stays a day — `YYYY-MM-DD` from the
      // digits typed, not re-read in whatever zone this runs in; text with a
      // clock time becomes an ISO instant. See utils/date-value.ts.
      return text ? normalizeDateFieldText(text) : null;

    case "select": {
      if (!options?.choices) return null;
      const lower = text.toLowerCase().trim();
      const choice = options.choices.find((c) => c.name.toLowerCase() === lower);
      return choice ? choice.id : null;
    }

    case "multiselect": {
      if (!text) return [];
      const parts = text
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!options?.choices) return parts;
      const lower = (name: string) => name.toLowerCase();
      return parts
        .map((part) => options.choices?.find((c) => lower(c.name) === lower(part)))
        .filter((c): c is NonNullable<typeof c> => c !== undefined)
        .map((c) => c.id);
    }

    case "ai_tags": {
      if (!text) return [];
      return text
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }

    default:
      return null;
  }
}

/**
 * Convert a field value from one type to another, using text as the intermediate form
 * (file refs move between `attachment` and `drive` directly — see canConvertFieldType).
 * Throws ConversionNotSupportedError if either side is otherwise unconvertible
 * (relation, attachment, drive, member, system fields).
 */
export function convertFieldValue(
  value: unknown,
  fromType: FieldType,
  toType: FieldType,
  options?: FieldConversionOptions,
): unknown {
  if (fromType === toType) return value;

  if (isFileFieldType(fromType) && isFileFieldType(toType)) {
    return value === null || value === undefined ? null : convertFileRefs(value, toType);
  }

  // Validate toType before doing any work
  if (isSystemFieldType(toType) || UNCONVERTIBLE_FROM.has(toType)) {
    throw new ConversionNotSupportedError(fromType, toType);
  }
  if (isSystemFieldType(fromType) || UNCONVERTIBLE_FROM.has(fromType)) {
    throw new ConversionNotSupportedError(fromType, toType);
  }

  if (value === null || value === undefined) return null;

  const text = toText(value, fromType, options);
  return fromText(text, toType, options);
}
