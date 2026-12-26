import type { BaseFieldVO, BaseVO } from "busabase-contract/types";
import { isCoverFieldType } from "../field-types";

/**
 * Resolve which attachment field supplies the cover image. Honors the view's
 * explicit `coverFieldSlug`; otherwise falls back to the first attachment field
 * on the base (the sensible default every gallery tool uses so a fresh gallery
 * shows images without any configuration).
 */
export const resolveCoverField = (
  base: BaseVO | null,
  fields: BaseFieldVO[],
  coverFieldSlug: string | null | undefined,
): BaseFieldVO | null => {
  const attachmentFields = (base?.fields ?? fields).filter((f) => isCoverFieldType(f.type));
  if (coverFieldSlug === null) {
    // Explicitly "no cover".
    return null;
  }
  if (coverFieldSlug) {
    return attachmentFields.find((f) => f.slug === coverFieldSlug) ?? null;
  }
  return attachmentFields[0] ?? null;
};

/**
 * Resolve which date field positions records on the grid. Honors the view's
 * `dateFieldSlug`; otherwise falls back to the first date field on the base.
 */
export const resolveDateField = (
  base: BaseVO | null,
  fields: BaseFieldVO[],
  dateFieldSlug: string | null | undefined,
): BaseFieldVO | null => {
  const dateFields = (base?.fields ?? fields).filter(
    (f) => f.type === "date" || f.type === "created_time" || f.type === "updated_time",
  );
  if (dateFieldSlug) {
    return dateFields.find((f) => f.slug === dateFieldSlug) ?? null;
  }
  return dateFields[0] ?? null;
};

/**
 * Resolve which single-select field stacks the board into columns. Honors the
 * view's `stackByFieldSlug`; otherwise falls back to the first select field on
 * the base (the sensible default so a fresh kanban has columns without config).
 */
export const resolveStackByField = (
  base: BaseVO | null,
  fields: BaseFieldVO[],
  stackByFieldSlug: string | null | undefined,
): BaseFieldVO | null => {
  const selectFields = (base?.fields ?? fields).filter((f) => f.type === "select");
  if (stackByFieldSlug) {
    return selectFields.find((f) => f.slug === stackByFieldSlug) ?? null;
  }
  return selectFields[0] ?? null;
};
