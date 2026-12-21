import type {
  BaseFieldVO,
  FieldType,
  ViewConfigVO,
  ViewFilterConditionVO,
  ViewFilterVO,
} from "busabase-contract/types";
import { flattenViewFilters, isViewFilterGroup } from "busabase-contract/types";
import { filterEvaluableRecordsByViewFilters } from "./view-records";

/**
 * Field types a new record may inherit from the view it is created in: plain
 * values a person types or picks. Everything else is left alone — computed and
 * read-only types (formula, lookup, auto number, created/updated time and by,
 * AI fields), dates (a filter day is not a value to store), people, relations,
 * files and free-form documents.
 */
const PREFILLABLE_FIELD_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "text",
  "number",
  "email",
  "url",
  "phone",
  "select",
  "multiselect",
  "checkbox",
]);

const PLAIN_VALUE_FIELD_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "text",
  "email",
  "url",
  "phone",
]);

export interface ViewFilterPrefill {
  field: BaseFieldVO;
  /** The value as a record stores it: a choice id, `[choiceId]`, `true`, a number, or text. */
  value: unknown;
}

/** Same field resolution as the view matcher: the stable id when the filter has one, else the slug. */
const findFilterField = (
  fields: ReadonlyArray<BaseFieldVO>,
  filter: ViewFilterVO,
): BaseFieldVO | undefined =>
  fields.find((field) =>
    filter.fieldId ? field.id === filter.fieldId : field.slug === filter.fieldSlug,
  );

/**
 * The one choice a filter value names: the picked choice id (what the filter
 * editor writes), or else a label that exactly one choice carries.
 */
const resolveChoiceId = (field: BaseFieldVO, value: unknown): string | null => {
  if (typeof value !== "string" || value.trim() === "") return null;
  const choices = field.options.choices ?? [];
  if (choices.some((choice) => choice.id === value)) return value;
  const label = value.trim().toLowerCase();
  const named = choices.filter((choice) => choice.name.trim().toLowerCase() === label);
  return named.length === 1 ? (named[0]?.id ?? null) : null;
};

/** The single value one condition points to, or null when it points to none or to many. */
const candidateValue = (field: BaseFieldVO, filter: ViewFilterVO): unknown => {
  if (field.type === "checkbox") {
    // `is_false` already holds for a new record (it starts unchecked); the
    // empty / not-empty checks name no value.
    return filter.operator === "is_true" ? true : null;
  }
  if (field.type === "select" || field.type === "multiselect") {
    // The filter editor's default operator for a choice field is `contains`
    // with a choice picked from a list, so both operators name one choice.
    if (filter.operator !== "equals" && filter.operator !== "contains") return null;
    const choiceId = resolveChoiceId(field, filter.value);
    if (!choiceId) return null;
    return field.type === "select" ? choiceId : [choiceId];
  }
  // `contains` on free text names a fragment, not a value.
  if (filter.operator !== "equals") return null;
  const raw = typeof filter.value === "number" ? String(filter.value) : filter.value;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  if (field.type === "number") {
    const number = Number(raw);
    return Number.isFinite(number) ? number : null;
  }
  return PLAIN_VALUE_FIELD_TYPES.has(field.type) ? raw : null;
};

/**
 * Whether a record holding only `value` in `field` passes `filter` — decided by
 * the authoritative view matcher itself, never a second copy of its rules. A
 * candidate the matcher would reject (say `12.0` on a plain number field, which
 * stores and compares as `12`) is dropped rather than prefilled.
 */
const satisfiesFilter = (
  fields: ReadonlyArray<BaseFieldVO>,
  field: BaseFieldVO,
  filter: ViewFilterVO,
  value: unknown,
): boolean =>
  filterEvaluableRecordsByViewFilters(
    [{ id: "view-filter-prefill", updatedAt: "", fields: { [field.slug]: value } }],
    fields,
    [filter],
  ).length === 1;

/**
 * Initial values a record created from a filtered view inherits, so it is not
 * born outside the view it was created in (Airtable / Notion behaviour).
 *
 * Inherits only what is unambiguous:
 * - the filter is an AND of conditions (or a single condition);
 * - only leaf conditions at the root count — nested groups are skipped;
 * - a field named by more than one condition anywhere in the filter is skipped;
 * - each condition must point to exactly one value: a choice `equals`/`contains`
 *   a picked choice, a checkbox `is_true`, or text/number/email/url/phone
 *   `equals` a value. Negations, empty checks, free-text `contains`, dates,
 *   people, relations, files and computed fields are never prefilled.
 *
 * Results follow the Base's field order. Values are as a record stores them;
 * the editor converts them to its own input values.
 */
export const deriveViewFilterPrefill = (
  config: Pick<ViewConfigVO, "filters" | "filterConjunction"> | null | undefined,
  fields: ReadonlyArray<BaseFieldVO>,
): ViewFilterPrefill[] => {
  const filters: ReadonlyArray<ViewFilterConditionVO> = config?.filters ?? [];
  if (filters.length === 0) return [];
  // An OR of two or more conditions names no single value; an OR of one is just that one.
  if (config?.filterConjunction === "or" && filters.length > 1) return [];

  const conditionCount = new Map<string, number>();
  for (const filter of flattenViewFilters(filters)) {
    const field = findFilterField(fields, filter);
    if (field) conditionCount.set(field.id, (conditionCount.get(field.id) ?? 0) + 1);
  }

  const values = new Map<string, unknown>();
  for (const condition of filters) {
    if (isViewFilterGroup(condition)) continue;
    const field = findFilterField(fields, condition);
    if (!field || !PREFILLABLE_FIELD_TYPES.has(field.type)) continue;
    if (conditionCount.get(field.id) !== 1) continue;
    const value = candidateValue(field, condition);
    if (value === null || value === undefined) continue;
    if (!satisfiesFilter(fields, field, condition, value)) continue;
    values.set(field.id, value);
  }

  return fields.flatMap((field) =>
    values.has(field.id) ? [{ field, value: values.get(field.id) }] : [],
  );
};
