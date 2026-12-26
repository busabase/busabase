import type { AssetAttachmentRef, BaseFieldVO, FieldType } from "busabase-contract/types";
import { getDateFieldOptions } from "busabase-core/base/date-value";
import { withDrivePaths } from "busabase-core/base/drive-field-value";
import { isFolderFieldType } from "busabase-core/base/field-types";
import { stringifyFieldValue } from "~/domains/review/utils/busabase-display";
import { getAttachmentRefs } from "~/lib/attachment";
import { fromDateFieldInputText, toDateFieldInputText } from "./date-input";

/** Field types the mobile form renders an editable control for. */
const EDITABLE_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "text",
  "longtext",
  "markdown",
  "html",
  "number",
  "date",
  "checkbox",
  "select",
  "multiselect",
  "url",
  "embed",
  "email",
  "phone",
  "attachment",
  // Same refs as `attachment`, plus a `path` per file (see RecordDriveField).
  "drive",
  "skill",
  // Editable here even though `relation` is not: a member picker is a short flat
  // roster (`NativeChoicePicker`), while a relation picker would have to search a
  // whole Base. See RecordMemberField for the full reasoning.
  "member",
]);

const COMPACT_EDITOR_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "number",
  "date",
  "checkbox",
  "select",
  "multiselect",
  "email",
  "phone",
  "member",
]);

/** System / computed field types the form shows read-only (server fills them). */
export function isEditableField(field: BaseFieldVO): boolean {
  return EDITABLE_TYPES.has(field.type);
}

/** Short controls that can share a row in a regular-width record editor. */
export function isCompactRecordFormField(field: BaseFieldVO): boolean {
  return COMPACT_EDITOR_TYPES.has(field.type);
}

export type RecordFormValue = string | boolean | string[] | AssetAttachmentRef[];

export function initialFieldValue(field: BaseFieldVO, value?: unknown): RecordFormValue {
  if (field.type === "checkbox") {
    return value === true || value === "true";
  }
  if (field.type === "multiselect") {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  }
  // `member` mirrors `relation`'s shape: a list, or a scalar id when
  // `options.multiple === false`. Falling through to `stringifyFieldValue` would
  // hand the picker a comma-joined string and lose every id after the first.
  if (field.type === "member") {
    const ids = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : typeof value === "string" && value
        ? [value]
        : [];
    return field.options.multiple === false ? (ids[0] ?? "") : ids;
  }
  if (field.type === "attachment") {
    return getAttachmentRefs(value);
  }
  // `getAttachmentRefs` keeps each ref object whole, so a drive ref's `path`
  // survives; `withDrivePaths` gives a path-less ref (written by an API caller
  // that only knows attachments) its explicit place at the root.
  if (isFolderFieldType(field.type)) {
    return withDrivePaths(getAttachmentRefs(value));
  }
  // A day value opens as the day it names ("2026-10-02"), never shifted into the
  // device's zone; a date-time value opens as wall-clock time in the field's zone.
  if (field.type === "date") {
    return toDateFieldInputText(value, getDateFieldOptions(field.options));
  }
  return stringifyFieldValue(value);
}

export function buildInitialFormValues(
  fields: BaseFieldVO[],
  source: Record<string, unknown> = {},
): Record<string, RecordFormValue> {
  return Object.fromEntries(
    fields
      .filter(isEditableField)
      .map((field) => [field.slug, initialFieldValue(field, source[field.slug])]),
  );
}

const stableStringify = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
};

/**
 * Convert form state into the field payload the change request API expects.
 * Pass the record's stored `source` when editing: a date the user did not touch
 * is sent back exactly as stored, instead of being re-stamped with this
 * device's UTC offset (which would show up as a change in the review diff).
 */
export function normalizeFormValues(
  fields: BaseFieldVO[],
  values: Record<string, RecordFormValue>,
  source?: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    fields.filter(isEditableField).map((field) => {
      const value = values[field.slug];
      if (field.type === "number") {
        const numberValue = typeof value === "string" ? Number(value) : Number.NaN;
        return [
          field.slug,
          value === "" ? null : Number.isFinite(numberValue) ? numberValue : null,
        ];
      }
      if (field.type === "checkbox") {
        return [field.slug, value === true];
      }
      if (field.type === "multiselect") {
        return [field.slug, Array.isArray(value) ? value : []];
      }
      if (field.type === "member") {
        if (field.options.multiple === false) {
          // An unset single-member field must go out as null, not "" — the
          // server validates a non-empty value as an id.
          return [field.slug, typeof value === "string" && value ? value : null];
        }
        return [field.slug, Array.isArray(value) ? value : []];
      }
      if (field.type === "attachment") {
        return [field.slug, Array.isArray(value) ? value : []];
      }
      if (isFolderFieldType(field.type)) {
        const entries = withDrivePaths(getAttachmentRefs(value));
        // An untouched cell goes back exactly as stored — a path-less ref is
        // not re-sent with the root path it was only given for editing.
        const stored = source?.[field.slug];
        if (
          source &&
          stored != null &&
          stableStringify(entries) === stableStringify(withDrivePaths(getAttachmentRefs(stored)))
        ) {
          return [field.slug, stored];
        }
        return [field.slug, entries];
      }
      if (field.type === "date") {
        const options = getDateFieldOptions(field.options);
        const text = typeof value === "string" ? value : "";
        const stored = source?.[field.slug];
        if (source && stored != null && text === toDateFieldInputText(stored, options)) {
          return [field.slug, stored];
        }
        return [field.slug, fromDateFieldInputText(text, options)];
      }
      return [field.slug, typeof value === "string" ? value : ""];
    }),
  );
}

export function recordFormValuesEqual(
  fields: BaseFieldVO[],
  left: Record<string, RecordFormValue>,
  right: Record<string, RecordFormValue>,
) {
  return (
    JSON.stringify(normalizeFormValues(fields, left)) ===
    JSON.stringify(normalizeFormValues(fields, right))
  );
}

export function getChangedFieldValues(
  baseFields: Record<string, unknown> | null,
  proposedFields: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(proposedFields).filter(([slug, value]) => {
      if (value === undefined) {
        return false;
      }
      return baseFields === null || stableStringify(baseFields[slug]) !== stableStringify(value);
    }),
  );
}
